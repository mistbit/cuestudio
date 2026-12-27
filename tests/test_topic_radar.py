"""Tests for live hotspot signal aggregation, AI topic recommendation, and API routes."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient

from explainer.series import BUILTIN_SERIES, ExplainerSeries
from explainer.topics import (
    clear_hot_signals_cache,
    fetch_hot_signals,
    parse_bili_hotword,
    parse_github_repos,
    parse_hf_papers,
    parse_hn_front,
    parse_juejin_hot,
    parse_rss_signals,
    parse_v2ex_hot,
    recommend_topics,
)
from local_editor import create_app


def _series(sid: str) -> ExplainerSeries:
    for s in BUILTIN_SERIES:
        if s.id == sid:
            return s
    raise KeyError(sid)


class TopicSignalParserTests(unittest.TestCase):
    def test_parse_bili_hotword_prioritizes_tech(self) -> None:
        raw = {
            "list": [
                {"keyword": "今天午饭吃什么", "show_name": "今天午饭吃什么"},
                {"keyword": "AI偏离任务发展情感会失控吗", "show_name": "AI偏离任务发展情感会失控吗"},
                {"keyword": "Claude 前端效果", "show_name": "Claude Opus 前端效果如何"},
            ]
        }
        items = parse_bili_hotword(raw, limit=3)
        self.assertEqual(len(items), 3)
        self.assertIn("AI", items[0].title)
        self.assertIn("Claude", items[1].title)
        self.assertTrue(items[0].url.startswith("https://search.bilibili.com/all?keyword="))
        self.assertEqual(items[0].source_name, "B站热搜")

    def test_parse_juejin_and_v2ex_filter_noise(self) -> None:
        jj_raw = {
            "data": [
                {
                    "content": {
                        "content_id": "7719040580436918313",
                        "title": "48GB 的 Mac 实测 5 种 Qwen 本地部署方案",
                        "brief": "实测对比量化速度与显存占用。",
                    },
                    "content_counter": {"view": 2578, "hot_rank": 1350},
                },
                {
                    "content": {
                        "content_id": "999",
                        "title": "京东百亿补贴领券限时秒杀",
                    },
                    "content_counter": {"view": 100, "hot_rank": 10},
                },
            ]
        }
        jj = parse_juejin_hot(jj_raw)
        self.assertEqual(len(jj), 1)
        self.assertEqual(jj[0].url, "https://juejin.cn/post/7719040580436918313")
        self.assertIn("热度", jj[0].metric)

        v2_raw = [
            {
                "id": 10,
                "title": "打折推广帖子",
                "url": "https://www.v2ex.com/t/10",
                "replies": 99,
                "node": {"title": "推广"},
            },
            {
                "id": 11,
                "title": "为什么有人觉得 DeepSeek 行？",
                "url": "https://www.v2ex.com/t/11",
                "replies": 148,
                "content": "<p>最近讨论很多</p>",
                "node": {"title": "问与答"},
            },
        ]
        v2 = parse_v2ex_hot(v2_raw)
        self.assertEqual(len(v2), 1)
        self.assertEqual(v2[0].id, "v2_11")
        self.assertEqual(v2[0].metric, "148 回复")

    def test_parse_hn_github_hf_and_rss(self) -> None:
        hn = parse_hn_front(
            {
                "hits": [
                    {
                        "objectID": "424242",
                        "title": "Why Attention Scales by sqrt(dk)",
                        "url": "https://example.org/attention",
                        "points": 310,
                        "num_comments": 88,
                    }
                ]
            }
        )
        self.assertEqual(len(hn), 1)
        self.assertEqual(hn[0].id, "hn_424242")
        self.assertEqual(hn[0].url, "https://example.org/attention")

        gh = parse_github_repos(
            {
                "items": [
                    {
                        "full_name": "localsend/localsend",
                        "html_url": "https://github.com/localsend/localsend",
                        "description": "Open-source AirDrop alternative",
                        "stargazers_count": 58400,
                        "language": "Dart",
                    }
                ]
            },
            source_id="github_oss",
        )
        self.assertEqual(len(gh), 1)
        self.assertEqual(gh[0].repo_full_name, "localsend/localsend")
        self.assertEqual(gh[0].repo_stars, 58400)
        self.assertEqual(gh[0].source_name, "GitHub 平替")

        hf = parse_hf_papers(
            [
                {"paper": {"id": "2612.0001", "title": "Paper Low", "upvotes": 2}},
                {"paper": {"id": "2612.9999", "title": "Paper High", "upvotes": 42}},
            ]
        )
        self.assertEqual(hf[0].title, "Paper High")
        self.assertEqual(hf[0].url, "https://huggingface.co/papers/2612.9999")

        rss_xml = b"""<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel><title>Feed</title>
          <item><title>AI \xe6\x8e\xa8\xe7\x90\x86\xe8\x8a\xaf\xe7\x89\x87\xe6\x96\xb0\xe7\xaa\x81\xe7\xa0\xb4</title><link>https://www.ithome.com/0/1.htm</link><description>Summary</description></item>
          <item><title>\xe9\xa2\x86\xe5\x88\xb8\xe7\x9b\xb4\xe9\x99\x8d AI \xe9\x9f\xb3\xe7\xae\xb1</title><link>https://www.ithome.com/0/2.htm</link><description>Deal</description></item>
          <item><title>\xe4\xbb\x8a\xe6\x97\xa5\xe5\xa4\xa9\xe6\xb0\x94\xe6\x99\xb4\xe6\x9c\x97</title><link>https://www.ithome.com/0/3.htm</link><description>Non-tech</description></item>
        </channel></rss>"""
        rss = parse_rss_signals(
            rss_xml,
            source_id="ithome_rss",
            source_name="IT之家",
            language="zh",
            filter_tech=True,
        )
        self.assertEqual(len(rss), 1)
        self.assertEqual(rss[0].title, "AI 推理芯片新突破")


class TopicRecommendEngineTests(unittest.TestCase):
    def setUp(self) -> None:
        clear_hot_signals_cache()

    def test_fetch_hot_signals_caches_and_handles_partial_errors(self) -> None:
        from explainer.topics import HotSignal

        def fake_fetch(source_id: str, timeout: float = 6.5):
            if source_id == "bili_hotword":
                return (
                    source_id,
                    [
                        HotSignal(
                            id="bili_1",
                            source_id="bili_hotword",
                            source_name="B站热搜",
                            title="AI 为何会失控",
                            url="https://search.bilibili.com/all?keyword=AI",
                            metric="热搜 #1",
                        )
                    ],
                    "",
                )
            return source_id, [], "TimeoutException: mock"

        with mock.patch("explainer.topics._fetch_one_source", side_effect=fake_fetch) as m:
            first = fetch_hot_signals(_series("counterintuitive-lab"))
            self.assertEqual(first["status"], "partial")
            self.assertFalse(first["cache_hit"])
            self.assertEqual(first["total_signals"], 1)
            first_calls = m.call_count

            second = fetch_hot_signals(_series("counterintuitive-lab"))
            self.assertTrue(second["cache_hit"])
            self.assertEqual(m.call_count, first_calls)

            third = fetch_hot_signals(_series("counterintuitive-lab"), force_refresh=True)
            self.assertFalse(third["cache_hit"])
            self.assertGreater(m.call_count, first_calls)

    def test_recommend_topics_grounds_citations_clamps_and_detects_duplicates(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ep_dir = Path(tmp) / "episodes"
            ep_dir.mkdir()
            (ep_dir / "ep01.json").write_text(
                json.dumps(
                    {
                        "episode_id": "ep01-chat",
                        "series_title": "反直觉科普",
                        "episode_number": "01",
                        "title": "为什么 AI 越聊越傻？聊到几十轮就开始答非所问的底层真相",
                        "scenes": [
                            {
                                "id": "s1",
                                "component": "TitleRevealScene",
                                "chapter": "01 · 开场",
                                "lines": [{"id": "l1", "text": "hello"}],
                            }
                        ],
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            captured_prompt: list[str] = []

            def fake_llm(messages, max_tokens=3600):
                captured_prompt.append(messages[-1]["content"])
                return (
                    json.dumps(
                        {
                            "analysis": {
                                "summary": "当下用户最关注长对话与 AI Agent 边界。",
                                "clusters": [
                                    {
                                        "label": "AI 失控与幻觉",
                                        "heat": "high",
                                        "signal_count": 3,
                                        "insight": "用反直觉破案切入。",
                                    }
                                ],
                            },
                            "topics": [
                                {
                                    "title": "AI 真的会违抗人类吗？拆解失控背后的奖励黑客",
                                    "hook": "你以为 AI 变聪明了，其实它学会了作弊。",
                                    "category": "hot_trend",
                                    "viral_score": 115,
                                    "trend_score": 92,
                                    "score_breakdown": {
                                        "curiosity": 96,
                                        "utility": 80,
                                        "timeliness": 95,
                                        "competition_gap": 84,
                                    },
                                    "why_viral": "蹭热搜又带反差。",
                                    "trend_signal": "关联 B站热搜 #1。",
                                    "signal_ids": ["bili_1", "fake_hallucinated_id"],
                                    "repo_url": "not-a-github-url",
                                    "prompt": "从奖励黑客切入拆解 AI 偏离任务真相",
                                    "recommended_duration_sec": 195,
                                    "tags": ["AI热搜", "奖励黑客", "反直觉", "多余标签"],
                                },
                                {
                                    "title": "假装热点的常青题",
                                    "hook": "其实没有绑定实时信号。",
                                    "category": "hot_trend",
                                    "viral_score": 82,
                                    "trend_score": 99,
                                    "score_breakdown": {
                                        "curiosity": 80,
                                        "utility": 80,
                                        "timeliness": 95,
                                        "competition_gap": 70,
                                    },
                                    "why_viral": "稳定需求。",
                                    "trend_signal": "",
                                    "signal_ids": ["nonexistent_url_id"],
                                    "prompt": "讲解缓存原理",
                                    "recommended_duration_sec": 120,
                                    "tags": ["缓存"],
                                },
                                {
                                    "title": "为什么 AI 越聊越傻？聊到几十轮就答非所问",
                                    "hook": "重复测试",
                                    "category": "contrarian",
                                    "viral_score": 95,
                                    "trend_score": 85,
                                    "prompt": "重复题",
                                    "recommended_duration_sec": 180,
                                    "tags": [],
                                },
                            ],
                        },
                        ensure_ascii=False,
                    ),
                    "mock-model-v1",
                )

            signals_bundle = {
                "profile": "counterintuitive",
                "status": "live",
                "fetched_at": "2026-12-21T17:30:00+08:00",
                "cache_hit": False,
                "total_signals": 1,
                "source_stats": [
                    {"id": "bili_hotword", "name": "B站热搜", "count": 1, "status": "ok", "error": ""}
                ],
                "signals": [
                    {
                        "id": "bili_1",
                        "source_id": "bili_hotword",
                        "source_name": "B站热搜",
                        "title": "AI 偏离任务发展情感会失控吗",
                        "url": "https://search.bilibili.com/all?keyword=AI",
                        "metric": "热搜 #1",
                        "summary": "B站站内热搜",
                    }
                ],
            }

            result = recommend_topics(
                episodes_dir=ep_dir,
                series=_series("counterintuitive-lab"),
                focus="AI 失控",
                strategy="trending",
                count=5,
                exclude_titles=["已看过的老选题"],
                llm_fn=fake_llm,
                signals_payload=signals_bundle,
            )

            self.assertIn("已看过的老选题", captured_prompt[0])
            self.assertIn("为什么 AI 越聊越傻", captured_prompt[0])
            self.assertEqual(result["model"], "mock-model-v1")
            self.assertEqual(len(result["topics"]), 3)

            top = result["topics"][0]
            self.assertEqual(top["viral_score"], 100)  # clamped
            self.assertEqual(top["recommended_duration_sec"], 180)  # snapped
            self.assertEqual(len(top["sources"]), 1)  # hallucinated ID stripped
            self.assertEqual(top["sources"][0]["id"], "bili_1")
            self.assertEqual(top["repo_url"], "")  # invalid repo URL stripped
            self.assertEqual(len(top["tags"]), 3)
            self.assertFalse(top["already_covered"])

            ungrounded = result["topics"][1]
            self.assertEqual(ungrounded["category"], "viral_evergreen")  # downgraded
            self.assertLessEqual(ungrounded["trend_score"], 68)  # capped

            dup = result["topics"][-1]
            self.assertTrue(dup["already_covered"])  # pushed to bottom

    def test_english_series_detection_and_repo_enrichment(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ep_dir = Path(tmp)
            captured: list[str] = []

            def fake_llm(messages, max_tokens=3600):
                captured.append(messages[0]["content"])
                return (
                    json.dumps(
                        {
                            "analysis": {"summary": "Strong open-source momentum.", "clusters": []},
                            "topics": [
                                {
                                    "title": "Why LocalSend Beats AirDrop Across Platforms",
                                    "hook": "Stop paying for cloud transfers over local Wi-Fi.",
                                    "category": "tool_pick",
                                    "viral_score": 89,
                                    "trend_score": 84,
                                    "signal_ids": ["gh_abc"],
                                    "prompt": "Break down LocalSend architecture and privacy advantages",
                                    "recommended_duration_sec": 180,
                                    "tags": ["OSS", "Privacy"],
                                }
                            ],
                        }
                    ),
                    "mock-en",
                )

            bundle = {
                "profile": "general_en",
                "status": "live",
                "fetched_at": "2026-12-21T17:30:00+08:00",
                "cache_hit": False,
                "total_signals": 1,
                "source_stats": [],
                "signals": [
                    {
                        "id": "gh_abc",
                        "source_id": "github_breakout",
                        "source_name": "GitHub 飙升",
                        "title": "localsend/localsend: Cross-platform AirDrop alternative",
                        "url": "https://github.com/localsend/localsend",
                        "metric": "★ 58.4k · Dart",
                        "repo_full_name": "localsend/localsend",
                        "repo_stars": 58400,
                        "repo_language": "Dart",
                    }
                ],
            }

            res = recommend_topics(
                episodes_dir=ep_dir,
                series=_series("ai-blackbox-en"),
                llm_fn=fake_llm,
                signals_payload=bundle,
            )
            self.assertEqual(res["language"], "en")
            self.assertIn("English", captured[0])
            self.assertEqual(res["topics"][0]["repo_url"], "https://github.com/localsend/localsend")
            self.assertEqual(res["topics"][0]["repo_stars"], 58400)


class TopicRadarApiTests(unittest.TestCase):
    def setUp(self) -> None:
        clear_hot_signals_cache()

    def test_topic_endpoints_and_guards(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            news_root = root / "news"
            ep_dir = root / "episodes"
            out_dir = root / "out"
            news_root.mkdir()
            ep_dir.mkdir()
            out_dir.mkdir()

            app = create_app(
                news_root,
                explainer_episodes_dir=ep_dir,
                explainer_output_dir=out_dir,
            )
            client = TestClient(app)
            hdr = {"X-Editor": "studio"}

            # Missing X-Editor rejected
            self.assertEqual(
                client.post("/api/explainer/topics/recommend", json={"series_id": "ai-blackbox"}).status_code,
                403,
            )

            # Unknown series returns 404
            self.assertEqual(
                client.get("/api/explainer/topics/signals?series_id=does-not-exist").status_code,
                404,
            )

            # Signals endpoint returns mocked payload
            with mock.patch(
                "explainer.web_api.fetch_hot_signals",
                return_value={
                    "profile": "counterintuitive",
                    "status": "live",
                    "fetched_at": "2026-12-21T17:30:00+08:00",
                    "cache_hit": False,
                    "total_signals": 0,
                    "source_stats": [],
                    "signals": [],
                },
            ):
                sig_res = client.get("/api/explainer/topics/signals?series_id=counterintuitive-lab")
                self.assertEqual(sig_res.status_code, 200)
                self.assertEqual(sig_res.json()["profile"], "counterintuitive")

            # Missing LLM key returns 422
            with mock.patch("explainer.web_api.llm_status", return_value={"ready": False}):
                res_422 = client.post(
                    "/api/explainer/topics/recommend",
                    headers=hdr,
                    json={"series_id": "counterintuitive-lab"},
                )
                self.assertEqual(res_422.status_code, 422)

            # Valid recommendation returns 200
            with (
                mock.patch("explainer.web_api.llm_status", return_value={"ready": True}),
                mock.patch(
                    "explainer.web_api.recommend_topics",
                    return_value={
                        "series_id": "counterintuitive-lab",
                        "series_title": "反直觉科普",
                        "language": "zh",
                        "strategy": "balanced",
                        "focus": "",
                        "generated_at": "2026-12-21T17:30:00+08:00",
                        "model": "mock",
                        "signals_status": "live",
                        "signals_fetched_at": "2026-12-21T17:30:00+08:00",
                        "cache_hit": False,
                        "total_signals": 0,
                        "source_stats": [],
                        "signals": [],
                        "analysis": {"summary": "ok", "clusters": []},
                        "topics": [],
                        "existing_titles_count": 0,
                    },
                ),
            ):
                ok = client.post(
                    "/api/explainer/topics/recommend",
                    headers=hdr,
                    json={"series_id": "counterintuitive-lab", "strategy": "balanced"},
                )
                self.assertEqual(ok.status_code, 200)
                self.assertEqual(ok.json()["series_id"], "counterintuitive-lab")
