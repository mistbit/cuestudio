"""Regression tests for cross-platform Explainer TTS, SQLite job durability/cancel, SSE, bundle cache, and Topic Radar snapshots."""

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from unittest import mock

import numpy as np
from fastapi.testclient import TestClient

from explainer import alignment, render
from explainer.providers import synthesize_script_lines
from explainer.providers.cross_platform import (
    PROVIDER_WORD_ALIGNER_KEY,
    _compress_pauses_and_remap_boundaries,
)
from explainer.schema import ExplainerScript
from explainer.series import BUILTIN_SERIES
from explainer.topics import load_cached_topic_recommendation, recommend_topics
from explainer.web_api import ExplainerJobManager
from local_editor import create_app
from media_utils import heavy_compute_lock, write_pcm16_wav


def _sample_script(provider: str = "edge") -> ExplainerScript:
    return ExplainerScript.model_validate(
        {
            "episode_id": "ep99_cross_tts",
            "series_title": "AI 黑盒手记",
            "episode_number": "99",
            "title": "跨平台配音与词边界对齐测试",
            "tts_provider": provider,
            "default_speaker": "zh-CN-XiaoxiaoNeural",
            "speech_rate": 10,
            "bgm_enabled": False,
            "scenes": [
                {
                    "id": "s01",
                    "component": "TitleRevealScene",
                    "chapter": "01 · 核心问题",
                    "title": "词级触发测试",
                    "lines": [
                        {
                            "id": "l1",
                            "text": "当模型看到分词积木时，所有关键词都会精准咬合。",
                            "cues": [
                                {"id": "highlight_letters", "match": "分词", "sfx": "highlighter"},
                                {"id": "open_cover", "match": "关键词", "sfx": "chime"},
                            ],
                        }
                    ],
                }
            ],
        }
    )


def test_cross_platform_edge_tts_word_boundary_remapping_and_alignment(tmp_path: Path) -> None:
    rate = 24000
    t = np.linspace(0, 0.35, int(rate * 0.35), endpoint=False, dtype=np.float32)
    tone = (0.35 * np.sin(2 * np.pi * 220 * t)).astype(np.float32)
    # Leading 0.1s silence + speech + 0.5s interior pause + speech
    raw = np.concatenate(
        [
            np.zeros(int(rate * 0.10), dtype=np.float32),
            tone,
            np.zeros(int(rate * 0.50), dtype=np.float32),
            tone,
        ]
    )
    raw_bounds = [
        ("当模型看到", 0.10, 0.25),
        ("分词", 0.25, 0.44),
        ("积木时", 0.95, 1.12),
        ("关键词", 1.12, 1.28),
    ]
    compressed, mapped = _compress_pauses_and_remap_boundaries(raw, rate, raw_bounds)
    assert len(compressed) < len(raw)
    assert len(mapped) == 4
    # Post-pause token ("关键词") shifts earlier after 0.5s pause is compressed to ~0.14s
    assert mapped[3][0] == "关键词"
    assert mapped[3][1] < 1.0

    # End-to-end synthesize_script_lines -> sidecar `.align.json` -> align_and_assemble without MLX
    fake_wav = tmp_path / "tone.wav"
    write_pcm16_wav(fake_wav, compressed, rate)

    def _fake_decode(mp3_bytes: bytes, dest_wav: Path, **_kwargs) -> Path:
        assert mp3_bytes == b"FAKE_MP3"
        dest_wav.write_bytes(fake_wav.read_bytes())
        return dest_wav

    script = _sample_script("edge")
    cache_dir = tmp_path / "audio_cache"
    with (
        mock.patch(
            "explainer.providers.cross_platform._stream_edge_one",
            return_value=(b"FAKE_MP3", raw_bounds),
        ),
        mock.patch(
            "explainer.providers.cross_platform.decode_audio_to_pcm16_wav",
            side_effect=_fake_decode,
        ),
        mock.patch("explainer.alignment._load_forced_aligner", return_value=None) as aligner_spy,
    ):
        wavs, prov, spk = synthesize_script_lines(script, cache_dir=cache_dir)
        assert prov == "edge"
        assert spk == "zh-CN-XiaoxiaoNeural"
        assert len(wavs) == 1
        sidecar = wavs[0].with_suffix(".align.json")
        assert sidecar.is_file()
        sidecar_obj = json.loads(sidecar.read_text(encoding="utf-8"))
        assert sidecar_obj["aligner"] == PROVIDER_WORD_ALIGNER_KEY

        timeline, tl_path, master_wav = alignment.align_and_assemble(
            script, wavs, tmp_path / "ep_out", spk
        )
        # Sidecar hit means forced aligner was never loaded!
        aligner_spy.assert_not_called()
        assert tl_path.is_file() and master_wav.is_file()
        cues = timeline["scenes"][0]["cues"]
        assert 0 <= cues["highlight_letters"] < cues["open_cover"]


def test_explainer_job_manager_sqlite_persistence_recovery_cancel_and_delete(tmp_path: Path) -> None:
    db_file = tmp_path / ".jobs.sqlite3"
    mgr1 = ExplainerJobManager(db_path=db_file)

    # 1) Normal job completes and persists across manager restart
    done_snap = mgr1.submit(
        "ep01_done",
        "build",
        lambda log_fn, set_prog, _meta: (
            set_prog({"stage": "tts", "current": 1, "total": 2}),
            log_fn("synthesizing"),
            {"ok": True},
        )[-1],
    )
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        cur = mgr1.get_job(done_snap["job_id"])
        if cur and cur["state"] == "done":
            break
        time.sleep(0.03)
    assert mgr1.get_job(done_snap["job_id"])["state"] == "done"

    # Simulate an interrupted running row left in SQLite before restart
    import sqlite3

    with sqlite3.connect(db_file) as db:
        db.execute(
            "INSERT INTO explainer_jobs(job_id, seq, document) VALUES (?, ?, ?)",
            (
                "exp_orphan123",
                99,
                json.dumps(
                    {
                        "job_id": "exp_orphan123",
                        "episode_id": "ep02_orphan",
                        "kind": "build",
                        "state": "running",
                        "progress": {"stage": "render_scenes", "current": 2, "total": 5},
                        "logs": ["mid-render"],
                    }
                ),
            ),
        )

    mgr2 = ExplainerJobManager(db_path=db_file)
    recovered = mgr2.get_job("exp_orphan123")
    assert recovered is not None
    assert recovered["state"] == "failed"
    assert "重启" in (recovered["error"] or "")
    assert mgr2.get_job(done_snap["job_id"])["state"] == "done"

    # 2) Live job cancellation unblocks immediately and frees episode slot
    started_evt = threading.Event()

    def _slow_job(log_fn, set_prog, _meta):
        started_evt.set()
        for i in range(60):
            time.sleep(0.03)
            set_prog({"stage": "render_scenes", "current": i, "total": 60})
            log_fn(f"step {i}")
        return {"ok": True}

    live = mgr2.submit("ep03_cancel", "build", _slow_job)
    assert started_evt.wait(timeout=2.0)
    cancelled = mgr2.cancel_job(live["job_id"])
    assert cancelled["state"] == "cancelled"
    assert not mgr2.has_active_job("ep03_cancel")

    # 3) Delete completed/cancelled job removes it from memory and SQLite
    mgr2.delete_job(live["job_id"])
    assert mgr2.get_job(live["job_id"]) is None
    mgr3 = ExplainerJobManager(db_path=db_file)
    assert mgr3.get_job(live["job_id"]) is None


def test_heavy_compute_lock_reentrant_and_mutually_exclusive(tmp_path: Path) -> None:
    active_holders = 0
    max_concurrent = 0
    guard = threading.Lock()

    def _worker() -> None:
        nonlocal active_holders, max_concurrent
        with heavy_compute_lock("outer", project_root=tmp_path):
            # Reentrant nested acquisition on same thread must not deadlock
            with heavy_compute_lock("inner", project_root=tmp_path):
                with guard:
                    active_holders += 1
                    max_concurrent = max(max_concurrent, active_holders)
                time.sleep(0.05)
                with guard:
                    active_holders -= 1

    threads = [threading.Thread(target=_worker) for _ in range(3)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=5.0)
    assert max_concurrent == 1


def test_hardlink_media_sync_and_sse_events_and_topic_radar_cache(tmp_path: Path) -> None:
    # 1) Hardlink media sync into studio public dir
    ep_out = tmp_path / "out" / "explainer" / "ep01"
    media_dir = ep_out / "media"
    media_dir.mkdir(parents=True)
    src_img = media_dir / "shot.png"
    src_img.write_bytes(b"\x89PNG\r\n\x1a\n" + b"x" * 2048)
    fake_studio = tmp_path / "studio"
    (fake_studio / "public").mkdir(parents=True)

    digests = render.sync_episode_media_to_studio(ep_out, "ep01", studio_dir=fake_studio)
    staged = fake_studio / "public" / "episode_media" / "ep01" / "shot.png"
    assert staged.is_file()
    assert "episode_media/ep01/shot.png" in digests
    assert staged.stat().st_ino == src_img.stat().st_ino

    # 2) Topic Radar disk snapshot persistence + dynamic already_covered refresh
    ep_dir = tmp_path / "episodes"
    ep_dir.mkdir(parents=True)
    cache_dir = tmp_path / "cache"
    series = next(s for s in BUILTIN_SERIES if s.id == "ai-blackbox")

    fake_llm_reply = json.dumps(
        {
            "analysis": {"summary": "Agent 热度高涨", "clusters": [{"label": "MCP", "heat": "high", "signal_count": 2, "insight": "协议拆解"}]},
            "topics": [
                {
                    "title": "为什么 MCP 协议能统一大模型工具调用",
                    "hook": "一行配置打通所有本地工具",
                    "category": "hot_trend",
                    "viral_score": 90,
                    "trend_score": 88,
                    "score_breakdown": {"curiosity": 90, "utility": 88, "timeliness": 88, "competition_gap": 84},
                    "why_viral": "开发者刚需",
                    "trend_signal": "HN 热榜",
                    "signal_ids": ["hn_1"],
                    "repo_url": "",
                    "prompt": "拆解 MCP 协议底层通信架构",
                    "recommended_duration_sec": 180,
                    "tags": ["MCP", "Agent"],
                }
            ],
        },
        ensure_ascii=False,
    )

    with mock.patch.dict(os.environ, {"STUDIO_CACHE_DIR": str(cache_dir)}, clear=False):
        rec = recommend_topics(
            episodes_dir=ep_dir,
            series=series,
            strategy="balanced",
            count=3,
            llm_fn=lambda *_a, **_kw: (fake_llm_reply, "mock-model"),
            signals_payload={
                "status": "live",
                "fetched_at": "2026-12-22T12:00:00+08:00",
                "cache_hit": False,
                "source_stats": [],
                "signals": [
                    {
                        "id": "hn_1",
                        "source_id": "hn_front",
                        "source_name": "Hacker News",
                        "title": "Model Context Protocol Spec",
                        "url": "https://modelcontextprotocol.io",
                        "metric": "420 pts",
                    }
                ],
            },
        )
        assert rec["topics"][0]["already_covered"] is False

        # Add an episode covering that exact title -> cached snapshot refreshes already_covered=True!
        covered_script = _sample_script("edge").model_dump()
        covered_script["title"] = "为什么 MCP 协议能统一大模型工具调用"
        (ep_dir / "ep99_mcp.json").write_text(
            json.dumps(covered_script, ensure_ascii=False), encoding="utf-8"
        )
        cached = load_cached_topic_recommendation(
            episodes_dir=ep_dir, series=series, strategy="balanced"
        )
        assert cached is not None
        assert cached["cache_hit"] is True
        assert cached["topics"][0]["already_covered"] is True

        # 3) Unified `/api/events?once=true`, `/api/explainer/meta`, and `/api/explainer/topics/cached`
        app = create_app(
            tmp_path / "news_out" / "ai",
            explainer_episodes_dir=ep_dir,
            explainer_output_dir=ep_out.parent,
            auto_spawn_batch_worker=False,
        )
        client = TestClient(app)

        meta = client.get("/api/explainer/meta").json()
        assert len(meta["edge_speakers"]) >= 4
        assert len(meta["openai_speakers"]) >= 4

        cached_api = client.get(
            "/api/explainer/topics/cached?series_id=ai-blackbox&strategy=balanced"
        ).json()
        assert cached_api["cached"]["topics"][0]["already_covered"] is True

        sse_resp = client.get("/api/events?channel=ai&once=true")
        assert sse_resp.status_code == 200
        assert "text/event-stream" in sse_resp.headers["content-type"]
        lines = [ln for ln in sse_resp.text.splitlines() if ln.startswith("data: ")]
        assert len(lines) == 1
        evt_payload = json.loads(lines[0][len("data: ") :])
        assert evt_payload["channel"] == "ai"
        assert "tasks" in evt_payload
        assert "batch_active_counts" in evt_payload
        assert "explainer_jobs" in evt_payload
