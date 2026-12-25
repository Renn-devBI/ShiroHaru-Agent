# -*- coding: utf-8 -*-
"""
Layer 2 — Priority-Weighted Context Packer.
Packs system/persona, active task payload, semantic/episodic memory,
rolling summary + raw recent history, and reserves output/thinking space
strictly within target_context_tokens and max_ctx_cap.
"""

import time
from dataclasses import dataclass, field
from typing import List, Dict, Any, Optional

from shiro.orchestrator.schemas import ContextPlan


def estimate_tokens_fast(text: str) -> int:
    """Fast token estimate safe for both prose and code (~3.3 chars/token)."""
    if not text:
        return 0
    s = str(text)
    return max(1, int(round(len(s) / 3.3)))


def trim_to_tokens(text: str, max_tokens: int) -> str:
    if not text or max_tokens <= 0:
        return ""
    est = estimate_tokens_fast(text)
    if est <= max_tokens:
        return text
    char_limit = max(64, int(max_tokens * 3.1))
    suffix = "\n... [dipadatkan sesuai budget konteks]"
    if len(text) <= char_limit:
        return text
    return text[: max(32, char_limit - len(suffix))].rstrip() + suffix


@dataclass
class PackedContext:
    """Result of Priority-Weighted Context Packing."""
    system_prompt: str
    active_task: str
    memory_snippets: List[str] = field(default_factory=list)
    rolling_summary: str = ""
    history_messages: List[Dict[str, str]] = field(default_factory=list)
    output_reserve_tokens: int = 2048
    component_tokens: Dict[str, int] = field(default_factory=dict)
    total_tokens_used: int = 0
    total_tokens_allocated: int = 0
    packer_ms: float = 0.0

    def to_dict(self) -> Dict[str, Any]:
        return {
            "component_tokens": self.component_tokens,
            "total_tokens_used": self.total_tokens_used,
            "total_tokens_allocated": self.total_tokens_allocated,
            "output_reserve_tokens": self.output_reserve_tokens,
            "memory_count": len(self.memory_snippets),
            "history_turns": len(self.history_messages),
            "has_rolling_summary": bool(self.rolling_summary),
            "packer_ms": self.packer_ms,
        }


def pack_context(
    plan: ContextPlan,
    system_prompt: str,
    active_task: str,
    history_messages: Optional[List[Dict[str, Any]]] = None,
    memory_manager: Any = None,
    rolling_summary: str = "",
    max_ctx_cap: int = 262144,
) -> PackedContext:
    """Pack components strictly according to priority weights and token budgets."""
    t0 = time.perf_counter()
    effective_target = min(int(plan.target_context_tokens), max(4096, int(max_ctx_cap)))
    budgets = plan.allocation.to_tokens(effective_target)

    # 1. System & Persona Core (Mandatory / Fixed priority)
    sys_budget = max(256, budgets["system_persona"])
    packed_sys = trim_to_tokens(str(system_prompt or ""), sys_budget)
    sys_used = estimate_tokens_fast(packed_sys)

    # 2. Output & Thinking Reserve (Mandatory reserve)
    out_reserve = max(512, budgets["thinking_and_output_reserve"])

    # 3. Active Task Payload (Raw code, logs, current prompt)
    task_budget = max(512, budgets["active_files_and_prompt"])
    packed_task = trim_to_tokens(str(active_task or ""), task_budget)
    task_used = estimate_tokens_fast(packed_task)

    # 4. Semantic & Episodic Memory (top_k relevance x recency decay)
    mem_budget = budgets["semantic_memory"]
    mem_top_k = plan.retrieval_policy.memory_top_k
    mem_snippets: List[str] = []
    mem_used = 0
    if mem_top_k > 0 and mem_budget > 32 and memory_manager is not None:
        raw_items: List[str] = []
        if hasattr(memory_manager, "retrieve_relevant_facts"):
            try:
                retrieved = memory_manager.retrieve_relevant_facts(
                    query=str(active_task or ""),
                    top_k=mem_top_k,
                )
                for it in (retrieved or []):
                    if isinstance(it, dict):
                        txt = it.get("text") or f"{it.get('subject', '')} {it.get('predicate', '')} {it.get('object', '')}".strip()
                    else:
                        txt = str(it).strip()
                    if txt:
                        raw_items.append(txt)
            except Exception:
                raw_items = []
        for snip in raw_items[:mem_top_k]:
            tk = estimate_tokens_fast(snip)
            if mem_used + tk > mem_budget:
                break
            mem_snippets.append(snip)
            mem_used += tk

    # 5. Conversation History (Raw recent turns + optional rolling summary)
    hist_budget = max(0, budgets["history_window"])
    # Borrow unused slack from task/memory only when safe inside effective_target
    remaining_global = max(0, effective_target - sys_used - task_used - mem_used - out_reserve)
    hist_budget = min(max(hist_budget, 0), remaining_global)

    summary_text = ""
    hist_used = 0
    if plan.retrieval_policy.use_rolling_summary and rolling_summary and hist_budget >= 64:
        summary_cap = max(64, int(hist_budget * 0.35))
        summary_text = trim_to_tokens(str(rolling_summary), summary_cap)
        hist_used += estimate_tokens_fast(summary_text)

    packed_hist: List[Dict[str, str]] = []
    raw_hist = list(history_messages or [])
    if raw_hist and hist_budget > hist_used:
        keep_limit = max(1, int(plan.retrieval_policy.history_raw_turns))
        tail = raw_hist[-keep_limit:]
        selected_rev: List[Dict[str, str]] = []
        for msg in reversed(tail):
            if not isinstance(msg, dict):
                continue
            role = str(msg.get("role") or "user")
            content = str(msg.get("content") or "")
            if not content:
                continue
            tk = estimate_tokens_fast(content) + 4
            if hist_used + tk > hist_budget:
                if not selected_rev:
                    leftover = max(32, hist_budget - hist_used - 4)
                    selected_rev.append({"role": role, "content": trim_to_tokens(content, leftover)})
                    hist_used += estimate_tokens_fast(selected_rev[-1]["content"]) + 4
                break
            selected_rev.append({"role": role, "content": content})
            hist_used += tk
        selected_rev.reverse()
        packed_hist = selected_rev

    total_used = sys_used + task_used + mem_used + hist_used
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 3)

    return PackedContext(
        system_prompt=packed_sys,
        active_task=packed_task,
        memory_snippets=mem_snippets,
        rolling_summary=summary_text,
        history_messages=packed_hist,
        output_reserve_tokens=out_reserve,
        component_tokens={
            "system_persona": sys_used,
            "active_task": task_used,
            "semantic_memory": mem_used,
            "history_window": hist_used,
            "output_reserve": out_reserve,
        },
        total_tokens_used=total_used,
        total_tokens_allocated=effective_target,
        packer_ms=elapsed_ms,
    )
