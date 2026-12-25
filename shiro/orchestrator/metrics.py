# -*- coding: utf-8 -*-
"""
Telemetry & JSONL trace recorder for ShiroHaru Orchestrator Context Management.
Keeps a bounded in-memory ring buffer for pipeline.html and appends to
logs/orchestrator_trace.jsonl (gitignored runtime artifact).
"""

import os
import json
import threading
from collections import deque
from datetime import datetime
from typing import List, Dict, Any

from shiro.orchestrator.schemas import OrchestratorMetrics


class OrchestratorMetricsStore:
    """Thread-safe metrics recorder & ring buffer."""

    def __init__(self, log_path: str = "logs/orchestrator_trace.jsonl", max_memory_items: int = 100):
        self.log_path = log_path
        self.max_memory_items = max(10, int(max_memory_items))
        self._lock = threading.Lock()
        self._items: deque = deque(maxlen=self.max_memory_items)

    def record(self, metrics: OrchestratorMetrics) -> Dict[str, Any]:
        if not metrics.timestamp:
            metrics.timestamp = datetime.now().isoformat()
        if metrics.tokens_allocated > 0:
            metrics.efficiency_pct = round(
                min(100.0, (metrics.tokens_used / float(metrics.tokens_allocated)) * 100.0), 1
            )
        rec = metrics.to_dict()
        with self._lock:
            self._items.append(rec)
            try:
                log_dir = os.path.dirname(self.log_path)
                if log_dir:
                    os.makedirs(log_dir, exist_ok=True)
                with open(self.log_path, "a", encoding="utf-8") as f:
                    f.write(json.dumps(rec, ensure_ascii=False) + "\n")
            except Exception:
                pass
        return rec

    def recent(self, limit: int = 20) -> List[Dict[str, Any]]:
        n = max(1, min(self.max_memory_items, int(limit)))
        with self._lock:
            return list(self._items)[-n:]

    def summary(self) -> Dict[str, Any]:
        with self._lock:
            items = list(self._items)
        if not items:
            return {
                "total_turns": 0,
                "fast_gate_pct": 0.0,
                "avg_overhead_ms": 0.0,
                "avg_efficiency_pct": 0.0,
                "total_escalations": 0,
                "fallback_count": 0,
            }
        total = len(items)
        fast_cnt = sum(1 for x in items if x.get("route_source") == "fast_gate")
        avg_oh = sum(float(x.get("total_overhead_ms", 0.0)) for x in items) / total
        avg_eff = sum(float(x.get("efficiency_pct", 0.0)) for x in items) / total
        esc_cnt = sum(int(x.get("escalations_count", 0)) for x in items)
        fb_cnt = sum(1 for x in items if x.get("fallback_used"))
        return {
            "total_turns": total,
            "fast_gate_pct": round((fast_cnt / float(total)) * 100.0, 1),
            "avg_overhead_ms": round(avg_oh, 2),
            "avg_efficiency_pct": round(avg_eff, 1),
            "total_escalations": esc_cnt,
            "fallback_count": fb_cnt,
        }
