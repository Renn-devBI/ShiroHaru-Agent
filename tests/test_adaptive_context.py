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


if __name__ == "__main__":
    unittest.main()
