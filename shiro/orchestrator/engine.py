# -*- coding: utf-8 -*-
"""
OrchestratorEngine — Main entry point uniting:
Layer 1 (Two-Stage Cognitive Router: gate.py -> planner.py)
Layer 2 (Priority-Weighted Context Packer: packer.py)
Layer 3 (Hierarchical Virtual Context & Async Rolling Summary hook)
Layer 4 (Agentic Lazy Escalation: escalator.py)
Observability (metrics.py)
"""

from dataclasses import dataclass
from typing import Dict, Any, List, Optional, Callable

from shiro.config import load_orchestrator_config
from shiro.orchestrator.schemas import ContextPlan, OrchestratorMetrics, EscalationRequest
from shiro.orchestrator.gate import evaluate_fast_gate
from shiro.orchestrator.planner import plan_context
from shiro.orchestrator.packer import pack_context, PackedContext
from shiro.orchestrator.escalator import (
    detect_escalation_signal,
    detect_truncation_escalation,
    apply_escalation,
)
from shiro.orchestrator.metrics import OrchestratorMetricsStore


@dataclass
class OrchestrationResult:
    plan: ContextPlan
    packed: PackedContext
    metrics: OrchestratorMetrics
    decision_payload: Dict[str, Any]


class OrchestratorEngine:
    """Autonomous Context Orchestrator for ShiroHaru."""

    def __init__(self, config: Optional[Dict[str, Any]] = None, metrics_store: Optional[OrchestratorMetricsStore] = None):
        self.config = dict(config) if config is not None else load_orchestrator_config()
        self.metrics_store = metrics_store or OrchestratorMetricsStore(
            log_path=str(self.config.get("trace_log_path", "logs/orchestrator_trace.jsonl")),
            max_memory_items=int(self.config.get("trace_max_memory_items", 100)),
        )

    def resolve_cap(self, requested_cap: Any = None) -> int:
        min_ctx = int(self.config.get("min_ctx", 4096))
        hard_max = int(self.config.get("hard_max_ctx", 1000000))
        default_cap = int(self.config.get("default_max_ctx_cap", 262144))
        if requested_cap is None or str(requested_cap).strip() == "":
            return max(min_ctx, min(hard_max, default_cap))
        s = str(requested_cap).strip().lower()
        cap_map = {
            "64k": 65536,
            "128k": 131072,
            "256k": 262144,
            "500k": 500000,
            "1m": 1000000,
            "unlimited": hard_max,
        }
        if s in cap_map:
            return max(min_ctx, min(hard_max, cap_map[s]))
        try:
            val = int(s)
            return max(min_ctx, min(hard_max, val))
        except Exception:
            return max(min_ctx, min(hard_max, default_cap))

    def orchestrate(
        self,
        prompt: str,
        system_prompt: str = "",
        history_messages: Optional[List[Dict[str, Any]]] = None,
        memory_manager: Any = None,
        rolling_summary: str = "",
        has_attachments: bool = False,
        attachment_count: int = 0,
        max_ctx_cap: Any = None,
        session_id: str = "default",
        llm_fn: Optional[Callable[[str, str, int], str]] = None,
    ) -> OrchestrationResult:
        min_ctx = int(self.config.get("min_ctx", 4096))
        resolved_cap = self.resolve_cap(max_ctx_cap)
        bypass_score = int(self.config.get("fast_gate_bypass_score", 2))
        planner_max_tokens = int(self.config.get("planner_max_tokens", 180))
        stage_path: List[str] = ["Fast Gate"]
        planner_ms = 0.0
        fallback_used = False

        # Layer 1, Stage 1: Fast Heuristic Gate
        hist_list = history_messages or []
        history_chars = sum(
            len(str(m.get("content", "") or ""))
            for m in hist_list
            if isinstance(m, dict)
        )
        gate_res = evaluate_fast_gate(
            prompt=prompt,
            has_attachments=has_attachments,
            attachment_count=attachment_count,
            history_turns=len(hist_list),
            history_chars=history_chars,
            min_ctx=min_ctx,
            max_ctx_cap=resolved_cap,
            bypass_score=bypass_score,
        )

        # Layer 1, Stage 2: Planner (only if gate does not bypass)
        if not gate_res.needs_planner and gate_res.fast_plan is not None:
            plan = gate_res.fast_plan
        else:
            stage_path.append("Planner")
            plan, planner_ms, fallback_used = plan_context(
                prompt=prompt,
                complexity_estimate=gate_res.complexity_estimate,
                signals=gate_res.signals,
                llm_fn=llm_fn,
                min_ctx=min_ctx,
                max_ctx_cap=resolved_cap,
                planner_max_tokens=planner_max_tokens,
            )

        # Layer 2: Priority-Weighted Context Packing
        stage_path.append("Packer")
        packed = pack_context(
            plan=plan,
            system_prompt=system_prompt,
            active_task=prompt,
            history_messages=history_messages,
            memory_manager=memory_manager,
            rolling_summary=rolling_summary,
            max_ctx_cap=resolved_cap,
        )

        total_oh = round(gate_res.elapsed_ms + planner_ms + packed.packer_ms, 3)
        metrics = OrchestratorMetrics(
            session_id=session_id,
            stage_path=stage_path,
            gate_ms=gate_res.elapsed_ms,
            planner_ms=planner_ms,
            packer_ms=packed.packer_ms,
            escalator_ms=0.0,
            total_overhead_ms=total_oh,
            tokens_allocated=packed.total_tokens_allocated,
            tokens_used=packed.total_tokens_used,
            max_ctx_cap=resolved_cap,
            escalations_count=0,
            fallback_used=fallback_used,
            task_type=plan.task_type,
            complexity_score=plan.complexity_score,
            route_source=plan.route_source,
            reasoning_brief=plan.reasoning_brief,
        )
        rec = self.metrics_store.record(metrics)

        decision_payload = {
            **plan.to_dict(),
            "max_ctx_cap": resolved_cap,
            "packed": packed.to_dict(),
            "stage_path": stage_path,
            "overhead_ms": total_oh,
            "gate_ms": gate_res.elapsed_ms,
            "planner_ms": planner_ms,
            "fallback_used": fallback_used,
            "efficiency_pct": rec.get("efficiency_pct", 0.0),
            "escalations_count": 0,
        }
        return OrchestrationResult(plan=plan, packed=packed, metrics=metrics, decision_payload=decision_payload)

    def try_escalate(
        self,
        result: OrchestrationResult,
        model_output: str,
        system_prompt: str,
        prompt: str,
        history_messages: Optional[List[Dict[str, Any]]] = None,
        memory_manager: Any = None,
        rolling_summary: str = "",
        max_ctx_cap: Any = None,
        explicit_request: Optional[EscalationRequest] = None,
        finish_reason: str = "",
    ) -> Optional[OrchestrationResult]:
        """Layer 4: Check for NEED_MORE_CONTEXT / expand_context / truncation / pressure and re-pack if allowed."""
        req = (
            explicit_request
            or detect_escalation_signal(model_output)
            or detect_truncation_escalation(
                finish_reason=finish_reason,
                tokens_used=result.metrics.tokens_used,
                target_context_tokens=result.plan.target_context_tokens,
            )
        )
        if req is None:
            return None
        min_ctx = int(self.config.get("min_ctx", 4096))
        max_escalations = int(self.config.get("max_escalations", 2))
        resolved_cap = self.resolve_cap(max_ctx_cap if max_ctx_cap is not None else result.metrics.max_ctx_cap)
        upgraded_plan, did_escalate, esc_ms, _reason = apply_escalation(
            current_plan=result.plan,
            request=req,
            escalations_so_far=result.metrics.escalations_count,
            max_escalations=max_escalations,
            min_ctx=min_ctx,
            max_ctx_cap=resolved_cap,
        )
        if not did_escalate or upgraded_plan is None:
            return None

        packed = pack_context(
            plan=upgraded_plan,
            system_prompt=system_prompt,
            active_task=prompt,
            history_messages=history_messages,
            memory_manager=memory_manager,
            rolling_summary=rolling_summary,
            max_ctx_cap=resolved_cap,
        )
        new_stage_path = list(result.metrics.stage_path)
        if "Escalator" not in new_stage_path:
            new_stage_path.append("Escalator")
        new_esc_count = result.metrics.escalations_count + 1
        new_total_oh = round(result.metrics.total_overhead_ms + esc_ms + packed.packer_ms, 3)

        metrics = OrchestratorMetrics(
            session_id=result.metrics.session_id,
            stage_path=new_stage_path,
            gate_ms=result.metrics.gate_ms,
            planner_ms=result.metrics.planner_ms,
            packer_ms=round(result.metrics.packer_ms + packed.packer_ms, 3),
            escalator_ms=round(result.metrics.escalator_ms + esc_ms, 3),
            total_overhead_ms=new_total_oh,
            tokens_allocated=packed.total_tokens_allocated,
            tokens_used=packed.total_tokens_used,
            max_ctx_cap=resolved_cap,
            escalations_count=new_esc_count,
            fallback_used=result.metrics.fallback_used,
            task_type=upgraded_plan.task_type,
            complexity_score=upgraded_plan.complexity_score,
            route_source="escalated",
            reasoning_brief=upgraded_plan.reasoning_brief,
        )
        rec = self.metrics_store.record(metrics)
        decision_payload = {
            **upgraded_plan.to_dict(),
            "max_ctx_cap": resolved_cap,
            "packed": packed.to_dict(),
            "stage_path": new_stage_path,
            "overhead_ms": new_total_oh,
            "gate_ms": result.metrics.gate_ms,
            "planner_ms": result.metrics.planner_ms,
            "fallback_used": result.metrics.fallback_used,
            "efficiency_pct": rec.get("efficiency_pct", 0.0),
            "escalations_count": new_esc_count,
        }
        return OrchestrationResult(plan=upgraded_plan, packed=packed, metrics=metrics, decision_payload=decision_payload)
