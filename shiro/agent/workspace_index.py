# -*- coding: utf-8 -*-
"""
ShiroHaru Universal Project Reader & Multi-Project Indexer
Mengindeks folder project apa pun (Web, Python, C#, Rust, Go, Java, Android, IoT, dokumen)
untuk tag @autocomplete dan pembacaan penuh konteks file oleh AI Agent.
"""

import os
import json
import uuid
from datetime import datetime
from typing import Dict, Any, List, Optional

from shiro.google_auth import get_account_dir

SKIP_DIRS = {
    ".git", "__pycache__", "node_modules", "venv", "vevn", "vevn2",
    ".venv", "dist", "build", "target", ".next", ".nuxt", ".cache", "bin", "obj"
}

TEXT_EXTENSIONS = {
    ".py", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".html", ".htm", ".css", ".scss",
    ".json", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".env", ".md", ".txt",
    ".c", ".cpp", ".h", ".hpp", ".cs", ".java", ".kt", ".go", ".rs", ".php", ".rb",
    ".sql", ".sh", ".ps1", ".bat", ".cmd", ".xml", ".svg", ".vue", ".svelte", ".gradle"
}


def _projects_file_path() -> str:
    return os.path.join(get_account_dir(), "projects.json")


def _detect_stack(project_path: str) -> str:
    markers = [
        ("package.json", "Node / Web"),
        ("requirements.txt", "Python"),
        ("pyproject.toml", "Python"),
        ("Cargo.toml", "Rust"),
        ("go.mod", "Go"),
        ("pom.xml", "Java"),
        ("build.gradle", "Android / Gradle"),
        ("composer.json", "PHP"),
    ]
    found = []
    for fname, label in markers:
        if os.path.exists(os.path.join(project_path, fname)):
            found.append(label)
    return ", ".join(found) if found else "Workspace"


def load_projects() -> Dict[str, Any]:
    pfile = _projects_file_path()
    default_ws = os.path.abspath(os.getcwd())
    data: Dict[str, Any] = {
        "active_project_id": "default_ws",
        "projects": [
            {
                "id": "default_ws",
                "name": os.path.basename(default_ws) or "Workspace",
                "path": default_ws,
                "stack": _detect_stack(default_ws),
                "last_opened": datetime.now().isoformat(),
            }
        ],
    }
    if os.path.exists(pfile):
        try:
            with open(pfile, "r", encoding="utf-8") as f:
                saved = json.load(f)
            if isinstance(saved, dict) and isinstance(saved.get("projects"), list) and saved["projects"]:
                data["projects"] = saved["projects"]
                data["active_project_id"] = saved.get("active_project_id") or saved["projects"][0]["id"]
        except Exception:
            pass
    return data


def save_projects(data: Dict[str, Any]) -> Dict[str, Any]:
    pfile = _projects_file_path()
    os.makedirs(os.path.dirname(pfile), exist_ok=True)
    with open(pfile, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    return data


def get_active_project_root() -> str:
    data = load_projects()
    aid = data.get("active_project_id")
    for p in data.get("projects", []):
        if p.get("id") == aid and os.path.isdir(p.get("path", "")):
            return os.path.abspath(p["path"])
    for p in data.get("projects", []):
        if os.path.isdir(p.get("path", "")):
            return os.path.abspath(p["path"])
    return os.path.abspath(os.getcwd())


def add_or_activate_project(folder_path: str, name: Optional[str] = None) -> Dict[str, Any]:
    abs_path = os.path.abspath((folder_path or "").strip())
    if not os.path.isdir(abs_path):
        raise ValueError(f"Direktori project tidak ditemukan: {abs_path}")

    data = load_projects()
    for p in data["projects"]:
        if os.path.normcase(os.path.abspath(p["path"])) == os.path.normcase(abs_path):
            p["last_opened"] = datetime.now().isoformat()
            p["stack"] = _detect_stack(abs_path)
            data["active_project_id"] = p["id"]
            save_projects(data)
            return {"active_project": p, **data}

    proj = {
        "id": f"proj_{uuid.uuid4().hex[:8]}",
        "name": (name or os.path.basename(abs_path) or "Project").strip(),
        "path": abs_path,
        "stack": _detect_stack(abs_path),
        "last_opened": datetime.now().isoformat(),
    }
    data["projects"].insert(0, proj)
    data["active_project_id"] = proj["id"]
    save_projects(data)
    return {"active_project": proj, **data}


def switch_project(project_id: str) -> Dict[str, Any]:
    data = load_projects()
    found = None
    for p in data["projects"]:
        if p.get("id") == project_id:
            p["last_opened"] = datetime.now().isoformat()
            found = p
            break
    if not found:
        raise ValueError("Project tidak ditemukan.")
    data["active_project_id"] = found["id"]
    save_projects(data)
    return {"active_project": found, **data}


def remove_project(project_id: str) -> Dict[str, Any]:
    data = load_projects()
    data["projects"] = [p for p in data["projects"] if p.get("id") != project_id]
    if not data["projects"]:
        ws = os.path.abspath(os.getcwd())
        data["projects"].append({
            "id": "default_ws",
            "name": os.path.basename(ws) or "Workspace",
            "path": ws,
            "stack": _detect_stack(ws),
            "last_opened": datetime.now().isoformat(),
        })
    if data.get("active_project_id") == project_id:
        data["active_project_id"] = data["projects"][0]["id"]
    save_projects(data)
    return data


def index_project_items(root_dir: Optional[str] = None, query: str = "", limit: int = 40, max_scan: int = 5000) -> List[Dict[str, Any]]:
    """Mengindeks seluruh file & folder di project untuk tag `@` autocomplete."""
    ws = os.path.abspath(root_dir or get_active_project_root())
    q = (query or "").strip().lower()

    items: List[Dict[str, Any]] = [
        {"type": "special", "tag": "project", "label": "@project", "path": ".", "description": f"Ringkasan seluruh struktur project ({os.path.basename(ws)})"},
        {"type": "special", "tag": "terminal", "label": "@terminal", "path": "terminal", "description": "Output terminal PowerShell terbaru"},
    ]

    scanned = 0
    if os.path.isdir(ws):
        for cur_root, dirs, files in os.walk(ws):
            dirs[:] = sorted([d for d in dirs if d not in SKIP_DIRS and not d.startswith(".git")])
            rel_dir = os.path.relpath(cur_root, ws).replace("\\", "/")
            if rel_dir != ".":
                items.append({
                    "type": "folder",
                    "tag": f"folder:{rel_dir}",
                    "label": f"@{rel_dir}/",
                    "path": rel_dir,
                    "description": "Folder project",
                })
            for fn in sorted(files):
                scanned += 1
                if scanned > max_scan:
                    break
                rel_file = f"{rel_dir}/{fn}" if rel_dir != "." else fn
                full_p = os.path.join(cur_root, fn)
                try:
                    sz = os.path.getsize(full_p)
                except OSError:
                    sz = 0
                items.append({
                    "type": "file",
                    "tag": rel_file,
                    "label": f"@{rel_file}",
                    "path": rel_file,
                    "size": sz,
                    "description": f"{sz:,} bytes",
                })
            if scanned > max_scan:
                break

    if q:
        items = [it for it in items if q in it["label"].lower() or q in it["path"].lower() or q in it["description"].lower()]

    return items[:max(1, min(100, limit))]


def build_project_overview(root_dir: Optional[str] = None, max_files: int = 120) -> str:
    ws = os.path.abspath(root_dir or get_active_project_root())
    entries = []
    for cur_root, dirs, files in os.walk(ws):
        dirs[:] = sorted([d for d in dirs if d not in SKIP_DIRS])
        rel_dir = os.path.relpath(cur_root, ws).replace("\\", "/")
        for fn in sorted(files):
            rel = f"{rel_dir}/{fn}" if rel_dir != "." else fn
            entries.append(rel)
            if len(entries) >= max_files:
                break
        if len(entries) >= max_files:
            break
    stack = _detect_stack(ws)
    tree_txt = "\n".join(f"- {e}" for e in entries)
    return f"[Struktur Project: {os.path.basename(ws)} | Path: {ws} | Stack: {stack}]\nDaftar berkas ({len(entries)} item):\n{tree_txt}"


def resolve_at_mentions_context(mentions: Optional[List[str]] = None, raw_text: str = "", root_dir: Optional[str] = None) -> str:
    """Membaca isi berkas/folder yang ditandai `@` secara aman dan terstruktur untuk konteks Agent."""
    ws = os.path.abspath(root_dir or get_active_project_root())
    tags = list(mentions or [])

    import re
    for m in re.finditer(r'(?:^|\s)@([A-Za-z0-9_.\-/:\\]+)', raw_text or ""):
        cand = m.group(1).strip()
        if cand and cand not in tags:
            tags.append(cand)

    if not tags:
        return ""

    chunks: List[str] = []
    total_chars = 0
    budget = 60_000

    for tag in tags[:12]:
        if total_chars >= budget:
            break
        clean_tag = tag.lstrip("@").strip()
        if clean_tag == "project":
            overview = build_project_overview(ws)
            chunks.append(overview)
            total_chars += len(overview)
            continue
        if clean_tag.startswith("folder:"):
            sub = clean_tag[7:].strip("/")
            target_dir = os.path.abspath(os.path.join(ws, sub))
            if os.path.isdir(target_dir) and os.path.commonpath([ws, target_dir]) == ws:
                listing = index_project_items(target_dir, limit=60)
                txt = f"[Folder @{sub}]:\n" + "\n".join(f"- {it['path']}" for it in listing if it["type"] == "file")
                chunks.append(txt)
                total_chars += len(txt)
            continue

        rel_norm = clean_tag.replace("\\", "/")
        target_file = os.path.abspath(os.path.join(ws, rel_norm))
        try:
            if os.path.commonpath([ws, target_file]) != ws or not os.path.isfile(target_file):
                continue
            ext = os.path.splitext(target_file)[1].lower()
            if ext and ext not in TEXT_EXTENSIONS and os.path.getsize(target_file) > 128_000:
                chunks.append(f"[File @{rel_norm}]: (Berkas biner/besar {os.path.getsize(target_file):,} bytes)")
                continue
            with open(target_file, "r", encoding="utf-8", errors="replace") as f:
                content = f.read(min(18_000, budget - total_chars))
            block = f"[Konteks File @{rel_norm}]:\n```\n{content}\n```"
            chunks.append(block)
            total_chars += len(block)
        except Exception:
            continue

    return "\n\n".join(chunks)
