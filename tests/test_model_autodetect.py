# -*- coding: utf-8 -*-
import unittest
import os
from unittest.mock import patch, MagicMock
from shiro.models import (
    read_gguf_metadata,
    sort_models_by_priority,
    load_model_config,
    instantiate_llama_model_with_autodetect,
    detect_chat_format
)

class TestModelAutodetect(unittest.TestCase):
    def test_read_gguf_metadata(self):
        """Memastikan pembacaan header metadata GGUF bekerja akurat"""
        llama_path = "model/Llama-3.2-3B-Instruct-uncensored-Q6_K.gguf"
        if os.path.exists(llama_path):
            meta = read_gguf_metadata(llama_path)
            self.assertEqual(meta.get("general.architecture"), "llama")
            self.assertIn("Llama", meta.get("general.name", ""))

    def test_sort_models_by_priority(self):
        """Memastikan pengurutan prioritas model berjalan akurat"""
        models = [
            "model/Qwen3-4B-Q4_K_M.gguf",
            "model/Llama-3.2-3B-Instruct-uncensored-Q6_K.gguf"
        ]
        existing = [m for m in models if os.path.exists(m)]
        if len(existing) == 2:
            sorted_m = sort_models_by_priority(existing)
            self.assertEqual(len(sorted_m), 2)
            self.assertIn("model/Llama-3.2-3B-Instruct-uncensored-Q6_K.gguf", sorted_m)
            self.assertIn("model/Qwen3-4B-Q4_K_M.gguf", sorted_m)

    def test_load_model_config_autodetect(self):
        """Memastikan load_model_config secara otomatis memilih model valid tanpa terkunci default kaku"""
        cfg = load_model_config()
        self.assertTrue(cfg.get("auto_detect"))
        self.assertTrue(len(cfg.get("available_models", [])) > 0)
        # current_model harus berupa model yang berkasnya benar-benar ada di disk
        cur = cfg.get("current_model")
        self.assertTrue(os.path.exists(cur))
        self.assertIn(cur, cfg.get("available_models"))

    def test_autodetect_fallback_on_failure(self):
        """Memastikan sistem otomatis mencoba model berikutnya jika model awal gagal"""
        # Simulasikan model pertama gagal (misal corrupt/unsupported arch), model kedua berhasil
        dummy_llm = MagicMock()
        with patch("shiro.models.instantiate_llama_model") as mock_inst:
            mock_inst.side_effect = [
                ValueError("Failed to load model from file: corrupt.gguf"),
                (dummy_llm, None)
            ]
            with patch("shiro.models.get_available_gguf_models", return_value=["model/bad.gguf", "model/good.gguf"]):
                with patch("shiro.models.sort_models_by_priority", return_value=["model/bad.gguf", "model/good.gguf"]):
                    with patch("os.path.exists", return_value=True):
                        llm, vision, loaded_path = instantiate_llama_model_with_autodetect(preferred_model_path="model/bad.gguf")
                        self.assertEqual(loaded_path, "model/good.gguf")
                        self.assertEqual(llm, dummy_llm)

    def test_colab_focuses_qwen38_27b_without_switching_to_small_models(self):
        """Di Colab, autodetect memprioritaskan Qwen3.8-27B dan tidak diam-diam pindah ke model kecil."""
        qwen27b = "model/Qwen3.8-27B-Uncensored-HauhauCS-Aggressive-Q4_K_P.gguf"
        qwen4b = "model/Qwen3-4B-Q4_K_M.gguf"
        qwen7b = "model/Qwen2.5-VL-7B-Instruct-Q4_K_M.gguf"
        dummy_llm = MagicMock()

        with patch("shiro.models.is_running_in_colab", return_value=True), \
             patch("shiro.models.get_available_gguf_models", return_value=[qwen4b, qwen27b, qwen7b]), \
             patch("shiro.models.sort_models_by_priority", return_value=[qwen27b, qwen7b, qwen4b]), \
             patch("os.path.exists", return_value=True), \
             patch("shiro.models.instantiate_llama_model", return_value=(dummy_llm, None)) as mock_inst:
            llm, _, loaded_path = instantiate_llama_model_with_autodetect(preferred_model_path=qwen4b)
            self.assertEqual(loaded_path, qwen27b)
            self.assertEqual(llm, dummy_llm)
            mock_inst.assert_called_once_with(qwen27b, lora_version=None)

        with patch("shiro.models.is_running_in_colab", return_value=True), \
             patch("shiro.models.get_available_gguf_models", return_value=[qwen4b, qwen27b, qwen7b]), \
             patch("shiro.models.sort_models_by_priority", return_value=[qwen27b, qwen7b, qwen4b]), \
             patch("os.path.exists", return_value=True), \
             patch("shiro.models.instantiate_llama_model", side_effect=RuntimeError("OOM")) as mock_inst_fail:
            with self.assertRaises(RuntimeError):
                instantiate_llama_model_with_autodetect(preferred_model_path=qwen4b)
            mock_inst_fail.assert_called_once_with(qwen27b, lora_version=None)

if __name__ == '__main__':
    unittest.main()
