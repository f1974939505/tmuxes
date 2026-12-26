"""Exercise the read-only briefing collector with a fully synthetic target."""
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src" / "agentRuntime"))
import codex_shared as shared
import native
import reading


SESSION = "测试 (1)"
SOCKET = "/fixture/socket"
THREAD = "01a00000-1234-7123-8012-123456789abc"
UNAVAILABLE = {"availability": "unavailable"}


def claude(text, role="assistant", **attrs):
    return {"type": role, "sessionId": "child", "message": {"role": role, "content": text}, **attrs}


class BriefingTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.store = self.root / "store"
        self.store.mkdir()
        self.locations = {"%1": f"%1|{SOCKET}|{SESSION}", "%3": f"%3|{SOCKET}|{SESSION}"}
        self.keys = {}
        for pane in self.locations:
            key = self.keys[pane] = native.key_for("claude", "child", pane)
            self.write(pane, [claude("answer from " + pane)])
            self.save_record(pane, key)
        self.mock(native, "STORE", new=self.store)
        self.mock(native, "alive", return_value=True)
        self.mock(native, "command", side_effect=self.tmux)
        self.mock(shared, "foreground", return_value=None)
        self.mock(shared, "connect", side_effect=AssertionError("No real Codex socket"))

    def mock(self, module, name, **kwargs):
        p = patch.object(module, name, **kwargs)
        self.addCleanup(p.stop)
        return p.start()

    def write(self, pane, rows, mode="w"):
        with (self.root / (pane + ".jsonl")).open(mode, encoding="utf-8") as stream:
            for row in rows:
                stream.write(json.dumps(row, ensure_ascii=False) + "\n")

    def save_record(self, pane, key, since=1, pid=100):
        record = {"kind": "claude", "key": key, "id": "child", "since": since,
                  "binding": {"socket": SOCKET, "pane": pane, "pid": pid},
                  "reading": {"cwd": "/fixture/private", "transcript": str(self.root / (pane + ".jsonl"))}}
        (self.store / (key + ".json")).write_text(json.dumps(record), encoding="utf-8")

    def tmux(self, args):
        # No selection, keys or terminal capture. The only allowed command
        # identifies the exact pane the observer already found.
        self.assertEqual(args, ["tmux", "display-message", "-p", "-t", args[4], shared.PANE_FIELDS])
        self.assertIn(args[4], self.locations)
        return self.locations[args[4]]

    def brief(self, pane="%3", key=None, cursor=""):
        return reading.brief(SESSION, pane, self.keys[pane] if key is None else key, cursor)

    def test_command_reads_active_and_inactive_panes_without_selecting_them(self):
        with patch.object(native, "command", return_value="\n".join([
                f"%1|{SOCKET}|0|1|1|{SESSION}", f"%3|{SOCKET}|1|0|0|{SESSION}"])):
            inventory = shared.panes()
        before = {path: path.read_bytes() for path in self.root.rglob("*") if path.is_file()}
        for (sock, pane), row in inventory.items():
            self.assertEqual(sock, SOCKET)
            self.assertEqual(row["active"], pane == "%1")
            out = io.StringIO()
            with patch.object(sys, "argv", ["native.py", "brief", row["name"], pane, self.keys[pane], ""]), \
                    redirect_stdout(out):
                native.main()
            data = json.loads(out.getvalue())
            self.assertEqual(data["key"], self.keys[pane])
            self.assertEqual(data["messages"], [{"role": "assistant", "markdown": "answer from " + pane}])
        self.assertEqual(set(inventory), {(SOCKET, "%1"), (SOCKET, "%3")})
        self.assertEqual(before, {path: path.read_bytes() for path in self.root.rglob("*") if path.is_file()})

    def test_rejects_invalid_arguments_stale_key_and_cross_pane_reuse(self):
        self.assertEqual(self.brief("%3; other", self.keys["%3"]), UNAVAILABLE)
        self.assertEqual(self.brief(key="not-an-observer"), UNAVAILABLE)
        native.command.assert_not_called()
        self.assertEqual(self.brief(key=self.keys["%1"]), UNAVAILABLE)
        self.assertEqual(self.brief(key="a" * 64), UNAVAILABLE)
        self.locations["%3"] = f"%3|{SOCKET}|another-session"
        self.assertEqual(self.brief(), UNAVAILABLE)

    def test_identity_changes_during_read_discard_all_text(self):
        original = self.locations["%3"]
        for changed in [f"%1|{SOCKET}|{SESSION}", f"%3|/other-socket|{SESSION}", f"%3|{SOCKET}|other"]:
            with self.subTest(changed=changed), patch.object(native, "command", side_effect=[original, changed]):
                self.assertEqual(self.brief(), UNAVAILABLE)
        with patch.object(native, "alive", side_effect=[True, False]):
            self.assertEqual(self.brief(), UNAVAILABLE)

    def check_superseded(self, pid):
        page = reading.page

        def resume(*args):
            result = page(*args)
            self.save_record("%3", "a" * 64, since=2, pid=pid)
            return result

        with patch.object(reading, "page", side_effect=resume):
            self.assertEqual(self.brief(), UNAVAILABLE)
        self.assertEqual(self.brief(), UNAVAILABLE)

    def test_newer_record_for_same_process_supersedes_an_inflight_read(self):
        self.check_superseded(100)

    def test_second_process_takes_pane_while_original_stays_alive(self):
        self.check_superseded(200)

    def test_claude_fork_filters_parent_tools_and_metadata_and_reads_deltas(self):
        self.write("%3", [claude("hidden parent", sessionId="parent"), claude("question", "user"),
                          claude("hidden child", isSidechain=True), claude("hidden summary", isCompactSummary=True),
                          claude([{"type": "tool_result", "content": "hidden tool"}], "user"),
                          claude([{"type": "thinking", "thinking": "hidden thought"},
                                  {"type": "text", "text": "visible"}])])
        data = self.brief()
        self.assertEqual(set(data), {"key", "messages", "after", "stamp", "reset", "availability"})
        self.assertRegex(data["stamp"], "^[0-9a-f]{64}$")
        self.assertEqual(data["messages"], [{"role": "user", "markdown": "question"},
                                           {"role": "assistant", "markdown": "visible"}])
        for value in (json.dumps(data), json.dumps(reading.decode(data["after"]))):
            self.assertNotIn("hidden", value)
            self.assertNotIn("fixture", value)
            self.assertNotIn("jsonl", value)
        self.assertEqual(self.brief(cursor=data["after"])["messages"], [])
        self.write("%3", [claude("new")], "a")
        self.assertEqual(self.brief(cursor=data["after"])["messages"], [{"role": "assistant", "markdown": "new"}])

    def test_tail_stays_within_twelve_messages_and_six_thousand_characters(self):
        self.write("%3", [claude(str(i)) for i in range(75)])
        self.assertEqual([m["markdown"] for m in self.brief()["messages"]], [str(n) for n in range(63, 75)])
        self.write("%3", [claude("older"), claude("首" + "内" * 8000 + "尾"), claude("fresh")])
        messages = self.brief()["messages"]
        self.assertEqual(len(messages), 2)
        self.assertEqual(messages[1]["markdown"], "fresh")
        self.assertTrue(messages[0]["markdown"].startswith("首"))
        self.assertTrue(messages[0]["markdown"].endswith("尾"))
        self.assertLessEqual(sum(len(m["markdown"]) for m in messages), 6000)

    def test_foreground_codex_requires_proof_and_matching_rollout(self):
        path = self.store / (self.keys["%3"] + ".json")
        record = json.loads(path.read_text(encoding="utf-8"))
        record.update(kind="codex", id=THREAD)
        path.write_text(json.dumps(record), encoding="utf-8")
        meta = {"type": "session_meta", "payload": {"id": THREAD, "cwd": "hidden cwd"}}
        message = {"type": "response_item", "payload": {"type": "message", "role": "assistant", "content": "result"}}
        self.write("%3", [meta, message])
        self.assertEqual(self.brief(), UNAVAILABLE)
        record["binding"]["proof"] = "foreground-direct-v1"
        path.write_text(json.dumps(record), encoding="utf-8")
        data = self.brief()
        self.assertEqual(data["messages"], [{"role": "assistant", "markdown": "result"}])
        self.assertNotIn("hidden", json.dumps(data))
        meta["payload"]["id"] = "foreign"
        self.write("%3", [meta, message])
        self.assertEqual(self.brief(), UNAVAILABLE)

    def test_shared_codex_checks_exact_snapshot_marker_before_reading_any_items(self):
        identity = {"pid": 123, "stamp": "proc:boot:987", "scope": str(self.root)}
        self.locations["%3"] += "|42|codex | " + THREAD
        shared.foreground.return_value = identity
        shared.connect.side_effect = None
        client = shared.connect.return_value

        def request(method, params):
            if method == "thread/loaded/list":
                return {"data": [THREAD]}
            self.assertEqual(params["threadId"], THREAD)
            if method == "thread/read":
                return {"thread": {"id": THREAD, "status": {"type": "active"}, "cwd": "hidden cwd"}}
            self.assertEqual(method, "thread/items/list")
            if params["cursor"]:
                return {"data": [{"turnId": "t", "item": {"type": "commandExecution", "id": "a",
                                                          "output": "hidden log"}}]}
            return {"data": [{"turnId": "t", "item": {"type": "agentMessage", "id": "b", "text": "answer"}}],
                    "nextCursor": "older"}

        client.request.side_effect = request
        location = {"owner": shared.active_pane(SESSION, "%3")[2], "name": SESSION,
                    "pane": "%3", "window": "1", "active": False}
        with patch.object(shared, "inspect", return_value=native.State()):
            _, row = shared.observe(client, [THREAD], (SOCKET, "%3"), location, {}, {}, 0)
        client.request.reset_mock()
        self.assertEqual(self.brief(key="a" * 64), UNAVAILABLE)
        self.assertEqual([c.args[0] for c in client.request.call_args_list], ["thread/loaded/list"])
        data = self.brief(key=row["key"])
        self.assertEqual(data["messages"], [{"role": "assistant", "markdown": "answer"}])
        self.assertNotIn("hidden", json.dumps(data))
        shared.foreground.side_effect = [identity, {**identity, "pid": 999}]
        self.assertEqual(self.brief(key=row["key"]), UNAVAILABLE)
