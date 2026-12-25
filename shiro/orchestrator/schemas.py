# -*- coding: utf-8 -*-
"""
Strict data contracts for ShiroHaru Orchestrator Context Management.
Validates allocation budgets (always summing to 100%) and JSON serialization.
"""

from dataclasses import dataclass, field, asdict
from typing import Dict, Any, List, Optional


VALID_TASK_TYPES = (
    "greeting_or_casual",
    "quick_qa",
    "general_discussion",
    "brainstorming",
    "code_writing",
    "code_debugging",
    "document_analysis",
    "repo_audit",
    "deep_research",
)

VALID_TIER_EQUIVALENTS = ("Low", "Medium", "High", "Extra High", "Ultra High")

VALID_ESCALATION_SCOPES = ("memory", "history", "web", "file")

TIER_TO_TARGET_TOKENS = {
    "Low": 8192,
    "Medium": 32768,
    "High": 131072,
    "Extra High": 262144,
    "Ultra High": 500000,
}


@dataclass
class AllocationBudget:
    """Percentage allocation of target context window (always sums to 100)."""
    system_persona_pct: int = 10
    active_files_and_prompt_pct: int = 35
    semantic_memory_pct: int = 15
    history_window_pct: int = 25
    thinking_and_output_reserve_pct: int = 15

    def __post_init__(self) -> None:
        self.normalize()

    def normalize(self) -> None:
        fields = [
            "system_persona_pct",
            "active_files_and_prompt_pct",
            "semantic_memory_pct",
            "history_window_pct",
            "thinking_and_output_reserve_pct",
        ]
        vals = [max(0, int(getattr(self, f))) for f in fields]
        total = sum(vals)
        if total <= 0:
            vals = [10, 35, 15, 25, 15]
            total = 100
        if total != 100:
            # Scale proportionally and adjust largest slot so sum is strictly 100
            scaled = [int(round(v * 100.0 / total)) for v in vals]
            diff = 100 - sum(scaled)
            if diff != 0:
                max_idx = max(range(len(scaled)), key=lambda i: scaled[i])
                scaled[max_idx] = max(0, scaled[max_idx] + diff)
            vals = scaled
        for f, v in zip(fields, vals):
            setattr(self, f, v)

    def to_tokens(self, target_context_tokens: int) -> Dict[str, int]:
        total = max(2048, int(target_context_tokens))
        return {
            "system_persona": int(total * self.system_persona_pct / 100),
            "active_files_and_prompt": int(total * self.active_files_and_prompt_pct / 100),
            "semantic_memory": int(total * self.semantic_memory_pct / 100),
            "history_window": int(total * self.history_window_pct / 100),
            "thinking_and_output_reserve": int(total * self.thinking_and_output_reserve_pct / 100),
        }

    def to_dict(self) -> Dict[str, int]:
        return asdict(self)

    @classmethod
    def from_dict(cls, raw: Optional[Dict[str, Any]]) -> "AllocationBudget":
        if not isinstance(raw, dict):
            return cls()
        return cls(
            system_persona_pct=int(raw.get("system_persona_pct", 10)),
            active_files_and_prompt_pct=int(raw.get("active_files_and_prompt_pct", 35)),
            semantic_memory_pct=int(raw.get("semantic_memory_pct", 15)),
            history_window_pct=int(raw.get("history_window_pct", 25)),
            thinking_and_output_reserve_pct=int(raw.get("thinking_and_output_reserve_pct", 15)),
        )


@dataclass
class RetrievalPolicy:
    """Memory and history retrieval knobs determined per-turn."""
    history_raw_turns: int = 8
    use_rolling_summary: bool = True
    memory_top_k: int = 5
    enable_web_reader: bool = False

    def __post_init__(self) -> None:
        self.history_raw_turns = max(1, min(128, int(self.history_raw_turns)))
        self.use_rolling_summary = bool(self.use_rolling_summary)
        self.memory_top_k = max(0, min(50, int(self.memory_top_k)))
        self.enable_web_reader = bool(self.enable_web_reader)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, raw: Optional[Dict[str, Any]]) -> "RetrievalPolicy":
        if not isinstance(raw, dict):
            return cls()
        return cls(
            history_raw_turns=int(raw.get("history_raw_turns", 8)),
            use_rolling_summary=bool(raw.get("use_rolling_summary", True)),
            memory_top_k=int(raw.get("memory_top_k", 5)),
            enable_web_reader=bool(raw.get("enable_web_reader", False)),
        )


@dataclass
class EscalationRequest:
    """Internal request emitted when the model needs additional context."""
    scope: str = "memory"
    budget_upgrade: str = "High"
    reason: str = ""

    def __post_init__(self) -> None:
        sc = str(self.scope or "memory").strip().lower()
        self.scope = sc if sc in VALID_ESCALATION_SCOPES else "memory"
        up = str(self.budget_upgrade or "High").strip().title()
        if up == "Extra_High":
            up = "Extra High"
        elif up == "Ultra_High":
            up = "Ultra High"
        self.budget_upgrade = up if up in VALID_TIER_EQUIVALENTS else "High"
        self.reason = str(self.reason or "")[:240]

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class ContextPlan:
    """Decision contract produced by Fast Gate or Lightweight Planner."""
    task_type: str = "general_discussion"
    complexity_score: int = 4
    selected_tier_equivalent: str = "Medium"
    target_context_tokens: int = 32768
    allocation: AllocationBudget = field(default_factory=AllocationBudget)
    retrieval_policy: RetrievalPolicy = field(default_factory=RetrievalPolicy)
    allow_lazy_escalation: bool = True
    reasoning_brief: str = ""
    route_source: str = "fast_gate"  # fast_gate | planner | fallback | escalated

    def __post_init__(self) -> None:
        tt = str(self.task_type or "general_discussion").strip().lower()
        self.task_type = tt if tt in VALID_TASK_TYPES else "general_discussion"
        self.complexity_score = max(1, min(10, int(self.complexity_score)))
        te = str(self.selected_tier_equivalent or "Medium").strip()
        if te.lower() in ("extra_high", "extra high"):
            te = "Extra High"
        elif te.lower() in ("ultra_high", "ultra high"):
            te = "Ultra High"
        else:
            te = te.title()
        self.selected_tier_equivalent = te if te in VALID_TIER_EQUIVALENTS else "Medium"
        self.target_context_tokens = max(4096, min(1000000, int(self.target_context_tokens)))
        if not isinstance(self.allocation, AllocationBudget):
            self.allocation = AllocationBudget.from_dict(self.allocation)
        else:
            self.allocation.normalize()
        if not isinstance(self.retrieval_policy, RetrievalPolicy):
            self.retrieval_policy = RetrievalPolicy.from_dict(self.retrieval_policy)
        self.allow_lazy_escalation = bool(self.allow_lazy_escalation)
        self.reasoning_brief = str(self.reasoning_brief or "").strip()[:400]

    def clamp_to_cap(self, min_ctx: int, max_ctx_cap: int) -> None:
        lo = max(2048, int(min_ctx))
        hi = max(lo, int(max_ctx_cap))
        self.target_context_tokens = max(lo, min(hi, int(self.target_context_tokens)))

    def format_badge_label(self) -> str:
        tok = self.target_context_tokens
        if tok >= 1000000:
            size_lbl = "1M"
        elif tok >= 1000:
            size_lbl = f"{int(round(tok / 1024.0))}K"
        else:
            size_lbl = str(tok)
        mode_map = {
            "greeting_or_casual": "Casual",
            "quick_qa": "Quick Q&A",
            "general_discussion": "Chat",
            "brainstorming": "Brainstorm",
            "code_writing": "Code",
            "code_debugging": "Debug",
            "document_analysis": "Doc Analysis",
            "repo_audit": "Repo Audit",
            "deep_research": "Research",
        }
        mode_lbl = mode_map.get(self.task_type, "Auto")
        top_k = self.retrieval_policy.memory_top_k
        mem_lbl = f"Memory Top-{top_k}" if top_k > 0 else "Core Memory"
        return f"Auto-Context: {size_lbl} · {mode_lbl} · {mem_lbl}"

    def to_dict(self) -> Dict[str, Any]:
        return {
            "task_type": self.task_type,
            "complexity_score": self.complexity_score,
            "selected_tier_equivalent": self.selected_tier_equivalent,
            "target_context_tokens": self.target_context_tokens,
            "allocation": self.allocation.to_dict(),
            "retrieval_policy": self.retrieval_policy.to_dict(),
            "allow_lazy_escalation": self.allow_lazy_escalation,
            "reasoning_brief": self.reasoning_brief,
            "route_source": self.route_source,
            "badge_label": self.format_badge_label(),
        }

    @classmethod
    def from_dict(cls, raw: Dict[str, Any], min_ctx: int = 4096, max_ctx_cap: int = 1000000) -> "ContextPlan":
        plan = cls(
            task_type=raw.get("task_type", "general_discussion"),
            complexity_score=int(raw.get("complexity_score", 4)),
            selected_tier_equivalent=raw.get("selected_tier_equivalent", "Medium"),
            target_context_tokens=int(raw.get("target_context_tokens", 32768)),
            allocation=AllocationBudget.from_dict(raw.get("allocation")),
            retrieval_policy=RetrievalPolicy.from_dict(raw.get("retrieval_policy")),
            allow_lazy_escalation=bool(raw.get("allow_lazy_escalation", True)),
            reasoning_brief=str(raw.get("reasoning_brief", "")),
            route_source=str(raw.get("route_source", "planner")),
        )
        plan.clamp_to_cap(min_ctx, max_ctx_cap)
        return plan


@dataclass
class OrchestratorMetrics:
    """Telemetry record captured per turn for pipeline.html and JSONL logs."""
    timestamp: str = ""
    session_id: str = "default"
    stage_path: List[str] = field(default_factory=list)
    gate_ms: float = 0.0
    planner_ms: float = 0.0
    packer_ms: float = 0.0
    escalator_ms: float = 0.0
    total_overhead_ms: float = 0.0
    tokens_allocated: int = 0
    tokens_used: int = 0
    max_ctx_cap: int = 262144
    efficiency_pct: float = 0.0
    escalations_count: int = 0
    fallback_used: bool = False
    task_type: str = "general_discussion"
    complexity_score: int = 1
    route_source: str = "fast_gate"
    reasoning_brief: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)
