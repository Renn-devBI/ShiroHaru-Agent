# -*- coding: utf-8 -*-
"""
ShiroHaru Multi-Provider API Key Gateway
Mendukung 3 provider utama secara seragam untuk Chat maupun Autonomous Agent:
1. Sandbase AI
2. Google AI Studio (mendukung seluruh versi model Gemini secara dinamis)
3. ShiroHaru-KEY (API Key Utama untuk ShiroHaru Cloud Engine)
"""

import os
import json
import time
import threading
import urllib.request
import urllib.error
from typing import Dict, Any, List, Optional, Generator

from shiro.google_auth import _get_app_data_dir

PROVIDERS_CONFIG_FILE = os.path.join(_get_app_data_dir(), "providers_config.json")
_cfg_lock = threading.Lock()

DEFAULT_GEMINI_MODELS = [
    "gemini-3.8-flash",
    "gemini-2.5-flash",
    "gemini-2.5-pro",
    "gemini-2.5-flash-lite",
]

DEFAULT_PROVIDERS_CONFIG: Dict[str, Any] = {
    "active_provider": "local",  # "local" | "sandbase" | "google_studio" | "shiroharu_key"
    "sandbase": {
        "api_key": "",
        "base_url": "https://api.sandbase.ai/v1",
        "model": "sandbase-pro",
        "display_name": "ShiroHaru-Lyra",
    },
    "google_studio": {
        "api_key": "",
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "model": "gemini-3.8-flash",
        "custom_model": "",
        "auto_switch_model": True,
    },
    "shiroharu_key": {
        "api_key": "",
        "endpoint_url": "",
        "model": "ShiroHaru-Lyra-Agent",
    },
}


def _mask_key(val: str) -> str:
    s = (val or "").strip()
    if not s:
        return ""
    if len(s) <= 8:
        return "*" * len(s)
    return s[:4] + "..." + s[-4:]


def load_providers_config() -> Dict[str, Any]:
    cfg = json.loads(json.dumps(DEFAULT_PROVIDERS_CONFIG))
    if os.path.exists(PROVIDERS_CONFIG_FILE):
        try:
            with open(PROVIDERS_CONFIG_FILE, "r", encoding="utf-8") as f:
                saved = json.load(f)
            if isinstance(saved, dict):
                if saved.get("active_provider") in ("local", "sandbase", "google_studio", "shiroharu_key"):
                    cfg["active_provider"] = saved["active_provider"]
                for k in ("sandbase", "google_studio", "shiroharu_key"):
                    if isinstance(saved.get(k), dict):
                        cfg[k].update({sk: sv for sk, sv in saved[k].items() if sv is not None})
        except Exception:
            pass
    return cfg


def save_providers_config(updates: Dict[str, Any]) -> Dict[str, Any]:
    with _cfg_lock:
        cfg = load_providers_config()
        if isinstance(updates, dict):
            ap = updates.get("active_provider")
            if ap in ("local", "sandbase", "google_studio", "shiroharu_key"):
                cfg["active_provider"] = ap
            for k in ("sandbase", "google_studio", "shiroharu_key"):
                if isinstance(updates.get(k), dict):
                    for sk, sv in updates[k].items():
                        if sv is None:
                            continue
                        sval = str(sv).strip()
                        # Jangan menimpa API key asli jika UI mengirim string masked
                        if sk == "api_key" and "..." in sval and sval.startswith(cfg[k].get("api_key", "")[:4]):
                            continue
                        cfg[k][sk] = sval
        os.makedirs(os.path.dirname(PROVIDERS_CONFIG_FILE), exist_ok=True)
        with open(PROVIDERS_CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(cfg, f, ensure_ascii=False, indent=2)
    return get_public_providers_config()


def get_public_providers_config() -> Dict[str, Any]:
    cfg = load_providers_config()
    out: Dict[str, Any] = {
        "active_provider": cfg["active_provider"],
        "gemini_suggested_models": DEFAULT_GEMINI_MODELS,
    }
    for k in ("sandbase", "google_studio", "shiroharu_key"):
        block = dict(cfg[k])
        raw_key = block.get("api_key", "")
        block["has_api_key"] = bool(raw_key)
        block["api_key_masked"] = _mask_key(raw_key)
        block.pop("api_key", None)
        out[k] = block
    return out


def fetch_gemini_available_models(api_key: Optional[str] = None) -> List[str]:
    """Mengambil daftar semua versi model Gemini yang didukung oleh kunci Google AI Studio."""
    cfg = load_providers_config()
    key = (api_key or cfg["google_studio"].get("api_key") or "").strip()
    if not key:
        return list(DEFAULT_GEMINI_MODELS)
    url = f"https://generativelanguage.googleapis.com/v1beta/models?key={key}"
    try:
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=12) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        models = []
        for item in data.get("models", []):
            methods = item.get("supportedGenerationMethods") or []
            name = (item.get("name") or "").replace("models/", "").strip()
            if name and "gemini" in name.lower() and ("generateContent" in methods or not methods):
                models.append(name)
        if models:
            for d in DEFAULT_GEMINI_MODELS:
                if d not in models:
                    models.append(d)
            return models
    except Exception:
        pass
    return list(DEFAULT_GEMINI_MODELS)


def resolve_active_external_spec(provider_override: Optional[str] = None) -> Optional[Dict[str, str]]:
    cfg = load_providers_config()
    prov = provider_override or cfg.get("active_provider", "local")
    if prov == "local":
        return None
    if prov == "sandbase":
        c = cfg["sandbase"]
        if not c.get("api_key"):
            return None
        return {
            "provider": "sandbase",
            "api_key": c["api_key"],
            "base_url": (c.get("base_url") or "https://api.sandbase.ai/v1").rstrip("/"),
            "model": c.get("model") or "sandbase-pro",
            "display_name": "ShiroHaru-Lyra",
        }
    if prov == "google_studio":
        c = cfg["google_studio"]
        if not c.get("api_key"):
            return None
        chosen = (c.get("custom_model") or c.get("model") or "gemini-3.8-flash").strip()
        return {
            "provider": "google_studio",
            "api_key": c["api_key"],
            "base_url": (c.get("base_url") or "https://generativelanguage.googleapis.com/v1beta/openai").rstrip("/"),
            "model": chosen,
            "display_name": f"ShiroHaru-Lyra ({chosen})",
        }
    if prov == "shiroharu_key":
        c = cfg["shiroharu_key"]
        endpoint = (c.get("endpoint_url") or "").strip().rstrip("/")
        if not c.get("api_key") or not endpoint:
            return None
        if not endpoint.endswith(("/v1", "/v2", "/v3", "/chat/completions")):
            endpoint = f"{endpoint}/v1"
        return {
            "provider": "shiroharu_key",
            "api_key": c["api_key"],
            "base_url": endpoint,
            "model": c.get("model") or "ShiroHaru-Lyra-Agent",
            "display_name": "ShiroHaru-Lyra-Agent",
        }
    return None


def test_provider_connection(provider_id: str, payload: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    cfg = load_providers_config()
    block = dict(cfg.get(provider_id, {}))
    if isinstance(payload, dict):
        for k, v in payload.items():
            if v is not None and str(v).strip() and not (k == "api_key" and "..." in str(v)):
                block[k] = str(v).strip()

    api_key = (block.get("api_key") or "").strip()
    if not api_key:
        return {"success": False, "error": "API Key wajib diisi."}

    t0 = time.perf_counter()
    try:
        if provider_id == "google_studio":
            models = fetch_gemini_available_models(api_key)
            lat = round((time.perf_counter() - t0) * 1000)
            return {"success": True, "latency_ms": lat, "models": models, "message": f"Terhubung ke Google AI Studio ({len(models)} model Gemini tersedia)."}

        if provider_id == "shiroharu_key":
            ep = (block.get("endpoint_url") or "").strip().rstrip("/")
            if not ep:
                return {"success": False, "error": "Endpoint URL ShiroHaru Cloud Engine wajib diisi."}
            if not ep.endswith(("/v1", "/v2", "/v3")):
                ep = f"{ep}/v1"
            base_url = ep
            model_name = block.get("model") or "ShiroHaru-Lyra-Agent"
        else:
            base_url = (block.get("base_url") or "https://api.sandbase.ai/v1").rstrip("/")
            model_name = block.get("model") or "sandbase-pro"

        url = base_url if base_url.endswith("/chat/completions") else f"{base_url}/chat/completions"
        req_body = json.dumps({
            "model": model_name,
            "messages": [{"role": "user", "content": "ping"}],
            "max_tokens": 8,
            "stream": False,
        }).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=req_body,
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {api_key}",
                "X-API-Key": api_key,
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=18) as resp:
            _ = resp.read()
        lat = round((time.perf_counter() - t0) * 1000)
        label = "ShiroHaru Cloud Engine" if provider_id == "shiroharu_key" else "Sandbase AI"
        return {"success": True, "latency_ms": lat, "message": f"Terhubung ke {label} ({lat} ms)."}
    except urllib.error.HTTPError as he:
        return {"success": False, "error": f"HTTP {he.code}: Gagal otentikasi atau endpoint tidak merespons."}
    except Exception as exc:
        return {"success": False, "error": f"Koneksi gagal: {exc}"}


class ProviderLLMWrapper:
    """Adapter kompatibel llama.cpp untuk menjalankan inferensi lewat API Key eksternal."""

    def __init__(self, spec: Dict[str, str]):
        self.spec = spec
        self.model_path = spec.get("display_name") or "ShiroHaru-Lyra-Agent"

    def create_chat_completion(
        self,
        messages: List[Dict[str, Any]],
        max_tokens: int = 4096,
        temperature: float = 0.7,
        stream: bool = False,
        **kwargs,
    ):
        base_url = self.spec["base_url"].rstrip("/")
        url = base_url if base_url.endswith("/chat/completions") else f"{base_url}/chat/completions"
        payload = {
            "model": self.spec["model"],
            "messages": messages,
            "max_tokens": int(max_tokens or 4096),
            "temperature": float(temperature if temperature is not None else 0.7),
            "stream": bool(stream),
        }
        def _open_req(target_url: str, body_payload: Dict[str, Any]):
            r = urllib.request.Request(
                target_url,
                data=json.dumps(body_payload).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "Authorization": f"Bearer {self.spec['api_key']}",
                    "X-API-Key": self.spec["api_key"],
                },
                method="POST",
            )
            return urllib.request.urlopen(r, timeout=120)

        def _with_gemini_fallback(body_payload: Dict[str, Any]):
            try:
                return _open_req(url, body_payload)
            except urllib.error.HTTPError as he:
                cfg_now = load_providers_config().get("google_studio", {})
                allow_auto = bool(cfg_now.get("auto_switch_model", True))
                if allow_auto and self.spec.get("provider") == "google_studio" and he.code in (400, 404, 429, 503):
                    live = fetch_gemini_available_models(self.spec.get("api_key"))
                    cand = next((m for m in live if m != body_payload.get("model")), "gemini-2.5-flash-lite")
                    body_payload["model"] = cand
                    save_providers_config({"google_studio": {"model": cand, "custom_model": ""}})
                    return _open_req(url, body_payload)
                raise

        if not stream:
            with _with_gemini_fallback(payload) as resp:
                return json.loads(resp.read().decode("utf-8"))

        def _stream_gen() -> Generator[Dict[str, Any], None, None]:
            resp = _with_gemini_fallback(payload)
            try:
                for raw_line in resp:
                    line = raw_line.decode("utf-8", errors="replace").strip()
                    if not line or line.startswith(":"):
                        continue
                    if line.startswith("data:"):
                        data_str = line[5:].strip()
                        if data_str == "[DONE]":
                            break
                        try:
                            yield json.loads(data_str)
                        except Exception:
                            continue
            finally:
                try:
                    resp.close()
                except Exception:
                    pass

        return _stream_gen()


def get_effective_llm(local_llm: Any = None, provider_override: Optional[str] = None) -> Any:
    """Mengembalikan wrapper provider eksternal jika diaktifkan, atau fallback ke model GGUF lokal."""
    spec = resolve_active_external_spec(provider_override=provider_override)
    if spec:
        return ProviderLLMWrapper(spec)
    return local_llm
