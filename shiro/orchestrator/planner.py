# -*- coding: utf-8 -*-
"""
Layer 1, Stage 2 — Lightweight LLM Context Planner.
Produces a strict JSON ContextPlan with bounded max_tokens & timeout,
plus automatic heuristic/Medium fallback on invalid JSON or timeout.
"""

import re
import json
import time
from typing import Optional, Callable, Dict, Any, Tuple

from shiro.orchestrator.schemas import AllocationBudget, RetrievalPolicy, ContextPlan

PLANNER_SYSTEM_PROMPT = """You are the ShiroHaru Context Orchestrator Planner.
Analyze the user's request metadata and return ONLY a single valid JSON object matching this exact schema:
{
  "task_type": "greeting_or_casual|quick_qa|general_discussion|brainstorming|code_writing|code_debugging|document_analysis|repo_audit|deep_research",
  "complexity_score": 1-10,
  "selected_tier_equivalent": "Low|Medium|High|Extra High|Ultra High",
  "target_context_tokens": 4096-1000000,
  "allocation": {
    "system_persona_pct": integer,
    "active_files_and_prompt_pct": integer,
    "semantic_memory_pct": integer,
    "history_window_pct": integer,
    "thinking_and_output_reserve_pct": integer
  },
  "retrieval_policy": {
    "history_raw_turns": integer,
    "use_rolling_summary": boolean,
    "memory_top_k": integer,
    "enable_web_reader": boolean
  },
  "allow_lazy_escalation": boolean,
  "reasoning_brief": "short Indonesian explanation"
}
Rules:
- Percentages in allocation MUST sum to 100.
- Do NOT output markdown fences or prose outside the JSON object."""


def _extract_first_json_dict(raw_text: str) -> Optional[Dict[str, Any]]:
    if not raw_text:
        return None
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", str(raw_text), flags=re.IGNORECASE).strip()
    fence_m = re.search(r"```(?:json)?\s*([\s\S]*?)\s*```", cleaned, flags=re.IGNORECASE)
    if fence_m:
        cleaned = fence_m.group(1).strip()
    start = cleaned.find("{")
    if start < 0:
        return None
    depth = 0
    in_str = False
    esc = False
    end = -1
    for pos in range(start, len(cleaned)):
        ch = cleaned[pos]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        else:
            if ch == '"':
                in_str = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    end = pos
                    break
    if end < 0:
        return None
    snippet = cleaned[start : end + 1]
    for cand in (snippet, re.sub(r",\s*([}\]])", r"\1", snippet)):
        try:
            obj = json.loads(cand)
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
    return None


def build_heuristic_plan(
    complexity_estimate: int,
    signals: Dict[str, Any],
    min_ctx: int = 4096,
    max_ctx_cap: int = 262144,
    route_source: str = "fallback",
) -> ContextPlan:
    """Deterministic mapping following the Orchestrator Decision Matrix."""
    score = max(1, min(10, int(complexity_estimate)))
    has_code = bool(signals.get("has_code_fence") or signals.get("has_code_kw"))
    has_att = bool(signals.get("has_attachments"))
    has_url = bool(signals.get("has_url"))
    has_repo = bool(signals.get("has_repo_audit"))

    if score <= 2:
        plan = ContextPlan(
            task_type="quick_qa",
            complexity_score=score,
            selected_tier_equivalent="Low",
            target_context_tokens=8192,
            allocation=AllocationBudget(15, 30, 10, 25, 20),
            retrieval_policy=RetrievalPolicy(4, False, 2, False),
            allow_lazy_escalation=False,
            reasoning_brief="Tugas ringan; konteks minimal 8K cukup dan hemat VRAM.",
            route_source=route_source,
        )
    elif score <= 5:
        plan = ContextPlan(
            task_type="brainstorming" if not has_code else "code_writing",
            complexity_score=score,
            selected_tier_equivalent="Medium",
            target_context_tokens=32768,
            allocation=AllocationBudget(10, 35, 15, 25, 15),
            retrieval_policy=RetrievalPolicy(10, True, 5, has_url),
            allow_lazy_escalation=True,
            reasoning_brief="Diskusi/tugas menengah; alokasi aman Medium (32K) dengan ringkasan riwayat dan Top-5 memori.",
            route_source=route_source,
        )
    elif score <= 8:
        task_t = "code_debugging" if has_code else ("document_analysis" if has_att else "deep_research")
        target = 131072 if (has_code or has_att) else 65536
        plan = ContextPlan(
            task_type=task_t,
            complexity_score=score,
            selected_tier_equivalent="High",
            target_context_tokens=target,
            allocation=AllocationBudget(5, 55, 10, 15, 15),
            retrieval_policy=RetrievalPolicy(6, True, 5, has_url),
            allow_lazy_escalation=True,
            reasoning_brief="Input memuat kode/log/dokumen teknis; memprioritaskan raw payload dan 6 turn terbaru.",
            route_source=route_source,
        )
    else:
        task_t = "repo_audit" if (has_repo or has_code) else "deep_research"
        plan = ContextPlan(
            task_type=task_t,
            complexity_score=score,
            selected_tier_equivalent="Ultra High",
            target_context_tokens=262144 if max_ctx_cap <= 262144 else min(500000, max_ctx_cap),
            allocation=AllocationBudget(5, 45, 15, 20, 15),
            retrieval_policy=RetrievalPolicy(12, True, 10, has_url or has_repo),
            allow_lazy_escalation=True,
            reasoning_brief="Audit repo atau riset besar; menaikkan kapasitas konteks dengan memori episodik & semantik penuh.",
            route_source=route_source,
        )

    plan.clamp_to_cap(min_ctx, max_ctx_cap)
    return plan


def plan_context(
    prompt: str,
    complexity_estimate: int,
    signals: Dict[str, Any],
    llm_fn: Optional[Callable[[str, str, int], str]] = None,
    min_ctx: int = 4096,
    max_ctx_cap: int = 262144,
    planner_max_tokens: int = 180,
) -> Tuple[ContextPlan, float, bool]:
    """
    Run Stage 2 Planner.
    Returns: (ContextPlan, elapsed_ms, fallback_used)
    """
    t0 = time.perf_counter()
    if llm_fn is None:
        plan = build_heuristic_plan(
            complexity_estimate=complexity_estimate,
            signals=signals,
            min_ctx=min_ctx,
            max_ctx_cap=max_ctx_cap,
            route_source="heuristic_planner",
        )
        return plan, round((time.perf_counter() - t0) * 1000.0, 3), False

    user_meta = json.dumps(
        {
            "prompt_preview": str(prompt or "")[:600],
            "char_len": signals.get("char_len", 0),
            "has_attachments": bool(signals.get("has_attachments")),
            "attachment_count": signals.get("attachment_count", 0),
            "has_code_fence": bool(signals.get("has_code_fence")),
            "has_code_kw": bool(signals.get("has_code_kw")),
            "has_url": bool(signals.get("has_url")),
            "has_past_ref": bool(signals.get("has_past_ref")),
            "heuristic_score": complexity_estimate,
            "min_ctx": min_ctx,
            "max_ctx_cap": max_ctx_cap,
        },
        ensure_ascii=False,
    )
    try:
        raw_out = llm_fn(PLANNER_SYSTEM_PROMPT, user_meta, int(planner_max_tokens))
        parsed = _extract_first_json_dict(raw_out)
        if not parsed:
            raise ValueError("Planner did not return valid JSON object")
        parsed["route_source"] = "planner"
        plan = ContextPlan.from_dict(parsed, min_ctx=min_ctx, max_ctx_cap=max_ctx_cap)
        return plan, round((time.perf_counter() - t0) * 1000.0, 3), False
    except Exception:
        # Safe fallback to Medium / heuristic budget (never crash request with 500)
        fallback = build_heuristic_plan(
            complexity_estimate=min(5, max(3, int(complexity_estimate))),
            signals=signals,
            min_ctx=min_ctx,
            max_ctx_cap=max_ctx_cap,
            route_source="fallback",
        )
        fallback.reasoning_brief = "Fallback aman ke profil Medium (JSON planner tidak valid atau timeout)."
        return fallback, round((time.perf_counter() - t0) * 1000.0, 3), True
