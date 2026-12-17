"""Tests for Tier-1 explainer automation and News/Leaderboard Remotion Studio bridge."""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from broadcast import Clip
from editorial import Beat, Brief, Copy, Script, Source
from explainer import alignment, planner, render
from explainer.schema import ExplainerScript, REGISTERED_COMPONENTS, validate_scene_props
from program_audio import ProgramSettings
from studio_remotion_bridge import build_studio_timeline


def _make_dummy_clip(
    *,
    story_index: int | None,
    kind: str,
    line: str,
    start_sec: float,
    dur_sec: float,
    rate: int = 24000,
    fps: int = 30,
    section_meta=None,
) -> Clip:
    start = round(start_sec * rate)
    n_samples = round(dur_sec * rate)
    t = np.arange(n_samples, dtype=np.float32) / rate
    # Modulated tone so voice_rms envelope is realistically non-zero
    samples = (0.28 * np.sin(2 * np.pi * 220 * t) * (0.6 + 0.4 * np.sin(2 * np.pi * 4 * t))).astype(
        np.float32
    )
    stop = start + n_samples + round(0.18 * rate)
    f0 = round(start * fps / rate)
    captions = [(f0, line[:22])] if line else []
    beat = Beat(shot="source", supertitle=line[:16])
    return Clip(
        story_index=story_index,
        kind=kind,
        line=line,
        beat=beat,
        path=None,
        samples=samples,
        start=start,
        stop=stop,
        captions=captions,
        section_meta=section_meta,
    )


def test_tier1_planner_sanitizes_stage_fields_and_new_components():
    raw = {
        "title": "三分钟彻底搞懂 MoE 稀疏路由",
        "cover_headline": "万亿参数如何只算 1%",
        "cover_highlight": "只算 1%",
        "cover_badge": "AI 黑盒手记 · EP09",
        "scenes": [
            {
                "id": "s01_host",
                "component": "host_intro",  # alias -> TalkingHostScene
                "chapter": "01 · 现象引入",
                "title": "参数越大越慢？未必",
                "props": {
                    "headline": "参数越大越慢？",
                    "stats": [{"label": "总参数", "value": "1.8T"}],
                    "bullets": ["为什么算力没暴涨", "路由器的秘密"],
                },
                "lines": [
                    {
                        "id": "l1",
                        "text": "模型参数翻十倍，为什么推理速度几乎没变慢？",
                        "mood": "excited",
                        "hold": 0.2,
                        "cues": [{"id": "stat_1", "match": "参数翻十倍", "sfx": "comic_pop"}],
                    }
                ],
            },
            {
                "id": "s02_chalk",
                "component": "ChalkboardDiagramScene",
                "chapter": "02 · 路线对比",
                "title": "稠密 vs 稀疏",
                "props": {
                    "leftTitle": "传统稠密",
                    "leftIcon": "overload",
                    "leftPoints": ["全员加班"],
                    "leftArt": "../evil.png",  # must be stripped!
                    "rightTitle": "稀疏专家",
                    "rightIcon": "bolt",
                    "rightPoints": ["按需点名"],
                },
                "lines": [
                    {
                        "id": "l2",
                        "text": "传统稠密模型每次全员加班，而稀疏架构只请两位专家。",
                        "mood": "explain",
                        "cues": [{"id": "split_flash", "match": "稀疏架构", "sfx": "chalk_draw"}],
                    }
                ],
            },
            {
                "id": "s03_3d",
                "component": "3d_ranking",  # alias -> ThreeDMetricScene
                "chapter": "03 · 数据对比",
                "title": "实测吞吐排名",
                "surface": "dark_slate",
                "transition": "slide",
                "props": {
                    "mode": "ranking",
                    "bars": [
                        {"label": "MoE-A", "value": "94.5", "displayValue": "94.5"},
                        {"label": "Dense-B", "value": 61, "displayValue": "61.0"},
                    ],
                },
                "lines": [
                    {
                        "id": "l3",
                        "text": "从吞吐数据能直观看出稀疏模型的效率优势。",
                        "mood": "sparkle",
                        "cues": [],
                    }
                ],
            },
        ],
    }

    script = planner._sanitize_script_payload(
        raw,
        episode_id="ep09-moe",
        episode_number="09",
        series_title="AI 黑盒手记",
        default_speaker="Vivian",
        tts_provider="mlx",
        speech_rate=12,
        tts_context="",
    )
    assert isinstance(script, ExplainerScript)
    assert script.scenes[0].component == "TalkingHostScene"
    assert script.scenes[0].surface == "cinema"
    assert script.scenes[0].chrome == "none"
    assert script.scenes[0].lines[0].mood == "excited"
    assert script.scenes[0].lines[0].cues[0].sfx == "comic_pop"

    assert script.scenes[1].component == "ChalkboardDiagramScene"
    assert script.scenes[1].surface == "chalkboard"
    assert script.scenes[1].transition == "wipe"
    assert script.scenes[1].props["leftArt"] == ""
    assert script.scenes[1].mascot and script.scenes[1].mascot["enabled"] is True

    assert script.scenes[2].component == "ThreeDMetricScene"
    assert script.scenes[2].transition == "slide"
    assert script.scenes[2].props["bars"][0]["value"] == 94.5

    # Ensure check_script passes cleanly
    report = alignment.check_script(script)
    assert report["ok"], report["errors"]


def test_validate_scene_props_blocks_path_traversal_on_tier1_components():
    assert validate_scene_props(
        "ScrapbookDeskScene",
        {"stops": [{"id": "a", "imageFile": "../../etc/passwd"}]},
    )
    assert validate_scene_props(
        "ChalkboardDiagramScene",
        {"leftArt": "/abs/secret.png"},
    )
    assert not validate_scene_props(
        "ThreeDMetricScene",
        {
            "mode": "ranking",
            "bars": [{"label": "Model A", "value": 98.2}],
        },
    )
    assert "TalkingHostScene" in REGISTERED_COMPONENTS


def test_render_incremental_uses_per_scene_cache_and_xfade_when_transitions_enabled(tmp_path: Path):
    timeline = {
        "episode_id": "ep_trans_test",
        "series_title": "AI 黑盒手记",
        "episode_number": "10",
        "title": "转场缓存测试",
        "fps": 30,
        "width": 1920,
        "height": 1080,
        "total_frames": 180,
        "duration_sec": 6.0,
        "chapters": [{"index": 0, "title": "01", "start_frame": 0}],
        "scenes": [
            {
                "id": "s01",
                "component": "TalkingHostScene",
                "chapter": "01",
                "chapter_index": 0,
                "title": "S1",
                "subtitle": "",
                "surface": "cinema",
                "chrome": "none",
                "transition": "none",
                "props": {},
                "start_frame": 0,
                "end_frame": 90,
                "duration_frames": 90,
                "cues": {},
                "cues_abs": {},
                "lines": [],
            },
            {
                "id": "s02",
                "component": "ChalkboardDiagramScene",
                "chapter": "02",
                "chapter_index": 1,
                "title": "S2",
                "subtitle": "",
                "surface": "chalkboard",
                "chrome": "minimal",
                "transition": "wipe",
                "props": {},
                "start_frame": 90,
                "end_frame": 180,
                "duration_frames": 90,
                "cues": {},
                "cues_abs": {},
                "lines": [],
            },
        ],
    }
    assert render._timeline_has_transitions(timeline) is True
    assert render._scene_outgoing_pad_frames(timeline, 0) == 12
    assert render._scene_outgoing_pad_frames(timeline, 1) == 0

    master_wav = tmp_path / "master.wav"
    master_wav.write_bytes(b"RIFF0000WAVE")
    timeline_path = tmp_path / "timeline.json"
    timeline_path.write_text(json.dumps(timeline), encoding="utf-8")
    out_dir = tmp_path / "out"
    studio_dir = tmp_path / "studio"
    (studio_dir / "src").mkdir(parents=True)
    (studio_dir / "public").mkdir(parents=True)

    remotion_calls: list[list[str]] = []
    xfade_calls: list[int] = []

    def fake_run_remotion(args, **_kwargs):
        remotion_calls.append(list(args))
        Path(args[3]).write_bytes(b"X" * 4096)

    def fake_xfade(clips, tl, out_mp4):
        xfade_calls.append(len(clips))
        out_mp4.write_bytes(b"X" * 4096)

    def fake_mux(raw_v, wav, dst, **_kwargs):
        dst.write_bytes(b"MP4" * 1000)

    with (
        patch.object(render, "run_remotion", side_effect=fake_run_remotion),
        patch.object(render, "concat_scene_mp4s_with_transitions", side_effect=fake_xfade),
        patch.object(render, "mux_video_and_audio", side_effect=fake_mux),
        patch.object(render, "probe_media_summary", return_value="ok"),
    ):
        res1 = render.render_episode_incremental(
            timeline, timeline_path, master_wav, out_dir, studio_dir=studio_dir
        )
        assert res1["rendered_scenes"] == ["s01", "s02"]
        assert res1["cache_hits"] == []
        # Renders per-scene ExplainerScene clips with 90s timeout & low concurrency
        render_calls = [c for c in remotion_calls if c[0] == "render"]
        assert len(render_calls) == 2
        assert all(c[2] == "ExplainerScene" and "--timeout=90000" in c for c in render_calls)
        assert xfade_calls == [2]

        # Second pass hits per-scene cache 100% without re-rendering!
        remotion_calls.clear()
        res2 = render.render_episode_incremental(
            timeline, timeline_path, master_wav, out_dir, studio_dir=studio_dir
        )
        assert res2["cache_hits"] == ["s01", "s02"]
        assert res2["rendered_scenes"] == []
        assert not any(call[0] == "render" for call in remotion_calls)


def test_real_ffmpeg_xfade_preserves_exact_duration(tmp_path: Path):
    """Real FFmpeg xfade test ensuring 3 padded clips stitch to exact target duration."""
    import subprocess
    from media_utils import resolve_ffmpeg, resolve_ffprobe

    ff = resolve_ffmpeg()
    ffprobe = resolve_ffprobe()
    clips = []
    # Scene 0: 2.0s + 0.4s pad = 2.4s; Scene 1 (slide): 2.0s + 0.4s pad = 2.4s; Scene 2 (fade): 2.0s
    for idx, (color, dur) in enumerate([("navy", 2.4), ("darkgreen", 2.4), ("maroon", 2.0)]):
        p = tmp_path / f"c{idx}.mp4"
        subprocess.run(
            [
                ff, "-hide_banner", "-v", "error", "-y",
                "-f", "lavfi", "-i", f"color=c={color}:s=320x180:r=30:d={dur}",
                "-pix_fmt", "yuv420p", "-c:v", "libx264", str(p),
            ],
            check=True,
        )
        clips.append(p)

    tl = {
        "fps": 30,
        "scenes": [
            {"id": "s0", "start_frame": 0, "duration_frames": 60, "transition": "none"},
            {"id": "s1", "start_frame": 60, "duration_frames": 60, "transition": "slide"},
            {"id": "s2", "start_frame": 120, "duration_frames": 60, "transition": "fade"},
        ],
    }
    out_mp4 = tmp_path / "stitched.mp4"
    render.concat_scene_mp4s_with_transitions(clips, tl, out_mp4)
    assert out_mp4.is_file() and out_mp4.stat().st_size > 1000
    dur_str = subprocess.check_output(
        [
            ffprobe, "-v", "error", "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1", str(out_mp4),
        ],
        text=True,
    ).strip()
    assert abs(float(dur_str) - 6.0) < 0.08, f"Expected ~6.0s, got {dur_str}s"


def test_program_settings_studio_theme_has_distinct_render_key():
    script = Script(
        date=date(2026, 12, 16),
        lang="zh",
        stories=[
            Copy(
                id="news-001",
                headline="测试头条",
                deck="测试摘要",
                highlights=["测试亮点"],
                narration=["这是测试口播内容。"],
            )
        ],
    )
    p_cyber = ProgramSettings(visual_theme="cyber")
    p_paper = ProgramSettings(visual_theme="paper")
    p_studio = ProgramSettings(visual_theme="studio")
    k_cyber = p_cyber.render_key(script, issue_date=date(2026, 12, 16), channel="ai")
    k_paper = p_paper.render_key(script, issue_date=date(2026, 12, 16), channel="ai")
    k_studio = p_studio.render_key(script, issue_date=date(2026, 12, 16), channel="ai")
    assert len({k_cyber, k_paper, k_studio}) == 3


def test_studio_bridge_maps_news_and_all_leaderboard_chart_shapes(tmp_path: Path):
    materials = tmp_path / "materials"
    (materials / "screens").mkdir(parents=True)
    (materials / "charts").mkdir(parents=True)
    # Minimal valid-sized dummy PNG files
    png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 512
    (materials / "screens" / "news-001-source.png").write_bytes(png_bytes)
    (materials / "charts" / "lb-value.png").write_bytes(png_bytes)

    chart_data = {
        "lb-usage": {
            "subtitle": "OpenRouter 周榜",
            "unit_label": "TOKENS",
            "rows": [
                {"rank": 1, "name": "DeepSeek V4.1", "creator": "deepseek", "score": 72.1, "display_score": "72.1T", "badge": "+12%", "is_open": True, "highlight": True},
                {"rank": 2, "name": "Claude Opus 5.5", "creator": "anthropic", "score": 18.4, "display_score": "18.4T", "badge": "+43%", "is_open": False, "highlight": False},
            ],
            "side_cards": [
                {"kind": "stat", "title": "开源占比", "value": "79.7%", "subtitle": "前 20 口径"},
                {"kind": "spotlight", "title": "本周黑马", "model": "Ergo", "badge": "+999%", "subtitle": "3.1T"},
            ],
        },
        "lb-divergence": {
            "left_title": "智力跑分 Top 5",
            "left_subtitle": "AA",
            "left_rows": [{"rank": 1, "name": "Claude Fable", "metric": "64.8"}],
            "right_title": "真实调用 Top 5",
            "right_subtitle": "OR",
            "right_rows": [{"rank": 1, "name": "DeepSeek Flash", "metric": "72.1T"}],
            "center_badge": "246× 价差",
            "center_sub": "高智赚利润 轻量吃流量",
        },
        "lb-value": {
            "x_label": "单价",
            "y_label": "智力",
            "points": [{"name": "Gemini 4", "score": 54.1, "price": 3.0, "is_pareto": True}],
            "callouts": [{"tag": "性价比之王", "model": "Gemini 4", "metric": "$3/1M"}],
        },
        "lb-picks": {
            "cards": [
                {"tag": "01 · 编程", "models": "Claude Fable", "metric": "1818", "reason": "盲测领跑"},
                {"tag": "02 · 批处理", "models": "DeepSeek Flash", "metric": "$0.07", "reason": "便宜大碗"},
            ],
            "footer_note": "自动周报汇总",
        },
    }
    (materials / "chart_data.json").write_text(json.dumps(chart_data, ensure_ascii=False), encoding="utf-8")

    stories_src = [
        Source(id="lb-usage", source="OpenRouter", url="https://openrouter.ai", topic="API 调用量榜", facts=["第一名 DeepSeek"], section="真实调用榜"),
        Source(id="lb-divergence", source="AA vs OR", url="https://artificialanalysis.ai", topic="跑分 vs 调用分化", facts=["246倍价差"], section="跑分与反差"),
        Source(id="lb-value", source="AA", url="https://artificialanalysis.ai", topic="性价比四象限", facts=["帕累托前沿"], evidence_image="charts/lb-value.png", section="性价比"),
        Source(id="lb-picks", source="周榜汇总", url="https://openrouter.ai", topic="本周抄作业", facts=["场景选型"], section="本周抄作业"),
        Source(id="news-001", source="TechCrunch", url="https://techcrunch.com", topic="某公司因漏洞遭监管罚款", facts=["监管罚款"], evidence_image="screens/news-001-source.png", section="行业快讯"),
    ]
    brief = Brief(date=date(2026, 12, 16), channel="leaderboards", edition_style="briefing", stories=stories_src)
    script = Script(
        date=date(2026, 12, 16),
        lang="zh",
        stories=[
            Copy(id=s.id, headline=s.topic, deck=s.topic, highlights=s.facts, narration=[f"{s.topic}详细播报内容。"])
            for s in stories_src
        ],
    )

    rate = 24000
    clips = [
        _make_dummy_clip(story_index=None, kind="opening", line="欢迎收看 AI 周榜。", start_sec=0.0, dur_sec=2.0, rate=rate),
        _make_dummy_clip(story_index=0, kind="story", line="本周调用量榜第一是 DeepSeek。", start_sec=2.18, dur_sec=2.5, rate=rate),
        _make_dummy_clip(story_index=1, kind="story", line="跑分和调用存在 246 倍价差分化。", start_sec=4.86, dur_sec=2.5, rate=rate),
        _make_dummy_clip(story_index=2, kind="story", line="看性价比四象限帕累托前沿。", start_sec=7.54, dur_sec=2.5, rate=rate),
        _make_dummy_clip(story_index=3, kind="story", line="最后给出四个场景抄作业建议。", start_sec=10.22, dur_sec=2.5, rate=rate),
        _make_dummy_clip(story_index=4, kind="story", line="某公司因严重安全漏洞遭到罚款警告。", start_sec=12.90, dur_sec=2.5, rate=rate),
        _make_dummy_clip(story_index=None, kind="closing", line="感谢收看，下期再见。", start_sec=15.58, dur_sec=2.0, rate=rate),
    ]
    total_samples = clips[-1].stop
    voice = np.zeros(total_samples, dtype=np.float32)
    for c in clips:
        voice[c.start : c.start + len(c.samples)] = c.samples

    studio_dir = tmp_path / "studio"
    (studio_dir / "public").mkdir(parents=True)

    timeline = build_studio_timeline(
        brief,
        script,
        clips,
        voice,
        rate,
        materials,
        story_entries=[
            {"index": i, "id": s.id, "headline": s.topic, "section_short": s.section, "metric": ""}
            for i, s in enumerate(stories_src)
        ],
        lang="zh",
        fps=30,
        studio_dir=studio_dir,
        stage_assets=True,
    )

    comps = [sc["component"] for sc in timeline["scenes"]]
    assert comps == [
        "TalkingHostScene",        # opening
        "ThreeDMetricScene",       # lb-usage (rows)
        "ChalkboardDiagramScene",  # lb-divergence (left/right rows)
        "ScrapbookDeskScene",      # lb-value (staged chart png)
        "TakeawaySheetScene",      # lb-picks (cards)
        "ScrapbookDeskScene",      # news-001 (staged screenshot)
        "TalkingHostScene",        # closing
    ]
    # Frame continuity & exact total_frames
    assert timeline["scenes"][0]["start_frame"] == 0
    for i in range(1, len(timeline["scenes"])):
        assert timeline["scenes"][i]["start_frame"] == timeline["scenes"][i - 1]["end_frame"]
    assert timeline["scenes"][-1]["end_frame"] == timeline["total_frames"]

    # Non-zero audio RMS propagated for lip-sync
    assert max(timeline["scenes"][0]["voice_rms"]) > 0.1
    # Alert news story automatically triggers 'sweat' Q-version mascot
    assert timeline["scenes"][5]["mascot"]["defaultPose"] == "sweat"
    # Staged assets actually exist inside studio_dir/public/
    staged_news_img = timeline["scenes"][5]["props"]["stops"][0]["imageFile"]
    assert (studio_dir / "public" / staged_news_img).is_file()

    # Master studio switches: host off, mascot off, transitions off, custom character
    tl_off = build_studio_timeline(
        brief,
        script,
        clips,
        voice,
        rate,
        materials,
        story_entries=[
            {"index": i, "id": s.id, "headline": s.topic, "section_short": s.section, "metric": ""}
            for i, s in enumerate(stories_src)
        ],
        lang="zh",
        fps=30,
        studio_dir=studio_dir,
        stage_assets=False,
        studio_character="nova",
        studio_host_mode="off",
        studio_mascot=False,
        studio_transitions=False,
    )
    assert all(sc["component"] != "TalkingHostScene" for sc in tl_off["scenes"])
    assert all(sc["mascot"] is None for sc in tl_off["scenes"])
    assert all(sc["transition"] == "none" for sc in tl_off["scenes"])


def test_studio_character_scanner_and_classic_explainer_style(tmp_path: Path):
    fake_studio = tmp_path / "studio"
    char_dir = fake_studio / "public" / "characters" / "kiki"
    char_dir.mkdir(parents=True)
    (char_dir / "host_base_closed.jpg").write_bytes(b"\xff\xd8\xff\xe0")
    (char_dir / "chibi_point.png").write_bytes(b"\x89PNG")
    (char_dir / "meta.json").write_text(
        json.dumps({"label": "Kiki · 赛博女主播", "description": "自定义测试包"}),
        encoding="utf-8",
    )
    chars = render.list_studio_characters(studio_dir=fake_studio)
    assert len(chars) == 1
    assert chars[0]["id"] == "kiki"
    assert chars[0]["label"] == "Kiki · 赛博女主播"
    assert chars[0]["has_host"] is True and chars[0]["has_chibi"] is True

    # Classic mode strips studio stage surface/mascot/transition & remaps TalkingHostScene
    raw = {
        "title": "经典模式测试",
        "scenes": [
            {
                "id": "s1",
                "component": "TalkingHostScene",
                "chapter": "01",
                "title": "开场",
                "surface": "cinema",
                "transition": "fade",
                "mascot": {"enabled": True},
                "props": {"headline": "测试"},
                "lines": [{"id": "l1", "text": "这是一句经典暖白手记测试台词。"}],
            }
        ],
    }
    classic_script = planner._sanitize_script_payload(
        raw,
        episode_id="ep_classic",
        episode_number="02",
        series_title="AI 黑盒手记",
        default_speaker="Vivian",
        tts_provider="mlx",
        speech_rate=12,
        tts_context="",
        visual_style="classic",
    )
    assert classic_script.visual_style == "classic"
    assert classic_script.studio_mascot is False
    assert classic_script.studio_transitions is False
    assert classic_script.scenes[0].component == "TitleRevealScene"
    assert classic_script.scenes[0].surface is None
    assert classic_script.scenes[0].mascot is None
    assert classic_script.scenes[0].transition is None

    # ProgramSettings studio sub-options affect render_key ONLY in studio theme
    sample_script = Script(
        date=date(2026, 12, 16),
        lang="zh",
        stories=[
            Copy(
                id="news-001",
                headline="头条",
                deck="摘要",
                highlights=["亮点"],
                narration=["口播。"],
            )
        ],
    )
    s1 = ProgramSettings(visual_theme="studio", studio_host_mode="every_3", studio_mascot=True)
    s2 = ProgramSettings(visual_theme="studio", studio_host_mode="off", studio_mascot=False)
    assert s1.render_key(sample_script, issue_date=date(2026, 12, 16)) != s2.render_key(
        sample_script, issue_date=date(2026, 12, 16)
    )
    c1 = ProgramSettings(visual_theme="cyber", studio_mascot=True)
    c2 = ProgramSettings(visual_theme="cyber", studio_mascot=False)
    assert c1.render_key(sample_script, issue_date=date(2026, 12, 16)) == c2.render_key(
        sample_script, issue_date=date(2026, 12, 16)
    )


def test_voice_visemes_and_momo_25d_rig_assets() -> None:
    """Acoustic viseme classifier distinguishes silence, rounded low vowels, and bright wide speech."""
    from explainer.alignment import compute_voice_rms_envelope, compute_voice_visemes

    rate = 24000
    fps = 30
    total_frames = 30  # 1.0 sec
    t = np.arange(rate, dtype=np.float32) / float(rate)
    audio = np.zeros(rate, dtype=np.float32)
    # 0.0..0.33s: silence -> viseme 0
    # 0.33..0.66s: low-frequency rounded vowel (~320 Hz) -> viseme 1 (o)
    s1, s2 = int(0.33 * rate), int(0.66 * rate)
    audio[s1:s2] = 0.25 * np.sin(2 * np.pi * 320.0 * t[s1:s2])
    # 0.66..1.00s: strong bright open vowel (1400 Hz + 2800 Hz) -> viseme 3 (wide)
    audio[s2:] = 0.55 * (
        0.6 * np.sin(2 * np.pi * 1400.0 * t[s2:])
        + 0.4 * np.sin(2 * np.pi * 2800.0 * t[s2:])
    )

    rms = compute_voice_rms_envelope(audio, rate, fps, total_frames)
    visemes = compute_voice_visemes(audio, rate, fps, total_frames, rms_envelope=rms)
    assert len(visemes) == total_frames
    assert all(v == 0 for v in visemes[:8])
    assert 1 in visemes[11:18]
    assert 3 in visemes[22:29]

    # Verify Momo 2.5D layered rig assets exist cleanly on disk
    rig_dir = Path("explainer_studio/public/characters/momo/rig")
    required = [
        "rig.json",
        "bg_studio.jpg",
        "fg_laptop.png",
        "head_base.png",
        "head_blank_mouth.png",
        "body_base.png",
        "body_excited.png",
        "body_think.png",
        "think_hand.png",
        "mouth_small.png",
        "mouth_o.png",
        "mouth_open.png",
        "mouth_wide.png",
        "eyes_half.png",
        "eyes_closed.png",
    ]
    for fname in required:
        assert (rig_dir / fname).is_file(), f"Missing Momo 2.5D rig asset: {fname}"


