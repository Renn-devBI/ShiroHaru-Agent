# -*- coding: utf-8 -*-
"""
Shiro AI - Web Server & API Gateway
Modular Flask application orchestrating UI, REST, and OpenAI API endpoints.
"""

import os
import sys
import logging
import faulthandler
from flask import Flask, jsonify

# Aktifkan faulthandler agar traceback native crash selalu terekam di log
try:
    faulthandler.enable()
except Exception:
    pass

# Pre-configuration & UTF-8 Encoding + line buffering agar log langsung tertulis real-time
if hasattr(sys.stdout, 'reconfigure'):
    try:
        sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)
    except Exception:
        pass
if hasattr(sys.stderr, 'reconfigure'):
    try:
        sys.stderr.reconfigure(encoding='utf-8', line_buffering=True)
    except Exception:
        pass

os.environ['PYTHONIOENCODING'] = 'utf-8'
os.environ['PYTHONUNBUFFERED'] = '1'

# Base Configuration & State
from shiro.config import CONTEXT_SIZE, MODEL_DIR
from shiro.server_state import state
from shiro.models import (
    load_model_config,
    save_model_config,
    get_available_gguf_models,
    instantiate_llama_model,
    instantiate_llama_model_with_autodetect,
    find_active_lora_path,
    get_gpu_layers,
    get_active_model_ctx,
    is_qwen38_27b_uncensored,
    get_model_display_name,
    get_saved_lyra_tier,
    resolve_lyra_tier,
    is_running_in_colab,
    check_llama_cpp_gpu_offload,
    _get_gpu_vram_gb
)
from shiro.auth import (
    get_active_api_key,
    get_all_valid_api_keys,
    get_or_create_api_key,
    verify_api_key,
    get_active_antigravity_api_key,
    get_all_valid_antigravity_api_keys,
    get_or_create_antigravity_api_key,
    verify_antigravity_api_key,
)
from shiro.pipeline.inference import get_shiro_reply
from shiro.pipeline.trace import global_pipeline_manager

# Import Modular Blueprints
from shiro.routes import (
    views_bp,
    chat_bp,
    openai_bp,
    documents_bp,
    sessions_bp,
    admin_bp,
    agent_bp
)

# Initialize Flask App
app = Flask(
    __name__,
    template_folder='templates',
    static_folder='static',
    static_url_path='/static'
)
_max_upload_mb = os.environ.get("SHIRO_MAX_UPLOAD_MB", "").strip()
app.config["MAX_CONTENT_LENGTH"] = int(_max_upload_mb) * 1024 * 1024 if _max_upload_mb.isdigit() else None

# Register Modular Blueprints
app.register_blueprint(views_bp)
app.register_blueprint(chat_bp)
app.register_blueprint(openai_bp)
app.register_blueprint(documents_bp)
app.register_blueprint(sessions_bp)
app.register_blueprint(admin_bp)
app.register_blueprint(agent_bp)

# Error Handlers
@app.errorhandler(404)
def not_found(e):
    return jsonify({"error": "Endpoint not found"}), 404

@app.errorhandler(500)
def server_error(e):
    return jsonify({"error": "Internal server error"}), 500

# Backward compatibility attributes for external scripts & tests
from shiro.config import API_KEY_FILE
from shiro.memory.manager import AdvancedMemoryManager
from shiro.routes.chat import _format_message_for_api

memory = state.init_memory()
llm = state.llm
latest_pipeline_trace = global_pipeline_manager.get_latest_trace()

def broadcast_pipeline_trace(trace):
    global_pipeline_manager.broadcast(trace)

# Module wrapper to synchronize runtime reassignments like web.API_KEY_FILE = ..., web.memory = ..., web.llm = ...
class _WebModuleWrapper(sys.modules[__name__].__class__):
    @property
    def API_KEY_FILE(self):
        import shiro.config as sc
        return getattr(sc, "API_KEY_FILE", "api_key.json")

    @API_KEY_FILE.setter
    def API_KEY_FILE(self, value):
        import shiro.config as sc
        import shiro.auth as sa
        sc.API_KEY_FILE = value
        sa.API_KEY_FILE = value

    @property
    def memory(self):
        return state.init_memory()

    @memory.setter
    def memory(self, value):
        state.memory = value

    @property
    def llm(self):
        return state.llm

    @llm.setter
    def llm(self, value):
        state.llm = value

sys.modules[__name__].__class__ = _WebModuleWrapper

if __name__ == '__main__':
    from werkzeug.serving import WSGIRequestHandler
    log = logging.getLogger('werkzeug')
    log.setLevel(logging.ERROR)

    # Auto-heal jika di Google Colab GPU (misal A100 80GB) tetapi llama-cpp-python masih CPU-only (GPU RAM 0 GB)
    if (
        is_running_in_colab()
        and get_gpu_layers() != 0
        and os.environ.get("SHIRO_CUDA_AUTOFIX_DONE") != "1"
        and os.environ.get("SHIRO_SKIP_CUDA_AUTOFIX") != "1"
    ):
        if check_llama_cpp_gpu_offload() is False:
            print("⚠️ [AUTO-HEAL CUDA] GPU NVIDIA terdeteksi di Colab tetapi llama-cpp-python berjalan CPU-ONLY (GPU RAM 0 GB)!", flush=True)
            print("🔧 [AUTO-HEAL CUDA] Memasang wheel CUDA otomatis untuk Python runtime saat ini...", flush=True)
            try:
                from shiro.colab_watchdog import ensure_cuda_llama_cpp
                if ensure_cuda_llama_cpp(force=True):
                    os.environ["SHIRO_CUDA_AUTOFIX_DONE"] = "1"
                    os.execv(sys.executable, [sys.executable, "-u", os.path.abspath(__file__)])
            except Exception as e_cuda_fix:
                print(f"⚠️ [AUTO-HEAL CUDA] Gagal auto-fix CUDA: {e_cuda_fix}", flush=True)

    config = load_model_config()
    current_model_path = config.get("current_model")
    if not current_model_path or current_model_path.lower() == "auto" or not os.path.exists(current_model_path):
        current_model_path = None

    try:
        active_llm, active_vision, loaded_model_path = instantiate_llama_model_with_autodetect(current_model_path)
        state.set_llm(active_llm, active_vision)
        llm = active_llm
        current_model_path = loaded_model_path

        model_name = get_model_display_name(current_model_path)
        active_ctx = get_active_model_ctx(active_llm)
        if is_qwen38_27b_uncensored(current_model_path):
            tier_lbl = resolve_lyra_tier(get_saved_lyra_tier())["label"]
            ctx_suffix = f" ({tier_lbl} · YaRN dari 262K)" if active_ctx > 262144 else f" ({tier_lbl})"
        else:
            ctx_suffix = ""
        print(f"✓ Model loaded: {model_name}")
        print(f"✓ Context Window: {active_ctx:,} tokens{ctx_suffix}")
        if active_vision:
            print("👁️ Multimodal Vision Mode: AKTIF (Mendukung Kamera Real-Time & Analisis Gambar)")
        gpu_layers = get_gpu_layers()
        kv_type = getattr(active_llm, "_shiro_kv_type", None)
        offload_ok = getattr(active_llm, "_shiro_gpu_offload_verified", None)
        if gpu_layers != 0:
            if offload_ok is False:
                print("⚠️ PERINGATAN KRITIS: GPU CUDA ada di sistem, tetapi llama-cpp-python berjalan CPU-ONLY!")
                print("💡 Jalankan ulang Langkah 3 di Colab (install dengan CMAKE_ARGS='-DGGML_CUDA=on') agar respons kilat di GPU.")
            else:
                kv_info = f", KV={kv_type}" if kv_type else ""
                vram_gb = _get_gpu_vram_gb()
                vram_info = f", VRAM={vram_gb:.1f}GB" if vram_gb else ""
                print(f"🚀 Akselerasi GPU AKTIF (Layers: {gpu_layers}{kv_info}{vram_info}, CUDA offload={offload_ok if offload_ok is not None else 'auto'})")
                if getattr(active_llm, "_shiro_colab_max_gpu", None) is True:
                    print(
                        f"🔥 Profil Performa: Colab MAX-GPU (Target ~80% VRAM/RAM · "
                        f"n_batch={getattr(active_llm, '_shiro_n_batch', '-')}, "
                        f"n_ubatch={getattr(active_llm, '_shiro_n_ubatch', '-')})"
                    )
                else:
                    print("💻 Profil Performa: PC Lokal Adaptif (Menyesuaikan otomatis GPU/RAM perangkat)")
        else:
            print("⚠️ Mode: CPU (Di Colab pastikan Runtime -> Change runtime type -> T4/A100 GPU)")
    except Exception as e:
        print(f"❌ Error loading model: {e}")
        sys.exit(1)

    # Inisialisasi ingatan dan web reader
    state.init_memory()
    state.init_web_reader()

    try:
        active_api_key = get_or_create_api_key(force_new=True)
        active_antigravity_key = get_or_create_antigravity_api_key(force_new=False)
        print("\n" + "=" * 60)
        print("SERVER SHIRO LLMA AKTIF")
        print("Web UI: http://127.0.0.1:7474")
        print("=" * 60)
        print("API INTEGRATION (WhatsApp Bot / VTuber / Eksternal):")
        print(f"SHIRO API KEY: {active_api_key}")
        print("👉 v1 (Default Shiro - ID)  : http://127.0.0.1:7474/v1")
        print("👉 v2 (VTuber Engine - JP)  : http://127.0.0.1:7474/v2")
        print("👉 v3 (Custom Base Prompt)  : http://127.0.0.1:7474/v3")
        print("👉 Chat Endpoint (v1)       : http://127.0.0.1:7474/v1/chat/completions")
        print("👉 Chat Endpoint (v2 VTuber): http://127.0.0.1:7474/v2/chat/completions")
        print("👉 Chat Endpoint (v3 Custom): http://127.0.0.1:7474/v3/chat/completions")
        print("-" * 60)
        print("ANTIGRAVITY AI GATEWAY (ShiroHaru-Orion - wireProtocol: openai):")
        print(f"ANTIGRAVITY GATEWAY URL : http://127.0.0.1:7474/antigravity")
        print(f"ANTIGRAVITY API KEY     : {active_antigravity_key}")
        print("Models                  : shiroharu-orion-coding, shiroharu-orion-reasoning, shiroharu-orion-fast")
        print("=" * 60)
        print("Press Ctrl+C to stop\n")

        app.run(
            host='127.0.0.1',
            port=7474,
            debug=False,
            use_reloader=False,
            threaded=True
        )
    except OSError as e:
        print(f"\n❌ Port 7474 already in use or error: {e}")
        print("💡 Try closing other applications using this port")
    except KeyboardInterrupt:
        print("\n\nShutting down server...")
        try:
            if state.memory:
                state.memory.finalize_session()
                state.memory.save_memory()
                print("✓ Memory saved successfully")
        except Exception:
            pass
        print("Goodbye!\n")
        sys.exit(0)
