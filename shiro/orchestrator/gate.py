# -*- coding: utf-8 -*-
"""
Layer 1, Stage 1 — Fast Heuristic & Semantic Gate (< 10 ms, zero LLM calls).
Bypasses the Stage 2 Planner for casual greetings and short simple Q&A,
while escalating complex code/debug/document/research prompts cleanly.
"""

import re
import time
from dataclasses import dataclass, field
from typing import List, Optional, Dict, Any

from shiro.orchestrator.schemas import AllocationBudget, RetrievalPolicy, ContextPlan

_GREETING_RE = re.compile(
    r"^\s*(?:hai+|halo+|hello+|hi+|hey+|pagi+|siang+|sore+|malam+|yo+|tes+|test+|ping+|"
    r"apa\s+kabar|makasih|terima\s+kasih|thanks?|ok(?:e|ay)?|siap|mantap|bagus|sip|"
    r"good\s+(?:morning|afternoon|evening|night)|selamat\s+(?:pagi|siang|sore|malam))"
    r"(?:\s+(?:shiro(?:haru)?|kak(?:ak)?|bro|min|bot))?"
    r"[\s!.,?~😊😄]*$",
    re.IGNORECASE,
)

_CODE_FENCE_RE = re.compile(r"```|~~~")
_CODE_KEYWORD_RE = re.compile(
    r"\b(?:traceback|exception|stack\s*trace|syntaxerror|typeerror|valueerror|keyerror|"
    r"attributeerror|importerror|def\s+\w+\(|class\s+\w+|function\s+\w+\(|const\s+\w+\s*=|"
    r"import\s+\w+|from\s+\w+\s+import|select\s+.+\s+from|bug|debug|refactor|error\s+log|"
    r"compile|build\s+fail|npm\s+run|pytest|unittest|git\s+diff|patch|regex|api\s+endpoint)\b",
    re.IGNORECASE,
)
_URL_RE = re.compile(r"https?://\S+", re.IGNORECASE)
_PAST_REF_RE = re.compile(
    r"\b(?:kemarin|tadi|sebelumnya|barusan|yang\s+tadi|lanjutkan|lanjutin|teruskan|"
    r"ingat\s+gak|ingat\s+nggak|file\s+tadi|earlier|yesterday|previous(?:ly)?|continue|"
    r"resume|last\s+time)\b",
    re.IGNORECASE,
)
_REPO_AUDIT_RE = re.compile(
    r"\b(?:audit|seluruh\s+repo|semua\s+file|arsitektur|architecture|full\s+review|"
    r"deep\s+research|riset\s+mendalam|analisis\s+menyeluruh|migrasi|benchmark|"
    r"security\s+audit|entire\s+codebase)\b",
    re.IGNORECASE,
)
_TOPIC_SHIFT_RE = re.compile(
    r"\b(?:ganti\s+topik|ngomong-ngomong|btw|omong-omong|sekarang\s+bahas|change\s+topic|"
    r"new\s+topic|beralih\s+ke)\b",
    re.IGNORECASE,
)


@dataclass
class GateResult:
    """Output of Stage 1 Fast Heuristic Gate."""
    needs_planner: bool
    complexity_estimate: int
    fast_plan: Optional[ContextPlan] = None
    signals: Dict[str, Any] = field(default_factory=dict)
    elapsed_ms: float = 0.0
    reasons: List[str] = field(default_factory=list)


def evaluate_fast_gate(
    prompt: str,
    has_attachments: bool = False,
    attachment_count: int = 0,
    history_turns: int = 0,
    history_chars: int = 0,
    min_ctx: int = 4096,
    max_ctx_cap: int = 262144,
    bypass_score: int = 2,
) -> GateResult:
    """Evaluate prompt heuristics in < 10 ms without invoking any LLM."""
    t0 = time.perf_counter()
    text = str(prompt or "").strip()
    char_len = len(text)
    word_count = len(text.split()) if text else 0

    has_code_fence = bool(_CODE_FENCE_RE.search(text))
    has_code_kw = bool(_CODE_KEYWORD_RE.search(text))
    has_url = bool(_URL_RE.search(text))
    has_past_ref = bool(_PAST_REF_RE.search(text))
    has_repo_audit = bool(_REPO_AUDIT_RE.search(text))
    has_topic_shift = bool(_TOPIC_SHIFT_RE.search(text))
    is_greeting = bool(char_len <= 48 and _GREETING_RE.match(text))

    signals = {
        "char_len": char_len,
        "word_count": word_count,
        "has_attachments": bool(has_attachments or attachment_count > 0),
        "attachment_count": int(attachment_count),
        "has_code_fence": has_code_fence,
        "has_code_kw": has_code_kw,
        "has_url": has_url,
        "has_past_ref": has_past_ref,
        "has_repo_audit": has_repo_audit,
        "has_topic_shift": has_topic_shift,
        "is_greeting": is_greeting,
        "history_turns": int(history_turns),
        "history_chars": int(history_chars),
    }

    reasons: List[str] = []
    score = 1

    # Pure greeting or ultra-short acknowledgement -> immediate bypass
    if is_greeting and not signals["has_attachments"] and not has_code_fence and not has_url:
        reasons.append("greeting_bypass")
        plan = ContextPlan(
            task_type="greeting_or_casual",
            complexity_score=1,
            selected_tier_equivalent="Low",
            target_context_tokens=4096,
            allocation=AllocationBudget(
                system_persona_pct=20,
                active_files_and_prompt_pct=25,
                semantic_memory_pct=10,
                history_window_pct=25,
                thinking_and_output_reserve_pct=20,
            ),
            retrieval_policy=RetrievalPolicy(
                history_raw_turns=4,
                use_rolling_summary=False,
                memory_top_k=0,
                enable_web_reader=False,
            ),
            allow_lazy_escalation=False,
            reasoning_brief="Sapaan atau pesan ringan terdeteksi; memakai alokasi konteks minimal (4K) tanpa Planner.",
            route_source="fast_gate",
        )
        plan.clamp_to_cap(min_ctx, max_ctx_cap)
        return GateResult(
            needs_planner=False,
            complexity_estimate=1,
            fast_plan=plan,
            signals=signals,
            elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 3),
            reasons=reasons,
        )

    # Heuristic complexity scoring (1..10)
    if char_len >= 6000:
        score += 5
        reasons.append("very_long_prompt")
    elif char_len >= 2000:
        score += 3
        reasons.append("long_prompt")
    elif char_len >= 400:
        score += 1
        reasons.append("medium_prompt")

    if signals["has_attachments"]:
        score += 3
        reasons.append("has_attachments")
    if has_code_fence:
        score += 3
        reasons.append("code_fence")
    if has_code_kw:
        score += 2
        reasons.append("code_or_debug_keywords")
    if has_url:
        score += 2
        reasons.append("contains_url")
    if has_past_ref:
        if history_turns >= 2 or history_chars >= 2000:
            score += 3
            reasons.append("continuation_with_history")
        else:
            score += 1
            reasons.append("past_reference")
    if has_repo_audit:
        score += 4
        reasons.append("repo_audit_or_research")
    if has_topic_shift:
        reasons.append("topic_shift")

    score = max(1, min(10, score))

    # Simple short Q&A bypass when score <= bypass_score
    if score <= bypass_score and word_count <= 28 and not signals["has_attachments"] and not has_code_fence and not has_url:
        reasons.append("simple_qa_bypass")
        target = 4096 if word_count <= 10 else 8192
        plan = ContextPlan(
            task_type="quick_qa",
            complexity_score=score,
            selected_tier_equivalent="Low",
            target_context_tokens=target,
            allocation=AllocationBudget(
                system_persona_pct=15,
                active_files_and_prompt_pct=30,
                semantic_memory_pct=10,
                history_window_pct=25,
                thinking_and_output_reserve_pct=20,
            ),
            retrieval_policy=RetrievalPolicy(
                history_raw_turns=4,
                use_rolling_summary=False,
                memory_top_k=0 if score == 1 else 2,
                enable_web_reader=False,
            ),
            allow_lazy_escalation=False,
            reasoning_brief="Pertanyaan singkat & ringan; menggunakan jalur cepat Fast Gate (4K–8K) tanpa memanggil Planner.",
            route_source="fast_gate",
        )
        plan.clamp_to_cap(min_ctx, max_ctx_cap)
        return GateResult(
            needs_planner=False,
            complexity_estimate=score,
            fast_plan=plan,
            signals=signals,
            elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 3),
            reasons=reasons,
        )

    # Complex / ambiguous request -> hand off to Stage 2 Planner
    return GateResult(
        needs_planner=True,
        complexity_estimate=score,
        fast_plan=None,
        signals=signals,
        elapsed_ms=round((time.perf_counter() - t0) * 1000.0, 3),
        reasons=reasons,
    )
