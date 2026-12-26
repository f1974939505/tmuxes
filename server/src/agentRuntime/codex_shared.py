"""Bind local Codex TUIs to a shared app server without trusting daemon hook ancestry."""
import contextlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import time

import codex_rollout
import native

# Codex truncates title segments to 29 characters plus "...". A title is
# a lookup key, never an instruction to read an arbitrary stored session.
TITLE = re.compile(r"^(?:\[ [!.] \] Action Required \| )?codex \| "
                   r"([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{5,12})(\.{3}|…)?(?=\s|$)")
UUID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")
PANE_FIELDS = "#{pane_id}|#{socket_path}|#{session_name}|#{pane_pid}|#{pane_title}"
ERRORS = (OSError, ValueError, TypeError, KeyError, AttributeError, IndexError, EOFError, subprocess.SubprocessError)


def panes():
    fields = "#{pane_id}|#{socket_path}|#{window_index}|#{window_active}|#{pane_active}|#{session_name}|#{pane_pid}|#{pane_title}"
    result = {}
    for line in native.command(["tmux", "list-panes", "-a", "-F", fields]).splitlines():
        parts = line.split("|", 7)
        if len(parts) < 6:
            continue
        pane, sock, window, window_active, pane_active, name = parts[:6]
        result[sock, pane] = {"name": name, "window": window, "pane": pane,
                              "active": window_active == "1" and pane_active == "1",
                              "owner": owner(*parts[6:]) if len(parts) == 8 else None}
    return result


def active_pane(session, expected=None):
    # Briefings can inspect a specific observed pane without selecting it.
    if expected is not None and not re.fullmatch(r"%[0-9]+", expected):
        raise ValueError("Invalid pane")
    parts = native.command(["tmux", "display-message", "-p", "-t", expected or "=" + session + ":", PANE_FIELDS]).split("|", 4)
    if len(parts) < 3 or parts[2] != session or (expected is not None and parts[0] != expected):
        raise ValueError("Session changed")
    return parts[0], parts[1], owner(*parts[3:]) if len(parts) == 5 else None


def proc_fields(pid):
    raw = (Path("/proc") / str(pid) / "stat").read_text()
    return raw[raw.rfind(")") + 2:].split()


def foreground(shell):
    """Follow only the pane's foreground group, including npm's node -> codex."""
    base = proc_fields(shell)
    group = int(base[5])
    if group <= 1 or base[4] == "0":
        return None
    todo = [group]
    seen = set()
    matches = []
    while todo:
        pid = todo.pop()
        if pid in seen:
            continue
        if len(seen) >= 32:
            return None
        seen.add(pid)
        try:
            fields = proc_fields(pid)
            if fields[2:6] != [str(group), base[3], base[4], str(group)]:
                continue
            argv = native.process_arguments(pid)
            if argv and Path(argv[0]).name == "codex":
                if any(a in ("--no-daemon", "--remote", "--cloud", "app-server", "exec", "review")
                       or a.startswith(("--remote=", "--cloud=")) for a in argv[1:]):
                    return None
                matches.append(pid)
                continue
            children = Path("/proc", str(pid), "task", str(pid), "children").read_text().split()
            todo.extend(map(int, children))
        except FileNotFoundError:
            continue
    if len(matches) != 1:
        return None
    pid = matches[0]
    info = native.process(pid)
    if not info:
        return None
    # Reject stale pgrp ids and TUIs started in another process tree.
    ancestor = pid
    for _ in range(32):
        if ancestor == shell:
            break
        ancestor = int(proc_fields(ancestor)[1])
        if ancestor <= 1:
            return None
    else:
        return None
    env = Path("/proc", str(pid), "environ").read_bytes().split(b"\0")
    home = next((os.fsdecode(v[11:]) for v in env if v.startswith(b"CODEX_HOME=")), None)
    scope = Path(home) if home else Path.home() / ".codex"
    if not scope.is_absolute():
        return None
    return {"pid": pid, "stamp": info[1], "scope": str(scope.resolve())}


def owner(shell, title):
    match = TITLE.match(title)
    if match is None or (len(match[1]) < 36 and not match[2]):
        return None
    try:
        identity = foreground(int(shell))
        if identity:
            return {**identity, "prefix": match[1]}
    except ERRORS:
        pass
    return None


def connect(scope, deadline):
    # Codex may symlink its control socket to a shorter path under /tmp.
    path = (Path(scope) / "app-server-control/app-server-control.sock").resolve(strict=True)
    info = path.stat()
    if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid() or time.monotonic() >= deadline:
        raise ValueError("No existing local Codex socket")
    return native.ReadOnlyCodex(scope, deadline, str(path))


def loaded(client):
    page = client.request("thread/loaded/list", {"limit": 4096})
    if page.get("nextCursor") or not isinstance(page.get("data"), list):
        raise ValueError("Incomplete list of loaded threads")
    return page["data"]


def resolve(identity, ids):
    hits = [tid for tid in ids if isinstance(tid, str) and UUID.fullmatch(tid) and tid.startswith(identity["prefix"])]
    if len(hits) != 1:
        raise ValueError("Ambiguous or absent Codex thread")
    return hits[0]


def thread_info(client, tid):
    thread = client.request("thread/read", {"threadId": tid})["thread"]
    if (thread.get("id") != tid or thread.get("ephemeral")
            or thread["status"]["type"] not in ("active", "idle", "systemError")):
        raise ValueError("Unavailable Codex thread")
    return thread


def verified_path(scope, thread):
    raw = thread.get("path")
    if not isinstance(raw, str) or not Path(raw).is_absolute():
        return None
    path = Path(raw).resolve()
    if not path.is_relative_to((Path(scope) / "sessions").resolve()) or path.suffix != ".jsonl":
        return None
    meta = codex_rollout.rollout_metadata(str(path))
    return str(path) if meta and meta.get("id") == thread["id"] else None


def unsaved(thread):
    # A fresh /new thread is already loaded before Codex creates its history.
    path = thread.get("path")
    return (thread["status"]["type"] == "idle" and not thread.get("preview")
            and not thread.get("forkedFromId") and (not path or not Path(path).exists()))


def started_at(identity):
    # A short prompt may start and finish between two ordinary snapshots.
    ticks = int(identity["stamp"].rsplit(":", 1)[1])
    return time.time() - time.clock_gettime(time.CLOCK_BOOTTIME) + ticks / os.sysconf("SC_CLK_TCK")


def inspect(client, thread, identity, data, submission, deadline):
    tid = thread["id"]
    status = thread["status"]["type"]
    record = {"id": tid, "state": {}, "scope": identity["scope"]}
    if status != "idle":
        data["active"] = status == "active"
        return native.inspect_codex(record, client, thread)
    latest = {} if unsaved(thread) else native.latest_turn(client, tid)
    turn = latest.get("id")
    previous = data.get("turn")
    if not turn:
        data.update(turn=None, eligible=False)
        return native.State()
    if turn != previous:
        new_prompt = submission and submission[0] == turn and submission[1] >= started_at(identity)
        data["eligible"] = bool("turn" in data or data.get("active") or new_prompt)
        data["turn"] = turn
        data.pop("verified", None)
    data.pop("active", None)
    record.update(turn=turn, candidate=turn)
    state = native.inspect_codex(record, client, thread, latest)
    if state.snapshot()[0] == "settling":
        # Supplement runtime flags with the existing code-mode / nested work
        # ledger when this server exposes a verified local JSONL rollout.
        path = verified_path(identity["scope"], thread)
        if path:
            tracker = data.setdefault("foreground", {})
            tracker["transcript"] = path
            record["foreground"] = tracker
            ledger = codex_rollout.inspect(record, deadline)
            if ledger:
                last = ledger.get("latest") or {}
                if ledger.get("tasks"):
                    state.apply({"type": "tasks", "ids": ledger["tasks"], "known": True})
                elif not ledger["complete"] or (last and (last.get("type") != "task_complete"
                                                         or last.get("turn") != turn)):
                    state.apply({"type": "unknown"})
                elif ledger.get("error"):
                    state.apply({"type": "error"})
                for request in ledger.get("requests", []):
                    state.apply({"type": "decision.open", "id": request})
    if state.tasks:
        data["eligible"] = True
    # A resumed conversation's previous answer must not announce completion.
    if not data.get("eligible") and state.snapshot()[0] in ("settling", "idle"):
        return native.State()
    if state.snapshot()[0] == "settling":
        check = native.latest_turn(client, tid)
        if check.get("id") != turn or check.get("status") != "completed":
            state.apply({"type": "unknown"})
    return state


def observe(client, ids, key, pane, previous, submissions, deadline):
    identity = pane["owner"]
    tid = resolve(identity, ids)
    thread = thread_info(client, tid)
    scope = identity["scope"]
    marker = native.key_for("codex", tid, [key, identity])
    now = time.time()
    data = previous.get(marker)
    if not isinstance(data, dict) or not isinstance(data.get("since"), (int, float)):
        data = {"since": now}
    try:
        state = inspect(client, thread, identity, data, submissions.get((scope, tid)), deadline)
        phase, reason = state.snapshot()
    except ERRORS:
        phase, reason = "unknown", ""
    if phase == "settling":
        if now - data.setdefault("verified", now) >= 1.5:
            phase, reason = "idle", "done"
    else:
        data.pop("verified", None)
    change = [phase, reason, data.get("turn")]
    if data.get("change") != change or "updated" not in data:
        data.update(change=change, updated=now)
    return data, {"key": marker, "kind": "codex", "id": tid, "state": phase, "reason": reason,
                  "session": pane["name"], "window": pane["window"], "pane": pane["pane"],
                  "activePane": pane["active"], "since": data["since"], "updated": data["updated"],
                  "lastEvent": thread["status"]["type"], "capability": "Codex app server"}


def observations(locations, submissions, deadline):
    """One local connection and one loaded-ID index per home per snapshot."""
    if not locations:
        return []
    sock = next(iter(locations))[0]
    cache = native.STORE / ("shared-" + native.key_for("codex", sock, "") + ".state")
    candidates = {key: pane for key, pane in locations.items() if pane["owner"]}
    if not candidates and not cache.exists():
        return []
    try:
        before = cache.read_bytes()
    except FileNotFoundError:
        before = None
    try:
        previous = json.loads(before) if before else {}
        if not isinstance(previous, dict):
            previous = {}
    except ValueError:
        previous = {}
    clients, results = {}, {}
    # Rotate work, but never change the order returned to the sidebar.
    order = list(candidates)
    offset = int(time.monotonic() / 4.9) % max(1, len(order))
    order = order[offset:] + order[:offset]
    with contextlib.ExitStack() as stack:
        for key in order:
            pane = candidates[key]
            scope = pane["owner"]["scope"]
            try:
                if scope not in clients:
                    clients[scope] = None
                    client = connect(scope, deadline)
                    stack.callback(client.close)
                    clients[scope] = (client, loaded(client))
                if clients[scope]:
                    client, ids = clients[scope]
                    results[key] = observe(client, ids, key, pane, previous, submissions, deadline)
            except ERRORS:
                continue
    current = panes() if candidates else {}
    kept, records = {}, []
    by_owner = {data.get("view"): (marker, data) for marker, data in previous.items() if isinstance(data, dict)}
    for key, pane in candidates.items():
        if current.get(key) != pane:
            continue
        view = native.key_for("view", key, pane["owner"])
        if key in results:
            data, row = results[key]
            data["view"] = view
            kept[row["key"]] = data
            records.append(row)
        elif view in by_owner:
            # A budget/transport failure cannot certify a green light. Keep
            # the private scan cursor for this exact process, never its result.
            marker, data = by_owner[view]
            data.pop("verified", None)
            kept[marker] = data
    with native.locked():
        if (cache.read_bytes() if cache.exists() else None) != before:
            return []  # a concurrent snapshot superseded this result
        if not kept:
            cache.unlink(missing_ok=True)
        elif json.dumps(kept).encode() != before:
            native.atomic(cache, kept)
    return records
