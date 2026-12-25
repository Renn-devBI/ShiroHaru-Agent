# -*- coding: utf-8 -*-
"""
Shiro Local PC Agent REST API Blueprint
Mengelola pengaturan mode Antigravity PC Lokal, daftar tugas, dan gerbang persetujuan.
"""

import json as py_json
from datetime import datetime
from flask import Blueprint, request, jsonify, Response

from shiro.auth import verify_api_key
from shiro.server_state import state
from shiro.memory.optimization import compress_old_messages
from shiro.agent.local_agent import get_agent_status, save_agent_settings
from shiro.agent.autonomous_runner import autonomous_runner

agent_bp = Blueprint("agent_bp", __name__)


def _persist_agent_reply_to_memory(user_message: str, reply: str):
    """Menyimpan hasil akhir jawaban Agent ke memori percakapan aktif."""
    if not reply or not reply.strip():
        return None, None
    memory = state.init_memory()
    with memory.lock:
        assistant_msg_id = memory.add_message("assistant", reply)
        memory.update_emotional_state_from_response(reply)
        memory.update_mood_from_emotions()
        if user_message and memory.system_metadata.get("enable_training_logging", True):
            memory.record_learned_pattern(user_message, reply)
        active_sess_id = getattr(memory, "active_session_id", "default")
        if hasattr(memory, "sessions_store") and active_sess_id in memory.sessions_store:
            memory.sessions_store[active_sess_id]["messages"] = list(memory.short_term_history)
            memory.sessions_store[active_sess_id]["last_active"] = datetime.now().isoformat()
        if len(memory.short_term_history) > 500:
            compress_old_messages(memory, keep_count=500)
        memory.save_memory()
        return assistant_msg_id, memory.system_metadata.get("total_turns", 0)


@agent_bp.route('/api/agent/settings', methods=['GET', 'POST'])
def agent_settings_route():
    """Membaca atau memperbarui pengaturan Local PC Agent (persetujuan & izin admin)."""
    if not verify_api_key(allow_web_ui=True):
        return jsonify({"error": "Unauthorized"}), 401

    if request.method == 'GET':
        return jsonify(get_agent_status())

    try:
        data = request.json or {}
        save_agent_settings(data)
        return jsonify({"success": True, **get_agent_status()})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@agent_bp.route('/api/agent/tasks', methods=['GET'])
def agent_tasks_route():
    """Daftar tugas otonom PC lokal beserta status rencana & antrean persetujuan."""
    if not verify_api_key(allow_web_ui=True):
        return jsonify({"error": "Unauthorized"}), 401
    return jsonify({"tasks": autonomous_runner.task_store.list_tasks()})


@agent_bp.route('/api/agent/approve', methods=['POST'])
def agent_approve_route():
    """Melanjutkan atau membatalkan langkah tugas Agent yang menunggu persetujuan."""
    if not verify_api_key(allow_web_ui=True):
        return jsonify({"error": "Unauthorized"}), 401

    data = request.json or {}
    task_id = (data.get("task_id") or "").strip()
    decision = (data.get("decision") or "").strip().lower()
    stream_mode = data.get("stream", True)

    if not task_id:
        return jsonify({"error": "Parameter 'task_id' wajib diisi"}), 400
    if decision not in ("approve", "approve_all", "approve_admin", "reject"):
        return jsonify({"error": "Parameter 'decision' harus bernilai approve, approve_all, approve_admin, atau reject"}), 400

    task = autonomous_runner.task_store.get(task_id)
    if not task:
        return jsonify({"error": f"Task '{task_id}' tidak ditemukan"}), 404

    if not stream_mode:
        from shiro.agent.providers import get_effective_llm
        res = autonomous_runner.resume_task(task_id, decision, get_effective_llm(state.llm))
        if res.get("status") in ("completed", "rejected") and res.get("reply"):
            msg_id, total_turns = _persist_agent_reply_to_memory(task.get("user_input", ""), res["reply"])
            res["assistant_message_id"] = msg_id
            res["count"] = total_turns
        return jsonify(res)

    def generate_resume_stream():
        try:
            from shiro.agent.providers import get_effective_llm
            for ev in autonomous_runner.resume_task_stream(task_id, decision, get_effective_llm(state.llm)):
                etype = ev.get("type")
                if etype == "done":
                    final_reply = ev.get("reply", "")
                    msg_id, total_turns = _persist_agent_reply_to_memory(task.get("user_input", ""), final_reply)
                    ev["assistant_message_id"] = msg_id
                    if total_turns is not None:
                        ev["count"] = total_turns
                yield f"data: {py_json.dumps(ev)}\n\n"
        except Exception as e_st:
            yield f"data: {py_json.dumps({'type': 'error', 'error': str(e_st)})}\n\n"

    resp = Response(generate_resume_stream(), mimetype="text/event-stream")
    resp.headers["Cache-Control"] = "no-cache"
    resp.headers["X-Accel-Buffering"] = "no"
    return resp


# ---------------------------------------------------------------------------
# Google Auth & Per-Account Session API
# ---------------------------------------------------------------------------
@agent_bp.route('/api/auth/session', methods=['GET'])
def auth_session_route():
    from shiro.google_auth import get_public_session_info
    return jsonify(get_public_session_info())


@agent_bp.route('/api/auth/config', methods=['POST'])
def auth_config_route():
    if not verify_api_key(allow_web_ui=True):
        return jsonify({"error": "Unauthorized"}), 401
    from shiro.google_auth import update_oauth_config
    data = request.json or {}
    return jsonify(update_oauth_config(
        client_id=data.get("google_client_id"),
        client_secret=data.get("google_client_secret"),
    ))


@agent_bp.route('/api/auth/google/start', methods=['POST'])
def auth_google_start_route():
    if not verify_api_key(allow_web_ui=True):
        return jsonify({"error": "Unauthorized"}), 401
    from shiro.google_auth import start_google_pkce_flow
    data = request.json or {}
    return jsonify(start_google_pkce_flow(open_browser=bool(data.get("open_browser", True))))


@agent_bp.route('/api/auth/profile', methods=['POST'])
def auth_local_profile_route():
    if not verify_api_key(allow_web_ui=True):
        return jsonify({"error": "Unauthorized"}), 401
    from shiro.google_auth import sign_in_account_profile
    data = request.json or {}
    email = (data.get("email") or "").strip()
    name = (data.get("name") or "").strip()
    if not email and not name:
        return jsonify({"success": False, "error": "Nama atau email wajib diisi."}), 400
    return jsonify({"success": True, **sign_in_account_profile(email=email or "local@shiroharu.app", name=name or email, provider="google_profile")})


@agent_bp.route('/api/auth/logout', methods=['POST'])
def auth_logout_route():
    if not verify_api_key(allow_web_ui=True):
        return jsonify({"error": "Unauthorized"}), 401
    from shiro.google_auth import sign_out_account
    return jsonify({"success": True, **sign_out_account()})


# ---------------------------------------------------------------------------
# Multi-Provider API Keys (Sandbase AI, Google AI Studio, ShiroHaru-KEY)
# ---------------------------------------------------------------------------
@agent_bp.route('/api/providers', methods=['GET', 'POST'])
def providers_route():
    if not verify_api_key(allow_web_ui=True):
        return jsonify({"error": "Unauthorized"}), 401
    from shiro.agent.providers import get_public_providers_config, save_providers_config
    if request.method == 'GET':
        return jsonify(get_public_providers_config())
    data = request.json or {}
    return jsonify({"success": True, **save_providers_config(data)})


@agent_bp.route('/api/providers/test', methods=['POST'])
def providers_test_route():
    if not verify_api_key(allow_web_ui=True):
        return jsonify({"error": "Unauthorized"}), 401
    from shiro.agent.providers import test_provider_connection
    data = request.json or {}
    prov_id = (data.get("provider") or "").strip()
    if prov_id not in ("sandbase", "google_studio", "shiroharu_key"):
        return jsonify({"success": False, "error": "Provider tidak dikenal"}), 400
    return jsonify(test_provider_connection(prov_id, data.get("config")))


@agent_bp.route('/api/providers/gemini-models', methods=['GET', 'POST'])
def providers_gemini_models_route():
    if not verify_api_key(allow_web_ui=True):
        return jsonify({"error": "Unauthorized"}), 401
    from shiro.agent.providers import fetch_gemini_available_models
    data = (request.json or {}) if request.method == 'POST' else {}
    api_key = data.get("api_key") or request.args.get("api_key")
    models = fetch_gemini_available_models(api_key=api_key)
    return jsonify({"success": True, "models": models})


# ---------------------------------------------------------------------------
# Universal Project Reader, @ Workspace Index & / Global Skills
# ---------------------------------------------------------------------------
@agent_bp.route('/api/projects', methods=['GET'])
def projects_list_route():
    if not verify_api_key(allow_web_ui=True):
        return jsonify({"error": "Unauthorized"}), 401
    from shiro.agent.workspace_index import load_projects
    return jsonify(load_projects())


@agent_bp.route('/api/projects/add', methods=['POST'])
def projects_add_route():
    if not verify_api_key(allow_web_ui=True):
        return jsonify({"error": "Unauthorized"}), 401
    from shiro.agent.workspace_index import add_or_activate_project
    data = request.json or {}
    try:
        res = add_or_activate_project(data.get("path", ""), data.get("name"))
        save_agent_settings({"workspace_root": res["active_project"]["path"]})
        return jsonify({"success": True, **res})
    except Exception as exc:
        return jsonify({"success": False, "error": str(exc)}), 400


@agent_bp.route('/api/projects/switch', methods=['POST'])
def projects_switch_route():
    if not verify_api_key(allow_web_ui=True):
        return jsonify({"error": "Unauthorized"}), 401
    from shiro.agent.workspace_index import switch_project
    data = request.json or {}
    try:
        res = switch_project(data.get("project_id", ""))
        save_agent_settings({"workspace_root": res["active_project"]["path"]})
        return jsonify({"success": True, **res})
    except Exception as exc:
        return jsonify({"success": False, "error": str(exc)}), 400


@agent_bp.route('/api/projects/<project_id>', methods=['DELETE'])
def projects_delete_route(project_id):
    if not verify_api_key(allow_web_ui=True):
        return jsonify({"error": "Unauthorized"}), 401
    from shiro.agent.workspace_index import remove_project
    res = remove_project(project_id)
    return jsonify({"success": True, **res})


@agent_bp.route('/api/workspace/index', methods=['GET'])
def workspace_index_route():
    if not verify_api_key(allow_web_ui=True):
        return jsonify({"error": "Unauthorized"}), 401
    from shiro.agent.workspace_index import index_project_items, get_active_project_root
    q = request.args.get("q", "")
    limit = int(request.args.get("limit", 40) or 40)
    ws = get_active_project_root()
    return jsonify({"workspace_root": ws, "items": index_project_items(ws, query=q, limit=limit)})


@agent_bp.route('/api/skills', methods=['GET'])
def skills_list_route():
    if not verify_api_key(allow_web_ui=True):
        return jsonify({"error": "Unauthorized"}), 401
    from shiro.agent.skills_loader import list_all_skills
    q = request.args.get("q", "")
    return jsonify({"skills": list_all_skills(query=q)})
