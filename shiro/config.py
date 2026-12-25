# -*- coding: utf-8 -*-
"""
Global Configuration & Environment Setup for Shiro LLMA
"""

import os
import json
from pathlib import Path

# Base directories
BASE_DIR = Path(__file__).resolve().parent.parent

# Files & Storage Paths
MEMORY_FILE = os.environ.get("SHIRO_MEMORY_FILE", "ingatan_shiro.json")
WORLD_FILE = os.environ.get("SHIRO_WORLD_FILE", "isekai_world.json")
PROFILE_DIR = os.environ.get("SHIRO_PROFILE_DIR", "profile")
MODEL_DIR = os.environ.get("SHIRO_MODEL_DIR", "model")
MODEL_CONFIG_FILE = os.environ.get("SHIRO_MODEL_CONFIG", "model_config.json")
API_KEY_FILE = os.environ.get("SHIRO_API_KEY_FILE", "api_key.json")
AGENT_SETTINGS_FILE = os.environ.get("SHIRO_AGENT_SETTINGS_FILE", "agent_settings.json")
TRAINING_DIR = os.environ.get("SHIRO_TRAINING_DIR", "training_data")
MEMORY_TEMPLATE_FILE = str(BASE_DIR / "data" / "templates" / "ingatan_shiro.template.json")
ORCHESTRATOR_DEFAULTS_FILE = str(BASE_DIR / "data" / "templates" / "orchestrator_defaults.json")
ORCHESTRATOR_TRACE_LOG = os.environ.get("SHIRO_ORCHESTRATOR_TRACE_LOG", str(BASE_DIR / "logs" / "orchestrator_trace.jsonl"))


def load_orchestrator_config() -> dict:
    """Load centralized Orchestrator Context Management settings (defaults + model_config.json overrides)."""
    cfg: dict = {
        "enabled": True,
        "min_ctx": 4096,
        "default_max_ctx_cap": 262144,
        "hard_max_ctx": 1000000,
        "fast_gate_bypass_score": 2,
        "planner_timeout_ms": 2500,
        "planner_max_tokens": 180,
        "max_escalations": 2,
        "async_summary_threshold_turns": 16,
        "default_memory_top_k": 5,
        "allowed_caps": [
            {"id": "64k", "label": "64K", "tokens": 65536},
            {"id": "128k", "label": "128K", "tokens": 131072},
            {"id": "256k", "label": "256K", "tokens": 262144},
            {"id": "500k", "label": "500K", "tokens": 500000},
            {"id": "unlimited", "label": "Unlimited", "tokens": 1000000},
        ],
        "trace_log_path": ORCHESTRATOR_TRACE_LOG,
        "trace_max_memory_items": 100,
    }
    try:
        if os.path.exists(ORCHESTRATOR_DEFAULTS_FILE):
            with open(ORCHESTRATOR_DEFAULTS_FILE, "r", encoding="utf-8") as f:
                loaded = json.load(f)
                if isinstance(loaded, dict):
                    cfg.update(loaded)
    except Exception:
        pass
    try:
        if os.path.exists(MODEL_CONFIG_FILE):
            with open(MODEL_CONFIG_FILE, "r", encoding="utf-8") as f:
                mc = json.load(f)
                if isinstance(mc, dict) and isinstance(mc.get("orchestrator"), dict):
                    cfg.update(mc["orchestrator"])
    except Exception:
        pass
    cfg["min_ctx"] = max(2048, int(cfg.get("min_ctx", 4096)))
    cfg["hard_max_ctx"] = max(cfg["min_ctx"], int(cfg.get("hard_max_ctx", 1000000)))
    cfg["default_max_ctx_cap"] = max(cfg["min_ctx"], min(cfg["hard_max_ctx"], int(cfg.get("default_max_ctx_cap", 262144))))
    cfg["max_escalations"] = max(0, min(5, int(cfg.get("max_escalations", 2))))
    cfg["planner_timeout_ms"] = max(200, int(cfg.get("planner_timeout_ms", 2500)))
    cfg["planner_max_tokens"] = max(64, int(cfg.get("planner_max_tokens", 180)))
    cfg["default_memory_top_k"] = max(1, min(30, int(cfg.get("default_memory_top_k", 5))))
    cfg["async_summary_threshold_turns"] = max(4, int(cfg.get("async_summary_threshold_turns", 16)))
    return cfg

# Model & Context Parameters
CONTEXT_SIZE = int(os.environ.get("SHIRO_CONTEXT_SIZE", "16384"))
DEFAULT_TEMPERATURE = float(os.environ.get("SHIRO_TEMPERATURE", "0.55"))
DEFAULT_TOP_P = float(os.environ.get("SHIRO_TOP_P", "0.9"))
DEFAULT_MAX_TOKENS = int(os.environ.get("SHIRO_MAX_TOKENS", "8192"))

# Google Drive Automatic Detection (Google Colab)
DRIVE_DIR = os.environ.get("SHIRO_DRIVE_DIR")
if not DRIVE_DIR and os.path.exists("/content/drive/MyDrive/Shiro_Memory"):
    DRIVE_DIR = "/content/drive/MyDrive/Shiro_Memory"
