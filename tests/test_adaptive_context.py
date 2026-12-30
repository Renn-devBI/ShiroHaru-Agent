# -*- coding: utf-8 -*-
import os
import sys
import types
import unittest
from unittest.mock import patch

from shiro.colab_watchdog import configure_adaptive_context
import shiro.models as sm


class TestAdaptiveContext(unittest.TestCase):
    def setUp(self):
        self._env_backup = {
            k: os.environ.get(k)
            for k in ("SHIRO_CONTEXT_SIZE", "SHIRO_CONTEXT_SCALE", "SHIRO_CONTEXT_CAP")
        }

    def tearDown(self):
        for k, v in self._env_backup.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def test_large_vram_and_ram_uses_full_context(self):
        info = configure_adaptive_context(
            has_gpu=True, gpu_info="NVIDIA A100-SXM4-80GB", default_ctx=32768, ram_gb=83.5, vram_gb=80.0
        )
        self.assertEqual(info["mode"], "full")
        self.assertEqual(info["scale"], 1.0)
        self.assertEqual(info["context_size"], 32768)
        self.assertIsNone(info["context_cap"])
        self.assertEqual(os.environ.get("SHIRO_CONTEXT_SCALE"), "1.0")
        self.assertIsNone(os.environ.get("SHIRO_CONTEXT_CAP"))

    def test_l4_high_ram_uses_half_context_with_64k_cap(self):
        info = configure_adaptive_context(
            has_gpu=True, gpu_info="NVIDIA L4", default_ctx=32768, ram_gb=53.0, vram_gb=24.0
        )
        self.assertEqual(info["mode"], "half")
        self.assertEqual(info["scale"], 0.5)
        self.assertEqual(info["context_size"], 16384)
        self.assertEqual(info["context_cap"], 65536)
        self.assertEqual(os.environ.get("SHIRO_CONTEXT_SCALE"), "0.5")
        self.assertEqual(os.environ.get("SHIRO_CONTEXT_CAP"), "65536")

    def test_t4_high_ram_uses_half_context_with_32k_cap(self):
        info = configure_adaptive_context(
            has_gpu=True, gpu_info="Tesla T4", default_ctx=32768, ram_gb=51.0, vram_gb=15.0
        )
        self.assertEqual(info["mode"], "half")
        self.assertEqual(info["scale"], 0.5)
        self.assertEqual(info["context_size"], 16384)
        self.assertEqual(info["context_cap"], 32768)

    def test_t4_low_ram_and_cpu_cap_at_16k(self):
        info_t4_low = configure_adaptive_context(
            has_gpu=True, gpu_info="Tesla T4", default_ctx=32768, ram_gb=12.7, vram_gb=15.0
        )
        self.assertEqual(info_t4_low["mode"], "half")
        self.assertEqual(info_t4_low["context_cap"], 16384)

        info_cpu = configure_adaptive_context(
            has_gpu=False, gpu_info="", default_ctx=32768, ram_gb=12.7, vram_gb=0.0
        )
        self.assertEqual(info_cpu["mode"], "half")
        self.assertEqual(info_cpu["context_cap"], 16384)

    def test_instantiate_llama_model_applies_scale_and_cap(self):
        captured = {}

        class _DummyLlama:
            def __init__(self, **kwargs):
                captured.update(kwargs)

            def n_ctx(self):
                return captured.get("n_ctx", 0)

        fake_mod = types.SimpleNamespace(Llama=_DummyLlama)
        with patch.dict(sys.modules, {"llama_cpp": fake_mod}), \
             patch.dict(os.environ, {"SHIRO_CONTEXT_SCALE": "0.5", "SHIRO_CONTEXT_CAP": "65536", "SHIRO_CONTEXT_SIZE": "16384"}), \
             patch.object(sm, "get_gpu_layers", return_value=-1), \
             patch.object(sm, "init_vision_handler", return_value=None), \
             patch.object(sm, "get_optimal_model_tokens", return_value=(500000, 16384)), \
             patch.object(sm, "check_llama_cpp_gpu_offload", return_value=True), \
             patch.object(sm, "build_colab_max_gpu_kwargs", return_value={}), \
             patch.object(sm, "_get_gpu_vram_gb", return_value=24.0):
            sm.instantiate_llama_model("model/Qwen4-35B-A3B-Uncensored-Q4_K_M.gguf")

        self.assertEqual(captured["n_ctx"], 65536)


if __name__ == "__main__":
    unittest.main()
