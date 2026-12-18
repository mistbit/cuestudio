"""Unit tests for Milestone 1 & 2 performance optimizations."""

from __future__ import annotations

import io
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

import numpy as np

import broadcast
import llm_client
import pipeline_tasks
import tts_backends
from explainer import alignment, render
from media_utils import write_pcm16_wav


class PerformanceOptimizationTests(unittest.TestCase):
    def test_parse_loudness_stderr_ebur128_and_loudnorm_fallback(self) -> None:
        ebur_stderr = """
[Parsed_ebur128_0 @ 0x1] Summary:

  Integrated loudness:
    I:         -17.2 LUFS
    Threshold: -27.3 LUFS

  True peak:
    Peak:       -1.4 dBFS
"""
        lufs, tp = broadcast.parse_loudness_stderr(ebur_stderr)
        self.assertAlmostEqual(lufs, -17.2, places=2)
        self.assertAlmostEqual(tp, -1.4, places=2)

        ln_stderr = '[Parsed_loudnorm_0] {"input_i": "-18.5", "input_tp": "-2.1"}'
        lufs2, tp2 = broadcast.parse_loudness_stderr(ln_stderr)
        self.assertAlmostEqual(lufs2, -18.5, places=2)
        self.assertAlmostEqual(tp2, -2.1, places=2)

        inf_stderr = '[Parsed_loudnorm_0] {"input_i": "-inf", "input_tp": "-inf"}'
        lufs3, tp3 = broadcast.parse_loudness_stderr(inf_stderr)
        self.assertIsNone(lufs3)
        self.assertIsNone(tp3)

    def test_scene_cache_hash_ignores_transition_style_change(self) -> None:
        base_timeline = {
            "episode_id": "ep_test",
            "series_title": "Test",
            "episode_number": "EP01",
            "title": "Title",
            "fps": 30,
            "width": 1920,
            "height": 1080,
            "chapters": [{"index": 0, "title": "Ch1", "start_frame": 0}],
            "scenes": [
                {
                    "id": "s01",
                    "component": "TakeawaySheetScene",
                    "chapter": "Ch1",
                    "chapter_index": 0,
                    "title": "S1",
                    "subtitle": "",
                    "transition": "fade",
                    "props": {"items": []},
                    "start_frame": 0,
                    "end_frame": 90,
                    "duration_frames": 90,
                    "cues": {},
                    "lines": [],
                }
            ],
        }
        h1 = render.scene_cache_hash(base_timeline, 0, studio_digest="abc123")
        modified = {**base_timeline, "scenes": [{**base_timeline["scenes"][0], "transition": "slide"}]}
        h2 = render.scene_cache_hash(modified, 0, studio_digest="abc123")
        self.assertEqual(h1, h2)

    def test_remotion_encode_options_hw_vs_software(self) -> None:
        with patch.object(render, "_use_remotion_hw_accel", return_value=True):
            opts = render._remotion_encode_options()
            self.assertEqual(opts["hardwareAcceleration"], "if-possible")
            self.assertIn("videoBitrate", opts)
            self.assertNotIn("crf", opts)
            self.assertEqual(opts["colorSpace"], "bt709")
            self.assertTrue(opts["muted"])

        with patch.object(render, "_use_remotion_hw_accel", return_value=False):
            opts_sw = render._remotion_encode_options()
            self.assertNotIn("hardwareAcceleration", opts_sw)
            self.assertEqual(opts_sw["x264Preset"], "ultrafast")
            self.assertEqual(opts_sw["crf"], 16)
            self.assertEqual(opts_sw["colorSpace"], "bt709")

    def test_mux_video_and_audio_stream_copies_video_by_default(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            raw_v = tdir / "raw.mp4"
            raw_v.write_bytes(b"fake")
            wav = tdir / "audio.wav"
            write_pcm16_wav(wav, np.zeros(24000, dtype=np.float32), 24000)
            out_mp4 = tdir / "final.mp4"
            seen_cmds: list[list[str]] = []

            def fake_run(cmd, **_kwargs):
                seen_cmds.append(list(cmd))
                Path(cmd[-1]).write_bytes(b"muxed")

            with (
                patch.object(render, "resolve_ffmpeg", return_value="ffmpeg"),
                patch.object(render.subprocess, "run", side_effect=fake_run),
            ):
                render.mux_video_and_audio(raw_v, wav, out_mp4, audio_polish=False)

            self.assertEqual(len(seen_cmds), 1)
            cmd = seen_cmds[0]
            idx = cmd.index("-c:v")
            self.assertEqual(cmd[idx + 1], "copy")

    def test_alignment_sidecar_cache_roundtrip_and_invalidation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            wav = Path(tmp) / "line.wav"
            write_pcm16_wav(wav, np.zeros(12000, dtype=np.float32), 24000)
            items = [("你好", 0.05, 0.35), ("世界", 0.40, 0.80)]
            alignment._save_cached_alignment(wav, "你好世界", "aligner-v1", items)

            hit = alignment._load_cached_alignment(wav, "你好世界", "aligner-v1")
            self.assertEqual(hit, items)
            self.assertIsNone(alignment._load_cached_alignment(wav, "不同文本", "aligner-v1"))
            self.assertIsNone(alignment._load_cached_alignment(wav, "你好世界", "aligner-v2"))

    def test_stretch_wav_reuses_persistent_tempo_cache(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tdir = Path(tmp)
            src = tdir / "voice.wav"
            write_pcm16_wav(src, np.zeros(12000, dtype=np.float32), 24000)
            calls = 0

            def fake_run(cmd, **_kwargs):
                nonlocal calls
                calls += 1
                write_pcm16_wav(Path(cmd[-1]), np.zeros(10000, dtype=np.float32), 24000)

            with patch.object(broadcast.subprocess, "run", side_effect=fake_run):
                p1 = broadcast._stretch_wav("ffmpeg", src, tdir / "tmp1.wav", 1.12)
                p2 = broadcast._stretch_wav("ffmpeg", src, tdir / "tmp2.wav", 1.12)

            self.assertEqual(calls, 1)
            self.assertEqual(p1, p2)
            self.assertTrue(p1.is_file())

    def test_native_pcm16_wav_fast_path_skips_ffmpeg(self) -> None:
        buf = io.BytesIO()
        tone = (np.sin(np.linspace(0, 20 * np.pi, 12000)) * 8000).astype("<i2")
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(24000)
            wf.writeframes(tone.tobytes())

        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp) / "out.wav"
            res = tts_backends._try_write_native_pcm16_24k_wav(buf.getvalue(), dest)
            self.assertEqual(res, dest)
            self.assertTrue(dest.is_file())
            self.assertGreater(dest.stat().st_size, 1000)

    def test_read_file_tail_lines_large_log_seek(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "worker.log"
            lines = [f"line-{i:05d} " + ("x" * 100) for i in range(3000)]
            log.write_text("\n".join(lines) + "\n", encoding="utf-8")
            self.assertGreater(log.stat().st_size, 200_000)
            tail = pipeline_tasks._read_file_tail_lines(log, 20)
            self.assertEqual(len(tail), 20)
            self.assertEqual(tail[-1], lines[-1])
            self.assertEqual(tail[0], lines[-20])

    def test_llm_capability_cache_roundtrip(self) -> None:
        cap_key = ("https://unit-test.invalid/v1", "test-model-x", "off")
        orig = {
            "model": "test-model-x",
            "max_tokens": 2048,
            "reasoning_effort": "off",
            "extra_body": {"thinking": {"type": "disabled"}, "enable_thinking": False},
        }
        effective = {
            "model": "test-model-x",
            "max_completion_tokens": 2048,
            "extra_body": {"enable_thinking": False},
        }
        try:
            llm_client._record_openai_caps(orig, effective, cap_key)
            applied = llm_client._apply_cached_openai_caps(orig, cap_key)
            self.assertNotIn("max_tokens", applied)
            self.assertEqual(applied["max_completion_tokens"], 2048)
            self.assertNotIn("reasoning_effort", applied)
            self.assertEqual(applied["extra_body"], {"enable_thinking": False})
        finally:
            llm_client._OPENAI_CAPABILITIES.pop(cap_key, None)


if __name__ == "__main__":
    unittest.main()
