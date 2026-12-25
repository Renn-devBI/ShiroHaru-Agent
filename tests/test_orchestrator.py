# -*- coding: utf-8 -*-
"""
Unit & Integration Tests for ShiroHaru Orchestrator Context Management.
Covers: schemas, Fast Gate (<15ms), Planner (valid JSON + fallback),
Priority-Weighted Packer, Lazy Escalation (max_escalations=2 guardrail),
MetricsStore JSONL logging, OrchestratorEngine E2E, and backward compatibility.
"""

import os
import json
import tempfile
import unittest

from shiro.orchestrator import (
    AllocationBudget,
    RetrievalPolicy,
    EscalationRequest,
    ContextPlan,
    OrchestratorMetricsStore,
    OrchestratorEngine,
    evaluate_fast_gate,
    plan_context,
    pack_context,
    detect_escalation_signal,
    apply_escalation,
)
from shiro.models import LYRA_CONTEXT_TIERS, is_valid_lyra_tier, resolve_lyra_tier
from shiro.config import load_orchestrator_config


class _FakeMemory:
    def retrieve_relevant_facts(self, query: str, top_k: int = 5):
        facts = [
            {"subject": "user", "predicate": "uses", "object": "Python", "text": "user uses Python for backend"},
            {"subject": "project", "predicate": "uses", "object": "Flask", "text": "project uses Flask SSE streaming"},
            {"subject": "user", "predicate": "likes", "object": "dark theme", "text": "user likes matte dark UI"},
            {"subject": "db", "predicate": "type", "object": "JSON", "text": "db stores memory in JSON"},
            {"subject": "gpu", "predicate": "model", "object": "A100", "text": "gpu is A100 40GB"},
            {"subject": "extra", "predicate": "note", "object": "ignored", "text": "extra fact beyond top_k"},
        ]
        return facts[:top_k]


class TestOrchestratorSchemas(unittest.TestCase):
    def test_allocation_budget_always_sums_to_100(self):
        b = AllocationBudget(10, 20, 30, 10, 10)  # sum 80
        total = (
            b.system_persona_pct
            + b.active_files_and_prompt_pct
            + b.semantic_memory_pct
            + b.history_window_pct
            + b.thinking_and_output_reserve_pct
        )
        self.assertEqual(total, 100)

    def test_allocation_zero_defaults_cleanly(self):
        b = AllocationBudget(0, 0, 0, 0, 0)
        self.assertEqual(
            b.system_persona_pct
            + b.active_files_and_prompt_pct
            + b.semantic_memory_pct
            + b.history_window_pct
            + b.thinking_and_output_reserve_pct,
            100,
        )

    def test_context_plan_clamp_and_badge(self):
        p = ContextPlan(task_type="code_debugging", complexity_score=8, target_context_tokens=500000)
        p.clamp_to_cap(4096, 131072)
        self.assertEqual(p.target_context_tokens, 131072)
        badge = p.format_badge_label()
        self.assertIn("Auto-Context:", badge)
        self.assertIn("128K", badge)
        self.assertIn("Debug", badge)


class TestFastGate(unittest.TestCase):
    def test_greeting_bypasses_planner_under_15ms(self):
        res = evaluate_fast_gate("Hai Shiro!")
        self.assertFalse(res.needs_planner)
        self.assertIsNotNone(res.fast_plan)
        self.assertEqual(res.fast_plan.task_type, "greeting_or_casual")
        self.assertLessEqual(res.fast_plan.target_context_tokens, 8192)
        self.assertLess(res.elapsed_ms, 15.0)

    def test_short_qa_bypasses_planner(self):
        res = evaluate_fast_gate("Apa ibu kota Jepang?")
        self.assertFalse(res.needs_planner)
        self.assertEqual(res.fast_plan.task_type, "quick_qa")

    def test_code_debugging_routes_to_planner(self):
        prompt = "Tolong debug error berikut:\n```python\nTraceback (most recent call last):\n  File 'app.py', line 10\nTypeError: NoneType\n```"
        res = evaluate_fast_gate(prompt)
        self.assertTrue(res.needs_planner)
        self.assertGreaterEqual(res.complexity_estimate, 6)
        self.assertTrue(res.signals["has_code_fence"])


class TestPlanner(unittest.TestCase):
    def test_planner_parses_valid_json(self):
        def fake_llm(sys_p, user_p, max_t):
            return json.dumps({
                "task_type": "code_debugging",
                "complexity_score": 8,
                "selected_tier_equivalent": "High",
                "target_context_tokens": 131072,
                "allocation": {
                    "system_persona_pct": 5,
                    "active_files_and_prompt_pct": 55,
                    "semantic_memory_pct": 10,
                    "history_window_pct": 15,
                    "thinking_and_output_reserve_pct": 15,
                },
                "retrieval_policy": {
                    "history_raw_turns": 6,
                    "use_rolling_summary": True,
                    "memory_top_k": 5,
                    "enable_web_reader": False,
                },
                "allow_lazy_escalation": True,
                "reasoning_brief": "Stack trace terdeteksi.",
            })

        plan, _ms, fb = plan_context(
            "debug traceback", 8, {"has_code_fence": True, "has_code_kw": True}, llm_fn=fake_llm
        )
        self.assertFalse(fb)
        self.assertEqual(plan.task_type, "code_debugging")
        self.assertEqual(plan.target_context_tokens, 131072)
        self.assertEqual(plan.route_source, "planner")

    def test_planner_invalid_json_falls_back_to_medium(self):
        def bad_llm(sys_p, user_p, max_t):
            return "NOT VALID JSON AT ALL {{"

        plan, _ms, fb = plan_context("debug something", 7, {"has_code_kw": True}, llm_fn=bad_llm)
        self.assertTrue(fb)
        self.assertEqual(plan.route_source, "fallback")
        self.assertEqual(plan.selected_tier_equivalent, "Medium")
        self.assertEqual(plan.target_context_tokens, 32768)


class TestPackerAndEscalator(unittest.TestCase):
    def test_packer_respects_cap_and_top_k(self):
        plan = ContextPlan(
            task_type="code_debugging",
            complexity_score=7,
            selected_tier_equivalent="Medium",
            target_context_tokens=32768,
            retrieval_policy=RetrievalPolicy(history_raw_turns=2, use_rolling_summary=True, memory_top_k=3),
        )
        hist = [
            {"role": "user", "content": "msg 1"},
            {"role": "assistant", "content": "ans 1"},
            {"role": "user", "content": "msg 2"},
            {"role": "assistant", "content": "ans 2"},
        ]
        packed = pack_context(
            plan=plan,
            system_prompt="You are ShiroHaru.",
            active_task="Fix Flask streaming bug",
            history_messages=hist,
            memory_manager=_FakeMemory(),
            rolling_summary="Earlier we talked about Flask.",
            max_ctx_cap=16384,
        )
        self.assertEqual(packed.total_tokens_allocated, 16384)
        self.assertLessEqual(packed.total_tokens_used, 16384)
        self.assertEqual(len(packed.memory_snippets), 3)
        self.assertEqual(len(packed.history_messages), 2)
        self.assertTrue(packed.rolling_summary)

    def test_escalation_signal_and_max_guardrail(self):
        sig = detect_escalation_signal('expand_context(scope="memory", budget_upgrade="High")')
        self.assertIsNotNone(sig)
        self.assertEqual(sig.scope, "memory")

        base_plan = ContextPlan(
            task_type="code_writing",
            complexity_score=5,
            selected_tier_equivalent="Medium",
            target_context_tokens=32768,
            allow_lazy_escalation=True,
        )
        # Escalation #1 succeeds
        up1, did1, _ms1, _r1 = apply_escalation(base_plan, sig, escalations_so_far=0, max_escalations=2, max_ctx_cap=262144)
        self.assertTrue(did1)
        self.assertGreater(up1.target_context_tokens, base_plan.target_context_tokens)

        # Escalation #2 succeeds
        up2, did2, _ms2, _r2 = apply_escalation(up1, sig, escalations_so_far=1, max_escalations=2, max_ctx_cap=262144)
        self.assertTrue(did2)
        self.assertGreater(up2.target_context_tokens, up1.target_context_tokens)

        # Escalation #3 MUST be blocked by guardrail (max_escalations=2)
        up3, did3, _ms3, reason3 = apply_escalation(up2, sig, escalations_so_far=2, max_escalations=2, max_ctx_cap=262144)
        self.assertFalse(did3)
        self.assertIsNone(up3)
        self.assertEqual(reason3, "max_escalations_reached")


class TestEngineAndCompatibility(unittest.TestCase):
    def test_engine_end_to_end_and_jsonl_log(self):
        with tempfile.TemporaryDirectory() as td:
            log_file = os.path.join(td, "orchestrator_trace.jsonl")
            store = OrchestratorMetricsStore(log_path=log_file, max_memory_items=50)
            engine = OrchestratorEngine(metrics_store=store)

            # Fast gate turn
            r_fast = engine.orchestrate(prompt="Halo!", session_id="s1", max_ctx_cap="64k")
            self.assertEqual(r_fast.plan.route_source, "fast_gate")
            self.assertEqual(r_fast.decision_payload["stage_path"], ["Fast Gate", "Packer"])

            # Complex code turn + lazy escalation
            r_code = engine.orchestrate(
                prompt="Debug:\n```js\nfunction test() { throw new Error('boom'); }\n```",
                memory_manager=_FakeMemory(),
                session_id="s1",
                max_ctx_cap="256k",
            )
            self.assertIn("Planner", r_code.decision_payload["stage_path"])
            r_esc = engine.try_escalate(
                r_code,
                model_output="NEED_MORE_CONTEXT",
                system_prompt="ShiroHaru",
                prompt="Debug boom",
                memory_manager=_FakeMemory(),
                max_ctx_cap="256k",
            )
            self.assertIsNotNone(r_esc)
            self.assertEqual(r_esc.metrics.escalations_count, 1)
            self.assertIn("Escalator", r_esc.decision_payload["stage_path"])

            # Verify JSONL trace persisted
            self.assertTrue(os.path.exists(log_file))
            with open(log_file, "r", encoding="utf-8") as f:
                lines = [ln for ln in f.read().splitlines() if ln.strip()]
            self.assertGreaterEqual(len(lines), 3)
            summary = store.summary()
            self.assertEqual(summary["total_turns"], 3)

    def test_tier_ordering_and_backward_compatibility(self):
        ids = [t["id"] for t in LYRA_CONTEXT_TIERS]
        self.assertEqual(ids[-2], "ultra_high")
        self.assertEqual(ids[-1], "orchestrator")
        for legacy in ("low", "medium", "high", "extra_high", "ultra_high"):
            self.assertTrue(is_valid_lyra_tier(legacy))
            self.assertEqual(resolve_lyra_tier(legacy)["id"], legacy)
        self.assertTrue(is_valid_lyra_tier("orchestrator"))

    def test_config_loader_has_guardrails(self):
        cfg = load_orchestrator_config()
        self.assertGreaterEqual(cfg["min_ctx"], 2048)
        self.assertEqual(cfg["max_escalations"], 2)
        self.assertTrue(isinstance(cfg.get("allowed_caps"), list))

    def test_continuation_with_history_does_not_drop_to_4k(self):
        res = evaluate_fast_gate(
            "lanjutkan eksekusi",
            history_turns=4,
            history_chars=5000,
        )
        self.assertTrue(res.needs_planner)
        self.assertGreaterEqual(res.complexity_estimate, 4)

    def test_engine_auto_escalates_on_finish_reason_length(self):
        with tempfile.TemporaryDirectory() as td:
            log_file = os.path.join(td, "orchestrator_trace.jsonl")
            store = OrchestratorMetricsStore(log_path=log_file, max_memory_items=50)
            engine = OrchestratorEngine(metrics_store=store)
            r_init = engine.orchestrate(
                prompt="Debug:\n```python\nprint('hello')\n```",
                session_id="s_len",
                max_ctx_cap="256k",
            )
            before_tokens = r_init.plan.target_context_tokens
            r_esc = engine.try_escalate(
                r_init,
                model_output="partial output without explicit expand signal",
                system_prompt="ShiroHaru",
                prompt="Debug print",
                max_ctx_cap="256k",
                finish_reason="length",
            )
            self.assertIsNotNone(r_esc)
            self.assertGreater(r_esc.plan.target_context_tokens, before_tokens)
            self.assertEqual(r_esc.metrics.escalations_count, 1)


if __name__ == "__main__":
    unittest.main()
