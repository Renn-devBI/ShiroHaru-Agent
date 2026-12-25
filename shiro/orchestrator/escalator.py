# -*- coding: utf-8 -*-
"""
Layer 4 — Agentic Lazy Escalation & Anti-Loop Guardrail.
Detects NEED_MORE_CONTEXT / expand_context(...) signals, upgrades the
ContextPlan budget safely within max_ctx_cap, and enforces max_escalations=2.
"""

import re
import time
from dataclasses import replace
from typing import Optional, Tuple

from shiro.orchestrator.schemas import (
    ContextPlan,
    EscalationRequest,
    TIER_TO_TARGET_TOKENS,
)

_EXPAND_CALL_RE = re.compile(
    r'expand_context\s*\(\s*(?:scope\s*=\s*["\']?([a-zA-Z_]+)["\']?)?'
    r'(?:\s*,\s*budget_upgrade\s*=\s*["\']?([a-zA-Z_ ]+)["\']?)?\s*\)',
    re.IGNORECASE,
)
_NEED_MORE_RE = re.compile(r"\bNEED_MORE_CONTEXT\b", re.IGNORECASE)


def detect_escalation_signal(text: str) -> Optional[EscalationRequest]:
    """Detect internal NEED_MORE_CONTEXT or expand_context() signal in model output."""
    if not text:
        return None
    m = _EXPAND_CALL_RE.search(text)
    if m:
        scope = (m.group(1) or "memory").strip().lower()
        upgrade = (m.group(2) or "High").strip()
        return EscalationRequest(
            scope=scope,
            budget_upgrade=upgrade,
            reason=f"Signal expand_context(scope={scope}, budget_upgrade={upgrade})",
        )
    if _NEED_MORE_RE.search(text):
        return EscalationRequest(
            scope="history",
            budget_upgrade="High",
            reason="Signal NEED_MORE_CONTEXT detected",
        )
    return None


def detect_truncation_escalation(
    finish_reason: str = "",
    tokens_used: int = 0,
    target_context_tokens: int = 0,
) -> Optional[EscalationRequest]:
    """Trigger automatic budget escalation when output truncates or context pressure >= 75%."""
    if str(finish_reason or "").strip().lower() == "length":
        return EscalationRequest(
            scope="history",
            budget_upgrade="High",
            reason="Auto-escalation triggered by finish_reason=length",
        )
    if target_context_tokens > 0 and int(tokens_used or 0) >= int(target_context_tokens * 0.75):
        return EscalationRequest(
            scope="history",
            budget_upgrade="High",
            reason=f"Auto-escalation triggered by context pressure ({int(tokens_used)}/{int(target_context_tokens)})",
        )
    return None


def apply_escalation(
    current_plan: ContextPlan,
    request: EscalationRequest,
    escalations_so_far: int,
    max_escalations: int = 2,
    min_ctx: int = 4096,
    max_ctx_cap: int = 262144,
) -> Tuple[Optional[ContextPlan], bool, float, str]:
    """
    Attempt to escalate the ContextPlan.
    Returns: (upgraded_plan_or_None, escalated_bool, elapsed_ms, status_reason)
    """
    t0 = time.perf_counter()
    if not current_plan.allow_lazy_escalation:
        return None, False, round((time.perf_counter() - t0) * 1000.0, 3), "escalation_disabled_for_plan"
    if escalations_so_far >= max(0, int(max_escalations)):
        return None, False, round((time.perf_counter() - t0) * 1000.0, 3), "max_escalations_reached"
    if current_plan.target_context_tokens >= int(max_ctx_cap):
        return None, False, round((time.perf_counter() - t0) * 1000.0, 3), "already_at_max_ctx_cap"

    requested_tokens = TIER_TO_TARGET_TOKENS.get(request.budget_upgrade, 131072)
    next_tokens = max(int(current_plan.target_context_tokens * 2), requested_tokens)
    next_tokens = max(int(min_ctx), min(int(max_ctx_cap), next_tokens))
    if next_tokens <= current_plan.target_context_tokens:
        return None, False, round((time.perf_counter() - t0) * 1000.0, 3), "cannot_expand_further"

    new_policy = replace(current_plan.retrieval_policy)
    if request.scope == "memory":
        new_policy.memory_top_k = min(30, max(new_policy.memory_top_k + 5, 8))
    elif request.scope == "history":
        new_policy.history_raw_turns = min(64, max(new_policy.history_raw_turns * 2, 12))
        new_policy.use_rolling_summary = True
    elif request.scope == "web":
        new_policy.enable_web_reader = True
    elif request.scope == "file":
        new_policy.memory_top_k = min(30, max(new_policy.memory_top_k, 6))

    upgraded = ContextPlan(
        task_type=current_plan.task_type,
        complexity_score=min(10, current_plan.complexity_score + 1),
        selected_tier_equivalent=request.budget_upgrade,
        target_context_tokens=next_tokens,
        allocation=current_plan.allocation,
        retrieval_policy=new_policy,
        allow_lazy_escalation=True,
        reasoning_brief=(
            f"Dieskalasi ({escalations_so_far + 1}/{max_escalations}) pada scope '{request.scope}' "
            f"ke {int(round(next_tokens / 1024))}K token."
        ),
        route_source="escalated",
    )
    return upgraded, True, round((time.perf_counter() - t0) * 1000.0, 3), "escalated"
