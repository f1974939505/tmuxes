"""Read only the conversation currently displayed by a verified local Codex TUI."""
import base64
import contextlib
import json
import os
import time

import codex_shared as shared
import reading


def token(source, **fields):
    raw = json.dumps({"source": source, **fields}, separators=(",", ":")).encode()
    result = base64.urlsafe_b64encode(raw).decode().rstrip("=")
    if len(result) > 2048:
        raise ValueError("Oversized history cursor")
    return result


def decode(raw, source):
    try:
        data = json.loads(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)))
        if isinstance(data, dict) and data.get("source") == source:
            return data
    except (ValueError, TypeError):
        pass
    return {}


def item_id(row):
    return reading.digest(json.dumps([row["turnId"], row["item"]["id"]]).encode())


def text_item(row):
    item = row["item"]
    if item["type"] == "userMessage":
        text = "\n\n".join(part["text"] for part in item["content"] if part.get("type") == "text")
        role = "user"
    elif item["type"] == "agentMessage":
        text, role = item["text"], "assistant"
    else:
        return None
    if not isinstance(text, str) or not text.strip():
        return None
    return {"id": item_id(row), "role": role, "markdown": text}


def marker(row):
    # A live item may be updated in place while retaining the same id.
    item = text_item(row)
    text = item["markdown"] if item else ""
    return reading.digest((item_id(row) + text).encode())


def items(client, tid, cursor, limit):
    if cursor is not None and not isinstance(cursor, str):
        raise ValueError("Invalid history cursor")
    result = client.request("thread/items/list", {"threadId": tid, "sortDirection": "desc",
                            "cursor": cursor, "limit": limit})
    if not isinstance(result["data"], list) or len(result["data"]) > limit:
        raise ValueError("Malformed history page")
    return result


def page(client, thread, source, raw, direction):
    """Use a stable, server-issued page boundary for older history.

    A single newest-item check avoids downloading an unchanged page on each
    refresh. If the reader fell behind, jump to the tail and keep paging back.
    """
    tid = thread["id"]
    decoded = decode(raw, source)
    older = direction == "older" and bool(decoded.get("cursor"))
    anchor = decoded.get("after") if direction == "newer" else None
    result = {"source": source, "availability": "ready", "messages": [], "before": None,
              "after": None, "reset": bool(raw and not decoded), "limited": False, "oversized": False}
    if shared.unsaved(thread):
        result["reset"] = bool(raw)
        return result
    rows = []
    if older:
        boundary = decoded["cursor"]
    else:
        head = items(client, tid, None, 1)
        if not head["data"]:
            result["reset"] = bool(raw)
            return result
        newest = head["data"][0]
        stamp = marker(newest)
        result["after"] = token(source, after=stamp)
        if stamp == anchor:
            return result
        rows.append(newest)
        boundary = head.get("nextCursor")
    next_cursor = None
    if boundary:
        chunk = items(client, tid, boundary, reading.PAGE)
        more = chunk["data"]
        skip = decoded.get("skip") if older else None
        if skip:
            pos = next((i for i, row in enumerate(more) if item_id(row) == skip), None)
            if pos is None:
                raise ValueError("History anchor changed")
            more = more[pos + 1:]
        rows.extend(more)
        next_cursor = chunk.get("nextCursor")
    before = token(source, cursor=next_cursor) if next_cursor else None
    used = 0
    for index, row in enumerate(rows):
        if anchor and marker(row) == anchor:
            anchor = None
            break
        item = text_item(row)
        if item is None:
            continue
        size = len(item["markdown"].encode())
        if size > reading.ROW_LIMIT:
            result["oversized"] = True
            continue
        if result["messages"] and (used + size > reading.TEXT_LIMIT or len(result["messages"]) == reading.PAGE):
            before = result["messages"][-1]["before"]
            break
        used += size
        if not older and index == 0:
            item["before"] = token(source, cursor=boundary) if boundary else None
        elif index + 1 < len(rows):
            item["before"] = token(source, cursor=boundary, skip=item["id"])
        else:
            item["before"] = before
        item["after"] = token(source, after=marker(row))
        result["messages"].append(item)
    if anchor:
        result.update(reset=True, jumpedToLatest=True)
    result["messages"].reverse()
    result["before"] = before
    result["limited"] = bool(before and len(result["messages"]) < reading.PAGE)
    return result


def read(session, pane, socket, identity, raw, direction, expected=None):
    empty = {"availability": "unavailable", "source": None, "messages": []}
    try:
        with contextlib.closing(shared.connect(identity["scope"], time.monotonic() + 2)) as client:
            tid = shared.resolve(identity, shared.loaded(client))
            if expected and shared.native.key_for("codex", tid, [(socket, pane), identity]) != expected:
                return empty
            thread = shared.thread_info(client, tid)
            source = reading.digest(json.dumps([socket, pane, identity, tid], sort_keys=True).encode())
            try:
                result = page(client, thread, source, raw, direction)
            except (ValueError, KeyError, TypeError):
                # Older servers may lack item pagination. Accept only their
                # verified rollout, with a distinct source and cursor format.
                path = shared.verified_path(identity["scope"], thread)
                if not path:
                    return {**empty, "availability": "unsupported"}
                with open(path, "rb") as stream:
                    stat = os.fstat(stream.fileno())
                    file_source = reading.digest(f"{source}:{stat.st_dev}:{stat.st_ino}".encode())
                    if not reading.codex_metadata(stream.readline(256 * 1024), tid):
                        return empty
                    result = reading.page(stream, stat, file_source, "codex", tid, raw, direction)
                    final = os.stat(path)
                    if (stat.st_dev, stat.st_ino) != (final.st_dev, final.st_ino) or final.st_size < stat.st_size:
                        return empty
            if (shared.resolve(identity, shared.loaded(client)) != tid
                    or (shared.active_pane(session, pane) if expected else shared.active_pane(session)) != (pane, socket, identity)):
                return empty
            result["cwd"] = thread.get("cwd", "")
            return result
    except shared.ERRORS:
        return empty
