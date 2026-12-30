# -*- coding: utf-8 -*-
"""
Shiro OpenAI-Compatible API Endpoints (/v1, /v2, /v3)
Provides Chat Completions and Models listing compatible with OpenAI SDK,
Cursor, LibreChat, Open WebUI, and external VTuber software.
"""

import os
import re
import json
import time
import queue
import base64
import secrets
import threading
from datetime import datetime
import requests
from flask import Blueprint, request, jsonify, Response

from shiro.auth import verify_api_key, verify_antigravity_api_key
from shiro.server_state import state
from shiro.models import (
    load_model_config,
    get_optimal_model_tokens,
    get_model_display_name,
    get_active_model_ctx,
    LYRA_DISPLAY_NAME,
)
from shiro.memory.optimization import compress_old_messages
from shiro.pipeline.inference import (
    get_shiro_reply,
    stream_shiro_reply,
    _extract_json_tool_calls,
)

openai_bp = Blueprint("openai_bp", __name__)

_DIRECT_STOP_TOKENS = ["<|im_end|>", "<|eot_id|>", "<|end_of_text|>"]
_DIRECT_PING_INTERVAL = float(os.environ.get("SHIRO_SSE_PING_INTERVAL", "5.0"))


def _flatten_content_text(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for p in content:
            if isinstance(p, dict) and p.get("type") == "text":
                parts.append(str(p.get("text") or ""))
            elif isinstance(p, str):
                parts.append(p)
        return " ".join(parts).strip()
    return str(content or "")


_AGENT_EXEC_DIRECTIVE = (
    "[AUTONOMOUS AGENT PLANNING, EXECUTION & LANGUAGE RULES]\n"
    "1. ACT IMMEDIATELY WITH REAL TOOLS: You are an autonomous execution agent, not a chatty assistant. "
    "Whenever inspection, file reading, edits, commands, or browser actions are needed, invoke the real tool(s) NOW "
    "with ZERO preamble and ZERO narration ('Let me check...', 'Actually, I need to be careful...', 'Saya cek dulu...').\n"
    "2. STRICT THINKING ISOLATION: If you reason internally, put ALL internal planning strictly inside <think>...</think> "
    "and ALWAYS close </think>. NEVER leak English internal monologue, meta-commentary about conversation history, "
    "or claims about missing tool outputs into visible text.\n"
    "3. STRICT TOOL CALL FORMAT (NEVER FAKE): Always emit native tool_calls OR "
    '<tool_call>{"name":"TOOL_NAME","arguments":{...}}</tool_call>. '
    "NEVER write 'Tool call: ...', '[tool: ...]', 'kode'/'Salin', or a bare tool name followed by markdown/code/paths as plain text.\n"
    "4. GROUNDED & HONEST: Never invent tool outputs or claim a file/command/action succeeded unless you saw the real tool result in this turn. "
    "If a file shows '[CACHED FILE UNCHANGED ...]', use its context or proceed directly to the next required edit/command tool instead of stalling.\n"
    "5. STRICT LANGUAGE MIRRORING: Write ALL user-facing responses in the EXACT SAME language as the user's latest message "
    "(Indonesian, English, Japanese, Korean, Arabic, Spanish, French, Chinese, etc.). "
    "Never drift into English because of code, filenames, or tool outputs unless explicitly requested."
)


_UI_NOISE_LINES_RE = re.compile(r"^\s*(?:kode|salin|copy|code)\s*$", re.IGNORECASE)

_INTERNAL_MONOLOGUE_PATTERNS = [
    r"\bnow i understand the structure\b",
    r"\bactually,\s*i need to be careful\b",
    r"\bthe conversation shows my previous turn\b",
    r"\btool results aren'?t shown\b",
    r"\bthe file cache says\b",
    r"\bthe cache listing shows\b",
    r"\bavailable on demand\b",
    r"\blet me actually run\b",
    r"\bi need to actually execute\b",
    r"\blet me invoke (?:the )?(?:real )?tools\b",
    r"\blet me call the real tools\b",
    r"\bi'?ll do parallel calls\b",
    r"\blet me run parallel tool calls\b",
    r"\blet me start by inspecting\b",
    r"\blet me inspect the (?:actual )?files\b",
    r"\blet me check the rest of\b",
    r"\bimplementation detail:\s*",
    r"\bplan for the unified launcher\b",
    r"\bactually a nicer approach:\b",
    r"\bwait\s*[—–-]\s*the file cache\b",
    r"\bthe user says\s+[\"']",
    r"\bthe user wants me to\b",
]
_INTERNAL_MONOLOGUE_RE = re.compile("|".join(_INTERNAL_MONOLOGUE_PATTERNS), re.IGNORECASE)

_NARRATED_INACTION_ID_RE = re.compile(
    r"(?:^\s*(?:sekarang\s+saya\s+(?:cek|periksa|lihat|lanjut)|baik,\s*saya\s+(?:mulai|cek|periksa|lanjut)|"
    r"saya\s+(?:cek|periksa|lanjutkan\s+dengan\s+inspeksi|mulai\s+dengan\s+memeriksa|jalankan\s+servernya\s+dulu))\b)",
    re.IGNORECASE | re.MULTILINE,
)

_COMMAND_TOOLS = {"run_command", "run_admin_command", "ssh_exec", "execute_command", "shell", "bash", "powershell"}
_READ_FILE_TOOLS = {"read_file", "ssh_read_file", "view_file"}
_LIST_DIR_TOOLS = {"list_dir", "ssh_list_dir"}
_BROWSER_OPEN_TOOLS = {"browser_open"}
_KNOWN_AGENT_TOOL_FALLBACK = {
    "run_command", "run_admin_command", "read_file", "list_dir", "write_file",
    "edit_file", "delete_file", "rename_file", "move_file", "grep_search",
    "search_files", "browser_open", "browser_click", "browser_type",
    "browser_screenshot", "browser_inspect", "browser_eval", "ssh_exec",
    "ssh_read_file", "ssh_write_file", "ssh_list_dir", "vps_inspect",
    "create_project", "ask_user",
}


def _get_direct_tool_names(tools):
    names = set()
    if not isinstance(tools, list):
        return names
    for t in tools:
        if not isinstance(t, dict):
            continue
        fn = t.get("function") if isinstance(t.get("function"), dict) else t
        nm = str(fn.get("name") or "").strip()
        if nm:
            names.add(nm)
    return names


def _parse_direct_param_val(raw_val):
    t = str(raw_val if raw_val is not None else "").strip()
    if not t:
        return ""
    if t == "true":
        return True
    if t == "false":
        return False
    if t == "null":
        return None
    if re.fullmatch(r"-?\d+(?:\.\d+)?", t):
        try:
            return float(t) if "." in t else int(t)
        except Exception:
            return t
    if (t.startswith("{") and t.endswith("}")) or (t.startswith("[") and t.endswith("]")):
        try:
            return json.loads(t)
        except Exception:
            return t
    return t


def _extract_direct_xml_params(body):
    args = {}
    s = str(body or "")
    for m in re.finditer(r'<(?:antml:)?parameter\s*=\s*["\']?([^"\'>\s]+)["\']?\s*>([\s\S]*?)</(?:antml:)?parameter>', s, flags=re.IGNORECASE):
        key = m.group(1).strip()
        if key:
            args[key] = _parse_direct_param_val(m.group(2))
    for m in re.finditer(r'<(?:antml:)?parameter\b([^>]*)>([\s\S]*?)</(?:antml:)?parameter>', s, flags=re.IGNORECASE):
        nm = re.search(r'\bname\s*=\s*["\']([^"\']+)["\']', m.group(1) or "", flags=re.IGNORECASE)
        if nm:
            key = nm.group(1).strip()
            if key:
                args[key] = _parse_direct_param_val(m.group(2))
    return args


def _make_direct_tc(name, args):
    return {
        "id": f"call_{secrets.token_hex(6)}",
        "type": "function",
        "function": {
            "name": str(name).strip(),
            "arguments": json.dumps(args if isinstance(args, dict) else {}, ensure_ascii=False),
        },
    }


def _strip_ui_noise_lines(text):
    lines = [ln for ln in str(text or "").splitlines() if not _UI_NOISE_LINES_RE.match(ln)]
    return "\n".join(lines).strip()


def _parse_read_file_target(raw_line):
    s = _strip_ui_noise_lines(raw_line).strip().strip("`").strip()
    if not s or "\n" in s:
        return None
    s = re.sub(r"^(?:path|file)\s*:\s*", "", s, flags=re.IGNORECASE).strip()
    m_range = re.match(r"^(.+?)\s*\[\s*(\d+)\s*[-,]\s*(\d+)\s*\]\s*$", s)
    start_line = None
    end_line = None
    if m_range:
        s = m_range.group(1).strip().strip("`\"'")
        start_line = int(m_range.group(2))
        end_line = int(m_range.group(3))
    else:
        m_colon = re.match(r"^((?:[A-Za-z]:[\\/])?[^:\s]+):(\d+)\s*-\s*(\d+)$", s)
        if m_colon:
            s = m_colon.group(1).strip().strip("`\"'")
            start_line = int(m_colon.group(2))
            end_line = int(m_colon.group(3))
    s = s.strip("\"'")
    if not s or len(s) > 260:
        return None
    is_dotfile = bool(re.fullmatch(r"\.[A-Za-z0-9._-]+", s))
    has_ext = bool(re.search(r"\.[A-Za-z0-9]{1,12}$", s))
    has_sep = ("\\" in s) or ("/" in s)
    if not (is_dotfile or has_ext or has_sep):
        return None
    # Tolak kalimat prosa
    if len(s.split()) > 4 and not re.match(r"^[A-Za-z]:[\\/]", s):
        return None
    out = {"path": s}
    if start_line is not None:
        out["start_line"] = start_line
    if end_line is not None:
        out["end_line"] = end_line
    return out


def _coerce_bare_tool_args(tool_name, raw_body, from_fence=False):
    nm = str(tool_name or "").strip().lower()
    body = _strip_ui_noise_lines(raw_body)
    if not body:
        return None
    # 1. Coba JSON object
    stripped = body.strip()
    if stripped.startswith("{") and stripped.endswith("}"):
        try:
            parsed = json.loads(stripped)
            if isinstance(parsed, dict):
                return parsed
        except Exception:
            pass
    # 2. Coba key: value
    lines = [ln.strip() for ln in body.splitlines() if ln.strip()]
    if lines:
        kv = {}
        all_kv = True
        for ln in lines:
            km = re.match(r"^([a-zA-Z_][a-zA-Z0-9_]*)\s*:\s*(.*)$", ln)
            if km and km.group(1).lower() in (
                "command", "cmd", "path", "file", "url", "query", "cwd",
                "start_line", "end_line", "content", "target", "background",
                "new_tab", "pattern", "search",
            ):
                k = km.group(1).lower()
                if k == "cmd":
                    k = "command"
                elif k == "file":
                    k = "path"
                kv[k] = _parse_direct_param_val(km.group(2))
            else:
                all_kv = False
                break
        if all_kv and kv:
            if nm in _READ_FILE_TOOLS and isinstance(kv.get("path"), str):
                parsed_rf = _parse_read_file_target(kv["path"])
                if parsed_rf:
                    kv.update({k: v for k, v in parsed_rf.items() if k not in kv or k == "path"})
            return kv

    # 3. Khusus Command: ... satu baris atau multi baris untuk command tools
    if nm in _COMMAND_TOOLS:
        cmd = re.sub(r"^(?:command|cmd)\s*:\s*", "", stripped, flags=re.IGNORECASE).strip()
        if not cmd:
            return None
        if not from_fence and "\n" not in cmd:
            explicit_prefix = bool(re.match(r"^(?:command|cmd)\s*:", stripped, flags=re.IGNORECASE))
            looks_like_cmd = bool(
                explicit_prefix
                or re.match(
                    r"^(?:where\.exe|python3?|py\b|node|npm|npx|pip|git|dir|ls|cd|cat|type|echo|mkdir|"
                    r"rm|del|cp|copy|mv|move|powershell|pwsh|cmd|curl|wget|cloudflared|Get-[A-Za-z]+|"
                    r"Set-[A-Za-z]+|Select-[A-Za-z]+|Test-[A-Za-z]+|Start-[A-Za-z]+|Stop-[A-Za-z]+)\b",
                    cmd,
                    flags=re.IGNORECASE,
                )
            )
            if not looks_like_cmd:
                return None
        return {"command": cmd}

    if nm in _READ_FILE_TOOLS:
        return _parse_read_file_target(stripped)

    if nm in _LIST_DIR_TOOLS:
        p = re.sub(r"^path\s*:\s*", "", stripped, flags=re.IGNORECASE).strip().strip("`\"'")
        if "\n" in p or not p or len(p) > 260:
            return None
        looks_dir = bool(
            re.match(r"^(?:[A-Za-z]:[\\/]|/|~|\$USER|%USERPROFILE%|\.\.?$|\.\.?[\\/])", p)
            or (from_fence and len(p.split()) <= 3)
        )
        return {"path": p} if looks_dir else None

    if nm in _BROWSER_OPEN_TOOLS:
        u = re.sub(r"^url\s*:\s*", "", stripped, flags=re.IGNORECASE).strip().strip("`\"'")
        if re.match(r"^(?:https?://|localhost(?::\d+)?|127\.0\.0\.1(?::\d+)?)", u, flags=re.IGNORECASE):
            return {"url": u}
        return None

    return None


def _extract_bare_named_tool_calls(text, allowed_tool_names):
    """Mengekstrak format pseudo-tool seperti:
       run_command\n```\nwhere.exe python\n```
       run_command\nkode\nSalin\nwhere.exe python
       read_file\noauth_provider.py [350-550]
       list_dir\nC:\\Users\\...\\project
       Hanya dijalankan untuk nama tool yang terdaftar di allowed_tool_names.
    """
    if not text or not allowed_tool_names:
        return [], text
    name_map = {n.lower(): n for n in allowed_tool_names if n}
    if not name_map:
        return [], text

    names_alt = "|".join(re.escape(n) for n in sorted(name_map.keys(), key=len, reverse=True))
    found = []

    # A. Tool name diikuti fenced code block (dengan opsional label UI "kode"/"Salin")
    pat_fence = re.compile(
        rf"(?:^|\n)[ \t]*(?:`|\*\*)?(?:Tool\s+call\s*:\s*)?({names_alt})(?:`|\*\*)?[ \t]*:?[ \t]*\n"
        rf"(?:[ \t]*(?:kode|salin|copy|code)[ \t]*\n)*"
        rf"[ \t]*```[a-zA-Z0-9_-]*[ \t]*\n([\s\S]*?)\n?[ \t]*```",
        re.IGNORECASE,
    )

    def _consume_fence(m):
        canon = name_map.get(m.group(1).lower())
        if not canon:
            return m.group(0)
        args = _coerce_bare_tool_args(canon, m.group(2), from_fence=True)
        if isinstance(args, dict):
            found.append(_make_direct_tc(canon, args))
            return "\n"
        return m.group(0)

    cleaned = pat_fence.sub(_consume_fence, text)

    # B. Tool name diikuti baris argumen langsung (dengan opsional baris kosong / label UI "kode"/"Salin")
    # Hanya mencocokkan jika baris argumen sangat spesifik (Command:/Path:/URL, file [a-b], path Windows/POSIX, .env)
    pat_inline = re.compile(
        rf"(?:^|\n)[ \t]*(?:`|\*\*)?({names_alt})(?:`|\*\*)?[ \t]*:?[ \t]*\n"
        rf"(?:[ \t]*\n|[ \t]*(?:kode|salin|copy|code)[ \t]*\n){{0,3}}"
        rf"[ \t]*([^\n]+)",
        re.IGNORECASE,
    )

    def _consume_inline(m):
        canon = name_map.get(m.group(1).lower())
        if not canon:
            return m.group(0)
        arg_line = m.group(2).strip()
        if not arg_line or arg_line.startswith("```") or arg_line.lower() in name_map:
            return m.group(0)
        args = _coerce_bare_tool_args(canon, arg_line, from_fence=False)
        if isinstance(args, dict):
            found.append(_make_direct_tc(canon, args))
            return "\n"
        return m.group(0)

    # Loop untuk menangkap consecutive calls yang berbagi newline pembatas
    prev = None
    while prev != cleaned:
        prev = cleaned
        cleaned = pat_inline.sub(_consume_inline, cleaned)

    return found, cleaned


def _extract_all_direct_tool_calls(raw_content, allowed_tool_names=None):
    text = str(raw_content or "")
    if not text:
        return [], ""
    allow_set = {str(n).strip() for n in (allowed_tool_names or []) if str(n).strip()}
    allow_lower = {n.lower(): n for n in allow_set}

    def _is_allowed(nm):
        if not nm:
            return False
        if not allow_lower:
            return True
        return str(nm).strip().lower() in allow_lower

    def _canon(nm):
        return allow_lower.get(str(nm).strip().lower(), str(nm).strip())

    extracted_tcs, stripped = _extract_json_tool_calls(text)
    if extracted_tcs:
        valid_tcs = [
            tc for tc in extracted_tcs
            if _is_allowed((tc.get("function") or {}).get("name"))
        ]
        if valid_tcs:
            for tc in valid_tcs:
                fn = tc.get("function")
                if isinstance(fn, dict) and fn.get("name"):
                    fn["name"] = _canon(fn["name"])
            return valid_tcs, stripped

    found = []
    cleaned = text

    def _consume_qwen_eq(m):
        nm = m.group(1).strip()
        if not _is_allowed(nm):
            return m.group(0)
        found.append(_make_direct_tc(_canon(nm), _extract_direct_xml_params(m.group(2))))
        return ""

    cleaned = re.sub(r'<function\s*=\s*["\']?([^"\'>\s]+)["\']?\s*>([\s\S]*?)</function>', _consume_qwen_eq, cleaned, flags=re.IGNORECASE)

    def _consume_invoke(m):
        nm_m = re.search(r'\bname\s*=\s*["\']([^"\']+)["\']', m.group(1) or "", flags=re.IGNORECASE)
        if not nm_m or not _is_allowed(nm_m.group(1)):
            return m.group(0)
        found.append(_make_direct_tc(_canon(nm_m.group(1)), _extract_direct_xml_params(m.group(2))))
        return ""

    cleaned = re.sub(r'<(?:antml:)?invoke\b([^>]*)>([\s\S]*?)</(?:antml:)?invoke>', _consume_invoke, cleaned, flags=re.IGNORECASE)

    def _consume_md_tc(m):
        nm = m.group(1).strip()
        if not _is_allowed(nm):
            return m.group(0)
        body = m.group(2).strip()
        try:
            args = json.loads(body)
        except Exception:
            args = _coerce_bare_tool_args(_canon(nm), body, from_fence=True)
        if isinstance(args, dict):
            found.append(_make_direct_tc(_canon(nm), args))
            return ""
        return m.group(0)

    cleaned = re.sub(r'Tool\s+call\s*:\s*([a-zA-Z0-9_]+)\s*\n+```(?:[a-zA-Z0-9_-]+)?\s*([\s\S]*?)\s*```', _consume_md_tc, cleaned, flags=re.IGNORECASE)

    def _consume_bracket_tc(m):
        nm = m.group(1).strip()
        if not _is_allowed(nm):
            return m.group(0)
        args = {}
        for ln in str(m.group(2) or "").splitlines():
            pm = re.match(r'^\s*([a-zA-Z0-9_]+)\s*:\s*(.*)$', ln)
            if pm:
                args[pm.group(1).strip()] = _parse_direct_param_val(pm.group(2))
        if nm:
            found.append(_make_direct_tc(_canon(nm), args))
            return ""
        return m.group(0)

    cleaned = re.sub(r'\[tool\s*:\s*([a-zA-Z0-9_]+)\]\s*\n((?:[a-zA-Z0-9_]+\s*:\s*[^\n]*(?:\n|$))+)', _consume_bracket_tc, cleaned, flags=re.IGNORECASE)

    # Ekstrak bare named tool calls (contoh dari log: run_command\nkode\nSalin\n..., read_file\nfile.py [1-50], list_dir\nC:\...)
    if allow_set:
        bare_tcs, cleaned = _extract_bare_named_tool_calls(cleaned, allow_set)
        if bare_tcs:
            found.extend(bare_tcs)

    cleaned = re.sub(r'</?(?:antml:)?function_calls>', '', cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r'<tool_call>\s*</tool_call>', '', cleaned, flags=re.IGNORECASE)
    return found, cleaned.strip()


def _split_tagged_and_untagged_reasoning(raw_content, existing_reasoning=None, had_tool_calls=False, strip_untagged=True):
    """Memisahkan blok <think>...</think>, stray </think>, <think> tak tertutup, dan (opsional) monolog internal Inggris yang bocor."""
    text = str(raw_content or "")
    reasoning_parts = []
    if existing_reasoning and str(existing_reasoning).strip():
        reasoning_parts.append(str(existing_reasoning).strip())

    # 1. Blok <think>...</think> lengkap
    for m in re.finditer(r"<think>([\s\S]*?)</think>", text, flags=re.IGNORECASE):
        chunk = m.group(1).strip()
        if chunk:
            reasoning_parts.append(chunk)
    text = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE).strip()

    # 2. Stray </think> tanpa pembuka <think>
    if "</think>" in text.lower():
        parts = re.split(r"</think>", text, maxsplit=1, flags=re.IGNORECASE)
        if len(parts) > 1:
            prefix = parts[0].strip()
            if prefix:
                reasoning_parts.append(prefix)
            text = parts[1].strip()

    # 3. <think> tanpa penutup </think> (terpotong)
    if "<think>" in text.lower():
        parts = re.split(r"<think>", text, maxsplit=1, flags=re.IGNORECASE)
        if len(parts) > 1:
            tail = parts[1].strip()
            if tail:
                reasoning_parts.append(tail)
            text = parts[0].strip()

    # 4. Monolog internal Inggris tanpa tag yang bocor
    if strip_untagged and text and _INTERNAL_MONOLOGUE_RE.search(text):
        # Cek apakah ada sambungan langsung ke kalimat bahasa Indonesia di akhir
        m_id = re.search(
            r"(?:^|(?<=[.!?:\n]))\s*((?:Sekarang saya|Baik, saya|Oke, saya|Saya (?:cek|periksa|lanjutkan|mulai|jalankan))\b[\s\S]*)$",
            text,
        )
        if had_tool_calls:
            # Jika sudah ada tool call, seluruh sisa monolog internal dipindah ke reasoning
            reasoning_parts.append(text.strip())
            text = ""
        elif m_id and m_id.start(1) > 0:
            leak = text[:m_id.start(1)].strip()
            if leak and _INTERNAL_MONOLOGUE_RE.search(leak):
                reasoning_parts.append(leak)
                text = m_id.group(1).strip()
        else:
            # Tidak ada jawaban akhir yang bersih, pindahkan monolog ke reasoning
            reasoning_parts.append(text.strip())
            text = ""

    combined_reasoning = "\n\n".join(p for p in reasoning_parts if p).strip() or None
    return text.strip(), combined_reasoning


def _is_rebellion_or_unparsed_tool_output(raw_content, allowed_tool_names=None):
    """Mendeteksi apakah output model membangkang (narasi tanpa aksi / pseudo-tool gagal diparse / halusinasi cache)."""
    text = str(raw_content or "").strip()
    if not text:
        return False
    if re.search(
        r'"tool_calls"|<tool_call|</tool_call|<function=|<function\b|</function>|<invoke\b|</invoke>|'
        r'<parameter=|<parameter\b|\[tool\s*:|Tool\s+call\s*:',
        text,
        flags=re.IGNORECASE,
    ):
        return True
    if _INTERNAL_MONOLOGUE_RE.search(text):
        return True
    tool_set = {str(n).strip().lower() for n in (allowed_tool_names or []) if str(n).strip()} or _KNOWN_AGENT_TOOL_FALLBACK
    # Deteksi baris nama tool berdiri sendiri yang diikuti kode/Salin/path/argumen
    if tool_set:
        names_alt = "|".join(re.escape(n) for n in sorted(tool_set, key=len, reverse=True))
        if re.search(
            rf"(?:^|\n)[ \t]*(?:`|\*\*)?({names_alt})(?:`|\*\*)?[ \t]*:?[ \t]*\n(?:[ \t]*(?:kode|salin|copy|code)[ \t]*\n|[ \t]*```)",
            text,
            flags=re.IGNORECASE,
        ):
            return True
    # Deteksi jawaban pendek "Saya cek..." / "Baik, saya mulai dengan memeriksa..." tanpa memanggil tool
    if len(text) <= 320 and _NARRATED_INACTION_ID_RE.search(text):
        return True
    return False


def _sanitize_poisoned_assistant_history(text, allowed_tool_names=None):
    """Membersihkan pesan assistant lama di history dari fake tool call & label UI agar model tidak meniru pola buruk."""
    raw = str(text or "")
    if not raw.strip():
        return raw
    check_names = set(allowed_tool_names or ()) | _KNOWN_AGENT_TOOL_FALLBACK
    had_fake = bool(
        _INTERNAL_MONOLOGUE_RE.search(raw)
        or re.search(r"<tool_call|<function=|<invoke|\[tool\s*:|Tool\s+call\s*:", raw, flags=re.IGNORECASE)
        or re.search(r"(?:^|\n)[ \t]*(?:kode|salin)[ \t]*(?:\n|$)", raw, flags=re.IGNORECASE)
    )
    if not had_fake:
        # Cek apakah ada bare tool block
        names_alt = "|".join(re.escape(n) for n in sorted(check_names, key=len, reverse=True))
        if names_alt and re.search(rf"(?:^|\n)[ \t]*(?:{names_alt})[ \t]*:?[ \t]*\n", raw, flags=re.IGNORECASE):
            had_fake = True
    if not had_fake:
        return raw

    _, cleaned = _extract_all_direct_tool_calls(raw, allowed_tool_names=check_names)
    cleaned, _ = _split_tagged_and_untagged_reasoning(cleaned)
    cleaned = re.sub(r"<tool_call>[\s\S]*?(?:</tool_call>|$)", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"<function\s*=[^>]*>[\s\S]*?(?:</function>|$)", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"<(?:antml:)?invoke\b[^>]*>[\s\S]*?(?:</(?:antml:)?invoke>|$)", "", cleaned, flags=re.IGNORECASE)
    cleaned = _strip_ui_noise_lines(cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    return cleaned if cleaned else "(Previous draft was ignored because it printed plain text instead of invoking a real tool.)"


def _build_direct_tool_guide(tools):
    if not isinstance(tools, list) or not tools:
        return ""
    lines = [
        "",
        _AGENT_EXEC_DIRECTIVE,
        "",
        "[AVAILABLE TOOLS]",
        'When calling a tool, emit EXACTLY: <tool_call>{"name":"TOOL_NAME","arguments":{...}}</tool_call>',
        "NEVER print a tool name outside <tool_call>...</tool_call>, and NEVER use markdown code blocks to simulate a tool call.",
    ]
    for t in tools:
        if not isinstance(t, dict):
            continue
        fn = t.get("function") if isinstance(t.get("function"), dict) else t
        nm = str(fn.get("name") or "").strip()
        if not nm:
            continue
        desc = str(fn.get("description") or "").replace("\n", " ").strip()[:180]
        params = fn.get("parameters") or {}
        try:
            params_s = json.dumps(params, ensure_ascii=False)
        except Exception:
            params_s = "{}"
        lines.append(f"- {nm}: {desc} | params: {params_s}")
    return "\n".join(lines)


def _build_corrective_messages(raw_messages, tools):
    """Susun pesan korektif 1x retry ketika model membangkang (narasi/monolog/pseudo-tool tanpa tool_call)."""
    base_msgs = _build_direct_llm_messages(raw_messages, tools=tools, inject_prompt_tools=True)
    tool_names = sorted(_get_direct_tool_names(tools))
    names_hint = ", ".join(tool_names[:40]) if tool_names else "(see available tools)"
    base_msgs.append({
        "role": "user",
        "content": (
            "[SYSTEM CORRECTION — REAL TOOL CALL REQUIRED]\n"
            "Your previous output was REJECTED because you leaked internal reasoning, narrated intentions instead of acting, "
            "or printed fake/plain-text tool names instead of invoking a real tool.\n"
            "Do NOT apologize, do NOT explain, and do NOT use markdown/code blocks or 'kode'/'Salin'.\n"
            'Emit the required real tool call(s) NOW using ONLY: <tool_call>{"name":"TOOL_NAME","arguments":{...}}</tool_call>\n'
            f"Valid tool names: {names_hint}"
        ),
    })
    return base_msgs


def _build_direct_llm_messages(raw_messages, tools=None, inject_prompt_tools=False):
    out = []
    call_id_to_name = {}
    allowed_tool_names = _get_direct_tool_names(tools)
    has_tools = bool(allowed_tool_names)
    for m in (raw_messages or []):
        if not isinstance(m, dict):
            continue
        tcs = m.get("tool_calls")
        if isinstance(tcs, list):
            for tc in tcs:
                if isinstance(tc, dict) and tc.get("id"):
                    fn = tc.get("function") if isinstance(tc.get("function"), dict) else {}
                    nm = fn.get("name") or tc.get("name") or "tool"
                    call_id_to_name[tc["id"]] = nm

    if not inject_prompt_tools:
        sys_directive_added = False
        for m in (raw_messages or []):
            if not isinstance(m, dict):
                continue
            role = str(m.get("role") or "user").strip().lower()
            if role not in ("system", "user", "assistant", "tool"):
                role = "user"
            content_val = m.get("content", "")
            if role == "system" and has_tools and not sys_directive_added:
                txt = _flatten_content_text(content_val)
                if "[AUTONOMOUS AGENT PLANNING, EXECUTION & LANGUAGE RULES]" not in txt:
                    content_val = (txt + "\n\n" + _AGENT_EXEC_DIRECTIVE).strip()
                sys_directive_added = True
            elif role == "assistant" and has_tools and not m.get("tool_calls") and isinstance(content_val, str):
                content_val = _sanitize_poisoned_assistant_history(content_val, allowed_tool_names=allowed_tool_names)
            msg_copy = {"role": role, "content": content_val}
            if role == "assistant" and isinstance(m.get("tool_calls"), list) and m.get("tool_calls"):
                msg_copy["tool_calls"] = m["tool_calls"]
            if role == "tool":
                if m.get("tool_call_id"):
                    msg_copy["tool_call_id"] = m["tool_call_id"]
                if m.get("name"):
                    msg_copy["name"] = m["name"]
            out.append(msg_copy)
        if has_tools and not sys_directive_added:
            out.insert(0, {"role": "system", "content": _AGENT_EXEC_DIRECTIVE})
        return out

    tool_guide = _build_direct_tool_guide(tools)
    sys_injected = False
    for m in (raw_messages or []):
        if not isinstance(m, dict):
            continue
        role = str(m.get("role") or "user").strip().lower()
        content = m.get("content", "")
        if role == "system":
            txt = _flatten_content_text(content)
            if tool_guide and not sys_injected:
                txt = (txt + "\n" + tool_guide).strip()
                sys_injected = True
            out.append({"role": "system", "content": txt})
        elif role == "assistant" and isinstance(m.get("tool_calls"), list) and m.get("tool_calls"):
            txt = _flatten_content_text(content)
            tc_blocks = []
            for tc in m["tool_calls"]:
                if not isinstance(tc, dict):
                    continue
                fn = tc.get("function") if isinstance(tc.get("function"), dict) else {}
                nm = fn.get("name") or tc.get("name") or "tool"
                raw_args = fn.get("arguments") if fn.get("arguments") is not None else tc.get("arguments", tc.get("args", {}))
                if isinstance(raw_args, str):
                    try:
                        parsed_a = json.loads(raw_args)
                    except Exception:
                        parsed_a = {}
                elif isinstance(raw_args, (dict, list)):
                    parsed_a = raw_args
                else:
                    parsed_a = {}
                tc_blocks.append(f"<tool_call>{json.dumps({'name': nm, 'arguments': parsed_a}, ensure_ascii=False)}</tool_call>")
            combined = "\n".join([p for p in [txt, "\n".join(tc_blocks)] if p]).strip()
            out.append({"role": "assistant", "content": combined})
        elif role == "assistant" and has_tools and isinstance(content, str):
            out.append({
                "role": "assistant",
                "content": _sanitize_poisoned_assistant_history(content, allowed_tool_names=allowed_tool_names),
            })
        elif role == "tool":
            nm = m.get("name") or call_id_to_name.get(m.get("tool_call_id"), "tool")
            t_txt = f"[TOOL RESULT {nm}]:\n{_flatten_content_text(content)}"
            if out and out[-1].get("role") == "user" and str(out[-1].get("content") or "").startswith("[TOOL RESULT "):
                out[-1]["content"] = out[-1]["content"] + "\n\n" + t_txt
            else:
                out.append({"role": "user", "content": t_txt})
        else:
            out.append({"role": "user" if role not in ("user", "assistant") else role, "content": content})

    if tool_guide and not sys_injected:
        out.insert(0, {"role": "system", "content": tool_guide.strip()})
    return out


def _estimate_direct_prompt_tokens(raw_messages, tools=None):
    total_chars = 0
    for m in (raw_messages or []):
        if not isinstance(m, dict):
            continue
        total_chars += len(_flatten_content_text(m.get("content", ""))) + 16
        if m.get("tool_calls"):
            try:
                total_chars += len(json.dumps(m["tool_calls"], ensure_ascii=False))
            except Exception:
                pass
    if tools:
        try:
            total_chars += len(json.dumps(tools, ensure_ascii=False))
        except Exception:
            pass
    return max(16, int(total_chars / 3.2))


def _compute_direct_max_tokens(llm, raw_messages, client_max_tokens, tools=None):
    active_ctx = get_active_model_ctx(llm) if llm is not None else 32768
    if not active_ctx or active_ctx < 2048:
        active_ctx = 32768
    prompt_est = _estimate_direct_prompt_tokens(raw_messages, tools=tools)
    remaining = max(1024, active_ctx - prompt_est - 256)
    desired = int(client_max_tokens) if client_max_tokens else 16384
    return min(max(64, desired), remaining)


def _merge_direct_stop_tokens(client_stop):
    stops = list(_DIRECT_STOP_TOKENS)
    if isinstance(client_stop, str) and client_stop.strip():
        if client_stop not in stops:
            stops.append(client_stop)
    elif isinstance(client_stop, list):
        for s in client_stop:
            if isinstance(s, str) and s.strip() and s not in stops:
                stops.append(s)
    return stops


def _split_direct_think_tags(buf, in_think):
    """Memisahkan tag <think>...</think> secara aman saat streaming."""
    events = []
    cur = buf
    while cur:
        if not in_think:
            low = cur.lower()
            idx_open = low.find("<think>")
            idx_close = low.find("</think>")
            if idx_close != -1 and (idx_open == -1 or idx_close < idx_open):
                if idx_close > 0:
                    events.append(("reasoning", cur[:idx_close]))
                cur = cur[idx_close + 8:]
                continue
            if idx_open != -1:
                if idx_open > 0:
                    events.append(("content", cur[:idx_open]))
                cur = cur[idx_open + 7:]
                in_think = True
                continue
            # Tahan suffix parsial seperti "<thi" atau "</thi"
            hold = 0
            for target in ("<think>", "</think>"):
                for k in range(min(len(target) - 1, len(low)), 0, -1):
                    if target.startswith(low[-k:]):
                        if k > hold:
                            hold = k
                        break
            if hold > 0:
                emit = cur[:-hold]
                if emit:
                    events.append(("content", emit))
                return events, cur[-hold:], in_think
            events.append(("content", cur))
            return events, "", in_think
        else:
            idx = cur.lower().find("</think>")
            if idx != -1:
                if idx > 0:
                    events.append(("reasoning", cur[:idx]))
                cur = cur[idx + 8:]
                in_think = False
                continue
            hold = 0
            low = cur.lower()
            target = "</think>"
            for k in range(min(len(target) - 1, len(low)), 0, -1):
                if target.startswith(low[-k:]):
                    hold = k
                    break
            if hold > 0:
                emit = cur[:-hold]
                if emit:
                    events.append(("reasoning", emit))
                return events, cur[-hold:], in_think
            events.append(("reasoning", cur))
            return events, "", in_think
    return events, "", in_think


def _strip_residual_pseudo_tools(text, allowed_tool_names=None):
    out = str(text or "")
    if not out:
        return ""
    out = re.sub(r"<tool_call>[\s\S]*?(?:</tool_call>|$)", "", out, flags=re.IGNORECASE)
    out = re.sub(r"</tool_call>", "", out, flags=re.IGNORECASE)
    out = re.sub(r"<(?:antml:)?function_calls>[\s\S]*?(?:</(?:antml:)?function_calls>|$)", "", out, flags=re.IGNORECASE)
    out = re.sub(r"<(?:antml:)?invoke\b[^>]*>[\s\S]*?(?:</(?:antml:)?invoke>|$)", "", out, flags=re.IGNORECASE)
    out = re.sub(r"<function\s*=[^>]*>[\s\S]*?(?:</function>|$)", "", out, flags=re.IGNORECASE)
    out = re.sub(r"<function\b[^>]*>[\s\S]*?(?:</function>|$)", "", out, flags=re.IGNORECASE)
    out = re.sub(r"<parameter\s*=[^>]*>[\s\S]*?(?:</parameter>|$)", "", out, flags=re.IGNORECASE)
    out = re.sub(r"\[tool\s*:\s*[a-zA-Z0-9_]+\][\s\S]*?(?=\n\n|$)", "", out, flags=re.IGNORECASE)
    out = re.sub(r"Tool\s+call\s*:\s*[a-zA-Z0-9_]+\s*\n+```(?:[a-zA-Z0-9_-]+)?\s*[\s\S]*?(?:```|$)", "", out, flags=re.IGNORECASE)
    out = _strip_ui_noise_lines(out)
    return re.sub(r"\n{3,}", "\n\n", out).strip()


def _finalize_direct_agent_output(raw_content, reasoning_content, tool_calls, allowed_tool_names):
    """Normalisasi output direct model: ekstrak pseudo/XML/JSON/bare tool calls & bersihkan reasoning yang bocor."""
    raw_txt = str(raw_content or "")
    tcs = list(tool_calls or [])

    # 1. Pisahkan HANYA tag <think>...</think> / stray </think> / unclosed <think> dulu
    #    agar pseudo-tool call di bawah monolog Inggris tetap dapat diekstrak!
    clean_txt, combined_reasoning = _split_tagged_and_untagged_reasoning(
        raw_txt,
        existing_reasoning=reasoning_content,
        had_tool_calls=bool(tcs),
        strip_untagged=False,
    )

    # 2. Jika belum ada native tool_calls, coba ekstrak dari teks (termasuk bare tool call dari log!)
    if not tcs and clean_txt:
        extracted_tcs, stripped = _extract_all_direct_tool_calls(
            clean_txt,
            allowed_tool_names=allowed_tool_names if allowed_tool_names else None,
        )
        if extracted_tcs:
            tcs = extracted_tcs
            clean_txt = stripped

    # 3. Setelah ekstraksi tool call, bersihkan ulang monolog internal & sisa markup pseudo-tool
    clean_txt, combined_reasoning = _split_tagged_and_untagged_reasoning(
        clean_txt,
        existing_reasoning=combined_reasoning,
        had_tool_calls=bool(tcs),
    )
    if clean_txt and re.search(r"<tool_call|<function=|<invoke|\[tool\s*:|Tool\s+call\s*:|^\s*(?:kode|salin)\s*$", clean_txt, flags=re.IGNORECASE | re.MULTILINE):
        clean_txt = _strip_residual_pseudo_tools(clean_txt, allowed_tool_names=allowed_tool_names)
    return clean_txt, combined_reasoning, tcs


def _call_direct_llm(llm, raw_messages, tools=None, tool_choice=None, stream=False, call_kwargs=None, force_prompt_tools=False):
    kw = dict(call_kwargs or {})
    kw["stream"] = bool(stream)
    if force_prompt_tools:
        forced_msgs = _build_direct_llm_messages(raw_messages, tools=tools, inject_prompt_tools=True)
        return llm.create_chat_completion(messages=forced_msgs, **kw)

    has_tool_history = any(
        isinstance(m, dict) and (m.get("role") == "tool" or m.get("tool_calls"))
        for m in (raw_messages or [])
    )
    use_native_tools = bool(tools) or has_tool_history
    if use_native_tools:
        try:
            native_msgs = _build_direct_llm_messages(raw_messages, tools=tools, inject_prompt_tools=False)
            native_kw = dict(kw)
            if tools:
                native_kw["tools"] = tools
                if tool_choice is not None:
                    native_kw["tool_choice"] = tool_choice
            return llm.create_chat_completion(messages=native_msgs, **native_kw)
        except Exception as native_err:
            print(f"[DirectAPI] Native tool/template fallback -> prompt injection: {native_err}")

    fallback_msgs = _build_direct_llm_messages(raw_messages, tools=tools, inject_prompt_tools=True)
    return llm.create_chat_completion(messages=fallback_msgs, **kw)


def _format_stream_tool_calls(tool_calls):
    out = []
    for idx, tc in enumerate(tool_calls or []):
        if not isinstance(tc, dict):
            continue
        item = dict(tc)
        if "index" not in item:
            item["index"] = idx
        out.append(item)
    return out


def _stream_direct_model_completion(
    messages,
    model_name,
    effective_version,
    tools=None,
    tool_choice=None,
    client_max_tokens=None,
    data=None,
):
    llm = state.llm
    if llm is None:
        return jsonify({
            "error": {
                "message": "Model server belum siap dimuat.",
                "type": "server_error",
                "code": "model_not_loaded",
            }
        }), 503

    req_data = data or {}
    response_id = f"chatcmpl-shiro-direct-{secrets.token_hex(8)}"
    created_time = int(time.time())
    max_tokens = _compute_direct_max_tokens(llm, messages, client_max_tokens, tools=tools)
    temperature = float(req_data.get("temperature")) if req_data.get("temperature") is not None else 0.3
    top_p = float(req_data.get("top_p")) if req_data.get("top_p") is not None else 0.9
    allowed_tool_names = _get_direct_tool_names(tools)
    agent_intercept = bool(allowed_tool_names)
    call_kwargs = {
        "temperature": temperature,
        "top_p": top_p,
        "max_tokens": max_tokens,
        "stop": _merge_direct_stop_tokens(req_data.get("stop")),
    }

    def _sse():
        chunk_q = queue.Queue()
        cancel_ev = threading.Event()
        saw_tool_call = False
        finish_reason = "stop"
        tag_carry = ""
        in_think = False
        buffered_content = []
        buffered_reasoning = []
        native_tool_calls = []

        yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'role': 'assistant'}, 'finish_reason': None}]})}\n\n"

        def _worker():
            acquired = False
            try:
                state.llm_lock.acquire()
                acquired = True
                if cancel_ev.is_set():
                    return
                res_gen = _call_direct_llm(
                    llm,
                    messages,
                    tools=tools,
                    tool_choice=tool_choice,
                    stream=True,
                    call_kwargs=call_kwargs,
                )
                if isinstance(res_gen, dict):
                    chunk_q.put(("sync", res_gen))
                    return
                for chunk in res_gen:
                    if cancel_ev.is_set():
                        break
                    chunk_q.put(("chunk", chunk))
            except Exception as exc:
                chunk_q.put(("error", exc))
            finally:
                if acquired:
                    try:
                        state.llm_lock.release()
                    except RuntimeError:
                        pass
                chunk_q.put(("end", None))

        def _repair_worker(repair_q):
            acquired = False
            try:
                state.llm_lock.acquire()
                acquired = True
                if cancel_ev.is_set():
                    return
                repair_kw = dict(call_kwargs)
                repair_kw["temperature"] = min(float(call_kwargs.get("temperature", 0.2)), 0.1)
                repair_kw["stream"] = False
                repair_msgs = _build_corrective_messages(messages, tools)
                res_fix = llm.create_chat_completion(messages=repair_msgs, **repair_kw)
                repair_q.put(("ok", res_fix))
            except Exception as exc:
                repair_q.put(("error", exc))
            finally:
                if acquired:
                    try:
                        state.llm_lock.release()
                    except RuntimeError:
                        pass
                repair_q.put(("end", None))

        t = threading.Thread(target=_worker, daemon=True)
        t.start()

        try:
            while True:
                try:
                    kind, payload = chunk_q.get(timeout=_DIRECT_PING_INTERVAL)
                except queue.Empty:
                    yield ": ping\n\n"
                    continue

                if kind == "end":
                    break
                if kind == "error":
                    err_obj = {"error": {"message": str(payload), "type": "server_error"}}
                    yield f"data: {json.dumps(err_obj)}\n\n"
                    finish_reason = "stop"
                    break
                if kind == "sync":
                    choices = payload.get("choices") or []
                    if choices:
                        c0 = choices[0]
                        msg = c0.get("message") or {}
                        r_txt = msg.get("reasoning_content") or ""
                        c_txt = msg.get("content") or ""
                        if msg.get("tool_calls"):
                            native_tool_calls.extend(msg["tool_calls"])
                            saw_tool_call = True
                            yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'tool_calls': _format_stream_tool_calls(msg['tool_calls'])}, 'finish_reason': None}]})}\n\n"
                        if agent_intercept:
                            if r_txt:
                                buffered_reasoning.append(r_txt)
                                yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'reasoning_content': r_txt}, 'finish_reason': None}]})}\n\n"
                            if c_txt:
                                buffered_content.append(c_txt)
                        else:
                            if r_txt:
                                yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'reasoning_content': r_txt}, 'finish_reason': None}]})}\n\n"
                            if c_txt and not r_txt:
                                evs, rem, in_think = _split_direct_think_tags(c_txt, in_think)
                                if rem:
                                    evs.append(("reasoning" if in_think else "content", rem))
                                for ek, ev in evs:
                                    field = "reasoning_content" if ek == "reasoning" else "content"
                                    yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {field: ev}, 'finish_reason': None}]})}\n\n"
                            elif c_txt:
                                yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'content': c_txt}, 'finish_reason': None}]})}\n\n"
                        fr = c0.get("finish_reason")
                        if fr:
                            finish_reason = fr
                    break

                choices = payload.get("choices") or [] if isinstance(payload, dict) else []
                if not choices:
                    continue
                c0 = choices[0]
                delta = c0.get("delta") or {}
                if c0.get("finish_reason"):
                    finish_reason = c0["finish_reason"]

                if delta.get("reasoning_content"):
                    if agent_intercept:
                        buffered_reasoning.append(delta["reasoning_content"])
                    yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'reasoning_content': delta['reasoning_content']}, 'finish_reason': None}]})}\n\n"

                if delta.get("tool_calls"):
                    saw_tool_call = True
                    native_tool_calls.extend(delta["tool_calls"])
                    yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'tool_calls': delta['tool_calls']}, 'finish_reason': None}]})}\n\n"

                tok = delta.get("content")
                if isinstance(tok, str) and tok:
                    evs, tag_carry, in_think = _split_direct_think_tags(tag_carry + tok, in_think)
                    for ek, ev in evs:
                        if not ev:
                            continue
                        if ek == "reasoning":
                            if agent_intercept:
                                buffered_reasoning.append(ev)
                            yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'reasoning_content': ev}, 'finish_reason': None}]})}\n\n"
                        elif agent_intercept:
                            buffered_content.append(ev)
                        else:
                            yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'content': ev}, 'finish_reason': None}]})}\n\n"

            if tag_carry:
                if in_think:
                    if agent_intercept:
                        buffered_reasoning.append(tag_carry)
                    yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'reasoning_content': tag_carry}, 'finish_reason': None}]})}\n\n"
                elif agent_intercept:
                    buffered_content.append(tag_carry)
                else:
                    yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'content': tag_carry}, 'finish_reason': None}]})}\n\n"
                tag_carry = ""

            # Saat mode agent (tools aktif), proses buffer agar fake/XML/bare tool calls & monolog tidak pernah bocor
            if agent_intercept and not saw_tool_call:
                raw_buf = "".join(buffered_content)
                existing_r = "".join(buffered_reasoning).strip()
                clean_txt, combined_r, extracted_tcs = _finalize_direct_agent_output(
                    raw_buf,
                    existing_r,
                    native_tool_calls,
                    allowed_tool_names,
                )

                # Jika masih tidak ada tool call dan model jelas membangkang / bocor monolog / pseudo-tool gagal diparse -> 1x corrective retry
                if not extracted_tcs and (
                    _is_rebellion_or_unparsed_tool_output(raw_buf, allowed_tool_names)
                    or _is_rebellion_or_unparsed_tool_output(clean_txt, allowed_tool_names)
                ) and not cancel_ev.is_set():
                    repair_q = queue.Queue()
                    rt = threading.Thread(target=_repair_worker, args=(repair_q,), daemon=True)
                    rt.start()
                    fix_res = None
                    while True:
                        try:
                            rk, rp = repair_q.get(timeout=_DIRECT_PING_INTERVAL)
                        except queue.Empty:
                            yield ": ping\n\n"
                            continue
                        if rk == "end":
                            break
                        if rk == "ok":
                            fix_res = rp
                    if isinstance(fix_res, dict):
                        fc0 = (fix_res.get("choices") or [{}])[0]
                        fmsg = fc0.get("message") or {}
                        f_clean, f_r, f_tcs = _finalize_direct_agent_output(
                            fmsg.get("content") or "",
                            fmsg.get("reasoning_content") or "",
                            fmsg.get("tool_calls") or [],
                            allowed_tool_names,
                        )
                        if f_tcs or (f_clean and not _is_rebellion_or_unparsed_tool_output(f_clean, allowed_tool_names)):
                            clean_txt, combined_r, extracted_tcs = f_clean, f_r, f_tcs

                extra_r = combined_r[len(existing_r):].strip() if (combined_r and existing_r and combined_r.startswith(existing_r)) else (combined_r if combined_r and combined_r != existing_r else "")
                if extra_r:
                    yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'reasoning_content': extra_r}, 'finish_reason': None}]})}\n\n"
                if extracted_tcs:
                    saw_tool_call = True
                    yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'tool_calls': _format_stream_tool_calls(extracted_tcs)}, 'finish_reason': None}]})}\n\n"
                elif clean_txt:
                    yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'content': clean_txt}, 'finish_reason': None}]})}\n\n"
        except (GeneratorExit, BrokenPipeError, ConnectionResetError):
            cancel_ev.set()
            return
        finally:
            cancel_ev.set()

        final_fr = "tool_calls" if (saw_tool_call and finish_reason == "stop") else finish_reason
        yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {}, 'finish_reason': final_fr}]})}\n\n"
        yield "data: [DONE]\n\n"

    return Response(
        _sse(),
        mimetype="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def _run_direct_model_completion(
    messages,
    model_name,
    effective_version,
    tools=None,
    tool_choice=None,
    client_max_tokens=None,
    data=None,
):
    llm = state.llm
    if llm is None:
        return jsonify({
            "error": {
                "message": "Model server belum siap dimuat.",
                "type": "server_error",
                "code": "model_not_loaded",
            }
        }), 503

    req_data = data or {}
    max_tokens = _compute_direct_max_tokens(llm, messages, client_max_tokens, tools=tools)
    temperature = float(req_data.get("temperature")) if req_data.get("temperature") is not None else 0.3
    top_p = float(req_data.get("top_p")) if req_data.get("top_p") is not None else 0.9
    allowed_tool_names = _get_direct_tool_names(tools)
    call_kwargs = {
        "temperature": temperature,
        "top_p": top_p,
        "max_tokens": max_tokens,
        "stop": _merge_direct_stop_tokens(req_data.get("stop")),
    }

    with state.llm_lock:
        res = _call_direct_llm(
            llm,
            messages,
            tools=tools,
            tool_choice=tool_choice,
            stream=False,
            call_kwargs=call_kwargs,
        )

    c0 = (res.get("choices") or [{}])[0] if isinstance(res, dict) else {}
    msg = c0.get("message") or {}
    raw_orig_content = str(msg.get("content") or "")
    raw_content, reasoning_content, tool_calls = _finalize_direct_agent_output(
        raw_orig_content,
        msg.get("reasoning_content"),
        msg.get("tool_calls") or [],
        allowed_tool_names,
    )

    # 1x corrective retry bila mode agent (tools aktif) tapi model membangkang / bocor monolog / pseudo-tool gagal diparse
    if allowed_tool_names and not tool_calls and (
        _is_rebellion_or_unparsed_tool_output(raw_orig_content, allowed_tool_names)
        or _is_rebellion_or_unparsed_tool_output(raw_content, allowed_tool_names)
    ):
        repair_kw = dict(call_kwargs)
        repair_kw["temperature"] = min(float(call_kwargs.get("temperature", 0.2)), 0.1)
        repair_kw["stream"] = False
        repair_msgs = _build_corrective_messages(messages, tools)
        with state.llm_lock:
            fix_res = llm.create_chat_completion(messages=repair_msgs, **repair_kw)
        if isinstance(fix_res, dict):
            fc0 = (fix_res.get("choices") or [{}])[0]
            fmsg = fc0.get("message") or {}
            f_clean, f_r, f_tcs = _finalize_direct_agent_output(
                fmsg.get("content") or "",
                fmsg.get("reasoning_content"),
                fmsg.get("tool_calls") or [],
                allowed_tool_names,
            )
            if f_tcs or (f_clean and not _is_rebellion_or_unparsed_tool_output(f_clean, allowed_tool_names)):
                res = fix_res
                c0 = fc0
                raw_content, reasoning_content, tool_calls = f_clean, f_r, f_tcs

    usage = res.get("usage") if isinstance(res, dict) and isinstance(res.get("usage"), dict) else None
    if not usage:
        p_tok = _estimate_direct_prompt_tokens(messages, tools=tools)
        c_tok = max(1, int((len(raw_content) + len(str(reasoning_content or ""))) / 3.2))
        usage = {"prompt_tokens": p_tok, "completion_tokens": c_tok, "total_tokens": p_tok + c_tok}

    msg_obj = {"role": "assistant", "content": raw_content}
    if reasoning_content:
        msg_obj["reasoning_content"] = reasoning_content
    if tool_calls:
        msg_obj["tool_calls"] = tool_calls

    fr = c0.get("finish_reason") or ("tool_calls" if tool_calls else "stop")
    if tool_calls and fr == "stop":
        fr = "tool_calls"

    return jsonify({
        "id": f"chatcmpl-shiro-direct-{secrets.token_hex(8)}",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": model_name,
        "api_version": effective_version,
        "direct_model": True,
        "choices": [
            {
                "index": 0,
                "message": msg_obj,
                "finish_reason": fr,
            }
        ],
        "usage": usage,
    })

def handle_openai_chat_completions(api_version="v1"):
    """
    OpenAI-compatible Chat Completions API endpoint handler:
    - v1: Default Shiro (100% Bahasa Indonesia, Persona Adik Manja)
    - v2: VTuber Engine (100% Japanese with [Tag] Expression Selector untuk VoiceVox TTS)
    - v3: Custom Base Prompt (Bebas mengikuti system prompt dari payload client tanpa paksaan bahasa)
    """
    if not verify_api_key(allow_web_ui=False):
        return jsonify({
            "error": {
                "message": "Invalid or missing API Key. Provide 'Authorization: Bearer <SHIRO_API_KEY>' or 'X-API-Key: <SHIRO_API_KEY>'",
                "type": "invalid_request_error",
                "code": "unauthorized"
            }
        }), 401
        
    try:
        data = request.json or {}
        messages = data.get("messages", [])
        model_name = data.get("model", LYRA_DISPLAY_NAME)
        
        if not messages:
            return jsonify({
                "error": {
                    "message": "No messages provided in request",
                    "type": "invalid_request_error"
                }
            }), 400

        # Ekstrak custom system prompt jika disertakan
        client_system_prompt = data.get("custom_system_prompt") or data.get("system_prompt")
        for msg in messages:
            if msg.get("role") == "system":
                client_system_prompt = msg.get("content", "")
                break

        # Deteksi otomatis VTuber jika client masih memanggil route /v1 tapi membawa prompt VTuber
        effective_version = api_version
        if api_version == "v1" and client_system_prompt:
            lower_sys = client_system_prompt.lower()
            if any(k in lower_sys for k in ["virtual youtuber", "vtuber", "native japanese", "voicevox", "suisei", "[tag]"]):
                effective_version = "v2"

        # Ambil pesan user terakhir & ekstrak teks murni serta gambar multimodal
        user_message = ""
        incoming_images = []
        for msg in reversed(messages):
            if msg.get("role") == "user":
                content = msg.get("content", "")
                if isinstance(content, list):
                    text_parts = []
                    for part in content:
                        if isinstance(part, dict):
                            p_type = part.get("type", "")
                            if p_type == "text":
                                text_parts.append(part.get("text", ""))
                            elif p_type == "image_url":
                                img_url_obj = part.get("image_url", {})
                                if isinstance(img_url_obj, dict):
                                    url_val = img_url_obj.get("url", "")
                                    if url_val:
                                        incoming_images.append(url_val)
                                elif isinstance(img_url_obj, str) and img_url_obj:
                                    incoming_images.append(img_url_obj)
                    user_message = " ".join(text_parts).strip()
                elif isinstance(content, str):
                    user_message = content.strip()
                break

        # Gambar tambahan dari field images / frames (video sequence)
        extra_imgs = data.get("images") or data.get("frames") or []
        if isinstance(extra_imgs, list):
            for extra in extra_imgs:
                if isinstance(extra, str) and extra not in incoming_images:
                    incoming_images.append(extra)

        primary_image = incoming_images[0] if incoming_images else None

        # Agentic tools & tool choice (VtuberAI v2 murni roleplay langsung tanpa tool calling / deep search)
        if effective_version == "v2":
            tools = None
            tool_choice = None
        else:
            tools = data.get("tools")
            tool_choice = data.get("tool_choice")
        stream_mode = bool(data.get("stream", False))
        is_external_agent_req = bool(
            tools
            or any((m.get("role") == "tool" or m.get("tool_calls")) for m in messages if isinstance(m, dict))
        )
        if is_external_agent_req and api_version == "v1" and client_system_prompt:
            effective_version = "v3"

        # Jika pesan terakhir berakhir dengan role "tool", susun user_message dari hasil tool agar loop agent tidak kehilangan konteks
        if messages and isinstance(messages[-1], dict) and messages[-1].get("role") == "tool":
            trailing_tools = []
            for m in reversed(messages):
                if not isinstance(m, dict) or m.get("role") != "tool":
                    break
                t_name = m.get("name") or "tool"
                t_val = str(m.get("content") or "")
                trailing_tools.append(f"[HASIL TOOL {t_name}]:\n{t_val}")
            if trailing_tools:
                trailing_tools.reverse()
                user_message = "\n\n".join(trailing_tools)

        # Controlled reasoning parameters (untuk VTuber v2 wajib langsung menjawab tanpa <think>/CoT)
        if effective_version == "v2":
            reasoning_effort = None
            include_reasoning = False
        else:
            reasoning_effort = data.get("reasoning_effort") or data.get("thinking_budget")
            include_reasoning = bool(
                data.get("include_reasoning") or 
                (data.get("thinking") is not None) or 
                (reasoning_effort and str(reasoning_effort).lower() not in ["none", "false", "0"])
            )

        # Token output limit parameter
        client_max_tokens = data.get("max_tokens") or data.get("max_completion_tokens")

        # Direct-to-Model Bypass: request dari Desktop Agent / Gateway / OpenAI SDK / multi-turn API
        # langsung masuk ke otak LLM tanpa melewati memori, persona, cleaner, atau UI Web.
        force_web_pipeline = bool(data.get("use_web_pipeline", False))
        direct_mode = bool(
            effective_version != "v2"
            and not force_web_pipeline
            and (
                bool(data.get("direct_model"))
                or request.headers.get("X-Shiro-Direct-Model") == "1"
                or api_version == "v3"
                or is_external_agent_req
                or bool(client_system_prompt)
                or len(messages) > 1
            )
        )
        if direct_mode:
            if stream_mode:
                return _stream_direct_model_completion(
                    messages=messages,
                    model_name=model_name,
                    effective_version=effective_version,
                    tools=tools,
                    tool_choice=tool_choice,
                    client_max_tokens=client_max_tokens,
                    data=data,
                )
            return _run_direct_model_completion(
                messages=messages,
                model_name=model_name,
                effective_version=effective_version,
                tools=tools,
                tool_choice=tool_choice,
                client_max_tokens=client_max_tokens,
                data=data,
            )

        saved_img_rel = None
        if primary_image:
            try:
                import uuid
                v_dir = os.path.join("training_data", "vision", "images")
                os.makedirs(v_dir, exist_ok=True)
                fn = f"img_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}.jpg"
                fp = os.path.join(v_dir, fn)
                raw = primary_image.split(",", 1)[1] if "," in primary_image else primary_image
                with open(fp, "wb") as f_out:
                    f_out.write(base64.b64decode(raw))
                saved_img_rel = os.path.join("images", fn).replace("\\", "/")
            except Exception as e_img:
                print(f"[Completions] Warning saving image: {e_img}")

        memory = state.init_memory()
        log_msg = user_message if user_message else ("[Visual Sent]" if primary_image else "")
        should_log_web_memory = not is_external_agent_req
        if log_msg and should_log_web_memory:
            with memory.lock:
                memory.add_message("user", log_msg, image_path=saved_img_rel)
                memory.save_memory()

        if stream_mode:
            response_id = f"chatcmpl-shiro-{effective_version}-{secrets.token_hex(8)}"
            created_time = int(time.time())

            def _generate_openai_sse():
                final_reply = ""
                emitted_any = False
                yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'role': 'assistant'}, 'finish_reason': None}]})}\n\n"
                try:
                    for ev in stream_shiro_reply(
                        user_message,
                        image_base64=primary_image,
                        images_base64=incoming_images if len(incoming_images) > 1 else None,
                        api_version=effective_version,
                        custom_system_prompt=client_system_prompt,
                        incoming_messages=messages,
                        tools=tools,
                        tool_choice=tool_choice,
                        reasoning_effort=reasoning_effort,
                        include_reasoning=include_reasoning,
                        max_tokens=client_max_tokens,
                    ):
                        ev_type = ev.get("type")
                        if ev_type == "token":
                            tok = ev.get("token", "")
                            if tok:
                                emitted_any = True
                                final_reply += tok
                                yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'content': tok}, 'finish_reason': None}]})}\n\n"
                        elif ev_type == "done":
                            done_rep = ev.get("reply") or ""
                            if done_rep:
                                final_reply = done_rep
                            if not emitted_any and final_reply:
                                emitted_any = True
                                yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'content': final_reply}, 'finish_reason': None}]})}\n\n"
                        elif ev_type == "error":
                            err_rep = ev.get("reply") or ev.get("error") or ""
                            if err_rep and not emitted_any:
                                final_reply = err_rep
                                emitted_any = True
                                yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {'content': err_rep}, 'finish_reason': None}]})}\n\n"
                finally:
                    if final_reply and should_log_web_memory:
                        try:
                            with memory.lock:
                                memory.add_message("assistant", final_reply)
                                if effective_version == "v1" and (not primary_image or "poster tersebut" not in final_reply.lower()):
                                    memory.record_learned_pattern(log_msg, final_reply, image_path=saved_img_rel)
                                memory.update_emotional_state_from_response(final_reply)
                                memory.update_mood_from_emotions()
                                compress_old_messages(memory, keep_count=15)
                                memory.save_memory()
                        except Exception as e_mem:
                            print(f"[Completions Stream Save Warning]: {e_mem}")
                yield f"data: {json.dumps({'id': response_id, 'object': 'chat.completion.chunk', 'created': created_time, 'model': model_name, 'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]})}\n\n"
                yield "data: [DONE]\n\n"

            return Response(
                _generate_openai_sse(),
                mimetype="text/event-stream",
                headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
            )

        reply_result = get_shiro_reply(
            user_message,
            image_base64=primary_image,
            images_base64=incoming_images if len(incoming_images) > 1 else None,
            api_version=effective_version,
            custom_system_prompt=client_system_prompt,
            incoming_messages=messages,
            tools=tools,
            tool_choice=tool_choice,
            reasoning_effort=reasoning_effort,
            include_reasoning=include_reasoning,
            max_tokens=client_max_tokens,
            return_details=True
        )
        if isinstance(reply_result, tuple):
            reply, details = reply_result
        else:
            reply = reply_result
            details = {}

        if should_log_web_memory:
            with memory.lock:
                memory.add_message("assistant", reply)
                if effective_version == "v1" and (not primary_image or "poster tersebut" not in reply.lower()):
                    memory.record_learned_pattern(log_msg, reply, image_path=saved_img_rel)
                memory.update_emotional_state_from_response(reply)
                memory.update_mood_from_emotions()
                compress_old_messages(memory, keep_count=15)
                memory.save_memory()
            
        response_id = f"chatcmpl-shiro-{effective_version}-{secrets.token_hex(8)}"
        created_time = int(time.time())
        prompt_tokens = len(user_message.split()) if user_message else 1
        comp_tokens = len(reply.split()) if reply else 1

        msg_obj = {
            "role": "assistant",
            "content": reply
        }
        if effective_version != "v2" and details.get("reasoning_content"):
            msg_obj["reasoning_content"] = details["reasoning_content"]
        if details.get("tool_calls"):
            msg_obj["tool_calls"] = details["tool_calls"]

        finish_reason = details.get("finish_reason") or ("tool_calls" if details.get("tool_calls") else "stop")
        
        return jsonify({
            "id": response_id,
            "object": "chat.completion",
            "created": created_time,
            "model": model_name,
            "api_version": effective_version,
            "choices": [
                {
                    "index": 0,
                    "message": msg_obj,
                    "finish_reason": finish_reason
                }
            ],
            "usage": {
                "prompt_tokens": prompt_tokens,
                "completion_tokens": comp_tokens,
                "total_tokens": prompt_tokens + comp_tokens
            }
        })
    except Exception as e:
        print(f"Error in /{api_version}/chat/completions: {e}")
        return jsonify({
            "error": {
                "message": str(e),
                "type": "server_error"
            }
        }), 500

@openai_bp.route('/v1/chat/completions', methods=['POST'])
@openai_bp.route('/api/v1/chat/completions', methods=['POST'])
def openai_chat_completions_v1():
    return handle_openai_chat_completions(api_version="v1")

@openai_bp.route('/v2/chat/completions', methods=['POST'])
@openai_bp.route('/v2/v1/chat/completions', methods=['POST'])
@openai_bp.route('/api/v2/chat/completions', methods=['POST'])
@openai_bp.route('/api/v2/v1/chat/completions', methods=['POST'])
def openai_chat_completions_v2():
    return handle_openai_chat_completions(api_version="v2")

@openai_bp.route('/v3/chat/completions', methods=['POST'])
@openai_bp.route('/v3/v1/chat/completions', methods=['POST'])
@openai_bp.route('/api/v3/chat/completions', methods=['POST'])
@openai_bp.route('/api/v3/v1/chat/completions', methods=['POST'])
def openai_chat_completions_v3():
    return handle_openai_chat_completions(api_version="v3")

@openai_bp.route('/v1/models', methods=['GET'])
@openai_bp.route('/api/v1/models', methods=['GET'])
@openai_bp.route('/v2/models', methods=['GET'])
@openai_bp.route('/v2/v1/models', methods=['GET'])
@openai_bp.route('/api/v2/models', methods=['GET'])
@openai_bp.route('/api/v2/v1/models', methods=['GET'])
@openai_bp.route('/v3/models', methods=['GET'])
@openai_bp.route('/v3/v1/models', methods=['GET'])
@openai_bp.route('/api/v3/models', methods=['GET'])
@openai_bp.route('/api/v3/v1/models', methods=['GET'])
def openai_models():
    """List available models for OpenAI SDK compatibility"""
    config = load_model_config()
    current = config.get("current_model", "")
    current_name = get_model_display_name(current) if current else ""
    raw_models = config.get("available_models", [])
    
    try:
        from shiro.training.versioning import get_existing_trained_versions
        trained_versions = get_existing_trained_versions()
    except Exception:
        trained_versions = []

    model_ids = []
    model_path_by_id = {}
    if current_name and current_name not in model_ids:
        model_ids.append(current_name)
        model_path_by_id[current_name] = current

    for m_path in raw_models:
        m_name = get_model_display_name(m_path)
        if m_name and m_name not in model_ids:
            model_ids.append(m_name)
            model_path_by_id[m_name] = m_path

    for v in trained_versions:
        v_str = f"{float(v):.1f}" if isinstance(v, (int, float)) else str(v)
        t_name = f"ShiroHaru-{v_str}-Agent"
        if t_name not in model_ids:
            model_ids.append(t_name)

    if not model_ids:
        model_ids = [LYRA_DISPLAY_NAME, "Qwen3-32B", "Qwen2.5-VL-7B"]

    data = []
    now_ts = int(time.time())
    for mid in model_ids:
        ref_path = model_path_by_id.get(mid, mid)
        is_cur = (mid == current_name)
        ctx_win = (
            get_active_model_ctx(state.llm)
            if (is_cur and state.llm is not None)
            else get_optimal_model_tokens(ref_path)[0]
        )
        data.append({
            "id": mid,
            "name": mid,
            "object": "model",
            "created": now_ts,
            "owned_by": "shiro",
            "is_current": is_cur,
            "context_window": ctx_win
        })

    active_model = current_name or (model_ids[0] if model_ids else LYRA_DISPLAY_NAME)
    return jsonify({
        "object": "list",
        "data": data,
        "current_model": active_model
    })


# =====================================================================
# Dedicated Antigravity Unified Gateway (/antigravity)
# =====================================================================

ANTIGRAVITY_MODELS = {
    "shiroharu-orion-coding": {
        "display_name": "ShiroHaru-Orion - Coding",
        "max_tokens": 131072,
        "supports_thinking": True,
        "default_temperature": 0.2,
        "default_reasoning_effort": "medium",
        "upstream_env": "SHIRO_ANTIGRAVITY_CODING_URL",
    },
    "shiroharu-orion-reasoning": {
        "display_name": "ShiroHaru-Orion - Reasoning",
        "max_tokens": 131072,
        "supports_thinking": True,
        "default_temperature": 0.4,
        "default_reasoning_effort": "high",
        "upstream_env": "SHIRO_ANTIGRAVITY_REASONING_URL",
    },
    "shiroharu-orion-fast": {
        "display_name": "ShiroHaru-Orion - Fast",
        "max_tokens": 65536,
        "supports_thinking": False,
        "default_temperature": 0.2,
        "default_reasoning_effort": "none",
        "upstream_env": "SHIRO_ANTIGRAVITY_FAST_URL",
    },
}

_ANTIGRAVITY_LEGACY_ALIASES = {
    "shiroharu-orion": "shiroharu-orion-coding",
    "qwen-coding": "shiroharu-orion-coding",
    "qwen-reasoning": "shiroharu-orion-reasoning",
    "qwen-fast": "shiroharu-orion-fast",
}


def _normalize_antigravity_upstream_url(raw_url: str) -> str:
    url = str(raw_url or "").strip().rstrip("/")
    if not url:
        return ""
    if url.endswith("/chat/completions"):
        return url
    if url.endswith("/v1") or url.endswith("/v2") or url.endswith("/v3"):
        return f"{url}/chat/completions"
    return f"{url}/v3/chat/completions"


def _proxy_antigravity_upstream(target_url: str, payload: dict, stream_mode: bool):
    """Teruskan request Antigravity ke backend /v3 khusus role (dengan SSE streaming tanpa buffer)."""
    url = _normalize_antigravity_upstream_url(target_url)
    upstream_key = os.environ.get("SHIRO_ANTIGRAVITY_UPSTREAM_KEY", "").strip()
    headers = {"Content-Type": "application/json"}
    if upstream_key:
        headers["Authorization"] = f"Bearer {upstream_key}"
    else:
        incoming_auth = request.headers.get("Authorization", "").strip()
        if incoming_auth:
            headers["Authorization"] = incoming_auth
        else:
            x_key = request.headers.get("X-API-Key", "").strip()
            if x_key:
                headers["Authorization"] = f"Bearer {x_key}"

    timeout_sec = float(os.environ.get("SHIRO_ANTIGRAVITY_PROXY_TIMEOUT", "300"))
    try:
        upstream_res = requests.post(
            url,
            json=payload,
            headers=headers,
            stream=bool(stream_mode),
            timeout=timeout_sec,
        )
    except requests.RequestException as exc:
        return jsonify({
            "error": {
                "message": f"Antigravity upstream gateway error: {exc}",
                "type": "upstream_error",
                "code": "bad_gateway",
            }
        }), 502

    if stream_mode:
        if upstream_res.status_code >= 400:
            try:
                err_body = upstream_res.json()
            except Exception:
                err_body = {
                    "error": {
                        "message": upstream_res.text or "Upstream error",
                        "type": "upstream_error",
                    }
                }
            upstream_res.close()
            return jsonify(err_body), upstream_res.status_code

        def _gen():
            try:
                for chunk in upstream_res.iter_content(chunk_size=None):
                    if chunk:
                        yield chunk
            finally:
                upstream_res.close()

        return Response(
            _gen(),
            status=upstream_res.status_code,
            mimetype="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    try:
        return jsonify(upstream_res.json()), upstream_res.status_code
    except Exception:
        return Response(
            upstream_res.text,
            status=upstream_res.status_code,
            mimetype=upstream_res.headers.get("Content-Type", "application/json"),
        )


def handle_antigravity_chat_completions():
    """
    Gateway khusus Antigravity (wireProtocol: "openai").
    - Autentikasi terisolasi via verify_antigravity_api_key (agy-sk-...).
    - Mendukung routing ke 3 upstream role (/v3) via env SHIRO_ANTIGRAVITY_*_URL.
    - Jika env upstream tidak disetel, langsung memakai model lokal mode direct v3.
    """
    if not verify_antigravity_api_key(allow_web_ui=False):
        return jsonify({
            "error": {
                "message": (
                    "Invalid or missing Antigravity API Key. "
                    "Provide 'Authorization: Bearer <ANTIGRAVITY_API_KEY>' or 'X-API-Key: <ANTIGRAVITY_API_KEY>'."
                ),
                "type": "invalid_request_error",
                "code": "unauthorized",
            }
        }), 401

    try:
        data = request.json or {}
        messages = data.get("messages", [])
        if not messages:
            return jsonify({
                "error": {
                    "message": "No messages provided in request",
                    "type": "invalid_request_error",
                }
            }), 400

        model_name = str(data.get("model") or "shiroharu-orion-coding").strip()
        profile_key = _ANTIGRAVITY_LEGACY_ALIASES.get(model_name.lower(), model_name.lower())
        profile = ANTIGRAVITY_MODELS.get(profile_key)
        stream_mode = bool(data.get("stream", False))

        req_data = dict(data)
        if profile is not None:
            if req_data.get("temperature") is None:
                req_data["temperature"] = profile["default_temperature"]
            if req_data.get("reasoning_effort") is None and req_data.get("thinking_budget") is None:
                req_data["reasoning_effort"] = profile["default_reasoning_effort"]
            if profile["supports_thinking"] and profile_key == "shiroharu-orion-reasoning":
                req_data.setdefault("include_reasoning", True)
            elif not profile["supports_thinking"] and req_data.get("include_reasoning") is None:
                req_data["include_reasoning"] = False

            upstream_url = os.environ.get(profile["upstream_env"], "").strip()
            if upstream_url:
                return _proxy_antigravity_upstream(upstream_url, req_data, stream_mode=stream_mode)

        tools = req_data.get("tools")
        tool_choice = req_data.get("tool_choice")
        client_max_tokens = req_data.get("max_tokens") or req_data.get("max_completion_tokens")

        if stream_mode:
            return _stream_direct_model_completion(
                messages=messages,
                model_name=model_name,
                effective_version="v3",
                tools=tools,
                tool_choice=tool_choice,
                client_max_tokens=client_max_tokens,
                data=req_data,
            )
        return _run_direct_model_completion(
            messages=messages,
            model_name=model_name,
            effective_version="v3",
            tools=tools,
            tool_choice=tool_choice,
            client_max_tokens=client_max_tokens,
            data=req_data,
        )
    except Exception as e:
        print(f"Error in /antigravity/v1/chat/completions: {e}")
        return jsonify({
            "error": {
                "message": str(e),
                "type": "server_error",
            }
        }), 500


@openai_bp.route('/antigravity/v1/chat/completions', methods=['POST'])
@openai_bp.route('/antigravity/chat/completions', methods=['POST'])
def antigravity_chat_completions():
    return handle_antigravity_chat_completions()


@openai_bp.route('/antigravity/v1/models', methods=['GET'])
@openai_bp.route('/antigravity/models', methods=['GET'])
def antigravity_models():
    """Daftar model khusus gateway Antigravity (autentikasi terisolasi)."""
    if not verify_antigravity_api_key(allow_web_ui=False):
        return jsonify({
            "error": {
                "message": (
                    "Invalid or missing Antigravity API Key. "
                    "Provide 'Authorization: Bearer <ANTIGRAVITY_API_KEY>' or 'X-API-Key: <ANTIGRAVITY_API_KEY>'."
                ),
                "type": "invalid_request_error",
                "code": "unauthorized",
            }
        }), 401

    now_ts = int(time.time())
    data = []
    seen = set()
    for mid, meta in ANTIGRAVITY_MODELS.items():
        seen.add(mid)
        data.append({
            "id": mid,
            "name": meta["display_name"],
            "display_name": meta["display_name"],
            "object": "model",
            "created": now_ts,
            "owned_by": "shiro-antigravity",
            "context_window": meta["max_tokens"],
            "context_length": meta["max_tokens"],
            "max_tokens": meta["max_tokens"],
            "max_output_tokens": 16384 if meta["supports_thinking"] else 8192,
            "supports_thinking": meta["supports_thinking"],
        })

    config = load_model_config()
    current = config.get("current_model", "")
    current_name = get_model_display_name(current) if current else ""
    if current_name and current_name not in seen:
        ctx_win = (
            get_active_model_ctx(state.llm)
            if state.llm is not None
            else get_optimal_model_tokens(current)[0]
        )
        data.append({
            "id": current_name,
            "name": current_name,
            "display_name": current_name,
            "object": "model",
            "created": now_ts,
            "owned_by": "shiro-antigravity",
            "context_window": ctx_win,
            "max_tokens": ctx_win,
            "supports_thinking": True,
            "is_current": True,
        })

    return jsonify({
        "object": "list",
        "data": data,
        "default_model": "shiroharu-orion-coding",
    })
