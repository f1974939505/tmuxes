import contextlib
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src/agentRuntime"))
import codex_messages
import codex_shared as shared
import install_native
import native
import reading


A = "01a00000-1234-7123-8012-123456789abc"
B = "01a00000-2222-7123-8012-123456789abc"


def pane(tid, name="first"):
    return {"name": name, "pane": "%1", "window": "0", "active": True,
            "owner": {"scope": "/fixture", "prefix": tid[:29], "pid": 100, "stamp": "proc:boot:42"}}


class Server:
    def __init__(self):
        self.ids = [A, B]
        self.requests = []
        self.status = {"type": "idle"}
        self.turn = {"id": "turn", "status": "completed"}
        self.children = []
        self.terminals = []
        self.history = []

    def request(self, method, params):
        assert method in native.ReadOnlyCodex.METHODS
        self.requests.append((method, params))
        if method == "thread/loaded/list":
            return {"data": self.ids}
        if method == "thread/read":
            return {"thread": {"id": params["threadId"], "status": self.status, "preview": "private"}}
        if method == "thread/turns/list":
            return {"data": [self.turn] if self.turn else []}
        if method == "thread/goal/get":
            return {"goal": None}
        if method == "thread/list":
            return {"data": self.children}
        if method == "thread/backgroundTerminals/list":
            return {"data": self.terminals}
        if method == "thread/items/list":
            assert params["sortDirection"] == "desc"
            end = int(params["cursor"]) if params.get("cursor") else len(self.history)
            start = max(0, end - params["limit"])
            return {"data": list(reversed(self.history[start:end])), "nextCursor": str(start) if start else None}
        raise AssertionError(method)

    def close(self):
        pass


class SharedTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.client = Server()
        self.locations = {("sock", "%1"): pane(A)}
        for mock in (patch.object(native, "locked", contextlib.nullcontext),
                     patch.object(native, "STORE", self.root),
                     patch.object(shared, "panes", return_value=self.locations),
                     patch.object(shared, "connect", return_value=self.client)):
            mock.start()
            self.addCleanup(mock.stop)

    def snapshot(self):
        return shared.observations(self.locations, {}, time.monotonic() + 2)

    def test_bind_only_unique_verified_title_and_real_process(self):
        identity = pane(A)["owner"]
        with patch.object(shared, "foreground", return_value=identity):
            for title in ["codex | " + A[:29] + "... | work", "codex | " + A, "codex | " + A[:29] + "... * work",
                          "[ ! ] Action Required | codex | " + A, "[ . ] Action Required | codex | " + A]:
                owner = shared.owner("1", title)
                self.assertEqual(shared.resolve(owner, [A, B]), A)
            self.assertIsNone(shared.owner("1", "other | " + A))
            self.assertIsNone(shared.owner("1", "codex | " + A[:8] + "..."))
            self.assertIsNone(shared.owner("1", "codex | " + A[:29]))
        with patch.object(shared, "foreground", return_value=None):
            self.assertIsNone(shared.owner("1", "codex | " + A))
        with self.assertRaises(ValueError):
            shared.resolve(identity, [A, A[:-1] + "d"])

    def test_foreground_rejects_daemon_and_explicit_alternatives(self):
        fields = ["S", "10", "20", "10", "300", "20"]
        with patch.object(shared, "proc_fields", return_value=fields):
            for args in (["app-server", "--managed-daemon"], ["--no-daemon"], ["--remote", "unix://"]):
                with patch.object(native, "process_arguments", return_value=["/bin/codex", *args]):
                    self.assertIsNone(shared.foreground(10))

    def test_active_and_interrupted_turns_do_not_inherit_green(self):
        self.client.status = {"type": "active", "activeFlags": ["waitingOnUserInput"]}
        self.assertEqual(self.snapshot()[0]["reason"], "decision")
        self.client.status = {"type": "idle"}
        self.assertEqual(self.snapshot()[0]["state"], "settling")
        self.client.turn["status"] = "interrupted"
        self.assertEqual(self.snapshot()[0]["reason"], "")
        self.client.status = {"type": "systemError"}
        self.assertEqual(self.snapshot()[0]["reason"], "error")

    def test_shared_socket_and_no_cross_pane_or_historical_green(self):
        self.locations["sock", "%2"] = dict(pane(B, "second"), pane="%2")
        first = self.snapshot()
        self.assertEqual([(v["session"], v["id"], v["reason"]) for v in first],
                         [("first", A, ""), ("second", B, "")])
        shared.connect.assert_called_once()
        self.assertEqual(sum(k == "thread/loaded/list" for k, _ in self.client.requests), 1)
        self.client.status = {"type": "active"}
        self.assertEqual(self.snapshot()[0]["state"], "running")
        self.client.status = {"type": "idle"}
        self.client.turn["id"] = "next"
        self.assertEqual(self.snapshot()[0]["state"], "settling")
        with patch.object(time, "time", return_value=time.time() + 2):
            self.assertEqual(self.snapshot()[0]["reason"], "done")
            self.locations["sock", "%1"] = pane(B)
            self.assertEqual(self.snapshot()[0]["reason"], "")
        cache = next(self.root.glob("*.state"))
        self.assertNotIn("private", cache.read_text())
        self.locations["sock", "%1"]["owner"] = None
        self.locations["sock", "%2"]["owner"] = None
        self.assertEqual(self.snapshot(), [])
        self.assertFalse(cache.exists())

    def test_transient_lookup_loss_keeps_progress_but_invalidates_green(self):
        self.client.status = {"type": "active"}
        self.snapshot()
        self.client.status = {"type": "idle"}
        self.assertEqual(self.snapshot()[0]["state"], "settling")
        shared.connect.side_effect = OSError("temporarily unavailable")
        self.assertEqual(self.snapshot(), [])
        shared.connect.side_effect = None
        with patch.object(time, "time", return_value=time.time() + 4):
            self.assertEqual(self.snapshot()[0]["state"], "settling")
        with patch.object(time, "time", return_value=time.time() + 7):
            self.assertEqual(self.snapshot()[0]["reason"], "done")

    def test_child_and_monitor_must_settle_before_green(self):
        self.client.turn = None
        self.snapshot()
        self.client.turn = {"id": "fast", "status": "completed"}
        self.client.children = [{"id": B, "status": {"type": "active"}}]
        self.assertEqual(self.snapshot()[0]["state"], "background")
        self.client.children[0]["status"]["type"] = "notLoaded"
        self.client.terminals = [{"processId": "12"}]
        self.assertEqual(self.snapshot()[0]["state"], "background")
        self.client.terminals = []
        self.assertEqual(self.snapshot()[0]["state"], "settling")
        self.client.turn["id"] = "followup"
        with patch.object(time, "time", return_value=time.time() + 2):
            self.assertEqual(self.snapshot()[0]["state"], "settling")
        self.client.turn["status"] = "interrupted"
        self.assertEqual(self.snapshot()[0]["reason"], "")

    def test_failed_or_ambiguous_server_has_no_binding(self):
        self.client.ids = [A, A[:-1] + "f"]
        self.assertEqual(self.snapshot(), [])
        shared.connect.side_effect = OSError("gone")
        self.assertEqual(self.snapshot(), [])
        self.assertEqual(len(self.client.requests), 1)

    def test_read_rechecks_title_after_fetch(self):
        self.client.history = [answer(1)]
        owner = pane(A)["owner"]
        with patch.object(shared, "active_pane", return_value=("%1", "sock", pane(B)["owner"])):
            response = codex_messages.read("first", "%1", "sock", owner, "", "newer")
        self.assertEqual(response["availability"], "unavailable")
        self.assertFalse(response["messages"])

    def test_history_pages_incremental_updates_and_reset(self):
        self.client.history = [answer(i) for i in range(123)]
        thread = {"id": A, "status": self.client.status, "preview": "test"}

        def read(cursor="", direction="newer"):
            return codex_messages.page(self.client, thread, "source", cursor, direction)

        latest = read()
        messages = latest["messages"]
        page = latest
        while page["before"]:
            page = read(page["before"], "older")
            messages = page["messages"] + messages
        self.assertEqual([m["markdown"] for m in messages], list(map(str, range(123))))
        self.assertEqual(read(latest["after"])["messages"], [])
        self.client.history.extend([answer(123), {"turnId": "tx", "item": {"type": "reasoning", "id": "hide"}}])
        delta = read(latest["after"])
        self.assertEqual([m["markdown"] for m in delta["messages"]], ["123"])
        self.assertFalse(delta["reset"])
        self.assertEqual(read(delta["after"])["messages"], [])
        self.assertTrue(read(codex_messages.token("other", after="foreign"))["reset"])
        self.assertEqual(read(messages[-5]["before"], "older")["messages"][-1]["markdown"], "117")
        with patch.object(reading, "TEXT_LIMIT", 4):
            small = read()
            self.assertEqual(len(small["messages"]), 1)
            self.assertEqual(read(small["before"], "older")["messages"][0]["markdown"], "122")

    def test_title_merge_is_repeatable_with_backup(self):
        path = self.root / "config.toml"
        initial = b'# prefs\n[tui]\nterminal_title = [\n "model", "thread-id",\n] # mine\n[other]\nvalue = 2\n'
        path.write_bytes(initial)
        install_native.merge_codex_title(path)
        result = path.read_text()
        self.assertIn('["app-name", "session-id", "model"] # mine', result)
        self.assertIn("[other]\nvalue = 2", result)
        install_native.merge_codex_title(path)
        self.assertEqual(result, path.read_text())
        self.assertEqual([p.read_bytes() for p in self.root.glob("*.bak")], [initial])
        self.assertIn("[tui]\nterminal_title", install_native.codex_title("model='custom'"))
        commented = '[tui]\nterminal_title = [\n "model", # keep this\n]\n'
        self.assertIn('"model", # keep this', install_native.codex_title(commented))
        with self.assertRaises(ValueError):
            install_native.codex_title("[tui]\nterminal_title = invalid")


def answer(i):
    return {"turnId": str(i), "item": {"id": "same", "type": "agentMessage", "text": str(i)}}
