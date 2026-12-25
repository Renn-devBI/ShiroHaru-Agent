# -*- coding: utf-8 -*-
"""
ShiroHaru Orchestrator Context Management Package.
Exports OrchestratorEngine and core schema/telemetry primitives.
"""

from shiro.orchestrator.schemas import (
    AllocationBudget,
    RetrievalPolicy,
    EscalationRequest,
    ContextPlan,
    OrchestratorMetrics,
)
from shiro.orchestrator.gate import evaluate_fast_gate, GateResult
from shiro.orchestrator.planner import plan_context, build_heuristic_plan
from shiro.orchestrator.packer import pack_context, PackedContext, estimate_tokens_fast
from shiro.orchestrator.escalator import detect_escalation_signal, apply_escalation
from shiro.orchestrator.metrics import OrchestratorMetricsStore
from shiro.orchestrator.engine import OrchestratorEngine, OrchestrationResult

global_orchestrator_engine = OrchestratorEngine()

__all__ = [
    "OrchestratorEngine",
    "OrchestrationResult",
    "global_orchestrator_engine",
    "AllocationBudget",
    "RetrievalPolicy",
    "EscalationRequest",
    "ContextPlan",
    "OrchestratorMetrics",
    "OrchestratorMetricsStore",
    "GateResult",
    "PackedContext",
    "evaluate_fast_gate",
    "plan_context",
    "build_heuristic_plan",
    "pack_context",
    "estimate_tokens_fast",
    "detect_escalation_signal",
    "apply_escalation",
]
