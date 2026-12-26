"""Bounded, read-only message pagination. Never persist or log conversation text."""
import base64
import hashlib
import json
from pathlib import Path
import re
import subprocess
import time

PAGE = 50
BUDGET = 8 * 1024 * 1024
# Keep one complete response below the management channel's response limit,
# including JSON and pagination cursors. This is a per-record safety budget,
# not a limit on how far back a conversation can be read.
ROW_LIMIT = 7 * 1024 * 1024
TEXT_LIMIT = 1024 * 1024


def digest(value):
    return hashlib.sha256(value).hexdigest()


def cursor(stream, source, offset, stat, skip=False):
    stream.seek(max(0, offset - 64))
    data = {"source": source, "offset": offset, "size": stat.st_size,
            "mtime": stat.st_mtime_ns, "anchor": digest(stream.read(min(offset, 64))), "skip": skip}
    return base64.urlsafe_b64encode(json.dumps(data, separators=(",", ":")).encode()).decode().rstrip("=")


def decode(raw):
    try:
        if len(raw) > 2048:
            return None
        data = json.loads(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)))
        if (not isinstance(data, dict) or type(data.get("offset")) is not int or data["offset"] < 0
                or type(data.get("size")) is not int or type(data.get("mtime")) is not int):
            return None
        return data
    except (ValueError, TypeError):
        return None


def codex_metadata(header, sid):
    """Identify the supported envelope, independently of the CLI build number.

    A resumed rollout retains the version that originally created it. Hooks
    and the live pane/process binding prove ownership; message() only accepts
    known conversation records and ignores tools, reasoning and unknown rows.
    """
    try:
        row = json.loads(header)
        meta = row.get("payload")
        if row.get("type") == "session_meta" and isinstance(meta, dict) and meta.get("id") == sid:
            return meta
    except (ValueError, TypeError, AttributeError):
        pass
    return None


def message(line, offset, kind, sid):
    if len(line) > ROW_LIMIT:
        return None
    try:
        row = json.loads(line)
        if kind == "codex":
            item = row.get("payload", {})
            if row.get("type") != "response_item" or item.get("type") != "message":
                return None
        else:
            if row.get("type") not in ("user", "assistant") or row.get("sessionId") != sid or row.get("isCompactSummary") or row.get("isSidechain"):
                return None
            item = row.get("message", {})
        role, content = item.get("role"), item.get("content")
        if role not in ("user", "assistant"):
            return None
        if isinstance(content, str):
            text = content
        elif isinstance(content, list):
            text = "\n\n".join(x["text"] for x in content if isinstance(x, dict)
                and x.get("type") in ("text", "input_text", "output_text") and isinstance(x.get("text"), str))
        else:
            return None
        if not text.strip():
            return None
        if kind == "codex" and role == "user":
            # Embedded rollouts also encode Codex-generated context as user input.
            if any(text.strip().startswith("<" + tag + ">") and text.strip().endswith("</" + tag + ">")
                   for tag in ("environment_context", "turn_aborted", "permissions instructions")):
                return None
            if text.startswith("# AGENTS.md instructions for ") and text.rstrip().endswith("</INSTRUCTIONS>"):
                return None
        # Providers can reuse message ids after a resume. The append-only source
        # offset distinguishes these messages while remaining stable on rereads.
        result = {"id": str(offset), "role": role, "markdown": text,
                  "_start": offset, "_end": offset + len(line)}
        return result
    except (ValueError, TypeError, AttributeError):
        return None


def page(stream, stat, source, kind, sid, raw="", direction="newer"):
    token = decode(raw) if raw else None
    reset = bool(raw and (not token or token.get("source") != source or token["offset"] > stat.st_size
                or stat.st_size < token["size"] or (stat.st_size == token["size"] and stat.st_mtime_ns != token["mtime"])))
    if token and not reset:
        stream.seek(max(0, token["offset"] - 64))
        reset = digest(stream.read(min(token["offset"], 64))) != token.get("anchor")
    if reset:
        token = None
    messages, used, limited, oversized = [], 0, False, False
    deadline = time.monotonic() + 0.25
    backwards = token is None or direction == "older"
    if backwards:
        end = token["offset"] if token else stat.st_size
        start = max(0, end - BUDGET)
        stream.seek(max(0, start - 1))
        at_boundary = start == 0 or stream.read(1) == b"\n"
        stream.seek(start)
        data = stream.read(end - start)
        lines = data.splitlines(keepends=True)
        offsets, pos = [], start
        for line in lines:
            offsets.append(pos)
            pos += len(line)
        last_complete = data.rfind(b"\n") + 1
        after = start + last_complete if last_complete else (0 if start == 0 else end)
        skip = not last_complete and start > 0
        before = after
        first = 0 if at_boundary else 1
        oversized = any(len(line) > ROW_LIMIT for line in lines)
        for i in range(len(lines) - 1, first - 1, -1):
            if not lines[i].endswith(b"\n"):
                continue
            item = message(lines[i], offsets[i], kind, sid)
            if item and messages and used + len(item["markdown"].encode()) > TEXT_LIMIT:
                limited = True
                break
            before = offsets[i]
            if item:
                used += len(item["markdown"].encode())
                messages.append(item)
            if len(messages) >= PAGE or time.monotonic() > deadline:
                break
        else:
            before = offsets[first] if first < len(offsets) else start
        messages.reverse()
        limited = limited or (before > 0 and len(messages) < PAGE)
    else:
        after = token["offset"]
        before = after
        skip = token.get("skip") is True
        stream.seek(after)
        buffer, row_start, read_bytes, position = b"", after, 0, after
        while read_bytes < BUDGET and len(messages) < PAGE and time.monotonic() <= deadline:
            block = stream.read(min(256 * 1024, BUDGET - read_bytes))
            if not block:
                break
            read_bytes += len(block)
            for part in block.splitlines(keepends=True):
                position += len(part)
                if not skip:
                    buffer += part
                    if len(buffer) > ROW_LIMIT:
                        buffer, skip, oversized = b"", True, True
                if part.endswith(b"\n"):
                    item = None if skip else message(buffer, row_start, kind, sid)
                    next_offset = position
                    if item and messages and used + len(item["markdown"].encode()) > TEXT_LIMIT:
                        limited = True
                        break
                    after = next_offset
                    row_start, buffer, skip = after, b"", False
                    if item:
                        used += len(item["markdown"].encode())
                        messages.append(item)
                    if len(messages) >= PAGE:
                        break
                elif skip:
                    after = position
                    row_start = after
            if len(messages) >= PAGE or limited:
                break
        limited = limited or stream.tell() < stat.st_size or (len(messages) >= PAGE and after < stat.st_size)
        if limited and after < stat.st_size:
            # A viewer returning after a long absence must see the newest
            # answers, not spend minutes chasing old incremental pages. The
            # displaced history remains reachable through the older cursor.
            latest = page(stream, stat, source, kind, sid)
            latest["reset"] = True
            latest["jumpedToLatest"] = True
            latest["oversized"] = oversized or latest["oversized"]
            return latest
    for item in messages:
        begin, end = item.pop("_start"), item.pop("_end")
        item["before"] = cursor(stream, source, begin, stat) if begin > 0 else None
        item["after"] = cursor(stream, source, end, stat)
    return {"availability": "ready", "source": source, "messages": messages, "reset": reset,
            "before": cursor(stream, source, before, stat) if before > 0 else None,
            "after": cursor(stream, source, after, stat, skip), "limited": limited, "oversized": oversized}


def latest_owner(socket, pane):
    from native import STORE, alive, observation_paths
    candidates = []
    for path in observation_paths(STORE, [(socket, pane)]):
        try:
            record = json.loads(path.read_text())
            bound = record.get("binding") or {}
            if (record.get("kind") not in ("codex", "claude") or bound.get("pane") != pane
                    or bound.get("socket") != socket or not alive(bound)):
                continue
            if record["kind"] == "codex" and bound.get("proof") not in ("foreground-codex-v1", "foreground-direct-v1"):
                continue
            candidates.append(record)
        except (OSError, ValueError, TypeError, AttributeError):
            continue
    return max(candidates, key=lambda r: r["since"]) if candidates else {}


def read(session, raw="", direction="newer", expected=None, pane_id=None):
    from native import alive, command
    import codex_shared
    empty = {"availability": "unavailable", "source": None, "messages": []}
    if (session != session.strip() or not re.fullmatch(r"[\w ()+-]{1,128}", session)
            or direction not in ("newer", "older")):
        return empty
    try:
        pane, socket, owner = (codex_shared.active_pane(session, pane_id) if expected
                               else codex_shared.active_pane(session))
        if owner:
            import codex_messages
            return codex_messages.read(session, pane, socket, owner, raw, direction, expected)
        record = latest_owner(socket, pane)
        if not record:
            return empty
        if expected and record["key"] != expected:
            return empty
        if record.get("state", {}).get("event") == "SessionEnd":
            return empty
        reading = record.get("reading", {})
        path = Path(reading.get("transcript") or record.get("foreground", {}).get("transcript") or "")
        if not path.is_absolute():
            return empty
        with path.open("rb") as stream:
            import os
            stat = os.fstat(stream.fileno())
            header = stream.readline(64 * 1024)
            kind, sid = record["kind"], record["id"]
            if kind == "codex":
                meta = codex_metadata(header, sid)
                if meta is None:
                    return {**empty, "availability": "unsupported"}
            else:
                # Forks can have megabytes of parent entries before the first
                # child row. Verify complete JSON records at the newest edge.
                valid = False
                end = stat.st_size
                remaining = BUDGET
                suffix = b""
                while remaining > 0 and end > 0 and not valid:
                    count = min(256 * 1024, remaining, end)
                    end -= count
                    remaining -= count
                    stream.seek(end)
                    lines = (stream.read(count) + suffix).split(b"\n")
                    suffix = lines.pop(0) if end else b""
                    for line in reversed(lines):
                        try:
                            row = json.loads(line)
                            if (isinstance(row, dict) and row.get("sessionId") == sid
                                    and row.get("type") in ("user", "assistant") and not row.get("isSidechain")
                                    and isinstance(row.get("message"), dict)):
                                valid = True
                                break
                        except (ValueError, TypeError):
                            continue
                if not valid and end > 0:
                    stream.seek(0)
                    valid = any(message(line, 0, kind, sid) for line in stream.read(64 * 1024).splitlines())
                if not valid:
                    return {**empty, "availability": "unsupported"}
            source = digest(json.dumps([record["key"], record["binding"], str(path), stat.st_dev, stat.st_ino,
                                        digest(header)] , sort_keys=True).encode())
            result = page(stream, stat, source, kind, sid, raw, direction)
            final = os.fstat(stream.fileno())
            current_file = path.stat()
            if (final.st_size < stat.st_size or (final.st_size == stat.st_size and final.st_mtime_ns != stat.st_mtime_ns)
                    or (current_file.st_dev, current_file.st_ino) != (stat.st_dev, stat.st_ino)):
                return empty
            if not alive(record["binding"]):
                return empty
            if expected:
                if codex_shared.active_pane(session, pane_id) != (pane, socket, None):
                    return empty
            elif command(["tmux", "display-message", "-p", "-t", "=" + session + ":", "#{pane_id}"]) != pane:
                return empty
            # /new or /resume can replace the record without changing the TUI
            # process or pane. Recheck the current owner before releasing text.
            owner = latest_owner(socket, pane)
            if (owner.get("binding") != record["binding"] or owner.get("key") != record["key"]
                    or owner.get("since") != record["since"]
                    or owner.get("reading", {}) != record.get("reading", {})
                    or owner.get("state", {}).get("event") == "SessionEnd"):
                return empty
            result["cwd"] = reading.get("cwd") or (meta.get("cwd", "") if kind == "codex" else "")
            return result
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        return empty


def brief(session, pane, key, cursor):
    """Private collector command. Never send paths or tool output to the host."""
    empty = {"availability": "unavailable"}
    if not re.fullmatch(r"[0-9a-f]{64}", key) or not re.fullmatch(r"%[0-9]+", pane):
        return empty
    result = read(session, cursor, "newer", key, pane)
    if result.get("availability") != "ready":
        return empty
    remaining, messages = 6000, []
    for row in reversed(result["messages"][-12:]):
        text = row["markdown"]
        if len(text) > remaining:
            left = (remaining - 3) // 2
            text = text[:left] + "\n…\n" + text[-(remaining - 3 - left):]
        messages.append({"role": row["role"], "markdown": text})
        remaining -= len(text)
        if remaining < 80:
            break
    last = result["messages"][-1] if messages else None
    stamp = digest(json.dumps([last["id"], last["markdown"]]).encode()) if last else None
    return {"key": key, "messages": messages[::-1], "after": result.get("after"), "stamp": stamp,
            "reset": bool(result.get("reset")), "availability": "ready"}
