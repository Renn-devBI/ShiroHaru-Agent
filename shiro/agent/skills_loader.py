# -*- coding: utf-8 -*-
"""
ShiroHaru Global & Workspace Agent Skills Loader
Menemukan berkas SKILL.md secara otomatis untuk menu `/` di chat composer
dan menyuntikkan instruksi skill ke Agent secara on-demand (progressive disclosure).
"""

import os
import re
from typing import Dict, Any, List, Optional

from shiro.agent.workspace_index import get_active_project_root


BUILTIN_SLASH_COMMANDS: List[Dict[str, Any]] = [
    {"name": "plan", "scope": "builtin", "description": "Rancang langkah kerja terstruktur lalu eksekusi di workspace", "path": ""},
    {"name": "turbo", "scope": "builtin", "description": "Aktifkan Mode Keamanan Turbo (eksekusi otonom tanpa jeda konfirmasi)", "path": ""},
    {"name": "default", "scope": "builtin", "description": "Aktifkan Mode Keamanan Default (minta konfirmasi sebelum edit/eksekusi)", "path": ""},
    {"name": "admin", "scope": "builtin", "description": "Jalankan perintah PowerShell berikutnya dengan hak Administrator (UAC)", "path": ""},
    {"name": "project", "scope": "builtin", "description": "Suntikkan struktur lengkap project aktif ke konteks Agent", "path": ""},
]


def _parse_skill_frontmatter(md_text: str, fallback_name: str) -> Dict[str, str]:
    name = fallback_name
    desc = "Agent workflow skill"
    m = re.match(r'^---\s*\r?\n([\s\S]*?)\r?\n---', md_text or "")
    if m:
        fm = m.group(1)
        m_name = re.search(r'^name:\s*(.+)$', fm, flags=re.MULTILINE)
        if m_name:
            name = m_name.group(1).strip().strip('"\'')
        m_desc = re.search(r'^description:\s*(?:>-\s*\r?\n\s*(.+)|(.+))$', fm, flags=re.MULTILINE)
        if m_desc:
            desc = (m_desc.group(1) or m_desc.group(2) or desc).strip().strip('"\'')
    return {"name": name, "description": desc}


def _skill_search_roots(project_root: Optional[str] = None) -> List[tuple]:
    home = os.path.expanduser("~")
    ws = os.path.abspath(project_root or get_active_project_root())
    return [
        ("workspace", os.path.join(ws, ".shiroharu", "skills")),
        ("workspace", os.path.join(ws, ".agents", "skills")),
        ("global", os.path.join(home, ".shiroharu", "skills")),
        ("global", os.path.join(home, ".agents", "skills")),
        ("global", os.path.join(home, ".gemini", "antigravity", "builtin", "skills")),
    ]


def list_all_skills(project_root: Optional[str] = None, query: str = "") -> List[Dict[str, Any]]:
    seen = set()
    skills: List[Dict[str, Any]] = []

    for scope, root_dir in _skill_search_roots(project_root):
        if not os.path.isdir(root_dir):
            continue
        try:
            for entry in sorted(os.listdir(root_dir)):
                skill_dir = os.path.join(root_dir, entry)
                skill_md = os.path.join(skill_dir, "SKILL.md")
                if not os.path.isfile(skill_md):
                    continue
                try:
                    with open(skill_md, "r", encoding="utf-8", errors="replace") as f:
                        head_txt = f.read(4096)
                    meta = _parse_skill_frontmatter(head_txt, entry)
                    sname = meta["name"].strip()
                    key = sname.lower()
                    if key in seen:
                        continue
                    seen.add(key)
                    skills.append({
                        "name": sname,
                        "scope": scope,
                        "description": meta["description"][:180],
                        "path": skill_md,
                    })
                except Exception:
                    continue
        except Exception:
            continue

    combined = skills + [c for c in BUILTIN_SLASH_COMMANDS if c["name"].lower() not in seen]
    q = (query or "").strip().lower().lstrip("/")
    if q:
        combined = [s for s in combined if q in s["name"].lower() or q in s["description"].lower()]
    return combined


def resolve_skills_context(skill_names: Optional[List[str]] = None, raw_text: str = "", project_root: Optional[str] = None) -> str:
    """Membaca isi lengkap SKILL.md yang dipanggil lewat `/skill-name` di chat."""
    names = list(skill_names or [])
    for m in re.finditer(r'(?:^|\s)/([A-Za-z0-9_\-]+)', raw_text or ""):
        cand = m.group(1).strip()
        if cand and cand not in names:
            names.append(cand)
    if not names:
        return ""

    available = {s["name"].lower(): s for s in list_all_skills(project_root)}
    blocks: List[str] = []
    for raw_name in names[:5]:
        key = raw_name.strip().lower().lstrip("/")
        info = available.get(key)
        if not info or not info.get("path") or not os.path.isfile(info["path"]):
            continue
        try:
            with open(info["path"], "r", encoding="utf-8", errors="replace") as f:
                content = f.read(16_000)
            blocks.append(f"[Skill Aktif: /{info['name']} ({info['scope']})]\n{content}")
        except Exception:
            continue
    return "\n\n".join(blocks)
