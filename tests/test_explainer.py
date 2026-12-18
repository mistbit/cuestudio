"""Unit tests for the warm-white editorial explainer pipeline."""

from __future__ import annotations

import base64
import json
import os
import tempfile
import unittest
import unittest.mock as mock
from pathlib import Path

import numpy as np

from explainer.alignment import check_script, format_bilibili_chapters
from explainer.audio import (
    align_and_assemble,
    align_line_captions,
    build_char_alignment,
    compress_internal_pauses,
    resolve_cue_time,
    synthesize_volc_tts_lines,
)
from explainer.bilibili import (
    BilibiliPublishError,
    build_explainer_bilibili_payload,
    explainer_render_version,
    load_publish_history,
    publish_explainer_to_bilibili,
)
from explainer.planner import (
    estimate_script_duration_sec,
    generate_script_from_prompt,
    revise_script_with_prompt,
)
from explainer.pronunciation import normalize_spoken_text, resolve_spoken_text
from explainer.render import scene_cache_hash
from explainer.schema import ExplainerScript, load_script, validate_scene_props
from explainer.sfx import (
    SUPPORTED_SFX,
    get_sfx,
    mix_audio_track,
    synthesize_notebook_bgm,
    synthesize_notebook_bgm_stereo,
)
from media_utils import write_pcm16_wav

ROOT = Path(__file__).resolve().parent.parent
EP01_SCRIPT = ROOT / "explainer" / "episodes" / "ep01_pilot.json"


class ExplainerSchemaTests(unittest.TestCase):
    def test_ep01_pilot_schema_loads_and_matches_cues(self) -> None:
        script = load_script(EP01_SCRIPT)
        self.assertEqual(script.episode_id, "ep01-pilot")
        self.assertEqual(script.fps, 30)
        self.assertEqual(script.width, 1920)
        self.assertEqual(script.height, 1080)
        self.assertEqual(script.tts_provider, "volc")
        self.assertEqual(len(script.scenes), 3)
        for scene in script.scenes:
            if scene.transition_sfx:
                self.assertIn(scene.transition_sfx, SUPPORTED_SFX)
            for line in scene.lines:
                spoken = line.spoken or line.text
                for cue in line.cues:
                    if cue.sfx:
                        self.assertIn(cue.sfx, SUPPORTED_SFX)
                    self.assertIn(cue.match.replace(" ", "").lower(), spoken.replace(" ", "").lower())

    def test_duplicate_scene_ids_rejected(self) -> None:
        raw = json.loads(EP01_SCRIPT.read_text(encoding="utf-8"))
        raw["scenes"].append(raw["scenes"][0])
        with self.assertRaises(ValueError):
            ExplainerScript.model_validate(raw)


class ExplainerAlignmentTests(unittest.TestCase):
    def test_exact_cue_alignment_and_spoken_captions(self) -> None:
        display = "顺手，它还会一本正经地告诉你：9.11，其实比 9.9 更大。"
        spoken = "顺手，它还会一本正经地告诉你：九点一一，其实比九点九更大。"
        aligned_items = [
            ("顺", 0.05, 0.22),
            ("手", 0.22, 0.42),
            ("它", 0.55, 0.68),
            ("九", 1.80, 1.98),
            ("点", 1.98, 2.12),
            ("一", 2.12, 2.28),
            ("一", 2.28, 2.45),
            ("其", 2.70, 2.85),
            ("实", 2.85, 3.00),
            ("更", 3.55, 3.72),
            ("大", 3.72, 3.95),
        ]
        captions, offsets, spans = align_line_captions(
            display, spoken, aligned_items, duration_sec=4.2, lang="zh"
        )
        self.assertEqual(len(captions), 2)
        self.assertEqual(captions[0][0], 0.0)
        self.assertIn("9.11", captions[0][1])
        self.assertIn("9.9", captions[1][1])
        self.assertAlmostEqual(captions[1][0], 2.70, places=2)

        t_num, cursor = resolve_cue_time("九点一一", spoken, offsets, spans, duration_sec=4.2)
        self.assertAlmostEqual(t_num, 1.80, places=2)
        t_bigger, _ = resolve_cue_time(
            "更大", spoken, offsets, spans, duration_sec=4.2, min_search_char=cursor
        )
        self.assertAlmostEqual(t_bigger, 3.55, places=2)

    def test_proportional_fallback_when_aligner_empty(self) -> None:
        spoken = "同样，九点一一会被切成九、小数点和十一。"
        offsets, spans = build_char_alignment(spoken, [])
        self.assertEqual(offsets, {})
        self.assertEqual(spans, [])
        t1, pos1 = resolve_cue_time("九点一一", spoken, offsets, spans, duration_sec=4.0)
        t2, _ = resolve_cue_time(
            "十一", spoken, offsets, spans, duration_sec=4.0, min_search_char=pos1
        )
        self.assertGreater(t1, 0.0)
        self.assertGreater(t2, t1)
        self.assertLessEqual(t2, 4.0)

    def test_compress_internal_pauses(self) -> None:
        rate = 24000
        t1 = np.linspace(0, 0.4, int(rate * 0.4), endpoint=False, dtype=np.float32)
        speech1 = (0.25 * np.sin(2.0 * np.pi * 240.0 * t1)).astype(np.float32)
        silence = np.zeros(int(rate * 0.5), dtype=np.float32)
        speech2 = (0.25 * np.sin(2.0 * np.pi * 300.0 * t1)).astype(np.float32)
        raw = np.concatenate([speech1, silence, speech2])
        tight = compress_internal_pauses(raw, rate, max_pause_sec=0.22, target_pause_sec=0.14)
        self.assertLess(len(tight), len(raw) - int(rate * 0.25))
        self.assertGreater(len(tight), int(rate * 0.85))
        self.assertLessEqual(float(np.max(np.abs(tight))), 0.30)

    def test_align_and_assemble_end_to_end_without_model(self) -> None:
        raw = {
            "episode_id": "test-ep",
            "title": "测试集",
            "fps": 30,
            "scenes": [
                {
                    "id": "s1",
                    "component": "ChatBugScene",
                    "chapter": "01 · 测试",
                    "transition_sfx": "page_turn",
                    "lead_in": 0.1,
                    "tail_out": 0.2,
                    "lines": [
                        {
                            "id": "l1",
                            "text": "这是一句测试脚本，包含关键词测试。",
                            "hold": 0.2,
                            "cues": [{"id": "kw", "match": "关键词", "sfx": "wood_tick"}],
                        }
                    ],
                }
            ],
        }
        script = ExplainerScript.model_validate(raw)
        rate = 24000
        t = np.linspace(0, 1.5, int(rate * 1.5), endpoint=False, dtype=np.float32)
        tone = 0.2 * np.sin(2.0 * np.pi * 220.0 * t).astype(np.float32)

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            wav = tmp_dir / "l1.wav"
            write_pcm16_wav(wav, tone, rate)
            with mock.patch("explainer.alignment._load_forced_aligner", return_value=None):
                timeline, tl_path, master_wav = align_and_assemble(
                    script, [wav], tmp_dir / "out", speaker="zh_female_xiaohe_uranus_bigtts"
                )
            self.assertTrue(tl_path.is_file())
            self.assertTrue(master_wav.is_file())
            self.assertTrue((tmp_dir / "out" / "captions.srt").is_file())
            self.assertEqual(len(timeline["scenes"]), 1)
            scene = timeline["scenes"][0]
            self.assertIn("kw", scene["cues"])
            self.assertGreater(scene["cues"]["kw"], 0)
            self.assertEqual(timeline["total_frames"], scene["end_frame"])


class ExplainerVolcTtsTests(unittest.TestCase):
    def test_synthesize_volc_tts_lines_streams_caches_and_selects_resource(self) -> None:
        rate = 24000
        t = np.linspace(0, 0.8, int(rate * 0.8), endpoint=False, dtype=np.float32)
        pcm = (np.rint(0.3 * np.sin(2.0 * np.pi * 240.0 * t) * 32767.0)).astype("<i2").tobytes()
        half = len(pcm) // 2
        lines_payload = [
            json.dumps({"code": 0, "data": base64.b64encode(pcm[:half]).decode("ascii")}),
            json.dumps({"code": 0, "data": base64.b64encode(pcm[half:]).decode("ascii")}),
            json.dumps({"code": 20000000, "message": "OK"}),
        ]

        captured_headers: list[dict[str, str]] = []
        captured_payloads: list[dict[str, object]] = []

        class _FakeResponse:
            status_code = 200

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def iter_lines(self):
                return iter(lines_payload)

        class _FakeClient:
            def __init__(self, *args, **kwargs):
                pass

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def stream(self, method, url, headers=None, json=None):
                captured_headers.append(dict(headers or {}))
                captured_payloads.append(dict(json or {}))
                return _FakeResponse()

        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp) / "cache"
            env_patch = {
                "VOLC_TTS_API_KEY": "fake-secret-key",
                "VOLC_TTS_RESOURCE_ID": "seed-tts-2.0",
            }
            with (
                mock.patch.dict(os.environ, env_patch, clear=False),
                mock.patch("explainer.providers.volc.httpx.Client", _FakeClient),
            ):
                wavs1 = synthesize_volc_tts_lines(
                    [("测试一句豆包合成", "")],
                    "zh_female_liuchangnv_uranus_bigtts",
                    cache_dir=cache_dir,
                    speech_rate=12,
                    tts_context="标准大陆普通话科普解说",
                )
                # Second identical call hits disk cache (no additional HTTP call)
                wavs2 = synthesize_volc_tts_lines(
                    [("测试一句豆包合成", "")],
                    "zh_female_liuchangnv_uranus_bigtts",
                    cache_dir=cache_dir,
                    speech_rate=12,
                    tts_context="标准大陆普通话科普解说",
                )
                # Moon/Mars speaker auto-selects seed-tts-1.0 and omits context_texts
                synthesize_volc_tts_lines(
                    [("测试旧版音色自动匹配", "")],
                    "zh_female_zhixingnvsheng_mars_bigtts",
                    cache_dir=cache_dir,
                    speech_rate=12,
                    tts_context="标准大陆普通话科普解说",
                )

            self.assertEqual(wavs1, wavs2)
            self.assertTrue(wavs1[0].is_file())
            self.assertEqual(len(captured_headers), 2)
            self.assertEqual(captured_headers[0]["x-api-key"], "fake-secret-key")
            self.assertEqual(captured_headers[0]["X-Api-Resource-Id"], "seed-tts-2.0")
            self.assertEqual(captured_headers[1]["X-Api-Resource-Id"], "seed-tts-1.0")
            req0 = captured_payloads[0]["req_params"]
            req1 = captured_payloads[1]["req_params"]
            self.assertIn("additions", req0)
            self.assertIn("标准大陆普通话科普解说", req0["additions"])
            self.assertNotIn("additions", req1)


class ExplainerSfxTests(unittest.TestCase):
    def test_all_sfx_deterministic_and_bounded(self) -> None:
        rate = 24000
        for name in SUPPORTED_SFX:
            a = get_sfx(name, rate)
            b = get_sfx(name, rate)
            self.assertEqual(a.dtype, np.float32)
            self.assertGreater(len(a), 100)
            self.assertGreater(float(np.max(np.abs(a))), 0.05)
            self.assertLessEqual(float(np.max(np.abs(a))), 0.30)
            np.testing.assert_array_equal(a, b)

    def test_mix_audio_track_mono_and_stereo_width(self) -> None:
        rate = 24000
        total = rate * 4
        t = np.arange(total, dtype=np.float32) / rate
        voice = (0.135 * np.sin(2.0 * np.pi * 180.0 * t)).astype(np.float32)
        events = [
            (0, "page_turn", 0.6),
            (rate, "snip", 0.55),
            (2 * rate, "whoosh", 0.55),
            (3 * rate, "chime", 0.5),
        ]
        mono = mix_audio_track(
            voice, rate, events, bgm_enabled=True, bgm_gain=0.22, stereo=False
        )
        self.assertEqual(mono.shape, (total,))
        self.assertLessEqual(float(np.max(np.abs(mono))), 0.95)

        st1 = mix_audio_track(
            voice, rate, events, bgm_enabled=True, bgm_gain=0.22, stereo=True
        )
        st2 = mix_audio_track(
            voice, rate, events, bgm_enabled=True, bgm_gain=0.22, stereo=True
        )
        self.assertEqual(st1.shape, (total, 2))
        self.assertTrue(np.isfinite(st1).all())
        self.assertLessEqual(float(np.max(np.abs(st1))), 0.95)
        np.testing.assert_allclose(st1, st2)

        mid = 0.5 * (st1[:, 0] + st1[:, 1])
        side = 0.5 * (st1[:, 0] - st1[:, 1])
        ratio = float(np.sqrt(np.mean(side**2))) / float(np.sqrt(np.mean(mid**2)))
        self.assertGreater(ratio, 0.05)

    def test_notebook_bgm_shapes(self) -> None:
        bgm_mono = synthesize_notebook_bgm(24000 * 5, 24000)
        self.assertEqual(bgm_mono.shape, (24000 * 5,))
        self.assertGreater(float(np.sqrt(np.mean(bgm_mono**2))), 0.01)

        bgm_stereo = synthesize_notebook_bgm_stereo(24000 * 5, 24000)
        self.assertEqual(bgm_stereo.shape, (24000 * 5, 2))
        self.assertGreater(float(np.sqrt(np.mean(bgm_stereo**2))), 0.05)


class ExplainerPronunciationTests(unittest.TestCase):
    def test_decimal_percent_version_and_glossary(self) -> None:
        self.assertEqual(
            normalize_spoken_text("顺手，它还会一本正经地告诉你：9.11，其实比 9.9 更大。"),
            "顺手，它还会一本正经地告诉你：九点一一，其实比九点九更大。",
        )
        self.assertEqual(
            normalize_spoken_text("准确率达到 98.5%，版本是 v2.0.1，0.25 秒完成。"),
            "准确率达到百分之九十八点五，版本是 v2.0.1，零点二五秒完成。",
        )
        spoken_map, src_map = resolve_spoken_text(
            "底层靠 BPE 合并高频子词。", None, {"BPE": "B P E"}
        )
        self.assertEqual(src_map, "auto")
        self.assertEqual(spoken_map, "底层靠 B P E 合并高频子词。")

        explicit, src_exp = resolve_spoken_text(
            "9.11 比 9.9 大", "手动定制：九点一一大", {"9.11": "忽略词典"}
        )
        self.assertEqual(src_exp, "explicit")
        self.assertEqual(explicit, "手动定制：九点一一大")


class ExplainerPreflightAndCacheTests(unittest.TestCase):
    def test_ep01_passes_check_script_and_formats_chapters(self) -> None:
        script = load_script(EP01_SCRIPT)
        report = check_script(script)
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(report["scenes_checked"], 3)
        self.assertEqual(report["lines_checked"], 7)

        chapters = format_bilibili_chapters(
            {
                "fps": 30,
                "duration_sec": 37.5,
                "chapters": [
                    {"index": 0, "title": "01 · 翻车现场", "start_frame": 0},
                    {"index": 1, "title": "02 · 看不见的字母", "start_frame": 310},
                    {"index": 2, "title": "03 · 分词器透视", "start_frame": 650},
                ],
            }
        )
        self.assertEqual(
            chapters,
            "00:00 01 · 翻车现场\n00:10 02 · 看不见的字母\n00:21 03 · 分词器透视",
        )

    def test_check_script_catches_bad_component_props_sfx_and_missing_cue(self) -> None:
        self.assertTrue(any("未知视觉组件" in e for e in validate_scene_props("NoSuchScene", {})))
        self.assertTrue(
            any("steps" in e for e in validate_scene_props("AlgoStepBoardScene", {}))
        )
        self.assertTrue(
            any("bars" in e for e in validate_scene_props("BarDistributionScene", {"bars": []}))
        )
        self.assertTrue(
            any("cards" in e for e in validate_scene_props("TakeawaySheetScene", {}))
        )

        raw = {
            "episode_id": "bad-ep",
            "title": "校验测试",
            "scenes": [
                {
                    "id": "s1",
                    "component": "UnknownWidget",
                    "chapter": "01 · 错",
                    "transition_sfx": "bad_sfx",
                    "props": {},
                    "lines": [
                        {
                            "id": "l1",
                            "text": "这句没有匹配关键词",
                            "cues": [{"id": "c1", "match": "不存在", "sfx": "no_sfx"}],
                        }
                    ],
                }
            ],
        }
        report = check_script(ExplainerScript.model_validate(raw))
        self.assertFalse(report["ok"])
        joined = "\n".join(report["errors"])
        self.assertIn("UnknownWidget", joined)
        self.assertIn("bad_sfx", joined)
        self.assertIn("no_sfx", joined)
        self.assertIn("不存在", joined)

    def test_scene_cache_hash_is_invariant_to_sibling_durations(self) -> None:
        base_tl = {
            "episode_id": "cache-ep",
            "series_title": "AI 黑盒手记",
            "episode_number": "01",
            "title": "缓存隔离测试",
            "fps": 30,
            "width": 1920,
            "height": 1080,
            "total_frames": 300,
            "duration_sec": 10.0,
            "speaker": "zh_female_tianmeixiaoyuan_uranus_bigtts",
            "chapters": [
                {"index": 0, "title": "01", "start_frame": 0},
                {"index": 1, "title": "02", "start_frame": 100},
                {"index": 2, "title": "03", "start_frame": 200},
            ],
            "scenes": [
                {
                    "id": "s1",
                    "component": "ChatBugScene",
                    "chapter": "01",
                    "chapter_index": 0,
                    "title": "场景一",
                    "subtitle": "",
                    "props": {"codeBadge": "OK"},
                    "start_frame": 0,
                    "end_frame": 100,
                    "duration_frames": 100,
                    "cues": {"k1": 20},
                    "cues_abs": {"k1": 20},
                    "lines": [
                        {
                            "id": "l1",
                            "text": "第一句",
                            "start_frame": 4,
                            "end_frame": 90,
                            "audio_start_frame": 4,
                            "audio_end_frame": 80,
                            "captions": [{"text": "第一句", "start_frame": 4, "end_frame": 80}],
                            "cues": {"k1": 20},
                            "cues_abs": {"k1": 20},
                        }
                    ],
                },
                {
                    "id": "s2",
                    "component": "TitleRevealScene",
                    "chapter": "02",
                    "chapter_index": 1,
                    "title": "场景二",
                    "subtitle": "",
                    "props": {"word": "alpha"},
                    "start_frame": 100,
                    "end_frame": 200,
                    "duration_frames": 100,
                    "cues": {"k2": 15},
                    "cues_abs": {"k2": 115},
                    "lines": [
                        {
                            "id": "l2",
                            "text": "第二句",
                            "start_frame": 104,
                            "end_frame": 190,
                            "audio_start_frame": 104,
                            "audio_end_frame": 180,
                            "captions": [{"text": "第二句", "start_frame": 104, "end_frame": 180}],
                            "cues": {"k2": 15},
                            "cues_abs": {"k2": 115},
                        }
                    ],
                },
                {
                    "id": "s3",
                    "component": "AlgoStepBoardScene",
                    "chapter": "03",
                    "chapter_index": 2,
                    "title": "场景三",
                    "subtitle": "",
                    "props": {"steps": [{"title": "第一步"}]},
                    "start_frame": 200,
                    "end_frame": 300,
                    "duration_frames": 100,
                    "cues": {"k3": 10},
                    "cues_abs": {"k3": 210},
                    "lines": [
                        {
                            "id": "l3",
                            "text": "第三句",
                            "start_frame": 204,
                            "end_frame": 290,
                            "audio_start_frame": 204,
                            "audio_end_frame": 280,
                            "captions": [{"text": "第三句", "start_frame": 204, "end_frame": 280}],
                            "cues": {"k3": 10},
                            "cues_abs": {"k3": 210},
                        }
                    ],
                },
            ],
        }
        h1_a = scene_cache_hash(base_tl, 0, studio_digest="std123")
        h2_a = scene_cache_hash(base_tl, 1, studio_digest="std123")
        h3_a = scene_cache_hash(base_tl, 2, studio_digest="std123")

        # Edit scene 2 duration (+45 frames) and shift scene 3's absolute start/end frames
        edited_tl = json.loads(json.dumps(base_tl))
        edited_tl["total_frames"] = 345
        edited_tl["duration_sec"] = 11.5
        edited_tl["scenes"][1]["duration_frames"] = 145
        edited_tl["scenes"][1]["end_frame"] = 245
        edited_tl["scenes"][1]["props"]["word"] = "beta"
        edited_tl["scenes"][2]["start_frame"] = 245
        edited_tl["scenes"][2]["end_frame"] = 345
        edited_tl["scenes"][2]["cues_abs"] = {"k3": 255}
        edited_tl["scenes"][2]["lines"][0]["start_frame"] = 249
        edited_tl["scenes"][2]["lines"][0]["end_frame"] = 335
        edited_tl["scenes"][2]["lines"][0]["audio_start_frame"] = 249
        edited_tl["scenes"][2]["lines"][0]["audio_end_frame"] = 325
        edited_tl["scenes"][2]["lines"][0]["captions"][0]["start_frame"] = 249
        edited_tl["scenes"][2]["lines"][0]["captions"][0]["end_frame"] = 325

        h1_b = scene_cache_hash(edited_tl, 0, studio_digest="std123")
        h2_b = scene_cache_hash(edited_tl, 1, studio_digest="std123")
        h3_b = scene_cache_hash(edited_tl, 2, studio_digest="std123")

        self.assertEqual(h1_a, h1_b)
        self.assertNotEqual(h2_a, h2_b)
        self.assertEqual(h3_a, h3_b)
        self.assertNotEqual(
            h1_a, scene_cache_hash(edited_tl, 0, studio_digest="std999")
        )


class ExplainerWebApiTests(unittest.TestCase):
    def test_crud_check_security_and_media_jail(self) -> None:
        from fastapi.testclient import TestClient

        from local_editor import create_app

        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            news_root = tmp_root / "news"
            ep_dir = tmp_root / "episodes"
            out_dir = tmp_root / "explainer_out"
            ep_dir.mkdir(parents=True)
            out_dir.mkdir(parents=True)

            # Seed ep01 and an asset + secret outside jail
            (ep_dir / "ep01_pilot.json").write_text(
                EP01_SCRIPT.read_text(encoding="utf-8"), encoding="utf-8"
            )
            ep_out = out_dir / "ep01-pilot"
            ep_out.mkdir(parents=True)
            (ep_out / "cover.jpg").write_bytes(b"fake-jpeg-bytes")
            (ep_out / ".scene_cache").mkdir()
            (ep_out / ".scene_cache" / "s1.mp4").write_bytes(b"hidden")
            (tmp_root / "secret.txt").write_text("TOP_SECRET", encoding="utf-8")

            app = create_app(
                news_root,
                explainer_episodes_dir=ep_dir,
                explainer_output_dir=out_dir,
            )
            client = TestClient(app)

            meta = client.get("/api/explainer/meta")
            self.assertEqual(meta.status_code, 200)
            self.assertIn("AlgoStepBoardScene", meta.json()["components"])

            listing = client.get("/api/explainer/episodes")
            self.assertEqual(listing.status_code, 200)
            self.assertEqual(listing.json()["episodes"][0]["episode_id"], "ep01-pilot")

            # Missing X-Editor header must be rejected by local_writes middleware
            no_hdr = client.post(
                "/api/explainer/episodes",
                json={"episode_id": "ep02-demo", "title": "测试创建"},
            )
            self.assertEqual(no_hdr.status_code, 403)

            # Valid create with X-Editor: studio
            hdr = {"X-Editor": "studio"}
            created = client.post(
                "/api/explainer/episodes",
                headers=hdr,
                json={"episode_id": "ep02-demo", "episode_number": "02", "title": "测试第二集"},
            )
            self.assertEqual(created.status_code, 201)
            self.assertTrue(created.json()["check"]["ok"])

            detail = client.get("/api/explainer/episodes/ep02-demo")
            self.assertEqual(detail.status_code, 200)
            script = detail.json()["script"]
            script["title"] = "更新后的第二集标题"
            updated = client.put(
                "/api/explainer/episodes/ep02-demo", headers=hdr, json=script
            )
            self.assertEqual(updated.status_code, 200)
            self.assertEqual(updated.json()["script"]["title"], "更新后的第二集标题")

            chk = client.post(
                "/api/explainer/episodes/ep02-demo/check",
                headers=hdr,
                json={"script": script},
            )
            self.assertEqual(chk.status_code, 200)
            self.assertTrue(chk.json()["ok"])

            # Valid media asset vs traversal & hidden dotfile jail
            ok_media = client.get("/media/explainer/ep01-pilot/cover.jpg")
            self.assertEqual(ok_media.status_code, 200)
            self.assertEqual(ok_media.content, b"fake-jpeg-bytes")

            bad_dot = client.get("/media/explainer/ep01-pilot/.scene_cache/s1.mp4")
            self.assertEqual(bad_dot.status_code, 403)

            bad_trav = client.get("/media/explainer/ep01-pilot/%2e%2e/%2e%2e/secret.txt")
            self.assertIn(bad_trav.status_code, (403, 404))

            # HTML shell & Vite asset cache-control header verification
            html_resp = client.get("/")
            self.assertEqual(html_resp.status_code, 200)
            self.assertEqual(html_resp.headers.get("cache-control"), "no-cache")
            html = html_resp.text
            self.assertIn("CueStudio", html)
            self.assertIn("/assets/", html)
            js_part = html.split('/assets/', 1)[1].split('"', 1)[0]
            js_resp = client.get(f"/assets/{js_part}")
            self.assertEqual(js_resp.status_code, 200)
            self.assertIn("immutable", js_resp.headers.get("cache-control", ""))

            # Workspace hierarchy UI in React Sidebar source & global environment optional explainer checks
            sidebar_src = (
                ROOT / "web" / "src" / "components" / "layout" / "Sidebar.tsx"
            ).read_text(encoding="utf-8")
            self.assertIn('id="ws-news-btn"', sidebar_src)
            self.assertIn('id="ws-explainer-btn"', sidebar_src)
            self.assertIn('id="sidebar-news-pane"', sidebar_src)
            self.assertIn('id="sidebar-explainer-pane"', sidebar_src)
            self.assertIn("CueStudio", sidebar_src)
            self.assertNotIn('id="explainer-tab"', sidebar_src)

            env_cards = client.get("/api/environment").json()
            labels = {c["label"]: c for c in env_cards}
            self.assertIn("火山豆包语音 (Seed-TTS)", labels)
            self.assertTrue(labels["火山豆包语音 (Seed-TTS)"]["optional"])
            self.assertIn("YouTube 自动上传 (OAuth)", labels)
            self.assertTrue(labels["YouTube 自动上传 (OAuth)"]["optional"])
            self.assertIn("科普动画渲染 (Remotion)", labels)
            self.assertTrue(labels["科普动画渲染 (Remotion)"]["optional"])

            # Delete episode security, 404, 409 active job guard, and full artifact cleanup
            ep02_out = out_dir / "ep02-demo"
            ep02_out.mkdir(parents=True)
            (ep02_out / "cover.jpg").write_bytes(b"ep02-cover")

            self.assertEqual(
                client.delete("/api/explainer/episodes/ep02-demo").status_code, 403
            )
            self.assertEqual(
                client.delete("/api/explainer/episodes/nonexistent", headers=hdr).status_code,
                404,
            )
            with mock.patch(
                "explainer.web_api.ExplainerJobManager.has_active_job",
                return_value=True,
            ):
                self.assertEqual(
                    client.delete("/api/explainer/episodes/ep02-demo", headers=hdr).status_code,
                    409,
                )

            del_res = client.delete("/api/explainer/episodes/ep02-demo", headers=hdr)
            self.assertEqual(del_res.status_code, 200)
            self.assertEqual(del_res.json()["deleted"], "ep02-demo")
            self.assertFalse((ep_dir / "ep02_demo.json").exists())
            self.assertFalse(ep02_out.exists())
            remaining_ids = [
                ep["episode_id"] for ep in client.get("/api/explainer/episodes").json()["episodes"]
            ]
            self.assertNotIn("ep02-demo", remaining_ids)


class ExplainerBilibiliTests(unittest.TestCase):
    def test_payload_dry_run_and_mocked_upload_with_duplicate_guard(self) -> None:
        script = load_script(EP01_SCRIPT)
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            out_dir = tmp_dir / "out"
            ep_out = out_dir / "ep01-pilot"
            ep_out.mkdir(parents=True)

            # Before MP4 exists, payload raises friendly error
            with self.assertRaises(BilibiliPublishError):
                build_explainer_bilibili_payload(script, ep_out, out_dir)

            mp4 = ep_out / "ep01-pilot.mp4"
            mp4.write_bytes(b"mp4-header-" + b"x" * 1024)
            cover = ep_out / "cover.jpg"
            cover.write_bytes(b"jpg-bytes")
            (ep_out / "timeline.json").write_text(
                json.dumps(
                    {
                        "fps": 30,
                        "duration_sec": 37.5,
                        "chapters": [
                            {"index": 0, "title": "01 · 翻车现场", "start_frame": 0},
                            {"index": 1, "title": "02 · 看不见的字母", "start_frame": 270},
                        ],
                    }
                ),
                encoding="utf-8",
            )
            fake_bin = tmp_dir / "biliup"
            fake_bin.write_text("#!/bin/sh\n", encoding="utf-8")
            fake_bin.chmod(0o755)
            fake_cookies = tmp_dir / "cookies.json"
            fake_cookies.write_text('{"cookie_info":{"cookies":[]}}', encoding="utf-8")

            dry = publish_explainer_to_bilibili(
                script,
                ep_out,
                out_dir,
                req={"dry_run": True},
                binary=fake_bin,
                cookies_path=fake_cookies,
            )
            self.assertTrue(dry["dry_run"])
            cmd = dry["command"]
            self.assertIn("--tid", cmd)
            self.assertEqual(cmd[cmd.index("--tid") + 1], "231")
            self.assertIn("--is-only-self", cmd)
            self.assertIn(str(cover.resolve()), cmd)
            self.assertEqual(cmd[-1], str(mp4.resolve()))
            self.assertIn("00:00 01 · 翻车现场", dry["payload"]["desc"])

            class _FakeProc:
                def __init__(self):
                    self.stdout = iter(["100% done\n", '{"aid": 8899, "bvid": "BV1ok4y1c7EX"}\n'])

                def wait(self):
                    return 0

            with (
                mock.patch("explainer.bilibili.subprocess.Popen", return_value=_FakeProc()),
                mock.patch("bilibili_publish.probe_upload_flags", return_value={"--tid", "--title", "--desc", "--cover", "--tag", "--is-only-self", "--copyright", "--no-reprint", "--submit", "--limit"}),
            ):
                res = publish_explainer_to_bilibili(
                    script,
                    ep_out,
                    out_dir,
                    binary=fake_bin,
                    cookies_path=fake_cookies,
                )
            self.assertEqual(res["bvid"], "BV1ok4y1c7EX")
            self.assertEqual(res["url"], "https://www.bilibili.com/video/BV1ok4y1c7EX")
            hist = load_publish_history(ep_out)
            self.assertEqual(len(hist), 1)

            # Second identical upload blocked by duplicate guard unless force=True
            with self.assertRaises(BilibiliPublishError):
                publish_explainer_to_bilibili(
                    script,
                    ep_out,
                    out_dir,
                    binary=fake_bin,
                    cookies_path=fake_cookies,
                )

            # Updating MP4 changes render_version, clearing duplicate guard
            v_before = explainer_render_version(mp4)
            mp4.write_bytes(b"mp4-v2-bytes-" + b"y" * 2048)
            v_after = explainer_render_version(mp4)
            self.assertNotEqual(v_before, v_after)

            # Transient TLS connect failure on explainer upload retries with backoff and succeeds.
            class _FailOnceTlsProc:
                def __init__(self):
                    self.stdout = iter(["client error (Connect)\n", "tls handshake eof\n"])

                def wait(self):
                    return 1

            retry_sleeps: list[float] = []
            retry_logs: list[str] = []
            with (
                mock.patch(
                    "explainer.bilibili.subprocess.Popen",
                    side_effect=[_FailOnceTlsProc(), _FakeProc()],
                ) as mock_exp_popen,
                mock.patch("bilibili_publish.time.sleep", side_effect=retry_sleeps.append),
                mock.patch(
                    "bilibili_publish.probe_upload_flags",
                    return_value={"--tid", "--title", "--desc", "--cover", "--tag", "--is-only-self", "--copyright", "--no-reprint", "--submit", "--limit"},
                ),
            ):
                res_retry = publish_explainer_to_bilibili(
                    script,
                    ep_out,
                    out_dir,
                    binary=fake_bin,
                    cookies_path=fake_cookies,
                    on_log=retry_logs.append,
                )
            self.assertEqual(res_retry["bvid"], "BV1ok4y1c7EX")
            self.assertEqual(mock_exp_popen.call_count, 2)
            self.assertEqual(retry_sleeps, [2.0])
            self.assertTrue(any("自动重试" in line for line in retry_logs))

    def test_explainer_bilibili_web_routes(self) -> None:
        from fastapi.testclient import TestClient

        from local_editor import create_app

        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            news_root = tmp_root / "news"
            ep_dir = tmp_root / "episodes"
            out_dir = tmp_root / "explainer_out"
            ep_dir.mkdir(parents=True)
            (ep_dir / "ep01_pilot.json").write_text(
                EP01_SCRIPT.read_text(encoding="utf-8"), encoding="utf-8"
            )
            ep_out = out_dir / "ep01-pilot"
            ep_out.mkdir(parents=True)
            (ep_out / "ep01-pilot.mp4").write_bytes(b"fake-mp4-video-content")
            (ep_out / "cover.jpg").write_bytes(b"fake-jpg")
            (ep_out / "timeline.json").write_text(
                json.dumps(
                    {
                        "fps": 30,
                        "duration_sec": 12.0,
                        "chapters": [{"index": 0, "title": "01 · Hook", "start_frame": 0}],
                    }
                ),
                encoding="utf-8",
            )

            app = create_app(
                news_root,
                explainer_episodes_dir=ep_dir,
                explainer_output_dir=out_dir,
            )
            client = TestClient(app)

            prev = client.get("/api/explainer/episodes/ep01-pilot/bilibili/preview")
            self.assertEqual(prev.status_code, 200)
            self.assertIn("chapters_text", prev.json()["preview"])

            no_hdr = client.put("/api/explainer/bilibili/config", json={"tid": 201})
            self.assertEqual(no_hdr.status_code, 403)

            hdr = {"X-Editor": "studio"}
            cfg_res = client.put(
                "/api/explainer/bilibili/config", headers=hdr, json={"tid": 201}
            )
            self.assertEqual(cfg_res.status_code, 200)
            self.assertEqual(cfg_res.json()["config"]["tid"], 201)

            dry_res = client.post(
                "/api/explainer/episodes/ep01-pilot/bilibili/publish",
                headers=hdr,
                json={"dry_run": True},
            )
            self.assertEqual(dry_res.status_code, 200)
            self.assertTrue(dry_res.json()["dry_run"])
            cmd = dry_res.json()["command"]
            self.assertEqual(cmd[cmd.index("--tid") + 1], "201")


class ExplainerPlannerTests(unittest.TestCase):
    def test_generate_and_revise_from_prompt_sanitizes_and_passes_check(self) -> None:
        raw_reply = {
            "title": "为什么 KV Cache 能让大模型提速 10 倍？",
            "cover_headline": "KV Cache 凭什么快 10 倍",
            "cover_highlight": "快 10 倍",
            "cover_badge": "推理加速核心",
            "scenes": [
                {
                    "id": "s01_hook",
                    "component": "UnknownFancyScene",  # Invalid -> auto-sanitized to TitleRevealScene
                    "chapter": "01 · 痛点直击",
                    "title": "重复计算的浪费",
                    "transition_sfx": "bad_sound",  # Invalid -> None
                    "lines": [
                        {
                            "id": "l1",
                            "text": "每生成一个新词，普通自回归模型都会把前面所有向量重算一遍。",
                            "hold": 0.2,
                            "cues": [
                                {"id": "c1", "match": "所有向量", "sfx": "wood_tick"},
                                {"id": "ghost", "match": "完全不存在的词", "sfx": "chime"},
                            ],
                        }
                    ],
                },
                {
                    "id": "s02_steps",
                    "component": "AlgoStepBoardScene",
                    "chapter": "02 · 缓存机制",
                    "title": "KV Cache 三步走",
                    "props": {},  # Missing steps -> backfilled from default template
                    "lines": [
                        {
                            "id": "l2",
                            "text": "把历史 Key 和 Value 存进显存缓存，新词到来直接拼接复用。",
                            "cues": [{"id": "step_1", "match": "历史", "sfx": "chime"}],
                        }
                    ],
                },
            ],
        }

        def fake_llm(messages, *, max_tokens=4096):
            del messages, max_tokens
            return json.dumps(raw_reply, ensure_ascii=False), "mock-gpt"

        script, report = generate_script_from_prompt(
            "KV Cache inference speedup",
            episode_number="02",
            target_duration_sec=45,
            llm_fn=fake_llm,
        )
        self.assertTrue(report["ok"], report["errors"])
        self.assertTrue(script.episode_id.startswith("ep02-"))
        self.assertEqual(script.scenes[0].component, "TitleRevealScene")
        self.assertIsNone(script.scenes[0].transition_sfx)
        self.assertEqual([c.id for c in script.scenes[0].lines[0].cues], ["c1"])
        self.assertTrue(script.scenes[1].props.get("steps"))

        # Revise keeps episode_id & speaker while applying changes
        revised_raw = dict(raw_reply)
        revised_raw["title"] = "改写版：KV Cache 显存加速"
        updated, rep2 = revise_script_with_prompt(
            script,
            "把标题改得更精炼",
            llm_fn=lambda m, **kw: (json.dumps(revised_raw, ensure_ascii=False), "mock-gpt"),
        )
        self.assertTrue(rep2["ok"])
        self.assertEqual(updated.episode_id, script.episode_id)
        self.assertEqual(updated.default_speaker, script.default_speaker)
        self.assertEqual(updated.title, "改写版：KV Cache 显存加速")

    def test_generate_web_route_validation_and_background_save(self) -> None:
        import time

        from fastapi.testclient import TestClient

        from local_editor import create_app

        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            news_root = tmp_root / "news"
            ep_dir = tmp_root / "episodes"
            out_dir = tmp_root / "explainer_out"
            ep_dir.mkdir(parents=True)
            out_dir.mkdir(parents=True)
            (ep_dir / "ep01_pilot.json").write_text(
                EP01_SCRIPT.read_text(encoding="utf-8"), encoding="utf-8"
            )

            app = create_app(
                news_root,
                explainer_episodes_dir=ep_dir,
                explainer_output_dir=out_dir,
            )
            client = TestClient(app)

            # 403 without X-Editor
            self.assertEqual(
                client.post(
                    "/api/explainer/generate",
                    json={"prompt": "讲一讲 Attention"},
                ).status_code,
                403,
            )

            # 422 when LLM not configured
            hdr = {"X-Editor": "studio"}
            with mock.patch(
                "explainer.web_api.llm_status",
                return_value={"ready": False, "provider": "openai", "model": "gpt-4.1-mini", "is_local": False},
            ):
                unconf = client.post(
                    "/api/explainer/generate",
                    headers=hdr,
                    json={"prompt": "讲一讲 Attention"},
                )
                self.assertEqual(unconf.status_code, 422)

            # Ready LLM + auto_build=False creates and validates ep02 JSON
            sample_json = json.dumps(
                {
                    "title": "什么是 Attention 注意力机制？",
                    "cover_headline": "看懂 Attention",
                    "cover_highlight": "Attention",
                    "scenes": [
                        {
                            "id": "s01",
                            "component": "TakeawaySheetScene",
                            "chapter": "01 · 注意力",
                            "title": "核心公式",
                            "props": {"cards": [{"title": "Query", "body": "提问向量"}]},
                            "lines": [
                                {
                                    "id": "l1",
                                    "text": "注意力机制本质是在动态分配权重。",
                                    "cues": [{"id": "takeaway_1", "match": "分配权重", "sfx": "chime"}],
                                }
                            ],
                        }
                    ],
                },
                ensure_ascii=False,
            )
            with (
                mock.patch(
                    "explainer.web_api.llm_status",
                    return_value={"ready": True, "provider": "openai", "model": "gpt-4.1-mini", "is_local": False},
                ),
                mock.patch(
                    "explainer.planner.llm_client.complete_json",
                    return_value=(sample_json, "gpt-4.1-mini"),
                ),
            ):
                resp = client.post(
                    "/api/explainer/generate",
                    headers=hdr,
                    json={
                        "prompt": "Explain Attention Mechanism",
                        "mode": "new",
                        "auto_build": False,
                    },
                )
                self.assertEqual(resp.status_code, 200)
                job_id = resp.json()["job_id"]
                final_job = None
                for _ in range(30):
                    jr = client.get(f"/api/explainer/jobs/{job_id}").json()
                    if jr["state"] in ("done", "failed"):
                        final_job = jr
                        break
                    time.sleep(0.05)

            self.assertIsNotNone(final_job)
            self.assertEqual(final_job["state"], "done", final_job.get("error"))
            created_id = final_job["episode_id"]
            self.assertTrue(created_id.startswith("ep02-"))
            ep_resp = client.get(f"/api/explainer/episodes/{created_id}")
            self.assertEqual(ep_resp.status_code, 200)
            self.assertEqual(ep_resp.json()["script"]["title"], "什么是 Attention 注意力机制？")

    def test_generate_reserves_slots_and_exposes_midflight_metadata(self) -> None:
        import threading
        import time

        from fastapi.testclient import TestClient

        from local_editor import create_app

        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            news_root = tmp_root / "news"
            ep_dir = tmp_root / "episodes"
            out_dir = tmp_root / "explainer_out"
            ep_dir.mkdir(parents=True)
            out_dir.mkdir(parents=True)
            (ep_dir / "ep01_pilot.json").write_text(
                EP01_SCRIPT.read_text(encoding="utf-8"), encoding="utf-8"
            )

            app = create_app(
                news_root,
                explainer_episodes_dir=ep_dir,
                explainer_output_dir=out_dir,
            )
            client = TestClient(app)
            hdr = {"X-Editor": "studio"}

            plan_started = threading.Event()
            plan_release = threading.Event()
            tts_started = threading.Event()
            tts_release = threading.Event()

            def make_sample_json(title: str) -> str:
                return json.dumps(
                    {
                        "title": title,
                        "cover_headline": title[:12],
                        "cover_highlight": title[:4],
                        "scenes": [
                            {
                                "id": "s01",
                                "component": "TakeawaySheetScene",
                                "chapter": "01 · 核心原理",
                                "title": "核心机制",
                                "props": {"cards": [{"title": "要点", "body": "机制拆解"}]},
                                "lines": [
                                    {
                                        "id": "l1",
                                        "text": "这是一句用于测试并发编号与中途元数据暴露的解说词。",
                                        "cues": [
                                            {"id": "takeaway_1", "match": "解说词", "sfx": "chime"}
                                        ],
                                    }
                                ],
                            }
                        ],
                    },
                    ensure_ascii=False,
                )

            def fake_complete_json(messages, **kwargs):
                del kwargs
                prompt_content = str(messages[-1]["content"])
                if "Explain RoPE" in prompt_content:
                    plan_started.set()
                    plan_release.wait(timeout=5)
                    return make_sample_json("什么是 RoPE 旋转位置编码？"), "mock-gpt"
                return make_sample_json("什么是 KV Cache？"), "mock-gpt"

            def fake_tts(script, **kwargs):
                del kwargs
                if script.episode_number == "02":
                    tts_started.set()
                    tts_release.wait(timeout=5)
                return [], "volc", "zh_female_tianmeixiaoyuan_uranus_bigtts"

            def fake_align(script, wav_paths, ep_out, speaker):
                del wav_paths, speaker
                ep_out.mkdir(parents=True, exist_ok=True)
                tl = {
                    "episode_id": script.episode_id,
                    "fps": 30,
                    "duration_sec": 12.0,
                    "total_frames": 360,
                    "scenes": [],
                }
                tl_path = ep_out / "timeline.json"
                tl_path.write_text(json.dumps(tl), encoding="utf-8")
                master_wav = ep_out / "master_audio.wav"
                master_wav.write_bytes(b"RIFF")
                return tl, tl_path, master_wav

            try:
                with (
                    mock.patch(
                        "explainer.web_api.llm_status",
                        return_value={
                            "ready": True,
                            "provider": "openai",
                            "model": "gpt-4.1-mini",
                            "is_local": False,
                        },
                    ),
                    mock.patch(
                        "explainer.planner.llm_client.complete_json",
                        side_effect=fake_complete_json,
                    ),
                    mock.patch(
                        "explainer.web_api.synthesize_script_lines",
                        side_effect=fake_tts,
                    ),
                    mock.patch(
                        "explainer.web_api.align_and_assemble",
                        side_effect=fake_align,
                    ),
                    mock.patch(
                        "explainer.web_api.render_episode_incremental",
                        return_value={"mode": "full", "rendered_scenes": []},
                    ),
                ):
                    resp1 = client.post(
                        "/api/explainer/generate",
                        headers=hdr,
                        json={
                            "prompt": "Explain RoPE",
                            "mode": "new",
                            "target_duration_sec": 120,
                            "auto_build": True,
                        },
                    )
                    self.assertEqual(resp1.status_code, 200)
                    j1 = resp1.json()
                    self.assertEqual(j1["mode"], "new")
                    self.assertEqual(j1["episode_number"], "02")
                    self.assertEqual(j1["series_title"], "AI 黑盒手记")
                    self.assertEqual(j1["prompt"], "Explain RoPE")
                    self.assertEqual(j1["target_duration_sec"], 120)
                    self.assertTrue(j1["auto_build"])
                    self.assertFalse(j1["script_ready"])
                    self.assertTrue(j1["episode_id"].startswith("ep02-"))

                    self.assertTrue(plan_started.wait(timeout=5))

                    # Second concurrent new job while job 1 is still in ai_plan reserves ep03
                    resp2 = client.post(
                        "/api/explainer/generate",
                        headers=hdr,
                        json={
                            "prompt": "Explain KV Cache",
                            "mode": "new",
                            "auto_build": False,
                        },
                    )
                    self.assertEqual(resp2.status_code, 200)
                    j2 = resp2.json()
                    self.assertEqual(j2["episode_number"], "03")
                    self.assertTrue(j2["episode_id"].startswith("ep03-"))

                    # Release ai_plan -> job 1 saves script JSON and pauses in TTS
                    plan_release.set()
                    self.assertTrue(tts_started.wait(timeout=5))

                    mid_job = client.get(f"/api/explainer/jobs/{j1['job_id']}").json()
                    self.assertEqual(mid_job["state"], "running")
                    self.assertTrue(mid_job["script_ready"])
                    self.assertEqual(mid_job["title"], "什么是 RoPE 旋转位置编码？")
                    self.assertEqual(mid_job["scenes_count"], 1)
                    self.assertEqual(mid_job["lines_count"], 1)

                    eps_mid = client.get("/api/explainer/episodes").json()["episodes"]
                    by_id = {ep["episode_id"]: ep for ep in eps_mid}
                    self.assertIn(j1["episode_id"], by_id)
                    self.assertEqual(
                        by_id[j1["episode_id"]]["title"],
                        "什么是 RoPE 旋转位置编码？",
                    )

                    tts_release.set()
                    for jid in (j1["job_id"], j2["job_id"]):
                        done_job = None
                        for _ in range(50):
                            jr = client.get(f"/api/explainer/jobs/{jid}").json()
                            if jr["state"] in ("done", "failed"):
                                done_job = jr
                                break
                            time.sleep(0.05)
                        self.assertIsNotNone(done_job)
                        self.assertEqual(done_job["state"], "done", done_job.get("error"))

                    final_j1 = client.get(f"/api/explainer/jobs/{j1['job_id']}").json()
                    self.assertTrue(final_j1["timeline_ready"])
                    self.assertEqual(final_j1["duration_sec"], 12.0)
            finally:
                plan_release.set()
                tts_release.set()

    def test_estimate_duration_and_ipa_sanitization(self) -> None:
        raw_reply = {
            "title": "Vibe Coding 读音与时长测试",
            "cover_headline": "读音过滤测试",
            "cover_highlight": "读音过滤",
            "pronunciation_map": {
                "Vibe Coding": "vaɪb ˈkoʊdɪŋ",
                "Copilot": "ˈkoʊˌpaɪlət",
                "BPE": "B P E",
            },
            "scenes": [
                {
                    "id": "s01",
                    "component": "TakeawaySheetScene",
                    "chapter": "01 · 核心测试",
                    "title": "校验 IPA 过滤",
                    "props": {"cards": [{"title": "测试卡片", "body": "保留正常映射"}]},
                    "lines": [
                        {
                            "id": "l1",
                            "text": "Vibe Coding 靠自然语言驱动模型生成代码，底层仍依赖 BPE 切分输入序列。",
                            "spoken": "vaɪb ˈkoʊdɪŋ 靠自然语言",
                            "hold": 0.25,
                            "cues": [],
                        },
                        {
                            "id": "l2",
                            "text": "当上下文长度不断增加时，大模型甚至能够直接读取整座代码仓库完成工程级重构。",
                            "hold": 0.25,
                            "cues": [],
                        },
                    ],
                }
            ],
        }
        script, report = generate_script_from_prompt(
            "Vibe Coding test",
            target_duration_sec=20,
            llm_fn=lambda m, **kw: (json.dumps(raw_reply, ensure_ascii=False), "mock-gpt"),
        )
        self.assertTrue(report["ok"], report["errors"])
        self.assertNotIn("Vibe Coding", script.pronunciation_map)
        self.assertNotIn("Copilot", script.pronunciation_map)
        self.assertEqual(script.pronunciation_map.get("BPE"), "B P E")
        self.assertIsNone(script.scenes[0].lines[0].spoken)
        est = estimate_script_duration_sec(script)
        self.assertGreater(est, 10.0)

    def test_generate_expands_underlength_script_and_validates_extended_duration(self) -> None:
        from explainer.web_api import GenerateEpisodeRequest

        req = GenerateEpisodeRequest(prompt="test extended duration", target_duration_sec=420)
        self.assertEqual(req.target_duration_sec, 420)

        short_draft = {
            "title": "短稿触发扩写",
            "cover_headline": "短稿测试",
            "cover_highlight": "短稿",
            "scenes": [
                {
                    "id": "s01",
                    "component": "TakeawaySheetScene",
                    "chapter": "01 · 简述",
                    "title": "一句话概览",
                    "props": {"cards": [{"title": "总结", "body": "太短了"}]},
                    "lines": [
                        {"id": "l1", "text": "这是一句明显偏短的开场测试台词。", "cues": []}
                    ],
                }
            ],
        }
        expanded_draft = {
            "title": "扩写后长稿",
            "cover_headline": "扩写成功测试",
            "cover_highlight": "扩写成功",
            "scenes": [
                {
                    "id": f"s0{idx}",
                    "component": "TakeawaySheetScene",
                    "chapter": f"0{idx} · 章节 {idx}",
                    "title": f"深入解析第 {idx} 幕",
                    "props": {"cards": [{"title": f"要点 {idx}", "body": "详细展开背景机制"}]},
                    "lines": [
                        {
                            "id": f"l{idx}_{j}",
                            "text": (
                                f"在第 {idx} 幕第 {j} 句中，我们详细拆解了 AI 编程代理如何在真实工程仓库里"
                                "完成文件检索、上下文构建、多步修改计划生成以及自动化回归测试的完整流程闭环。"
                            ),
                            "hold": 0.25,
                            "cues": [],
                        }
                        for j in range(1, 5)
                    ],
                }
                for idx in range(1, 6)
            ],
        }

        calls: list[list[dict[str, str]]] = []

        def progressive_llm(messages, *, max_tokens=4096):
            del max_tokens
            calls.append(list(messages))
            reply = short_draft if len(calls) == 1 else expanded_draft
            return json.dumps(reply, ensure_ascii=False), "mock-gpt"

        script, report = generate_script_from_prompt(
            "Vibe Coding 深度发展史",
            target_duration_sec=180,
            llm_fn=progressive_llm,
        )
        self.assertTrue(report["ok"], report["errors"])
        self.assertGreaterEqual(len(calls), 2)
        self.assertIn("低于目标时长", calls[1][-1]["content"])
        self.assertEqual(script.title, "扩写后长稿")
        self.assertEqual(len(script.scenes), 5)

    def test_duration_mismatch_and_next_episode_guardrails(self) -> None:
        from explainer.planner import _check_narrative_constraints

        def make_long_body(
            opening_line: str,
            closing_lines: list[str],
            *,
            include_next_episode: bool = False,
        ) -> dict[str, object]:
            filler_lines = [
                {
                    "id": f"f_{idx}",
                    "text": (
                        f"在第 {idx} 步拆解中，我们把注意力矩阵乘法、词嵌入向量缩放、"
                        "梯度更新和显存流水线的工程边界逐层展开讲解清楚。"
                    ),
                    "hold": 0.25,
                    "cues": [],
                }
                for idx in range(1, 13)
            ]
            takeaway_props: dict[str, object] = {
                "headline": "带走这三条直觉",
                "cards": [{"title": "看懂输入", "body": "从表示层抓起"}],
            }
            if include_next_episode:
                takeaway_props["nextEpisode"] = "下集预告：注意力的计算复杂度"
            return {
                "title": "从零手搓大模型核心原理",
                "cover_headline": "手搓大模型",
                "cover_highlight": "大模型",
                "scenes": [
                    {
                        "id": "s01_hook",
                        "component": "ChatBugScene",
                        "chapter": "01 · 痛点引入",
                        "title": "为什么大家都想手搓模型",
                        "lines": [
                            {"id": "l1", "text": opening_line, "hold": 0.25, "cues": []},
                            *filler_lines[:6],
                        ],
                    },
                    {
                        "id": "s02_body",
                        "component": "AlgoStepBoardScene",
                        "chapter": "02 · 机制拆解",
                        "title": "核心模块",
                        "props": {"steps": [{"title": "第一步：向量化"}]},
                        "lines": filler_lines[6:],
                    },
                    {
                        "id": "s03_takeaway",
                        "component": "TakeawaySheetScene",
                        "chapter": "03 · 总结",
                        "title": "带走三条直觉",
                        "props": takeaway_props,
                        "lines": [
                            {"id": f"c_{i}", "text": txt, "hold": 0.25, "cues": []}
                            for i, txt in enumerate(closing_lines, start=1)
                        ],
                    },
                ],
            }

        # Case 1: Duration mismatch triggers retry & repair
        bad_dur = make_long_body(
            "今天用五分钟，拆开这门课的骨架，看它到底在教什么硬功夫。",
            ["记住这三条工程直觉，遇到系统瓶颈就不会再盲目调参。"],
        )
        good_dur = make_long_body(
            "今天用两分钟，拆开这门课的骨架，看它到底在教什么硬功夫。",
            ["记住这三条工程直觉，遇到系统瓶颈就不会再盲目调参。"],
        )
        calls1: list[list[dict[str, str]]] = []

        def dur_llm(messages, *, max_tokens=4096):
            del max_tokens
            calls1.append(list(messages))
            reply = bad_dur if len(calls1) == 1 else good_dur
            return json.dumps(reply, ensure_ascii=False), "mock-gpt"

        script1, rep1 = generate_script_from_prompt(
            "Explain CS336",
            target_duration_sec=120,
            llm_fn=dur_llm,
        )
        self.assertTrue(rep1["ok"], rep1["errors"])
        self.assertEqual(len(calls1), 2)
        self.assertIn("五分钟", calls1[1][-1]["content"])
        self.assertIn("2 分钟", calls1[1][-1]["content"])
        self.assertIn("两分钟", script1.scenes[0].lines[0].text)

        # Case 2: No false positives on factual timing & matching duration
        factual_script = ExplainerScript.model_validate(
            {
                **make_long_body(
                    "今天用两分钟拆解这个原理，当年模型训练只花了 5 分钟就收敛了。",
                    ["理解底层代价，才能做出更稳定的工程权衡。"],
                ),
                "episode_id": "test-factual-timing",
            }
        )
        self.assertEqual(
            _check_narrative_constraints(factual_script, target_duration_sec=120),
            [],
        )

        # Case 3: nextEpisode prop stripped, retry triggered, fallback removes stubborn trailing teaser line
        stubborn_teaser = make_long_body(
            "今天我们一起拆开这门课的骨架，看它到底在教什么硬功夫。",
            [
                "记住这三条工程直觉，下次排查模型瓶颈就更有把握。",
                "下集我们拆注意力复杂度，看看为什么长上下文这么贵。",
            ],
            include_next_episode=True,
        )
        calls3: list[list[dict[str, str]]] = []

        def teaser_llm(messages, *, max_tokens=4096):
            del max_tokens
            calls3.append(list(messages))
            return json.dumps(stubborn_teaser, ensure_ascii=False), "mock-gpt"

        script3, rep3 = generate_script_from_prompt(
            "Explain CS336",
            target_duration_sec=120,
            llm_fn=teaser_llm,
        )
        self.assertTrue(rep3["ok"], rep3["errors"])
        self.assertEqual(len(calls3), 3)
        self.assertIn("下集预告", calls3[1][-1]["content"])
        takeaway_scene = script3.scenes[-1]
        self.assertNotIn("nextEpisode", takeaway_scene.props)
        self.assertEqual(len(takeaway_scene.lines), 1)
        self.assertNotIn("下集", takeaway_scene.lines[-1].text)


class ExplainerMediaAssetsTests(unittest.TestCase):
    @staticmethod
    def _make_png_bytes(width: int = 1200, height: int = 720, color=(43, 89, 195)) -> bytes:
        import io

        from PIL import Image

        buf = io.BytesIO()
        Image.new("RGB", (width, height), color).save(buf, format="PNG")
        return buf.getvalue()

    @staticmethod
    def _make_mp4_bytes(width: int = 320, height: int = 180, duration: float = 1.2) -> bytes:
        import subprocess

        from media_utils import resolve_ffmpeg

        ffmpeg = resolve_ffmpeg()
        with tempfile.TemporaryDirectory() as tmp:
            out_mp4 = Path(tmp) / "clip.mp4"
            subprocess.run(
                [
                    ffmpeg,
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    f"color=c=0x2B59C3:s={width}x{height}:d={duration}",
                    "-c:v",
                    "libx264",
                    "-pix_fmt",
                    "yuv420p",
                    "-r",
                    "24",
                    str(out_mp4),
                ],
                check=True,
                capture_output=True,
                timeout=30,
            )
            return out_mp4.read_bytes()

    def test_ledger_upload_list_delete_and_render_sync(self) -> None:
        from explainer.media_assets import (
            delete_episode_media,
            episode_media_dir,
            ingest_uploaded_media,
            list_episode_media,
        )
        from explainer.render import (
            build_scene_render_props,
            scene_cache_hash,
            sync_episode_media_to_studio,
        )
        from explainer.schema import validate_scene_props

        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            out_root = tmp_root / "out"
            studio_dir = tmp_root / "studio"
            (studio_dir / "public").mkdir(parents=True)
            ep_id = "ep99-media-test"

            png_raw = self._make_png_bytes(1280, 720)
            img_rec = ingest_uploaded_media(
                ep_id,
                "architecture.png",
                png_raw,
                title="System Architecture",
                attribution="Local Diagram",
                output_root=out_root,
            )
            self.assertEqual(img_rec["kind"], "image")
            self.assertEqual(img_rec["width"], 1280)
            self.assertEqual(img_rec["height"], 720)
            self.assertTrue(img_rec["studio_rel"].startswith(f"episode_media/{ep_id}/"))

            mp4_raw = self._make_mp4_bytes(320, 180, 1.2)
            vid_rec = ingest_uploaded_media(
                ep_id,
                "demo_scroll.mp4",
                mp4_raw,
                title="Scroll Capture",
                output_root=out_root,
            )
            self.assertEqual(vid_rec["kind"], "video")
            self.assertEqual(vid_rec["width"], 320)
            self.assertGreater(vid_rec["duration_sec"], 0.8)

            # Loose file auto-discovery alongside manifest items
            media_dir = episode_media_dir(ep_id, output_root=out_root)
            (media_dir / "readme_visual_0.png").write_bytes(self._make_png_bytes(640, 360))
            listed = list_episode_media(ep_id, output_root=out_root)
            by_name = {item["filename"]: item for item in listed}
            self.assertIn(img_rec["filename"], by_name)
            self.assertIn(vid_rec["filename"], by_name)
            self.assertIn("readme_visual_0.png", by_name)
            self.assertEqual(by_name["readme_visual_0.png"]["source"], "github_capture")

            # Sync to studio public dir & verify scene cache hash updates for video bytes
            synced = sync_episode_media_to_studio(
                out_root / ep_id, ep_id, studio_dir=studio_dir
            )
            self.assertIn(img_rec["studio_rel"], synced)
            self.assertIn(vid_rec["studio_rel"], synced)

            timeline = {
                "episode_id": ep_id,
                "series_title": "Test",
                "episode_number": "99",
                "title": "Media Test",
                "cover_headline": "Media",
                "cover_highlight": "Test",
                "cover_badge": "",
                "fps": 30,
                "width": 1920,
                "height": 1080,
                "total_frames": 150,
                "duration_sec": 5.0,
                "scenes": [
                    {
                        "id": "s01_vid",
                        "component": "MediaShowcaseScene",
                        "chapter": "01 · Demo",
                        "title": "Demo",
                        "subtitle": "",
                        "start_sec": 0.0,
                        "end_sec": 5.0,
                        "start_frame": 0,
                        "end_frame": 150,
                        "duration_frames": 150,
                        "cues": {},
                        "props": {
                            "videoFile": vid_rec["studio_rel"],
                            "layout": "full",
                            "trimStartSec": 0,
                            "videoDurationSec": vid_rec["duration_sec"],
                        },
                        "lines": [],
                    }
                ],
            }
            built_props = build_scene_render_props(timeline, 0, studio_dir=studio_dir)
            self.assertEqual(
                built_props["scene"]["props"]["videoFile"], vid_rec["studio_rel"]
            )
            h1 = scene_cache_hash(
                timeline, 0, studio_digest="d1", studio_dir=studio_dir
            )
            pub_vid = studio_dir / "public" / vid_rec["studio_rel"]
            pub_vid.write_bytes(self._make_mp4_bytes(320, 180, 1.5))
            h2 = scene_cache_hash(
                timeline, 0, studio_digest="d1", studio_dir=studio_dir
            )
            self.assertNotEqual(h1, h2)

            # Schema props validation
            bad_errs = validate_scene_props(
                "MediaShowcaseScene",
                {"videoFile": "../escape.mp4", "layout": "diagonal", "trimStartSec": -2},
            )
            self.assertGreaterEqual(len(bad_errs), 3)
            self.assertEqual(
                validate_scene_props(
                    "MediaShowcaseScene",
                    {"videoFile": vid_rec["studio_rel"], "layout": "full", "trimStartSec": 0.2},
                ),
                [],
            )

            # Deletion removes file & ledger record
            self.assertTrue(
                delete_episode_media(
                    ep_id, vid_rec["id"], output_root=out_root, studio_dir=studio_dir
                )
            )
            self.assertFalse((media_dir / vid_rec["filename"]).exists())
            self.assertFalse(pub_vid.exists())
            remaining = {item["filename"] for item in list_episode_media(ep_id, output_root=out_root)}
            self.assertNotIn(vid_rec["filename"], remaining)

    def test_external_search_adapters_and_url_safety(self) -> None:
        import httpx

        from explainer.media_assets import (
            is_safe_http_url,
            media_provider_status,
            search_external_media,
        )

        self.assertFalse(is_safe_http_url("http://127.0.0.1:8080/a.png"))
        self.assertFalse(is_safe_http_url("http://localhost/test.png"))
        self.assertFalse(is_safe_http_url("http://169.254.169.254/latest/meta-data/"))
        self.assertFalse(is_safe_http_url("http://10.0.0.5/private.jpg"))
        self.assertFalse(is_safe_http_url("file:///etc/passwd"))
        self.assertTrue(is_safe_http_url("https://upload.wikimedia.org/test.jpg"))

        def fake_get(self, url, params=None, **kwargs):
            del self, params, kwargs
            if "openverse" in url:
                data = {
                    "results": [
                        {
                            "id": "ov1",
                            "title": "Transformer Chip",
                            "url": "https://cdn.example.org/ov1.jpg",
                            "thumbnail": "https://cdn.example.org/ov1_thumb.jpg",
                            "foreign_landing_url": "https://openverse.org/image/ov1",
                            "creator": "Alice",
                            "license": "by",
                            "license_version": "4.0",
                            "width": 1600,
                            "height": 900,
                        }
                    ]
                }
            elif "wikimedia" in url:
                raise httpx.ConnectError("simulated wikimedia timeout")
            elif "pexels.com/v1/search" in url:
                data = {
                    "photos": [
                        {
                            "id": 99,
                            "alt": "Server Rack",
                            "url": "https://www.pexels.com/photo/99/",
                            "photographer": "Bob",
                            "width": 1920,
                            "height": 1080,
                            "src": {
                                "large2x": "https://images.pexels.com/photos/99/large.jpg",
                                "medium": "https://images.pexels.com/photos/99/med.jpg",
                            },
                        }
                    ]
                }
            elif "pexels.com/videos/search" in url:
                data = {
                    "videos": [
                        {
                            "id": 101,
                            "url": "https://www.pexels.com/video/101/",
                            "image": "https://images.pexels.com/videos/101/preview.jpg",
                            "duration": 8,
                            "user": {"name": "Carol"},
                            "video_files": [
                                {
                                    "file_type": "video/mp4",
                                    "width": 1280,
                                    "height": 720,
                                    "link": "https://player.vimeo.com/external/101.mp4",
                                }
                            ],
                        }
                    ]
                }
            elif "pixabay.com/api/videos" in url:
                data = {
                    "hits": [
                        {
                            "id": 202,
                            "tags": "code, terminal",
                            "pageURL": "https://pixabay.com/videos/202/",
                            "user": "Dave",
                            "duration": 6,
                            "videos": {
                                "medium": {
                                    "url": "https://cdn.pixabay.com/202.mp4",
                                    "width": 1280,
                                    "height": 720,
                                    "thumbnail": "https://i.vimeocdn.com/202.jpg",
                                }
                            },
                        }
                    ]
                }
            else:
                data = {"hits": []}
            return httpx.Response(200, json=data, request=httpx.Request("GET", url))

        with (
            mock.patch.dict(
                os.environ,
                {"PEXELS_API_KEY": "px-test-key", "PIXABAY_API_KEY": "pb-test-key"},
                clear=False,
            ),
            mock.patch("httpx.Client.get", new=fake_get),
        ):
            providers = {p["id"]: p for p in media_provider_status()}
            self.assertTrue(providers["openverse"]["configured"])
            self.assertTrue(providers["pexels"]["configured"])
            self.assertTrue(providers["pixabay"]["configured"])

            res = search_external_media("transformer", kind="all", limit=10)
            self.assertIn("wikimedia", res["errors"])
            sources = {item["source"] for item in res["items"]}
            self.assertEqual(sources, {"openverse", "pexels", "pixabay"})

    def test_media_web_routes_and_settings(self) -> None:
        from fastapi.testclient import TestClient

        from local_editor import create_app

        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.dict(
                os.environ,
                {"PEXELS_API_KEY": "", "PIXABAY_API_KEY": ""},
                clear=False,
            ),
        ):
            tmp_root = Path(tmp)
            news_root = tmp_root / "news"
            ep_dir = tmp_root / "episodes"
            out_dir = tmp_root / "explainer_out"
            tmp_env = tmp_root / ".env"
            ep_dir.mkdir(parents=True)
            out_dir.mkdir(parents=True)
            (ep_dir / "ep01_pilot.json").write_text(
                EP01_SCRIPT.read_text(encoding="utf-8"), encoding="utf-8"
            )

            client = TestClient(
                create_app(
                    news_root,
                    env_file=tmp_env,
                    explainer_episodes_dir=ep_dir,
                    explainer_output_dir=out_dir,
                )
            )
            hdr = {"X-Editor": "studio"}

            # Meta exposes media_providers
            meta_res = client.get("/api/explainer/meta")
            self.assertEqual(meta_res.status_code, 200)
            self.assertGreaterEqual(len(meta_res.json().get("media_providers", [])), 4)
            self.assertEqual(client.get("/api/explainer/media/providers").status_code, 200)

            with mock.patch(
                "explainer.web_api.search_external_media",
                return_value={"query": "ai", "kind": "all", "items": [], "providers": [], "errors": {}},
            ):
                sr = client.get("/api/explainer/media/search?q=ai")
                self.assertEqual(sr.status_code, 200)
                self.assertEqual(sr.json()["query"], "ai")

            # Settings runtime exposes & saves PEXELS_API_KEY and PIXABAY_API_KEY
            rt0 = client.get("/api/settings/runtime").json()
            self.assertFalse(rt0["pexels_api_key_configured"])
            self.assertFalse(rt0["pixabay_api_key_configured"])

            rt1 = client.put(
                "/api/settings/runtime",
                headers=hdr,
                json={"pexels_api_key": "px-123", "pixabay_api_key": "pb-456"},
            ).json()
            self.assertTrue(rt1["pexels_api_key_configured"])
            self.assertTrue(rt1["pixabay_api_key_configured"])

            rt2 = client.put(
                "/api/settings/runtime",
                headers=hdr,
                json={"clear_pexels_api_key": True},
            ).json()
            self.assertFalse(rt2["pexels_api_key_configured"])
            self.assertTrue(rt2["pixabay_api_key_configured"])

            # Upload route requires X-Editor header
            png_bytes = self._make_png_bytes(800, 450)
            no_hdr = client.post(
                "/api/explainer/episodes/ep01-pilot/media/upload?filename=shot.png",
                content=png_bytes,
            )
            self.assertEqual(no_hdr.status_code, 403)

            up = client.post(
                "/api/explainer/episodes/ep01-pilot/media/upload?filename=shot.png&title=TestShot",
                headers={**hdr, "Content-Type": "image/png"},
                content=png_bytes,
            )
            self.assertEqual(up.status_code, 201, up.text)
            item = up.json()["item"]
            self.assertEqual(item["kind"], "image")

            listed = client.get("/api/explainer/episodes/ep01-pilot/media").json()
            self.assertEqual(len(listed["items"]), 1)
            served = client.get(item["url"])
            self.assertEqual(served.status_code, 200)

            # Summary reflects media_count
            ep_detail = client.get("/api/explainer/episodes/ep01-pilot").json()
            self.assertEqual(ep_detail["episode"]["assets"]["media_count"], 1)

            # Delete asset
            deleted = client.delete(
                f"/api/explainer/episodes/ep01-pilot/media/{item['id']}",
                headers=hdr,
            )
            self.assertEqual(deleted.status_code, 200)
            self.assertEqual(deleted.json()["items"], [])

            # Providers metadata includes new zero-key video sources + yt_dlp flag
            prov_res = client.get("/api/explainer/media/providers")
            self.assertEqual(prov_res.status_code, 200)
            prov_ids = {p["id"] for p in prov_res.json()["providers"]}
            self.assertTrue({"nasa", "archive", "wikimedia", "openverse"}.issubset(prov_ids))
            self.assertIn("yt_dlp_available", prov_res.json())

            # Extract videos & clip web routes require X-Editor and propagate clean responses
            self.assertEqual(
                client.post("/api/explainer/media/extract-videos", json={"url": "https://example.org"}).status_code,
                403,
            )
            self.assertEqual(
                client.post(
                    "/api/explainer/media/extract-videos",
                    headers=hdr,
                    json={"url": "http://127.0.0.1/bad"},
                ).status_code,
                400,
            )
            with mock.patch(
                "explainer.web_api.extract_web_videos",
                return_value={"page_url": "https://example.org/demo", "page_title": "Demo", "videos": []},
            ):
                ext_ok = client.post(
                    "/api/explainer/media/extract-videos",
                    headers=hdr,
                    json={"url": "https://example.org/demo"},
                )
                self.assertEqual(ext_ok.status_code, 200)
                self.assertEqual(ext_ok.json()["page_title"], "Demo")

            self.assertEqual(
                client.post(
                    "/api/explainer/episodes/ep01-pilot/media/clip",
                    json={"url": "https://example.org/video.mp4"},
                ).status_code,
                403,
            )
            with mock.patch(
                "explainer.web_api.ingest_video_clip",
                return_value={
                    "id": "ast_clip1",
                    "filename": "vid_clip_demo.mp4",
                    "kind": "video",
                    "source": "video_clip",
                    "title": "Clipped Video",
                    "attribution": "example.org",
                    "source_url": "https://example.org/video.mp4",
                    "license": "",
                    "width": 1280,
                    "height": 720,
                    "duration_sec": 6.0,
                    "size_bytes": 1234,
                    "studio_rel": "episode_media/ep01-pilot/vid_clip_demo.mp4",
                    "url": "/media/explainer/ep01-pilot/media/vid_clip_demo.mp4",
                    "created_at": "2026-12-15T12:00:00+08:00",
                },
            ):
                clip_ok = client.post(
                    "/api/explainer/episodes/ep01-pilot/media/clip",
                    headers=hdr,
                    json={"url": "https://example.org/video.mp4", "start_sec": 1, "end_sec": 7},
                )
                self.assertEqual(clip_ok.status_code, 201)
                self.assertEqual(clip_ok.json()["item"]["source"], "video_clip")

    def test_zero_key_video_search_extract_and_clip(self) -> None:
        import shutil
        import subprocess

        import httpx

        from explainer.media_assets import (
            extract_web_videos,
            ingest_video_clip,
            search_external_media,
        )

        def fake_get(self, url, params=None, **kwargs):
            del self, params, kwargs
            if "commons.wikimedia.org" in url:
                data = {
                    "query": {
                        "pages": {
                            "11": {
                                "title": "File:Simulation.webm",
                                "imageinfo": [
                                    {
                                        "mime": "video/webm",
                                        "url": "https://upload.wikimedia.org/Simulation.webm",
                                        "thumburl": "https://thumb.wikimedia.org/Sim.jpg",
                                        "descriptionurl": "https://commons.wikimedia.org/wiki/File:Simulation.webm",
                                        "width": 1920,
                                        "height": 1080,
                                        "duration": 12.5,
                                        "extmetadata": {"Artist": {"value": "Alice"}},
                                    }
                                ],
                            }
                        }
                    }
                }
            elif "images-api.nasa.gov/search" in url:
                data = {
                    "collection": {
                        "items": [
                            {
                                "data": [{"nasa_id": "NASA-1", "title": "Supercomputer CFD", "center": "ARC"}],
                                "href": "https://images-assets.nasa.gov/video/NASA-1/collection.json",
                                "links": [{"render": "image", "href": "https://images-assets.nasa.gov/video/NASA-1/thumb.jpg"}],
                            }
                        ]
                    }
                }
            elif "images-assets.nasa.gov/video/NASA-1/collection.json" in url:
                data = [
                    "http://images-assets.nasa.gov/video/NASA-1/NASA-1~medium.mp4",
                    "http://images-assets.nasa.gov/video/NASA-1/NASA-1~small.mp4",
                ]
            elif "archive.org/advancedsearch.php" in url:
                data = {
                    "response": {
                        "docs": [
                            {"identifier": "arch-demo", "title": "Early Computer Film", "creator": "ACM"}
                        ]
                    }
                }
            elif "archive.org/metadata/arch-demo/files" in url:
                data = {
                    "result": [
                        {"name": "early_computer.mp4", "width": 640, "height": 480, "length": "42.0", "size": "5000000"}
                    ]
                }
            elif "example.edu/paper" in url:
                html_doc = (
                    "<html><head><title>Paper Project</title></head>"
                    "<body><video controls><source src='videos/demo1.mp4' type='video/mp4'></video>"
                    "<a data-src='https://cdn.example.edu/alt.webm'>alt</a></body></html>"
                )
                return httpx.Response(200, text=html_doc, request=httpx.Request("GET", url))
            else:
                data = {}
            return httpx.Response(200, json=data, request=httpx.Request("GET", url))

        with mock.patch("httpx.Client.get", new=fake_get):
            sr = search_external_media(
                "computer simulation",
                kind="video",
                sources=["wikimedia", "nasa", "archive"],
                limit=6,
            )
            self.assertEqual(sr["errors"], {})
            found_sources = {item["source"] for item in sr["items"]}
            self.assertEqual(found_sources, {"wikimedia", "nasa", "archive"})
            nasa_item = next(i for i in sr["items"] if i["source"] == "nasa")
            self.assertTrue(nasa_item["download_url"].startswith("https://"))

            extracted = extract_web_videos("https://example.edu/paper")
            self.assertEqual(extracted["page_title"], "Paper Project")
            urls = [v["url"] for v in extracted["videos"]]
            self.assertIn("https://example.edu/videos/demo1.mp4", urls)
            self.assertIn("https://cdn.example.edu/alt.webm", urls)

        with self.assertRaises(ValueError):
            extract_web_videos("http://192.168.1.10/page.html")

        # Direct .mp4 clip delegates to ingest_remote_media with trim bounds
        with mock.patch("explainer.media_assets.ingest_remote_media") as mock_remote:
            mock_remote.return_value = {"id": "ast_direct", "kind": "video"}
            ingest_video_clip("ep99-clip", "https://cdn.example.org/demo.mp4", start_sec=2.0, end_sec=9.0)
            mock_remote.assert_called_once()
            _, kw = mock_remote.call_args
            self.assertEqual(kw["trim_start_sec"], 2.0)
            self.assertEqual(kw["trim_end_sec"], 9.0)
            self.assertEqual(kw["source"], "video_clip")

        # Indirect video page URL runs yt-dlp + FFmpeg normalization
        sample_mp4 = self._make_mp4_bytes(320, 180, 1.5)
        real_run = subprocess.run

        def fake_ytdlp_or_ffmpeg(cmd, *args, **kwargs):
            if Path(cmd[0]).name == "yt-dlp":
                out_tmpl = cmd[cmd.index("-o") + 1]
                out_dir_p = Path(out_tmpl).parent
                (out_dir_p / "clip.mp4").write_bytes(sample_mp4)
                (out_dir_p / "clip.info.json").write_text(
                    json.dumps({"title": "Conference Keynote", "uploader": "ResearchLab", "webpage_url": "https://video.example.org/watch?v=1"}),
                    encoding="utf-8",
                )
                return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")
            return real_run(cmd, *args, **kwargs)

        def fake_which(name: str, *args, **kwargs):
            # yt-dlp is an optional extra; the download itself is stubbed above.
            if name == "yt-dlp":
                return "/usr/bin/yt-dlp"
            return shutil.which(name, *args, **kwargs)

        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch("subprocess.run", side_effect=fake_ytdlp_or_ffmpeg),
            mock.patch("explainer.media_assets.shutil.which", side_effect=fake_which),
        ):
            clip_rec = ingest_video_clip(
                "ep99-clip",
                "https://video.example.org/watch?v=1",
                start_sec=0.0,
                end_sec=4.0,
                output_root=Path(tmp),
            )
            self.assertEqual(clip_rec["kind"], "video")
            self.assertEqual(clip_rec["source"], "video_clip")
            self.assertEqual(clip_rec["title"], "Conference Keynote")
            self.assertGreater(clip_rec["duration_sec"], 0.8)

    def test_llm_client_complete_vision_json_protocols(self) -> None:
        from types import SimpleNamespace

        import httpx

        import llm_client

        jpg_bytes = self._make_png_bytes(64, 64)

        # 1. OpenAI multimodal payload
        openai_calls: list[dict] = []

        class FakeOpenAI:
            def __init__(self, **kw):
                self.chat = SimpleNamespace(
                    completions=SimpleNamespace(create=self._create)
                )

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def _create(self, **kw):
                openai_calls.append(kw)
                return SimpleNamespace(
                    choices=[
                        SimpleNamespace(
                            message=SimpleNamespace(content='{"summary":"架构框图"}')
                        )
                    ]
                )

        with mock.patch.dict(
            os.environ,
            {
                "LLM_PROVIDER": "openai",
                "OPENAI_API_KEY": "sk-test-openai",
                "LLM_MODEL": "gpt-4.1-mini",
            },
            clear=True,
        ):
            raw, used = llm_client.complete_vision_json(
                "sys prompt",
                "user prompt",
                jpg_bytes,
                mime_type="image/png",
                openai_cls=FakeOpenAI,
            )
            self.assertEqual(used, "gpt-4.1-mini")
            self.assertEqual(json.loads(raw)["summary"], "架构框图")
            self.assertEqual(len(openai_calls), 1)
            msg_content = openai_calls[0]["messages"][1]["content"]
            self.assertTrue(
                any(
                    part.get("type") == "image_url"
                    and part["image_url"]["url"].startswith("data:image/png;base64,")
                    for part in msg_content
                )
            )

        # 2. Anthropic & 3. Gemini payloads via httpx MockTransport
        seen_bodies: list[tuple[str, dict]] = []
        orig_client = httpx.Client

        def transport_handler(req: httpx.Request) -> httpx.Response:
            body = json.loads(req.read().decode("utf-8"))
            seen_bodies.append((str(req.url), body))
            if "anthropic" in str(req.url):
                return httpx.Response(
                    200,
                    json={"content": [{"type": "text", "text": '{"summary":"Anthropic ok"}'}]},
                )
            return httpx.Response(
                200,
                json={
                    "candidates": [
                        {"content": {"parts": [{"text": '{"summary":"Gemini ok"}'}]}}
                    ]
                },
            )

        mock_transport = httpx.MockTransport(transport_handler)
        with (
            mock.patch.dict(
                os.environ,
                {
                    "LLM_PROVIDER": "anthropic",
                    "ANTHROPIC_API_KEY": "sk-ant-test",
                    "LLM_MODEL": "claude-sonnet-4-5",
                },
                clear=True,
            ),
            mock.patch(
                "llm_client.httpx.Client",
                side_effect=lambda **kw: orig_client(transport=mock_transport, **kw),
            ),
        ):
            raw_ant, _ = llm_client.complete_vision_json("sys", "usr", jpg_bytes)
            self.assertEqual(json.loads(raw_ant)["summary"], "Anthropic ok")

        with (
            mock.patch.dict(
                os.environ,
                {
                    "LLM_PROVIDER": "gemini",
                    "GEMINI_API_KEY": "gm-test-key",
                    "LLM_MODEL": "gemini-2.5-flash",
                },
                clear=True,
            ),
            mock.patch(
                "llm_client.httpx.Client",
                side_effect=lambda **kw: orig_client(transport=mock_transport, **kw),
            ),
        ):
            raw_gem, _ = llm_client.complete_vision_json("sys", "usr", jpg_bytes)
            self.assertEqual(json.loads(raw_gem)["summary"], "Gemini ok")

        self.assertEqual(len(seen_bodies), 2)
        ant_parts = seen_bodies[0][1]["messages"][0]["content"]
        self.assertTrue(any(p.get("type") == "image" for p in ant_parts))
        gem_parts = seen_bodies[1][1]["contents"][0]["parts"]
        self.assertTrue(any("inlineData" in p for p in gem_parts))

    def test_media_director_enrich_cast_and_candidates(self) -> None:
        from explainer.media_assets import ingest_uploaded_media
        from explainer.media_director import (
            apply_casting_candidate,
            auto_cast_episode_media,
            build_contact_sheet,
            cast_media_for_scene,
            enrich_episode_media_summaries,
            extract_asset_preview_jpeg,
        )
        from explainer.schema import ExplainerScript, LineSpec, SceneSpec

        img1 = self._make_png_bytes(640, 360)
        # Checkerboard texture for sharp Laplacian heuristic score
        arr = np.zeros((360, 640, 3), dtype=np.uint8)
        arr[::4, ::4] = 240
        import io as _io

        from PIL import Image as _Image

        buf = _io.BytesIO()
        _Image.fromarray(arr).save(buf, format="PNG")
        img2 = buf.getvalue()

        with tempfile.TemporaryDirectory() as tmp:
            out_root = Path(tmp)
            saved = ingest_uploaded_media(
                "ep01-dir",
                "arch_board.png",
                img2,
                title="系统架构图",
                output_root=out_root,
            )
            preview = extract_asset_preview_jpeg(
                out_root / "ep01-dir" / "media" / saved["filename"],
                "image",
            )
            self.assertTrue(preview.startswith(b"\xff\xd8"))

            # Enrich with VLM
            enriched = enrich_episode_media_summaries(
                "ep01-dir",
                output_root=out_root,
                vision_fn=lambda s, u, b: ('{"summary":"微服务网关拓扑示意图"}', "vlm"),
            )
            self.assertEqual(enriched[0]["vision_summary"], "微服务网关拓扑示意图")

            # Fallback summary when VLM fails on fresh upload
            ingest_uploaded_media(
                "ep01-dir",
                "plain.png",
                img1,
                title="白板草图",
                output_root=out_root,
            )

            def broken_vlm(s, u, b):
                raise RuntimeError("no vision")

            enriched2 = enrich_episode_media_summaries(
                "ep01-dir",
                output_root=out_root,
                vision_fn=broken_vlm,
            )
            plain_item = next(a for a in enriched2 if a["title"] == "白板草图")
            self.assertIn("白板草图", plain_item["vision_summary"])

            # Contact sheet grid generation
            sheet = build_contact_sheet([(1, img1, "First"), (2, img2, "Second")])
            self.assertTrue(sheet.startswith(b"\xff\xd8"))

            scene = SceneSpec(
                id="s02",
                component="MediaShowcaseScene",
                chapter="02 · 核心机制",
                title="Transformer Attention Diagram",
                props={"eyebrow": "MECHANISM", "heading": "Attention"},
                lines=[LineSpec(id="l1", text="观察矩阵乘法与权重分布。")],
            )
            script = ExplainerScript(
                episode_id="ep01-dir",
                episode_number="01",
                series_title="测试栏目",
                title="视觉编排测试",
                cover_headline="视觉测试",
                cover_highlight="视觉",
                scenes=[scene],
            )

            fake_search_res = {
                "query": "transformer attention diagram",
                "kind": "image",
                "errors": {},
                "items": [
                    {
                        "id": "cand-1",
                        "source": "openverse",
                        "kind": "image",
                        "title": "Blurred sky",
                        "thumb_url": "https://cdn.example.org/t1.jpg",
                        "download_url": "https://cdn.example.org/d1.png",
                        "page_url": "https://example.org/1",
                        "attribution": "Author A",
                        "license": "CC-BY",
                        "width": 640,
                        "height": 360,
                    },
                    {
                        "id": "cand-2",
                        "source": "wikimedia",
                        "kind": "image",
                        "title": "Attention Transformer Matrix",
                        "thumb_url": "https://cdn.example.org/t2.jpg",
                        "download_url": "https://cdn.example.org/d2.png",
                        "page_url": "https://example.org/2",
                        "attribution": "Author B",
                        "license": "CC0",
                        "width": 1280,
                        "height": 720,
                    },
                ],
            }

            with (
                mock.patch(
                    "explainer.media_director.search_external_media",
                    return_value=fake_search_res,
                ),
                mock.patch(
                    "explainer.media_director._download_thumbnails",
                    return_value={0: img1, 1: img2},
                ),
                mock.patch(
                    "explainer.media_director.ingest_remote_media",
                    side_effect=lambda ep, url, **kw: ingest_uploaded_media(
                        ep,
                        "picked_2.png" if "d2" in url else "picked_1.png",
                        img2 if "d2" in url else img1,
                        title=kw.get("title", ""),
                        source=kw.get("source", "wikimedia"),
                        output_root=out_root,
                    ),
                ),
            ):
                # 1. VLM selects tile #2 with runner-up [1] + focusRegion
                patch_ok, entry_ok = cast_media_for_scene(
                    "ep01-dir",
                    scene,
                    {"mode": "search", "query": "transformer attention"},
                    output_root=out_root,
                    vision_fn=lambda s, u, b: (
                        json.dumps(
                            {
                                "best_index": 2,
                                "runner_up_indices": [1],
                                "reason": "清晰呈现注意力矩阵结构",
                                "layout": "split",
                                "focusRegion": {"x": 45, "y": 50, "scale": 1.18, "showRing": True},
                            }
                        ),
                        "vlm",
                    ),
                )
                self.assertIn("picked_2", patch_ok["imageFile"])
                self.assertEqual(patch_ok["focusRegion"]["x"], 45.0)
                self.assertIsNotNone(entry_ok)
                self.assertEqual(len(entry_ok["candidates"]), 2)
                self.assertEqual(entry_ok["reason"], "清晰呈现注意力矩阵结构")

                # 2. VLM conservative rejection (best_index == 0)
                patch_rej, entry_rej = cast_media_for_scene(
                    "ep01-dir",
                    scene,
                    {"mode": "search", "query": "unrelated"},
                    output_root=out_root,
                    vision_fn=lambda s, u, b: ('{"best_index": 0, "reason": "图不对题"}', "vlm"),
                )
                self.assertEqual(patch_rej, {})
                self.assertIsNone(entry_rej)

                # 3. auto_cast_episode_media + apply_casting_candidate runner-up swap
                new_script, casting_map = auto_cast_episode_media(
                    "ep01-dir",
                    script,
                    {"s02": {"mode": "search", "query": "transformer attention"}},
                    output_root=out_root,
                    vision_fn=broken_vlm,  # exercises heuristic fallback too
                )
                self.assertTrue(new_script.scenes[0].props["imageFile"])
                self.assertIn("s02", casting_map)
                self.assertEqual(len(casting_map["s02"]["candidates"]), 2)

                swapped_script, updated_casting = apply_casting_candidate(
                    "ep01-dir",
                    new_script,
                    "s02",
                    1,
                    output_root=out_root,
                )
                self.assertEqual(updated_casting["s02"]["selected_index"], 1)
                self.assertNotEqual(
                    swapped_script.scenes[0].props["imageFile"],
                    new_script.scenes[0].props["imageFile"],
                )

    def test_planner_media_inventory_grounding_and_intents(self) -> None:
        staged_media = [
            {
                "id": "ast_pre1",
                "filename": "kv_diagram.png",
                "kind": "image",
                "studio_rel": "explainer/ep08/media/kv_diagram.png",
                "title": "KV Cache 显存变化图",
                "vision_summary": "展示 batch 与上下文长度下显存线性增长曲线",
                "note": "放到第二幕重点讲解",
                "duration_sec": 0.0,
            }
        ]
        captured_system_prompts: list[str] = []

        def fake_complete(messages, **kwargs):
            del kwargs
            captured_system_prompts.append(str(messages[0]["content"]))
            return (
                json.dumps(
                    {
                        "title": "KV Cache 深度拆解",
                        "cover_headline": "为什么长上下文特别吃显存",
                        "cover_highlight": "显存",
                        "scenes": [
                            {
                                "id": "s01",
                                "component": "TitleRevealScene",
                                "chapter": "01 · 开场",
                                "title": "显存去哪了",
                                "media_intent": {
                                    "mode": "search",
                                    "query": "gpu server rack",
                                    "prefer_kind": "image",
                                },
                                "props": {
                                    "eyebrow": "INTRO",
                                    "headline": "长上下文显存账本",
                                },
                                "lines": [
                                    {
                                        "id": "l1",
                                        "text": "模型变聪明的同时，显存占用也在悄悄翻倍。",
                                        "cues": [],
                                    }
                                ],
                            },
                            {
                                "id": "s02",
                                "component": "MediaShowcaseScene",
                                "chapter": "02 · 曲线对比",
                                "title": "看真实显存曲线",
                                "props": {
                                    "eyebrow": "BENCHMARK",
                                    "heading": "实测显存增长",
                                    "imageFile": "explainer/ep08/media/kv_diagram.png",
                                    "layout": "split",
                                },
                                "lines": [
                                    {
                                        "id": "l2",
                                        "text": "这张对比图里能看到上下文拉长后的显存曲线。",
                                        "cues": [],
                                    }
                                ],
                            },
                            {
                                "id": "s03",
                                "component": "TakeawaySheetScene",
                                "chapter": "03 · 总结",
                                "title": "关键结论",
                                "props": {
                                    "cards": [{"title": "压缩", "body": "PagedAttention 降碎片"}],
                                    "imageFile": "explainer/ep08/media/fake_hallucinated.png",
                                },
                                "lines": [
                                    {
                                        "id": "l3",
                                        "text": "合理复用缓存能让吞吐稳稳上去。",
                                        "cues": [],
                                    }
                                ],
                            },
                        ],
                    },
                    ensure_ascii=False,
                ),
                "mock-gpt",
            )

        intents_out: dict[str, dict] = {}
        with mock.patch("explainer.planner.llm_client.complete_json", side_effect=fake_complete):
            script, _ = generate_script_from_prompt(
                "讲解 KV Cache 原理",
                episode_id="ep08-kv",
                episode_number="08",
                series_title="AI 黑盒手记",
                target_duration_sec=30,
                media_assets=staged_media,
                allow_auto_media=True,
                media_intents_out=intents_out,
            )

        # Prompt must expose staged assets and their notes/vision summaries
        self.assertTrue(captured_system_prompts)
        self.assertIn("explainer/ep08/media/kv_diagram.png", captured_system_prompts[0])
        self.assertIn("放到第二幕重点讲解", captured_system_prompts[0])
        self.assertIn("展示 batch 与上下文长度下显存线性增长曲线", captured_system_prompts[0])

        # Scene 1: media_intent extracted out & stripped cleanly from props
        self.assertIn("s01", intents_out)
        self.assertEqual(intents_out["s01"]["query"], "gpu server rack")
        self.assertNotIn("media_intent", script.scenes[0].props)

        # Scene 2: valid studio_rel preserved & metadata enriched
        self.assertEqual(
            script.scenes[1].props["imageFile"],
            "explainer/ep08/media/kv_diagram.png",
        )
        self.assertEqual(script.scenes[1].props["caption"], "KV Cache 显存变化图")

        # Scene 3: hallucinated imageFile cleared cleanly
        self.assertEqual(script.scenes[2].props.get("imageFile", ""), "")

    def test_smart_media_web_routes_draft_patch_and_recast(self) -> None:
        import time

        from fastapi.testclient import TestClient

        from local_editor import create_app

        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            news_root = tmp_root / "news"
            ep_dir = tmp_root / "episodes"
            out_dir = tmp_root / "explainer_out"
            ep_dir.mkdir(parents=True)
            out_dir.mkdir(parents=True)

            client = TestClient(
                create_app(
                    news_root,
                    explainer_episodes_dir=ep_dir,
                    explainer_output_dir=out_dir,
                )
            )
            hdr = {"X-Editor": "studio"}

            # 1. Create pre-staged draft episode
            draft_res = client.post(
                "/api/explainer/episodes",
                headers=hdr,
                json={
                    "episode_id": "ep02-draft-abcd",
                    "episode_number": "02",
                    "series_title": "AI 黑盒手记",
                    "title": "草稿 EP02",
                },
            )
            self.assertEqual(draft_res.status_code, 201)

            # 2. Upload media & PATCH AI note
            png_bytes = self._make_png_bytes(800, 450)
            up_res = client.post(
                "/api/explainer/episodes/ep02-draft-abcd/media/upload?filename=arch.png",
                headers=hdr,
                content=png_bytes,
            )
            self.assertEqual(up_res.status_code, 201)
            up_item = up_res.json()["item"]
            asset_id = up_item["id"]

            patch_res = client.patch(
                f"/api/explainer/episodes/ep02-draft-abcd/media/{asset_id}",
                headers=hdr,
                json={"note": "开篇直接展示系统结构图"},
            )
            self.assertEqual(patch_res.status_code, 200)
            self.assertEqual(patch_res.json()["item"]["note"], "开篇直接展示系统结构图")

            # 3. Overwrite draft with /generate (auto_source_media + enrich + auto_cast)
            gen_json = json.dumps(
                {
                    "title": "AI 智能备料实战",
                    "cover_headline": "提前备好素材再开拍",
                    "cover_highlight": "备料",
                    "scenes": [
                        {
                            "id": "s01",
                            "component": "MediaShowcaseScene",
                            "chapter": "01 · 架构一览",
                            "title": "系统结构总览",
                            "props": {"imageFile": up_item["studio_rel"], "eyebrow": "ARCH", "heading": "结构图"},
                            "lines": [{"id": "l1", "text": "先看这张我们提前准备好的架构图。", "cues": []}],
                        },
                        {
                            "id": "s02",
                            "component": "TitleRevealScene",
                            "chapter": "02 · 自动配图",
                            "title": "按台词找配图",
                            "props": {
                                "eyebrow": "SEARCH",
                                "headline": "AI 自动配图",
                                "media_intent": {"mode": "search", "query": "server room"},
                            },
                            "lines": [{"id": "l2", "text": "没有图的地方，AI 也会自动去检索。", "cues": []}],
                        },
                    ],
                },
                ensure_ascii=False,
            )

            with (
                mock.patch(
                    "explainer.web_api.llm_status",
                    return_value={"ready": True, "provider": "openai", "model": "gpt-4.1-mini", "is_local": False},
                ),
                mock.patch(
                    "explainer.media_director.llm_client.complete_vision_json",
                    return_value=('{"summary":"清晰的三层服务架构图"}', "gpt-4.1-mini"),
                ),
                mock.patch(
                    "explainer.planner.llm_client.complete_json",
                    return_value=(gen_json, "gpt-4.1-mini"),
                ),
                mock.patch(
                    "explainer.web_api.auto_cast_episode_media",
                    side_effect=lambda ep_id, scr, intents, **kw: (
                        scr,
                        {
                            "s02": {
                                "scene_id": "s02",
                                "mode": "search",
                                "query": "server room",
                                "reason": "多模态选出清晰机房图",
                                "selected_index": 0,
                                "candidates": [
                                    {
                                        "id": "c1",
                                        "source": "openverse",
                                        "kind": "image",
                                        "title": "Data Center A",
                                        "studio_rel": f"explainer/{ep_id}/media/{up_res.json()['item']['filename']}",
                                    },
                                    {
                                        "id": "c2",
                                        "source": "wikimedia",
                                        "kind": "image",
                                        "title": "Data Center B",
                                        "studio_rel": f"explainer/{ep_id}/media/{up_res.json()['item']['filename']}",
                                    },
                                ],
                            }
                        },
                    ),
                ),
            ):
                gen_res = client.post(
                    "/api/explainer/generate",
                    headers=hdr,
                    json={
                        "prompt": "演示前置备料与智能配图",
                        "mode": "new",
                        "episode_id": "ep02-draft-abcd",
                        "overwrite_draft": True,
                        "auto_source_media": True,
                        "auto_build": False,
                    },
                )
                self.assertEqual(gen_res.status_code, 200)
                job_id = gen_res.json()["job_id"]

                for _ in range(40):
                    st = client.get(f"/api/explainer/jobs/{job_id}").json()
                    if st["state"] in ("done", "failed"):
                        break
                    time.sleep(0.05)
                self.assertEqual(st["state"], "done", st.get("error"))

            # Save casting fixture so recast & apply-candidate routes work deterministically
            ep_detail = client.get("/api/explainer/episodes/ep02-draft-abcd").json()
            self.assertEqual(ep_detail["script"]["title"], "AI 智能备料实战")
            self.assertEqual(
                ep_detail["script"]["scenes"][0]["props"]["imageFile"],
                up_res.json()["item"]["studio_rel"],
            )

            # 4. Exercise /scenes/{scene_id}/recast-media and /media/apply-candidate
            with mock.patch(
                "explainer.web_api.cast_media_for_scene",
                return_value=(
                    {
                        "imageFile": up_res.json()["item"]["studio_rel"],
                        "videoFile": "",
                        "sourceLabel": "openverse · Author",
                    },
                    {
                        "scene_id": "s02",
                        "mode": "search",
                        "query": "server room",
                        "reason": "重搜优选机柜特写",
                        "selected_index": 0,
                        "candidates": [
                            {
                                "id": "c1",
                                "source": "openverse",
                                "kind": "image",
                                "title": "Rack A",
                                "studio_rel": up_res.json()["item"]["studio_rel"],
                            },
                            {
                                "id": "c2",
                                "source": "wikimedia",
                                "kind": "image",
                                "title": "Rack B",
                                "studio_rel": up_res.json()["item"]["studio_rel"],
                            },
                        ],
                    },
                ),
            ):
                recast_res = client.post(
                    "/api/explainer/episodes/ep02-draft-abcd/scenes/s02/recast-media",
                    headers=hdr,
                    json={"query": "server room"},
                )
                self.assertEqual(recast_res.status_code, 200)
                self.assertTrue(recast_res.json()["matched"])
                self.assertEqual(recast_res.json()["reason"], "重搜优选机柜特写")
                self.assertEqual(recast_res.json()["media_casting"]["s02"]["reason"], "重搜优选机柜特写")

            swap_res = client.post(
                "/api/explainer/episodes/ep02-draft-abcd/media/apply-candidate",
                headers=hdr,
                json={"scene_id": "s02", "candidate_index": 1},
            )
            self.assertEqual(swap_res.status_code, 200)
            self.assertEqual(
                swap_res.json()["media_casting"]["s02"]["selected_index"],
                1,
            )

    def test_fallback_media_planner_upgrade_and_auto_cast_route(self) -> None:
        from fastapi.testclient import TestClient

        from explainer.media_assets import ingest_uploaded_media
        from explainer.media_director import (
            auto_cast_episode_media,
            plan_fallback_media_intents,
        )
        from explainer.planner import _extract_clean_media_intent
        from explainer.schema import ExplainerScript, LineSpec, SceneSpec
        from local_editor import create_app

        # 1. _extract_clean_media_intent accepts media_intent nested inside props
        nested_intent = _extract_clean_media_intent(
            {
                "id": "s01",
                "props": {
                    "heading": "Demo",
                    "media_intent": {
                        "mode": "arxiv_paper",
                        "query": "Switch Transformer",
                        "prefer_kind": "image",
                    },
                },
            }
        )
        self.assertIsNotNone(nested_intent)
        self.assertEqual(nested_intent["mode"], "arxiv_paper")
        self.assertEqual(nested_intent["query"], "Switch Transformer")

        # 2. Fallback intent planning (both deterministic rule fallback and LLM path)
        moe_script = ExplainerScript(
            episode_id="ep99-moe",
            episode_number="99",
            series_title="AI 黑盒手记",
            title="MoE 混合专家拆解",
            cover_headline="MoE 开关魔术",
            cover_highlight="开关",
            scenes=[
                SceneSpec(
                    id="s01_hook",
                    component="ChatBugScene",
                    chapter="01 · 开场",
                    title="万亿参数之谜",
                    props={"codeLines": ["total = 1.8e12"]},
                    lines=[LineSpec(id="l1", text="每次推理只激活一小部分参数。")],
                ),
                SceneSpec(
                    id="s02_history",
                    component="AlgoStepBoardScene",
                    chapter="02 · 演进",
                    title="从 Shazeer 到 Switch Transformer",
                    props={
                        "steps": [
                            {"cue": "step_1", "tag": "2021", "title": "Switch Transformer", "detail": "Top-1 稀疏路由"}
                        ]
                    },
                    lines=[LineSpec(id="l2", text="二零二一年 Switch Transformer 将参数推向万亿级别。")],
                ),
                SceneSpec(
                    id="s03_hw",
                    component="CompareMatrixScene",
                    chapter="03 · 算力权衡",
                    title="GPU 集群与显存带宽挑战",
                    props={
                        "rows": [
                            {"cue": "row_1", "dimension": "显存", "left": "需全量常驻", "right": "更省内存", "winner": "right"}
                        ]
                    },
                    lines=[LineSpec(id="l3", text="虽然算力省了，但分布式 GPU 集群通信开销不容忽视。")],
                ),
                SceneSpec(
                    id="s04_bound",
                    component="MediaShowcaseScene",
                    chapter="04 · 已配图",
                    title="已绑定截图",
                    props={"imageFile": "explainer/ep99-moe/media/existing.png"},
                    lines=[LineSpec(id="l4", text="这张图已经绑定过了。")],
                ),
                SceneSpec(
                    id="s05_takeaway",
                    component="TakeawaySheetScene",
                    chapter="05 · 总结",
                    title="结论收束",
                    props={"cards": [{"cue": "takeaway_1", "title": "稀疏激活", "body": "兼顾容量与效率"}]},
                    lines=[LineSpec(id="l5", text="稀疏路由让模型容量与算力解耦。")],
                ),
            ],
        )

        with mock.patch("explainer.media_director.llm_client.resolve_llm_config", return_value={"ready": False}):
            rule_intents = plan_fallback_media_intents(moe_script, max_scenes=2)
        self.assertEqual(list(rule_intents.keys()), ["s02_history", "s03_hw"])
        self.assertEqual(rule_intents["s02_history"]["mode"], "arxiv_paper")
        self.assertIn("Switch Transformer", rule_intents["s02_history"]["query"])
        self.assertEqual(rule_intents["s03_hw"]["mode"], "search")

        # LLM path validates candidate scene IDs & rejects hook / takeaway / already bound
        llm_intents = plan_fallback_media_intents(
            moe_script,
            max_scenes=2,
            llm_fn=lambda msgs: (
                json.dumps(
                    {
                        "intents": [
                            {"scene_id": "s05_takeaway", "mode": "search", "query": "ignored"},
                            {"scene_id": "s04_bound", "mode": "search", "query": "ignored"},
                            {"scene_id": "s02_history", "mode": "arxiv_paper", "query": "Switch Transformers scaling"},
                        ]
                    }
                ),
                "mock-llm",
            ),
        )
        self.assertEqual(list(llm_intents.keys()), ["s02_history"])
        self.assertEqual(llm_intents["s02_history"]["query"], "Switch Transformers scaling")

        # 3. auto_cast_episode_media cleanly upgrades non-MediaShowcaseScene and passes check_script
        png_bytes = self._make_png_bytes(800, 450)
        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch(
                "explainer.media_director.cast_media_for_scene",
                side_effect=lambda ep, sc, plan, **kw: (
                    (
                        {
                            "imageFile": f"explainer/{ep}/media/{sc.id}.png",
                            "videoFile": "",
                            "layout": "split",
                            "caption": sc.title,
                            "sourceLabel": "arXiv.org",
                        },
                        {
                            "scene_id": sc.id,
                            "mode": plan["mode"],
                            "query": plan["query"],
                            "reason": "arXiv 论文实拍截图",
                            "selected_index": 0,
                            "candidates": [{"id": "c1", "source": "web_screenshot", "kind": "image", "title": sc.title, "studio_rel": f"explainer/{ep}/media/{sc.id}.png"}],
                        },
                    )
                    if sc.id == "s02_history"
                    else ({}, None)
                ),
            ),
        ):
            upgraded_script, _ = auto_cast_episode_media(
                "ep99-moe",
                moe_script,
                {"s02_history": {"mode": "arxiv_paper", "query": "Switch Transformer"}},
                output_root=Path(tmp),
            )
            s02 = upgraded_script.scenes[1]
            self.assertEqual(s02.component, "MediaShowcaseScene")
            self.assertEqual(s02.props["imageFile"], "explainer/ep99-moe/media/s02_history.png")
            self.assertNotIn("steps", s02.props)
            self.assertTrue(s02.props.get("fallbackBullets"))
            chk = check_script(upgraded_script)
            self.assertTrue(chk["ok"], chk["errors"])

        # 4. POST /api/explainer/episodes/{id}/media/auto-cast route
        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            news_root = tmp_root / "news"
            ep_dir = tmp_root / "episodes"
            out_dir = tmp_root / "explainer_out"
            ep_dir.mkdir(parents=True)
            out_dir.mkdir(parents=True)
            (ep_dir / "ep99_moe.json").write_text(
                json.dumps(moe_script.model_dump(), ensure_ascii=False),
                encoding="utf-8",
            )
            saved_asset = ingest_uploaded_media(
                "ep99-moe",
                "switch_paper.png",
                png_bytes,
                title="Switch Transformer Paper",
                output_root=out_dir,
            )

            client = TestClient(
                create_app(
                    news_root,
                    explainer_episodes_dir=ep_dir,
                    explainer_output_dir=out_dir,
                )
            )
            with (
                mock.patch("explainer.media_director.llm_client.resolve_llm_config", return_value={"ready": False}),
                mock.patch(
                    "explainer.media_director.cast_media_for_scene",
                    side_effect=lambda ep, sc, plan, **kw: (
                        (
                            {
                                "imageFile": saved_asset["studio_rel"],
                                "videoFile": "",
                                "layout": "split",
                                "caption": "Switch Transformer",
                                "sourceLabel": "arXiv.org",
                            },
                            {
                                "scene_id": sc.id,
                                "mode": plan["mode"],
                                "query": plan["query"],
                                "reason": "匹配论文原页截图",
                                "selected_index": 0,
                                "candidates": [{"id": "c1", "source": "web_screenshot", "kind": "image", "title": "Switch Transformer", "studio_rel": saved_asset["studio_rel"]}],
                            },
                        )
                        if sc.id == "s02_history"
                        else ({}, None)
                    ),
                ),
            ):
                res = client.post(
                    "/api/explainer/episodes/ep99-moe/media/auto-cast",
                    headers={"X-Editor": "studio"},
                    json={"max_scenes": 2},
                )
            self.assertEqual(res.status_code, 200, res.text)
            payload = res.json()
            self.assertEqual(payload["matched_count"], 1)
            self.assertEqual(payload["matched_scenes"], ["s02_history"])
            self.assertEqual(payload["script"]["scenes"][1]["component"], "MediaShowcaseScene")
            self.assertEqual(payload["script"]["scenes"][1]["props"]["imageFile"], saved_asset["studio_rel"])
            self.assertTrue(payload["check"]["ok"], payload["check"]["errors"])


if __name__ == "__main__":
    unittest.main()
