import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src" / "agentRuntime"))
import reading
import native


def codex(text, role="assistant", ident=None):
    return {"type": "response_item", "payload": {"type": "message", "role": role,
        "id": ident, "content": [{"type": "output_text" if role == "assistant" else "input_text", "text": text}]}}


class ReadingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = Path(self.tmp.name) / "transcript.jsonl"

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, rows):
        self.path.write_bytes(b"".join(json.dumps(r).encode() + b"\n" for r in rows))

    def page(self, cursor="", direction="newer", kind="codex"):
        with self.path.open("rb") as stream:
            return reading.page(stream, os.fstat(stream.fileno()), "source", kind, "sid", cursor, direction)

    def test_recent_older_then_incremental_are_disjoint(self):
        self.write([codex(str(i)) for i in range(100)])
        latest = self.page()
        self.assertEqual([m["markdown"] for m in latest["messages"]], [str(i) for i in range(50, 100)])
        older = self.page(latest["before"], "older")
        self.assertEqual([m["markdown"] for m in older["messages"]], [str(i) for i in range(50)])
        self.assertIsNone(older["before"])
        self.assertEqual(self.page(latest["after"])["messages"], [])
        with self.path.open("ab") as f:
            f.write(json.dumps(codex("new")).encode() + b"\n")
        self.assertEqual(self.page(latest["after"])["messages"][0]["markdown"], "new")

    def test_partial_rows_wait_for_newline_without_replaying_history(self):
        self.write([codex("first")])
        token = self.page()["after"]
        body = json.dumps(codex("second")).encode()
        with self.path.open("ab") as f:
            f.write(body[:50])
        pending = self.page(token)
        self.assertEqual(pending["messages"], [])
        with self.path.open("ab") as f:
            f.write(body[50:] + b"\n")
        final = self.page(pending["after"])
        self.assertEqual([m["markdown"] for m in final["messages"]], ["second"])

    def test_huge_tool_row_is_skipped_across_multiple_requests(self):
        self.write([codex("first")])
        token = self.page()["after"]
        with self.path.open("ab") as f:
            f.write(b'{"type":"tool","content":"' + b"x" * (10 * 1024 * 1024))
        pending = self.page(token)
        self.assertTrue(reading.decode(pending["after"])["skip"])
        next_page = self.page(pending["after"])
        self.assertEqual(reading.decode(next_page["after"])["offset"], self.path.stat().st_size)
        with self.path.open("ab") as f:
            f.write(b'"}\n' + json.dumps(codex("after huge tool")).encode() + b"\n")
        final = self.page(next_page["after"])
        self.assertEqual([m["markdown"] for m in final["messages"]], ["after huge tool"])

    def test_same_size_rewrite_and_foreign_cursors_reset(self):
        self.write([codex("old")])
        token = self.page()["after"]
        self.write([codex("new")])
        result = self.page(token)
        self.assertTrue(result["reset"])
        self.assertEqual(result["messages"][0]["markdown"], "new")
        self.assertTrue(self.page("not-a-cursor")["reset"])

    def test_only_conversation_text_survives(self):
        self.write([codex("developer secret", "developer"),
                    codex("<environment_context>fixture</environment_context>", "user"),
                    codex("# AGENTS.md instructions for test\n<INSTRUCTIONS>fixture</INSTRUCTIONS>", "user"),
                    {"type": "event_msg", "payload": {"type": "agent_message", "message": "duplicate"}},
                    {"type": "response_item", "payload": {"type": "reasoning", "text": "thought"}},
                    codex("$x^2$", ident="m1")])
        result = self.page()
        self.assertEqual([{k: m[k] for k in ("role", "markdown")} for m in result["messages"]],
                         [{"role": "assistant", "markdown": "$x^2$"}])
        self.assertEqual(reading.decode(result["messages"][0]["after"])["offset"], self.path.stat().st_size)

    def test_latest_is_prioritized_after_a_large_incremental_backlog(self):
        self.write([codex("first")])
        token = self.page()["after"]
        with self.path.open("ab") as stream:
            stream.write(b"".join(json.dumps(codex(str(i))).encode() + b"\n" for i in range(180)))
        latest = self.page(token)
        self.assertTrue(latest["reset"])
        self.assertEqual([m["markdown"] for m in latest["messages"]], [str(i) for i in range(130, 180)])
        previous = self.page(latest["before"], "older")
        self.assertEqual([m["markdown"] for m in previous["messages"]], [str(i) for i in range(80, 130)])

    def test_empty_tool_tail_keeps_an_advancing_older_cursor_to_recent_answer(self):
        self.write([codex("recent answer"), {"type": "tool", "output": "x" * 8192}])
        with patch.object(reading, "BUDGET", 512):
            result = self.page()
            self.assertEqual(result["messages"], [])
            tail = reading.decode(result["after"])["offset"]
            offsets = [reading.decode(result["before"])["offset"]]
            for _ in range(20):
                result = self.page(result["before"], "older")
                if result["messages"]:
                    break
                offsets.append(reading.decode(result["before"])["offset"])
        self.assertTrue(all(a > b for a, b in zip(offsets, offsets[1:])))
        self.assertEqual([m["markdown"] for m in result["messages"]], ["recent answer"])
        self.assertEqual(tail, self.path.stat().st_size)
        self.assertIsNone(result["before"])

    def test_chunk_boundary_does_not_discard_a_complete_latest_row(self):
        self.write([codex("old"), codex("latest")])
        latest_bytes = len(json.dumps(codex("latest")).encode()) + 1
        with patch.object(reading, "BUDGET", latest_bytes):
            result = self.page()
        self.assertEqual([m["markdown"] for m in result["messages"]], ["latest"])
        self.assertEqual([m["markdown"] for m in self.page(result["before"], "older")["messages"]], ["old"])

    def test_reused_provider_ids_do_not_hide_distinct_messages(self):
        self.write([codex("before resume", ident="reused"), codex("after resume", ident="reused")])
        result = self.page()
        self.assertEqual(len({m["id"] for m in result["messages"]}), 2)
        self.assertEqual([m["id"] for m in self.page()["messages"]], [m["id"] for m in result["messages"]])

    def test_long_messages_are_complete_and_do_not_block_older_pagination(self):
        long_text = "完整回答 " * (200 * 1024)
        self.write([codex("older"), codex(long_text)])
        latest = self.page()
        self.assertEqual([m["markdown"] for m in latest["messages"]], [long_text])
        self.assertNotIn("truncated", latest["messages"][0])
        self.assertEqual([m["markdown"] for m in self.page(latest["before"], "older")["messages"]], ["older"])

    def test_oversized_records_are_reported_instead_of_silently_disappearing(self):
        self.write([codex("readable"), codex("x" * (8 * 1024 * 1024))])
        latest = self.page()
        self.assertTrue(latest["oversized"])
        self.assertTrue(latest["before"])
        self.assertEqual([m["markdown"] for m in self.page(latest["before"], "older")["messages"]], ["readable"])

    def test_all_history_remains_reachable_well_past_the_browser_window(self):
        self.write([codex(str(i)) for i in range(1200)])
        result = self.page()
        seen = [m["markdown"] for m in result["messages"]]
        while result["before"]:
            result = self.page(result["before"], "older")
            seen = [m["markdown"] for m in result["messages"]] + seen
        self.assertEqual(seen, [str(i) for i in range(1200)])

    def test_claude_filters_sidechains_tools_thinking_and_compaction(self):
        def row(content, **extra):
            return {"type": "assistant", "sessionId": "sid", "uuid": "m1",
                    "message": {"role": "assistant", "content": content}, **extra}
        self.write([row([{"type": "thinking", "thinking": "secret"}, {"type": "text", "text": "answer"}]),
                    row([{"type": "tool_use", "name": "Bash"}]),
                    row([{"type": "text", "text": "child"}], isSidechain=True),
                    row([{"type": "text", "text": "summary"}], isCompactSummary=True)])
        self.assertEqual([m["markdown"] for m in self.page(kind="claude")["messages"]], ["answer"])

    def test_fork_with_long_foreign_prefix_reads_only_bound_claude(self):
        self.write([{"type": "assistant", "sessionId": "parent",
                     "message": {"role": "assistant", "content": "private" * 55000}},
                    {"type": "assistant", "sessionId": "sid",
                     "message": {"role": "assistant", "content": "child"}}])
        store = Path(self.tmp.name) / "store"
        store.mkdir()
        record = {"key": "key", "kind": "claude", "id": "sid", "since": 1,
                  "binding": {"pane": "%1", "socket": "/socket", "pid": 12},
                  "reading": {"transcript": str(self.path)}, "state": {"event": "Stop"}}
        (store / "record.json").write_text(json.dumps(record))
        with patch.object(native, "STORE", store), patch.object(native, "alive", return_value=True), \
                patch.object(native, "command", side_effect=["%1|/socket|session", "%1"]):
            data = reading.read("session")
            self.assertEqual([m["markdown"] for m in data["messages"]], ["child"])

    def test_bound_active_pane_only_and_no_state_changes(self):
        self.write([{"type": "session_meta", "payload": {"id": "sid", "cli_version": "0.160.0"}}, codex("visible")])
        store = Path(self.tmp.name) / "store"
        store.mkdir()
        record = {"key": "key", "kind": "codex", "id": "sid", "since": 1,
                  "binding": {"pane": "%1", "socket": "/socket", "pid": 12, "proof": "foreground-direct-v1"},
                  "reading": {"transcript": str(self.path)}, "state": {"event": "Stop"}}
        path = store / "record.json"
        path.write_text(json.dumps(record))
        before = path.read_bytes()
        with patch.object(native, "STORE", store), patch.object(native, "alive", return_value=True), patch.object(native, "command", side_effect=["%1|/socket|session", "%1"]):
            self.assertEqual(reading.read("session")["messages"][0]["markdown"], "visible")
        self.assertEqual(path.read_bytes(), before)
        with patch.object(native, "STORE", store), patch.object(native, "alive", return_value=True), patch.object(native, "command", return_value="%2|/socket|session"):
            self.assertEqual(reading.read("session")["availability"], "unavailable")

    def test_resumed_rollouts_are_verified_by_envelope_and_identity_not_cli_version(self):
        store = Path(self.tmp.name) / "store"
        store.mkdir()
        record = {"key": "key", "kind": "codex", "id": "sid", "since": 1,
                  "binding": {"pane": "%1", "socket": "/socket", "pid": 12, "proof": "foreground-direct-v1"},
                  "reading": {"transcript": str(self.path)}}
        (store / "record.json").write_text(json.dumps(record))
        for version in ("0.159.3", "0.160.0", "0.167.2"):
            with self.subTest(version=version):
                self.write([{"type": "session_meta", "payload": {"id": "sid", "cli_version": version}}, codex("answer")])
                with patch.object(native, "STORE", store), patch.object(native, "alive", return_value=True), patch.object(native, "command", side_effect=["%1|/socket|session", "%1"]):
                    result = reading.read("session")
                    self.assertEqual(result["availability"], "ready")
                    self.assertEqual(result["messages"][0]["markdown"], "answer")

    def test_codex_metadata_rejects_other_sessions_and_unknown_headers(self):
        for header in ({"type": "session_meta", "payload": {"id": "another"}},
                       {"type": "new_format", "payload": {"id": "sid"}},
                       {"type": "session_meta", "payload": []}, [], None):
            with self.subTest(header=header):
                self.assertIsNone(reading.codex_metadata(json.dumps(header), "sid"))
        self.assertIsNone(reading.codex_metadata(b'{"type":"session_meta"', "sid"))


if __name__ == "__main__":
    unittest.main()
