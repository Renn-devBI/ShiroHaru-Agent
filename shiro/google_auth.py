# -*- coding: utf-8 -*-
"""
ShiroHaru Google OAuth 2.0 (PKCE Loopback) & Per-Account Storage Manager
Mengikat sesi chat, daftar project, dan preferensi ke akun Google pengguna
sehingga data tidak hilang saat aplikasi ditutup atau dibuka ulang.
"""

import os
import json
import time
import uuid
import base64
import hashlib
import secrets
import threading
import webbrowser
import urllib.parse
import urllib.request
from http.server import HTTPServer, BaseHTTPRequestHandler
from datetime import datetime
from typing import Dict, Any, Optional

def _get_app_data_dir() -> str:
    env_dir = os.environ.get("SHIRO_APPDATA_DIR", "").strip()
    if env_dir:
        os.makedirs(env_dir, exist_ok=True)
        return env_dir
    if os.name == "nt":
        base = os.environ.get("APPDATA") or os.path.expanduser("~")
        target = os.path.join(base, "ShiroHaru")
    else:
        target = os.path.join(os.path.expanduser("~"), ".shiroharu")
    os.makedirs(target, exist_ok=True)
    return target


AUTH_CONFIG_FILE = os.path.join(_get_app_data_dir(), "auth_config.json")
ACCOUNTS_DIR = os.path.join(_get_app_data_dir(), "accounts")
os.makedirs(ACCOUNTS_DIR, exist_ok=True)

_oauth_lock = threading.Lock()
_pending_oauth_flows: Dict[str, Dict[str, Any]] = {}


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def load_auth_state() -> Dict[str, Any]:
    state_data: Dict[str, Any] = {
        "google_client_id": os.environ.get("SHIRO_GOOGLE_CLIENT_ID", "").strip(),
        "google_client_secret": os.environ.get("SHIRO_GOOGLE_CLIENT_SECRET", "").strip(),
        "active_account": None,
        "accounts_history": [],
    }
    if os.path.exists(AUTH_CONFIG_FILE):
        try:
            with open(AUTH_CONFIG_FILE, "r", encoding="utf-8") as f:
                saved = json.load(f)
            if isinstance(saved, dict):
                if saved.get("google_client_id") and not state_data["google_client_id"]:
                    state_data["google_client_id"] = str(saved["google_client_id"]).strip()
                if saved.get("google_client_secret") and not state_data["google_client_secret"]:
                    state_data["google_client_secret"] = str(saved["google_client_secret"]).strip()
                if isinstance(saved.get("active_account"), dict):
                    state_data["active_account"] = saved["active_account"]
                if isinstance(saved.get("accounts_history"), list):
                    state_data["accounts_history"] = saved["accounts_history"]
        except Exception:
            pass
    return state_data


def save_auth_state(state_data: Dict[str, Any]) -> Dict[str, Any]:
    os.makedirs(os.path.dirname(AUTH_CONFIG_FILE), exist_ok=True)
    with open(AUTH_CONFIG_FILE, "w", encoding="utf-8") as f:
        json.dump(state_data, f, ensure_ascii=False, indent=2)
    return state_data


def get_active_account_id() -> str:
    st = load_auth_state()
    acc = st.get("active_account") or {}
    sub = str(acc.get("id") or acc.get("sub") or "local_default").strip()
    safe = "".join(ch for ch in sub if ch.isalnum() or ch in ("-", "_"))
    return safe or "local_default"


def get_account_dir(account_id: Optional[str] = None) -> str:
    aid = account_id or get_active_account_id()
    path = os.path.join(ACCOUNTS_DIR, aid)
    os.makedirs(path, exist_ok=True)
    return path


def get_public_session_info() -> Dict[str, Any]:
    st = load_auth_state()
    acc = st.get("active_account")
    safe_acc = None
    if isinstance(acc, dict) and (acc.get("email") or acc.get("name")):
        safe_acc = {
            "id": acc.get("id") or acc.get("sub") or "local_default",
            "name": acc.get("name") or "ShiroHaru User",
            "email": acc.get("email") or "",
            "picture": acc.get("picture") or "",
            "provider": acc.get("provider") or "google",
            "signed_in_at": acc.get("signed_in_at") or "",
        }
    return {
        "authenticated": bool(safe_acc),
        "account": safe_acc,
        "google_oauth_configured": bool(st.get("google_client_id")),
        "google_client_id": st.get("google_client_id") or "",
        "account_dir": get_account_dir(),
    }


def update_oauth_config(client_id: Optional[str] = None, client_secret: Optional[str] = None) -> Dict[str, Any]:
    with _oauth_lock:
        st = load_auth_state()
        if client_id is not None:
            st["google_client_id"] = str(client_id).strip()
        if client_secret is not None:
            st["google_client_secret"] = str(client_secret).strip()
        save_auth_state(st)
    return get_public_session_info()


def sign_in_account_profile(
    email: str,
    name: str,
    picture: str = "",
    sub: Optional[str] = None,
    provider: str = "google",
    tokens: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Menyimpan sesi akun aktif & memastikan folder penyimpanan per-akun siap."""
    clean_email = (email or "").strip().lower()
    clean_name = (name or clean_email.split("@")[0] or "User").strip()
    acc_id = (sub or hashlib.sha256(clean_email.encode("utf-8")).hexdigest()[:16]).strip()
    acc_record = {
        "id": acc_id,
        "sub": acc_id,
        "name": clean_name,
        "email": clean_email,
        "picture": picture or "",
        "provider": provider,
        "signed_in_at": datetime.now().isoformat(),
    }
    if tokens:
        acc_record["refresh_token"] = tokens.get("refresh_token", "")
        acc_record["expires_at"] = tokens.get("expires_at", 0)

    with _oauth_lock:
        st = load_auth_state()
        st["active_account"] = acc_record
        hist = [a for a in (st.get("accounts_history") or []) if a.get("id") != acc_id]
        hist.insert(0, {k: acc_record.get(k, "") for k in ("id", "name", "email", "picture", "provider")})
        st["accounts_history"] = hist[:10]
        save_auth_state(st)
        get_account_dir(acc_id)
    return get_public_session_info()


def sign_out_account() -> Dict[str, Any]:
    with _oauth_lock:
        st = load_auth_state()
        st["active_account"] = None
        save_auth_state(st)
    return get_public_session_info()


def start_google_pkce_flow(callback_url_override: Optional[str] = None, open_browser: bool = True) -> Dict[str, Any]:
    """
    Memulai Google OAuth 2.0 + PKCE (RFC 8252) melalui loopback HTTP server lokal.
    Jika Google Client ID belum diisi, mengembalikan status `needs_client_id`.
    """
    st = load_auth_state()
    client_id = (st.get("google_client_id") or "").strip()
    if not client_id:
        return {
            "success": False,
            "needs_client_id": True,
            "message": "Google OAuth Client ID belum dikonfigurasi. Isi Client ID di Settings -> Account atau gunakan profil akun lokal sementara.",
        }

    code_verifier = _b64url(secrets.token_bytes(32))
    code_challenge = _b64url(hashlib.sha256(code_verifier.encode("ascii")).digest())
    state_tok = _b64url(secrets.token_bytes(16))

    flow_result: Dict[str, Any] = {"done": False, "error": None}
    server_holder: Dict[str, Any] = {"httpd": None}

    class _CallbackHandler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_GET(self):
            parsed = urllib.parse.urlparse(self.path)
            qs = urllib.parse.parse_qs(parsed.query)
            err = (qs.get("error") or [None])[0]
            code = (qs.get("code") or [None])[0]
            ret_state = (qs.get("state") or [None])[0]

            if err:
                flow_result["error"] = f"Google login dibatalkan: {err}"
                flow_result["done"] = True
                body = "<html><body style='background:#0f1012;color:#ececef;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh'><div><h3>Autentikasi dibatalkan</h3><p>Silakan tutup tab ini dan kembali ke ShiroHaru.</p></div></body></html>"
            elif ret_state != state_tok or not code:
                flow_result["error"] = "Parameter state OAuth tidak valid."
                flow_result["done"] = True
                body = "<html><body style='background:#0f1012;color:#ececef;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh'><div><h3>Token tidak valid</h3><p>Silakan ulangi login dari ShiroHaru.</p></div></body></html>"
            else:
                try:
                    info = _exchange_code_for_userinfo(
                        client_id=client_id,
                        client_secret=st.get("google_client_secret") or "",
                        code=code,
                        code_verifier=code_verifier,
                        redirect_uri=flow_result["redirect_uri"],
                    )
                    sign_in_account_profile(
                        email=info.get("email", ""),
                        name=info.get("name", ""),
                        picture=info.get("picture", ""),
                        sub=info.get("sub"),
                        provider="google",
                        tokens=info.get("_tokens"),
                    )
                    flow_result["done"] = True
                    body = "<html><body style='background:#0f1012;color:#ececef;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh'><div style='text-align:center'><h2>Login Google Berhasil</h2><p>Anda dapat menutup tab ini dan kembali ke aplikasi ShiroHaru.</p></div></body></html>"
                except Exception as exc:
                    flow_result["error"] = str(exc)
                    flow_result["done"] = True
                    body = f"<html><body style='background:#0f1012;color:#ececef;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh'><div><h3>Gagal menukar token Google</h3><p>{exc}</p></div></body></html>"

            raw = body.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

            def _shutdown_later():
                time.sleep(0.6)
                if server_holder["httpd"]:
                    try:
                        server_holder["httpd"].shutdown()
                        server_holder["httpd"].server_close()
                    except Exception:
                        pass

            threading.Thread(target=_shutdown_later, daemon=True).start()

    httpd = HTTPServer(("127.0.0.1", 0), _CallbackHandler)
    port = httpd.server_address[1]
    redirect_uri = callback_url_override or f"http://127.0.0.1:{port}/oauth/callback"
    flow_result["redirect_uri"] = redirect_uri
    server_holder["httpd"] = httpd

    params = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": "openid email profile",
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
        "state": state_tok,
        "access_type": "offline",
        "prompt": "select_account",
    }
    auth_url = "https://accounts.google.com/o/oauth2/v2/auth?" + urllib.parse.urlencode(params)

    with _oauth_lock:
        _pending_oauth_flows[state_tok] = flow_result

    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    if open_browser:
        try:
            webbrowser.open(auth_url)
        except Exception:
            pass

    return {
        "success": True,
        "auth_url": auth_url,
        "state": state_tok,
        "redirect_uri": redirect_uri,
    }


def _exchange_code_for_userinfo(
    client_id: str,
    client_secret: str,
    code: str,
    code_verifier: str,
    redirect_uri: str,
) -> Dict[str, Any]:
    token_payload = {
        "client_id": client_id,
        "code": code,
        "code_verifier": code_verifier,
        "grant_type": "authorization_code",
        "redirect_uri": redirect_uri,
    }
    if client_secret:
        token_payload["client_secret"] = client_secret

    req = urllib.request.Request(
        "https://oauth2.googleapis.com/token",
        data=urllib.parse.urlencode(token_payload).encode("utf-8"),
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        tok_data = json.loads(resp.read().decode("utf-8"))

    access_token = tok_data.get("access_token")
    if not access_token:
        raise RuntimeError("Access token Google tidak diterima.")

    u_req = urllib.request.Request(
        "https://openidconnect.googleapis.com/v1/userinfo",
        headers={"Authorization": f"Bearer {access_token}"},
        method="GET",
    )
    with urllib.request.urlopen(u_req, timeout=20) as u_resp:
        profile = json.loads(u_resp.read().decode("utf-8"))

    profile["_tokens"] = {
        "refresh_token": tok_data.get("refresh_token", ""),
        "expires_at": int(time.time()) + int(tok_data.get("expires_in", 3600)),
    }
    return profile
