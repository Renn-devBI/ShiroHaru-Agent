import os
import sys
import json
from huggingface_hub import hf_hub_download

os.makedirs("model", exist_ok=True)

# Definisi Model Tersedia:
COLAB_MODELS = {
    "35b": {
        "repo": "OpenUncensored/Qwen4-35B-A3B-Uncensored-GGUF",
        "file": "Qwen4-35B-A3B-Uncensored-Q4_K_M.gguf",
        "extra_file": "mmproj-Qwen4-35B-A3B-Uncensored-BF16.gguf",
        "extra_alias": "mmproj-Qwen4-35B-BF16.gguf",
        "desc": "ShiroHaru-Lyra.2 — MoE Multimodal (Model Paling Cerdas & Default, 1M Context, Vision + Deep Reasoning / A100 GPU, ~33.5 GB + mmproj)",
        "fallbacks": [
            {
                "repo": "OpenUncensored/Qwen4-35B-A3B-Uncensored-GGUF",
                "file": "Qwen4-35B-A3B-Uncensored-Q6_K.gguf",
                "extra_file": "mmproj-Qwen4-35B-A3B-Uncensored-BF16.gguf"
            }
        ]
    },
    "27b": {
        "repo": "HauhauCS/Qwen3.8-27B-Uncensored-HauhauCS-Aggressive-MTP-GGUF",
        "file": "Qwen3.8-27B-Uncensored-HauhauCS-Aggressive-Q4_K_P.gguf",
        "extra_file": "mmproj-Qwen3.8-27B-Uncensored-HauhauCS-Aggressive-BF16.gguf",
        "extra_alias": "mmproj-BF16.gguf",
        "desc": "ShiroHaru-Lyra — Multimodal (500K Extended Context via YaRN dari 262K & Deep Reasoning / A100 GPU, ~16.8 GB + mmproj)",
        "fallbacks": [
            {
                "repo": "JonathanColetti/Qwen3.8-27B-Uncensored-GGUF",
                "file": "Qwen3.8-27B-Uncensored-Q4_K_M.gguf",
                "extra_file": "mmproj-Qwen3.8-27B-Uncensored-F16.gguf"
            },
            {
                "repo": "HauhauCS/Qwen3.8-27B-Uncensored-HauhauCS-Aggressive-MTP-GGUF",
                "file": "Qwen3.8-27B-Uncensored-HauhauCS-Aggressive-IQ4_XS.gguf",
                "extra_file": "mmproj-Qwen3.8-27B-Uncensored-HauhauCS-Aggressive-BF16.gguf"
            }
        ]
    },
    "vl": {
        "repo": "unsloth/Qwen2.5-VL-7B-Instruct-GGUF",
        "file": "Qwen2.5-VL-7B-Instruct-Q4_K_M.gguf",
        "extra_file": "mmproj-F16.gguf",
        "desc": "ShiroHaru-Based — Vision Multimodal (Hemat memori untuk perangkat T4 / alternatif, ~5.6 GB + mmproj)"
    },
    "32b": {
        "repo": "Qwen/Qwen3-32B-GGUF",
        "file": "Qwen3-32B-Q4_K_M.gguf",
        "extra_file": None,
        "desc": "Qwen3-32B (Model Penalaran Tinggi Teks / A100 GPU, ~19.8 GB)"
    },
    "vl-32b": {
        "repo": "bartowski/Qwen_Qwen2.5-VL-32B-Instruct-GGUF",
        "file": "Qwen_Qwen2.5-VL-32B-Instruct-Q4_K_M.gguf",
        "extra_file": "mmproj-Qwen_Qwen2.5-VL-32B-Instruct-f16.gguf",
        "desc": "Qwen2.5-VL-32B (Model Vision Multimodal #1: Penalaran Tinggi / A100 GPU, ~19.8 GB)"
    },
    "7b": {
        "repo": "bartowski/Qwen2.5-7B-Instruct-GGUF",
        "file": "Qwen2.5-7B-Instruct-Q5_K_M.gguf",
        "extra_file": None,
        "desc": "Qwen2.5-7B (Model Hemat VRAM / GPU T4, ~5.4 GB)"
    },
    "3.2b": {
        "repo": "bartowski/Llama-3.2-3B-Instruct-uncensored-GGUF",
        "file": "Llama-3.2-3B-Instruct-uncensored-Q6_K.gguf",
        "extra_file": None,
        "desc": "Llama-3.2-3B-Uncensored (Model Super Ringan Fallback GPU T4, ~2.9 GB)"
    }
}

def set_active_models_in_config(downloaded_filenames, primary_filename=None):
    """
    Mendaftarkan seluruh model yang diunduh ke model_config.json
    dan menyetel primary_filename sebagai model aktif (current_model).
    """
    config_file = "model_config.json"
    if not os.path.exists(config_file):
        return
    try:
        with open(config_file, "r", encoding="utf-8") as f:
            cfg = json.load(f)

        available = cfg.get("available_models", [])
        for fname in reversed(downloaded_filenames):
            m_path = f"model/{fname}"
            if m_path in available:
                available.remove(m_path)
            available.insert(0, m_path)
        cfg["available_models"] = available

        if primary_filename:
            cfg["current_model"] = f"model/{primary_filename}"
        elif downloaded_filenames:
            cfg["current_model"] = f"model/{downloaded_filenames[0]}"

        with open(config_file, "w", encoding="utf-8") as f:
            json.dump(cfg, f, indent=2, ensure_ascii=False)
        print(f"[CONFIG] Model aktif diatur ke: {cfg.get('current_model')}")
        print(f"[CONFIG] Total model tersedia di menu UI: {len(available)} model terdaftar.")
    except Exception as e:
        print(f"[WARN] Gagal memperbarui model_config.json: {e}")

def _download_projector(repo, extra, alias):
    if not extra:
        return
    import shutil
    extra_path = os.path.join("model", extra)
    alias_path = os.path.join("model", alias) if alias else None

    if os.path.exists(extra_path) or (alias_path and os.path.exists(alias_path)):
        print(f"[OK] Vision Projector {extra} sudah ada di folder model/. Skip download.")
        if alias_path and os.path.exists(extra_path) and not os.path.exists(alias_path):
            try: shutil.copy2(extra_path, alias_path)
            except Exception: pass
        return

    print(f"[DOWNLOAD] Mengunduh Vision Projector ({extra}) dari {repo}...")
    try:
        hf_hub_download(
            repo_id=repo,
            filename=extra,
            local_dir="model",
            local_dir_use_symlinks=False
        )
        print(f"[OK] Projector {extra} berhasil diunduh.")
        if alias_path and os.path.exists(extra_path) and not os.path.exists(alias_path):
            try: shutil.copy2(extra_path, alias_path)
            except Exception: pass
    except Exception as e:
        print(f"[WARN] Gagal download projector {extra}: {e}")

def download_single_model(m_key, info):
    desc = info["desc"]
    extra = info.get("extra_file")
    extra_alias = info.get("extra_alias")

    # Susun daftar opsi model (utama + fallbacks)
    options = [{
        "repo": info["repo"],
        "file": info["file"],
        "extra_file": extra,
        "extra_repo": info.get("extra_repo", info["repo"])
    }]
    for fb in info.get("fallbacks", []):
        options.append({
            "repo": fb["repo"],
            "file": fb["file"],
            "extra_file": fb.get("extra_file", extra),
            "extra_repo": fb.get("extra_repo", fb["repo"])
        })

    print("\n" + "=" * 65)
    print(f"[TARGET] {desc}")
    print("=" * 65)

    # 1. Cek apakah salah satu opsi model sudah ada di folder model/
    for opt in options:
        tp = os.path.join("model", opt["file"])
        if os.path.exists(tp):
            size_gb = os.path.getsize(tp) / (1024 * 1024 * 1024)
            print(f"[OK] Model {opt['file']} sudah ada di folder model/ ({size_gb:.1f} GB). Skip download.")
            _download_projector(opt["extra_repo"], opt["extra_file"], extra_alias)
            return True, opt["file"]

    # 2. Coba unduh dari urutan opsi sampai berhasil
    for idx, opt in enumerate(options, 1):
        repo = opt["repo"]
        fname = opt["file"]
        print(f"[DOWNLOAD] Mencoba mengunduh ({idx}/{len(options)}): {fname} dari {repo}...")
        try:
            hf_hub_download(
                repo_id=repo,
                filename=fname,
                local_dir="model",
                local_dir_use_symlinks=False
            )
            print(f"[OK] Model {fname} berhasil diunduh ke folder model/.")
            _download_projector(opt["extra_repo"], opt["extra_file"], extra_alias)
            return True, fname
        except Exception as e:
            print(f"[ERROR] Gagal mengunduh {fname} dari {repo}: {e}")
            if idx < len(options):
                print(f"[RETRY] Berpindah ke mirror/varian cadangan...")

    return False, None

def main():
    in_colab = os.path.exists("/content") or "COLAB_GPU" in os.environ
    force_local = "--force-local" in sys.argv or os.environ.get("SHIRO_FORCE_LOCAL_DOWNLOAD") == "1"
    dry_run = "--dry-run" in sys.argv
    
    if not in_colab and not force_local and not dry_run:
        print("\n" + "=" * 65)
        print("[PROTEKSI DISK LOKAL AKTIF]")
        print("Script download_model.py khusus dijalankan di Google Colab cloud GPU.")
        print("Untuk menjaga kapasitas SSD/HDD komputer Anda, download lokal dinonaktifkan.")
        print("=" * 65 + "\n")
        return

    # Kumpulan 3 Model Utama Shiro (ShiroHaru-Lyra.2 + ShiroHaru-Lyra + ShiroHaru-Based)
    TRIO_KEYS = ["35b", "27b", "vl"]

    ALIAS_MAP = {
        "35b": ["35b"],
        "35b-only": ["35b"],
        "35b-a3b": ["35b"],
        "qwen4": ["35b"],
        "qwen4-35b": ["35b"],
        "qwen4-uncensored": ["35b"],
        "lyra2": ["35b"],
        "lyra.2": ["35b"],
        "lyra-2": ["35b"],
        "shiroharu-lyra2": ["35b"],
        "shiroharu-lyra.2": ["35b"],
        "shiroharu-lyra-2": ["35b"],
        "default": ["35b"],
        "recommended": ["35b"],
        "shiro": ["35b"],
        "3models": TRIO_KEYS,
        "3model": TRIO_KEYS,
        "trio": TRIO_KEYS,
        "27b": ["27b"],
        "27b-only": ["27b"],
        "single-27b": ["27b"],
        "27b_only": ["27b"],
        "lyra": ["27b"],
        "shiroharu-lyra": ["27b"],
        "qwen27b": ["27b"],
        "qwen3.8": ["27b"],
        "uncensored": ["27b"],
        "vl": ["vl"],
        "based": ["vl"],
        "shiroharu-based": ["vl"],
        "vision": ["vl"],
        "qwen-vl": ["vl"],
        "qwen2.5-vl": ["vl"],
        "vl-7b": ["vl"],
        "32b": ["32b"],
        "main": ["32b"],
        "qwen32b": ["32b"],
        "vl-32b": ["vl-32b"],
        "7b": ["7b"],
        "fast": ["7b"],
        "qwen7b": ["7b"],
        "3.2b": ["3.2b"],
        "llama": ["3.2b"],
        "llama3.2": ["3.2b"],
        "a100": ["35b", "27b", "vl"],
        "t4": ["vl", "4b", "7b", "3.2b"],
        "hemat": ["vl", "4b", "7b", "3.2b"],
        "all": ["35b", "27b", "vl", "4b", "32b", "7b", "3.2b"],
        "semua": ["27b", "vl", "4b", "32b", "7b", "3.2b"]
    }

    # Kumpulkan input dari CLI arguments atau environment variable
    raw_tokens = []
    if len(sys.argv) > 1:
        for arg in sys.argv[1:]:
            clean = arg.replace("--", "").strip().lower()
            if clean in ["force-local", "dry-run"]:
                continue
            if "," in clean:
                raw_tokens.extend([x.strip() for x in clean.split(",") if x.strip()])
            else:
                raw_tokens.append(clean)

    if not raw_tokens:
        env_choice = os.environ.get("MODEL_CHOICE", "35b").strip().lower()
        if "," in env_choice:
            raw_tokens.extend([x.strip() for x in env_choice.split(",") if x.strip()])
        elif " " in env_choice:
            raw_tokens.extend([x.strip() for x in env_choice.split() if x.strip()])
        else:
            raw_tokens.append(env_choice)

    # Resolusi keys model
    target_keys = []
    for token in raw_tokens:
        if token in ALIAS_MAP:
            target_keys.extend(ALIAS_MAP[token])
        elif token in COLAB_MODELS:
            target_keys.append(token)
        else:
            print(f"[WARN] Pilihan '{token}' tidak dikenali. Memasukkan trio model default.")
            target_keys.extend(TRIO_KEYS)

    # Hilangkan duplikat tapi jaga urutan
    unique_keys = list(dict.fromkeys(target_keys))

    print("\n" + "=" * 65)
    print("SHIRO AI - MODEL DOWNLOADER")
    print(f"Target Unduhan ({len(unique_keys)} model): {', '.join(unique_keys)}")
    print("=" * 65)

    if dry_run:
        print("[DRY RUN] Daftar model yang akan diunduh:")
        for k in unique_keys:
            info = COLAB_MODELS.get(k, {})
            print(f" - [{k}] {info.get('desc')} -> {info.get('file')} (Projector: {info.get('extra_file')})")
        return

    downloaded_filenames = []
    primary_detected = None

    for k in unique_keys:
        if k in COLAB_MODELS:
            ok, downloaded_name = download_single_model(k, COLAB_MODELS[k])
            if ok and downloaded_name:
                downloaded_filenames.append(downloaded_name)
                if k == "35b":
                    primary_detected = downloaded_name
                elif k == "27b" and not primary_detected:
                    primary_detected = downloaded_name

    if downloaded_filenames:
        primary = primary_detected or downloaded_filenames[0]
        set_active_models_in_config(downloaded_filenames, primary_filename=primary)

    print("\n" + "=" * 65)
    print("STATUS MODEL DI FOLDER model/:")
    if os.path.exists("model"):
        for f in sorted(os.listdir("model")):
            if f.endswith(".gguf"):
                sz = os.path.getsize(os.path.join("model", f)) / (1024 * 1024 * 1024)
                print(f"  * {f} ({sz:.2f} GB)")
    print("Selesai. Seluruh model siap digunakan.")
    print("=" * 65 + "\n")

if __name__ == "__main__":
    main()