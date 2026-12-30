# -*- coding: utf-8 -*-
import os
import unittest

from shiro.colab_watchdog import configure_adaptive_context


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

    def test_high_ram_or_a100_uses_full_default_ctx(self):
        info_a100 = configure_adaptive_context(
            has_gpu=True, gpu_info="NVIDIA A100-SXM4-80GB", default_ctx=32768, ram_gb=83.5, vram_gb=80.0
        )
        self.assertEqual(info_a100["mode"], "full")
        self.assertEqual(info_a100["scale"], 1.0)
        self.assertEqual(info_a100["context_size"], 32768)
        self.assertEqual(os.environ.get("SHIRO_CONTEXT_SIZE"), "32768")
        self.assertIsNone(os.environ.get("SHIRO_CONTEXT_CAP"))

        info_l4_highram = configure_adaptive_context(
            has_gpu=True, gpu_info="NVIDIA L4", default_ctx=32768, ram_gb=53.0, vram_gb=24.0
        )
        self.assertEqual(info_l4_highram["mode"], "full")
        self.assertEqual(info_l4_highram["context_size"], 32768)

    def test_limited_ram_uses_half_default_ctx(self):
        info_t4 = configure_adaptive_context(
            has_gpu=True, gpu_info="Tesla T4", default_ctx=32768, ram_gb=12.7, vram_gb=15.0
        )
        self.assertEqual(info_t4["mode"], "half")
        self.assertEqual(info_t4["scale"], 0.5)
        self.assertEqual(info_t4["context_size"], 16384)
        self.assertEqual(os.environ.get("SHIRO_CONTEXT_SIZE"), "16384")

        info_cpu = configure_adaptive_context(
            has_gpu=False, gpu_info="", default_ctx=32768, ram_gb=12.7, vram_gb=0.0
        )
        self.assertEqual(info_cpu["mode"], "half")
        self.assertEqual(info_cpu["context_size"], 16384)

    def test_l4_hybrid_partial_gpu_offload_fallback(self):
        """Jika offload semua layer (-1) gagal di L4 22.5GB VRAM, otomatis fallback ke partial n_gpu_layers + RAM."""
        import sys
        import types
        from unittest.mock import patch
        import shiro.models as sm

        attempts = []

        class _FakeL4Llama:
            def __init__(self, **kwargs):
                ngl = kwargs.get("n_gpu_layers", -1)
                attempts.append((ngl, kwargs.get("offload_kqv"), kwargs.get("n_ctx")))
                if ngl == -1 or ngl > 28:
                    raise ValueError("Failed to load model from file: model/Qwen4-35B-A3B-Uncensored-Q4_K_M.gguf")
                self._ctx = kwargs.get("n_ctx", 32768)

            def n_ctx(self):
                return self._ctx

        fake_mod = types.SimpleNamespace(Llama=_FakeL4Llama)
        with patch.dict(sys.modules, {"llama_cpp": fake_mod}), \
             patch.object(sm, "get_gpu_layers", return_value=-1), \
             patch.object(sm, "init_vision_handler", return_value=None), \
             patch.object(sm, "get_optimal_model_tokens", return_value=(32768, 16384)), \
             patch.object(sm, "check_llama_cpp_gpu_offload", return_value=True), \
             patch.object(sm, "build_colab_max_gpu_kwargs", return_value={}), \
             patch.object(sm, "_get_gpu_vram_gb", return_value=22.5):
            llm, _ = sm.instantiate_llama_model("model/Qwen4-35B-A3B-Uncensored-Q4_K_M.gguf")

        self.assertIsNotNone(llm)
        self.assertEqual(attempts[-1][0], 28)
        self.assertFalse(attempts[-1][1])


if __name__ == "__main__":
    unittest.main()
