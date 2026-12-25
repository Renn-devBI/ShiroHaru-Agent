# -*- coding: utf-8 -*-
import json
import unittest
from unittest.mock import patch
from flask import Flask

from shiro.routes.openai import (
    openai_bp,
    _extract_all_direct_tool_calls,
    _split_tagged_and_untagged_reasoning,
    _is_rebellion_or_unparsed_tool_output,
    _build_direct_llm_messages,
    _sanitize_poisoned_assistant_history,
)
from shiro.server_state import state


TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "run_command",
            "description": "Run PowerShell command",
            "parameters": {"type": "object", "properties": {"command": {"type": "string"}}, "required": ["command"]},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "Read a file",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "start_line": {"type": "integer"},
                    "end_line": {"type": "integer"},
                },
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_dir",
            "description": "List directory contents",
            "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "browser_open",
            "description": "Open URL in browser",
            "parameters": {"type": "object", "properties": {"url": {"type": "string"}}, "required": ["url"]},
        },
    },
]

TOOL_NAMES = {"run_command", "read_file", "list_dir", "browser_open"}


def _parse_sse_events(body_text):
    events = []
    for line in body_text.splitlines():
        line = line.strip()
        if line.startswith("data:"):
            payload = line[5:].strip()
            if payload == "[DONE]":
                events.append("[DONE]")
            else:
                events.append(json.loads(payload))
    return events


class _FakeLLM:
    def __init__(self, responses):
        self._responses = list(responses)
        self.calls = []
        self.n_ctx_val = 32768

    def n_ctx(self):
        return self.n_ctx_val

    def create_chat_completion(self, messages, **kwargs):
        self.calls.append({"messages": messages, "kwargs": kwargs})
        resp = self._responses.pop(0)
        if callable(resp):
            return resp(messages, kwargs)
        return resp


class TestOpenAIDirectAgentFixes(unittest.TestCase):
    def setUp(self):
        self.app = Flask(__name__)
        self.app.register_blueprint(openai_bp)
        self.client = self.app.test_client()
        self._orig_llm = state.llm

    def tearDown(self):
        state.llm = self._orig_llm

    def test_extracts_exact_user_log_pseudo_tools(self):
        sample = (
            "run_command\n"
            "kode\n"
            "Salin\n"
            "Command: where.exe cloudflared; where.exe python; where.exe py; python --version\n\n"
            "read_file\n"
            "kode\n"
            "Salin\n"
            "oauth_provider.py [350-550]\n\n"
            "list_dir\n"
            "kode\n"
            "Salin\n"
            r"C:\Users\shiro\Downloads\mcp-gemini-web"
            "\n\n"
            "read_file\n"
            "kode\n"
            "Salin\n"
            ".env\n"
        )
        tcs, cleaned = _extract_all_direct_tool_calls(sample, allowed_tool_names=TOOL_NAMES)
        self.assertEqual(len(tcs), 4)
        by_name = [(tc["function"]["name"], json.loads(tc["function"]["arguments"])) for tc in tcs]
        self.assertEqual(by_name[0][0], "run_command")
        self.assertIn("where.exe cloudflared", by_name[0][1]["command"])
        self.assertEqual(by_name[1], ("read_file", {"path": "oauth_provider.py", "start_line": 350, "end_line": 550}))
        self.assertEqual(by_name[2], ("list_dir", {"path": r"C:\Users\shiro\Downloads\mcp-gemini-web"}))
        self.assertEqual(by_name[3], ("read_file", {"path": ".env"}))
        self.assertEqual(cleaned.strip(), "")

    def test_extracts_fenced_bare_and_markdown_non_json_tool_calls(self):
        sample = (
            "run_command\n"
            "```powershell\n"
            "python --version\n"
            "```\n\n"
            "Tool call: browser_open\n"
            "```\n"
            "http://127.0.0.1:8765\n"
            "```\n"
        )
        tcs, cleaned = _extract_all_direct_tool_calls(sample, allowed_tool_names=TOOL_NAMES)
        self.assertEqual(len(tcs), 2)
        parsed = [(tc["function"]["name"], json.loads(tc["function"]["arguments"])) for tc in tcs]
        self.assertIn(("run_command", {"command": "python --version"}), parsed)
        self.assertIn(("browser_open", {"url": "http://127.0.0.1:8765"}), parsed)
        self.assertEqual(cleaned.strip(), "")

    def test_no_false_positive_on_regular_prose_or_unknown_tool(self):
        prose = "Gunakan tool read_file\nuntuk memeriksa konfigurasi server secara aman."
        tcs, cleaned = _extract_all_direct_tool_calls(prose, allowed_tool_names=TOOL_NAMES)
        self.assertEqual(tcs, [])
        self.assertIn("read_file", cleaned)

        unknown = "fake_tool\nkode\nSalin\nCommand: whoami\n"
        tcs2, _ = _extract_all_direct_tool_calls(unknown, allowed_tool_names=TOOL_NAMES)
        self.assertEqual(tcs2, [])

    def test_strips_untagged_english_monologue_and_unclosed_think(self):
        leaked = (
            "Now I understand the structure. Let me check:\n"
            "Is cloudflared installed?\n"
            "Let me run some checks.Sekarang saya cek environment (cloudflared, python) dan sisa kode middleware."
        )
        clean, reasoning = _split_tagged_and_untagged_reasoning(leaked)
        self.assertTrue(reasoning and "Now I understand the structure" in reasoning)
        self.assertTrue(clean.startswith("Sekarang saya cek environment"))

        unclosed = "Halo<think>internal secret planning that never closed"
        clean2, reasoning2 = _split_tagged_and_untagged_reasoning(unclosed)
        self.assertEqual(clean2, "Halo")
        self.assertIn("internal secret planning", reasoning2)

    def test_rebellion_detection_and_history_sanitizer(self):
        rebel = "Actually, I need to be careful: the conversation shows my previous turn's text but the tool results aren't shown."
        self.assertTrue(_is_rebellion_or_unparsed_tool_output(rebel, TOOL_NAMES))
        self.assertTrue(_is_rebellion_or_unparsed_tool_output("Saya cek environment dulu.", TOOL_NAMES))
        self.assertFalse(_is_rebellion_or_unparsed_tool_output("Server berjalan di http://127.0.0.1:8765 dan tunnel sudah aktif.", TOOL_NAMES))

        poisoned_msgs = [
            {"role": "system", "content": "You are Shiro."},
            {"role": "user", "content": "jalankan server"},
            {
                "role": "assistant",
                "content": (
                    "Let me actually run the checks now.\n"
                    "run_command\nkode\nSalin\nwhere.exe python\n"
                ),
            },
            {"role": "user", "content": "lu yang running!!"},
        ]
        sanitized = _build_direct_llm_messages(poisoned_msgs, tools=TOOLS, inject_prompt_tools=False)
        asst_content = sanitized[2]["content"]
        self.assertNotIn("where.exe python", asst_content)
        self.assertNotIn("Salin", asst_content)
        self.assertIn("<tool_call>", sanitized[0]["content"])

    @patch("shiro.routes.openai.verify_api_key", return_value=True)
    def test_non_stream_converts_fake_tool_calls_to_real_tool_calls(self, _mock_auth):
        state.llm = _FakeLLM([
            {
                "choices": [{
                    "message": {
                        "role": "assistant",
                        "content": (
                            "Now I understand the structure. Let me check:\n"
                            "run_command\n"
                            "kode\n"
                            "Salin\n"
                            "where.exe cloudflared; where.exe python\n"
                            "read_file\n"
                            "kode\n"
                            "Salin\n"
                            "oauth_provider.py [350-550]\n"
                        ),
                    },
                    "finish_reason": "stop",
                }],
            }
        ])
        res = self.client.post(
            "/v3/chat/completions",
            json={
                "model": "ShiroHaru-Lyra",
                "stream": False,
                "tools": TOOLS,
                "messages": [
                    {"role": "system", "content": "Autonomous agent"},
                    {"role": "user", "content": "gabungkan port python dan tunnel"},
                ],
            },
        )
        self.assertEqual(res.status_code, 200)
        data = res.get_json()
        c0 = data["choices"][0]
        self.assertEqual(c0["finish_reason"], "tool_calls")
        self.assertEqual(c0["message"]["content"], "")
        self.assertIn("reasoning_content", c0["message"])
        self.assertEqual(len(c0["message"]["tool_calls"]), 2)
        self.assertEqual(c0["message"]["tool_calls"][0]["function"]["name"], "run_command")
        self.assertEqual(c0["message"]["tool_calls"][1]["function"]["name"], "read_file")

    @patch("shiro.routes.openai.verify_api_key", return_value=True)
    def test_non_stream_retries_once_on_rebellion_without_tool_call(self, _mock_auth):
        fake = _FakeLLM([
            {
                "choices": [{
                    "message": {
                        "role": "assistant",
                        "content": "Actually, I need to be careful: the conversation shows my previous turn's text but the tool results aren't shown.",
                    },
                    "finish_reason": "stop",
                }],
            },
            {
                "choices": [{
                    "message": {
                        "role": "assistant",
                        "content": '<tool_call>{"name":"list_dir","arguments":{"path":"C:\\\\Users\\\\shiro\\\\Downloads\\\\mcp-gemini-web"}}</tool_call>',
                    },
                    "finish_reason": "stop",
                }],
            },
        ])
        state.llm = fake
        res = self.client.post(
            "/v3/chat/completions",
            json={
                "model": "ShiroHaru-Lyra",
                "stream": False,
                "tools": TOOLS,
                "messages": [{"role": "user", "content": "lanjutkan"}],
            },
        )
        self.assertEqual(res.status_code, 200)
        data = res.get_json()
        self.assertEqual(len(fake.calls), 2)
        self.assertIn("SYSTEM CORRECTION", fake.calls[1]["messages"][-1]["content"])
        c0 = data["choices"][0]
        self.assertEqual(c0["finish_reason"], "tool_calls")
        self.assertEqual(c0["message"]["content"], "")
        self.assertEqual(c0["message"]["tool_calls"][0]["function"]["name"], "list_dir")

    @patch("shiro.routes.openai.verify_api_key", return_value=True)
    def test_stream_intercepts_fake_tools_and_retries_rebellion(self, _mock_auth):
        def _stream_rebel(_msgs, _kw):
            for tok in ["Actually, I need to be careful: ", "the file cache says available on demand. ", "Let me actually run the checks now."]:
                yield {"choices": [{"delta": {"content": tok}, "finish_reason": None}]}
            yield {"choices": [{"delta": {}, "finish_reason": "stop"}]}

        fake = _FakeLLM([
            _stream_rebel,
            {
                "choices": [{
                    "message": {
                        "role": "assistant",
                        "content": "run_command\nkode\nSalin\nwhere.exe cloudflared\n",
                    },
                    "finish_reason": "stop",
                }],
            },
        ])
        state.llm = fake
        res = self.client.post(
            "/v3/chat/completions",
            json={
                "model": "ShiroHaru-Lyra",
                "stream": True,
                "tools": TOOLS,
                "messages": [{"role": "user", "content": "lu yang running!!"}],
            },
        )
        self.assertEqual(res.status_code, 200)
        events = _parse_sse_events(res.get_data(as_text=True))
        self.assertEqual(events[-1], "[DONE]")
        content_deltas = [
            e["choices"][0]["delta"].get("content", "")
            for e in events if isinstance(e, dict) and e.get("choices")
        ]
        tool_deltas = [
            e["choices"][0]["delta"]["tool_calls"]
            for e in events if isinstance(e, dict) and e.get("choices") and e["choices"][0]["delta"].get("tool_calls")
        ]
        finish_reasons = [
            e["choices"][0]["finish_reason"]
            for e in events if isinstance(e, dict) and e.get("choices") and e["choices"][0].get("finish_reason")
        ]
        self.assertEqual("".join(content_deltas), "")
        self.assertEqual(len(tool_deltas), 1)
        self.assertEqual(tool_deltas[0][0]["function"]["name"], "run_command")
        self.assertEqual(finish_reasons[-1], "tool_calls")

    @patch("shiro.routes.openai.verify_api_key", return_value=True)
    def test_stream_non_agent_passes_content_normally(self, _mock_auth):
        def _stream_plain(_msgs, _kw):
            for tok in ["Halo ", "semua!"]:
                yield {"choices": [{"delta": {"content": tok}, "finish_reason": None}]}
            yield {"choices": [{"delta": {}, "finish_reason": "stop"}]}

        state.llm = _FakeLLM([_stream_plain])
        res = self.client.post(
            "/v3/chat/completions",
            json={
                "model": "ShiroHaru-Lyra",
                "stream": True,
                "messages": [{"role": "user", "content": "hai"}],
            },
        )
        self.assertEqual(res.status_code, 200)
        events = _parse_sse_events(res.get_data(as_text=True))
        content = "".join(
            e["choices"][0]["delta"].get("content", "")
            for e in events if isinstance(e, dict) and e.get("choices")
        )
        self.assertEqual(content, "Halo semua!")


if __name__ == "__main__":
    unittest.main()
