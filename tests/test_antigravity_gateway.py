# -*- coding: utf-8 -*-
import json
import os
import shutil
import tempfile
import unittest
from unittest.mock import patch

import web
from shiro.server_state import state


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
    def __init__(self, reply_text="AGY_OK"):
        self.reply_text = reply_text
        self.calls = []

    def n_ctx(self):
        return 131072

    def create_chat_completion(self, messages, **kwargs):
        self.calls.append({"messages": messages, "kwargs": kwargs})
        if kwargs.get("stream"):
            def _gen():
                yield {
                    "choices": [
                        {
                            "index": 0,
                            "delta": {"content": self.reply_text},
                            "finish_reason": None,
                        }
                    ]
                }
                yield {
                    "choices": [
                        {
                            "index": 0,
                            "delta": {},
                            "finish_reason": "stop",
                        }
                    ]
                }
            return _gen()
        return {
            "choices": [
                {
                    "index": 0,
                    "message": {"role": "assistant", "content": self.reply_text},
                    "finish_reason": "stop",
                }
            ],
            "usage": {"prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 7},
        }


class TestAntigravityGateway(unittest.TestCase):
    def setUp(self):
        self.test_dir = tempfile.mkdtemp()
        self.orig_api_key_file = web.API_KEY_FILE
        self.orig_llm = state.llm
        self.test_key_file = os.path.join(self.test_dir, "test_api_key.json")
        web.API_KEY_FILE = self.test_key_file
        web.app.config["TESTING"] = True
        self.client = web.app.test_client()
        self.fake_llm = _FakeLLM("AGY_OK")
        state.llm = self.fake_llm

        # Clear any env overrides during test
        self._env_patch = patch.dict(
            os.environ,
            {
                "SHIRO_API_KEY": "",
                "SHIRO_ANTIGRAVITY_API_KEY": "",
                "SHIRO_ANTIGRAVITY_CODING_URL": "",
                "SHIRO_ANTIGRAVITY_REASONING_URL": "",
                "SHIRO_ANTIGRAVITY_FAST_URL": "",
            },
            clear=False,
        )
        self._env_patch.start()

    def tearDown(self):
        self._env_patch.stop()
        web.API_KEY_FILE = self.orig_api_key_file
        state.llm = self.orig_llm
        if os.path.exists(self.test_dir):
            shutil.rmtree(self.test_dir, ignore_errors=True)

    def test_key_isolation_and_persistence(self):
        bot_key = web.get_or_create_api_key(force_new=True)
        agy_key = web.get_or_create_antigravity_api_key(force_new=True)

        self.assertTrue(bot_key.startswith("shiro-sk-"))
        self.assertTrue(agy_key.startswith("agy-sk-"))
        self.assertNotEqual(bot_key, agy_key)

        # Regenerating bot key must NOT wipe antigravity key
        bot_key_2 = web.get_or_create_api_key(force_new=True)
        self.assertNotEqual(bot_key_2, bot_key)
        self.assertEqual(web.get_active_antigravity_api_key(), agy_key)

        # Regenerating antigravity key must NOT wipe bot key
        agy_key_2 = web.get_or_create_antigravity_api_key(force_new=True)
        self.assertNotEqual(agy_key_2, agy_key)
        self.assertEqual(web.get_active_api_key(), bot_key_2)

        # Cross-key isolation on endpoints
        r_bot_on_agy_models = self.client.get(
            "/antigravity/v1/models",
            headers={"Authorization": f"Bearer {bot_key_2}"},
        )
        self.assertEqual(r_bot_on_agy_models.status_code, 401)

        r_bot_on_agy_chat = self.client.post(
            "/antigravity/v1/chat/completions",
            headers={"Authorization": f"Bearer {bot_key_2}"},
            json={"model": "shiroharu-orion-coding", "messages": [{"role": "user", "content": "hi"}]},
        )
        self.assertEqual(r_bot_on_agy_chat.status_code, 401)

        r_agy_on_v1 = self.client.post(
            "/v1/chat/completions",
            headers={"Authorization": f"Bearer {agy_key_2}"},
            json={"model": "ShiroHaru-Lyra", "messages": [{"role": "user", "content": "hi"}]},
        )
        self.assertEqual(r_agy_on_v1.status_code, 401)

        r_agy_on_agy_models = self.client.get(
            "/antigravity/v1/models",
            headers={"Authorization": f"Bearer {agy_key_2}"},
        )
        self.assertEqual(r_agy_on_agy_models.status_code, 200)

    def test_models_listing(self):
        agy_key = web.get_or_create_antigravity_api_key(force_new=True)
        resp = self.client.get(
            "/antigravity/v1/models",
            headers={"Authorization": f"Bearer {agy_key}"},
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.get_json()
        self.assertEqual(body.get("object"), "list")
        by_id = {m["id"]: m for m in body.get("data", [])}
        for mid, ctx, think in [
            ("shiroharu-orion-coding", 131072, True),
            ("shiroharu-orion-reasoning", 131072, True),
            ("shiroharu-orion-fast", 65536, False),
        ]:
            self.assertIn(mid, by_id)
            self.assertEqual(by_id[mid]["context_window"], ctx)
            self.assertEqual(by_id[mid]["supports_thinking"], think)

    def test_chat_completions_non_streaming_and_role_defaults(self):
        agy_key = web.get_or_create_antigravity_api_key(force_new=True)
        expected_temps = {
            "shiroharu-orion-coding": 0.2,
            "shiroharu-orion-reasoning": 0.4,
            "shiroharu-orion-fast": 0.2,
        }
        for model_id, expected_temp in expected_temps.items():
            self.fake_llm.calls.clear()
            resp = self.client.post(
                "/antigravity/v1/chat/completions",
                headers={"Authorization": f"Bearer {agy_key}"},
                json={
                    "model": model_id,
                    "messages": [{"role": "user", "content": "Reply with AGY_OK only."}],
                    "stream": False,
                },
            )
            self.assertEqual(resp.status_code, 200)
            body = resp.get_json()
            self.assertEqual(body["model"], model_id)
            self.assertEqual(body["api_version"], "v3")
            self.assertTrue(body["direct_model"])
            self.assertEqual(body["choices"][0]["message"]["content"], "AGY_OK")
            self.assertEqual(len(self.fake_llm.calls), 1)
            self.assertAlmostEqual(self.fake_llm.calls[0]["kwargs"]["temperature"], expected_temp)

    def test_chat_completions_streaming_sse(self):
        agy_key = web.get_or_create_antigravity_api_key(force_new=True)
        resp = self.client.post(
            "/antigravity/v1/chat/completions",
            headers={"Authorization": f"Bearer {agy_key}"},
            json={
                "model": "shiroharu-orion-coding",
                "messages": [{"role": "user", "content": "Reply with AGY_OK only."}],
                "stream": True,
            },
        )
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.mimetype.startswith("text/event-stream"))
        events = _parse_sse_events(resp.get_data(as_text=True))
        self.assertEqual(events[-1], "[DONE]")
        content = "".join(
            ev["choices"][0]["delta"].get("content", "")
            for ev in events
            if isinstance(ev, dict) and ev.get("choices")
        )
        self.assertEqual(content, "AGY_OK")
        model_ids = {ev.get("model") for ev in events if isinstance(ev, dict)}
        self.assertEqual(model_ids, {"shiroharu-orion-coding"})

    def test_admin_key_endpoints(self):
        resp_get = self.client.get("/api/key")
        self.assertEqual(resp_get.status_code, 200)
        data = resp_get.get_json()
        self.assertIn("antigravity", data)
        agy = data["antigravity"]
        self.assertTrue(agy["api_key"].startswith("agy-sk-"))
        self.assertTrue(agy["gateway_url"].endswith("/antigravity"))
        self.assertEqual(agy["models"], ["shiroharu-orion-coding", "shiroharu-orion-reasoning", "shiroharu-orion-fast"])
        orig_bot_key = data["api_key"]
        orig_agy_key = agy["api_key"]

        resp_regen = self.client.post("/api/key/antigravity/regenerate")
        self.assertEqual(resp_regen.status_code, 200)
        rdata = resp_regen.get_json()
        self.assertTrue(rdata["success"])
        new_agy_key = rdata["antigravity_api_key"]
        self.assertTrue(new_agy_key.startswith("agy-sk-"))
        self.assertNotEqual(new_agy_key, orig_agy_key)
        self.assertEqual(web.get_active_api_key(), orig_bot_key)


if __name__ == "__main__":
    unittest.main()
