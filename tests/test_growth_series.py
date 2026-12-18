"""Tests for built-in Bilibili growth series: Counterintuitive Science & Open-Source Alternatives."""

from __future__ import annotations

import json
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

from batch_models import BatchItemTemplate, builtin_plan_templates
from batch_runner import BatchExecutionContext, execute_step
from explainer.bilibili import build_explainer_bilibili_payload
from explainer.cli import build_parser, cmd_plan
from explainer.media_director import (
    plan_fallback_media_intents,
    upgrade_scene_to_media_showcase,
)
from explainer.planner import generate_github_repo_script, generate_script_from_prompt
from explainer.schema import ExplainerScript, SceneSpec
from explainer.series import (
    BUILTIN_SERIES,
    create_series,
    delete_series,
    load_series_catalog,
    resolve_editorial_preset,
    update_series,
)


def _sample_general_llm_reply(
    title: str = "为什么 AI 越聊越傻？长对话里的上下文腐烂真相",
    cover_headline: str = "AI 越聊越傻真相",
) -> dict:
    return {
        "title": title,
        "cover_headline": cover_headline,
        "cover_highlight": cover_headline[:4],
        "cover_badge": "反直觉科普 · 动画拆解",
        "pronunciation_map": {"AI": "A I"},
        "scenes": [
            {
                "id": "s01_hook",
                "component": "TalkingHostScene",
                "chapter": "01 · 反常识体感",
                "title": "为什么越聊越糊涂？",
                "subtitle": "长对话里的隐形注意力稀释",
                "surface": "cinema",
                "chrome": "none",
                "props": {
                    "character": "momo",
                    "eyebrow": "反直觉科普",
                    "headline": cover_headline,
                    "subhead": "明明上下文窗口越来越大，效果却越聊越差",
                    "stats": [
                        {"label": "有效召回衰减", "countTo": 40, "countSuffix": "%", "tone": "amber"}
                    ],
                },
                "lines": [
                    {
                        "id": "l1_1",
                        "text": "同样一个顶级大模型，为什么聊到第三十轮就开始胡言乱语、前后矛盾？",
                        "mood": "think",
                        "hold": 0.22,
                        "cues": [{"id": "stat_1", "match": "胡言乱语", "sfx": "wood_tick"}],
                    },
                    {
                        "id": "l1_2",
                        "text": "大多数人以为是模型突然降智，其实真相藏在注意力机制的稀释效应里。",
                        "mood": "excited",
                        "hold": 0.24,
                        "cues": [],
                    },
                ],
            },
            {
                "id": "s02_takeaway",
                "component": "TakeawaySheetScene",
                "chapter": "02 · 避坑直觉",
                "title": "普通人立刻能用的三条直觉",
                "subtitle": "换个问法，立刻恢复满血智商",
                "surface": "paper",
                "transition": "slide",
                "props": {
                    "headline": "三条长对话避坑直觉",
                    "cards": [
                        {"title": "新任务开新窗", "body": "避免无关历史稀释注意力权重"},
                        {"title": "定期做摘要", "body": "压缩关键约束再继续追问"},
                    ],
                    "footerNote": "别让历史废话拖垮你的 AI",
                },
                "lines": [
                    {
                        "id": "l2_1",
                        "text": "遇到复杂任务记得及时开新对话，或者先让它把核心需求浓缩成一份清单。",
                        "mood": "explain",
                        "hold": 0.22,
                        "cues": [{"id": "takeaway_1", "match": "开新对话", "sfx": "chime"}],
                    },
                    {
                        "id": "l2_2",
                        "text": "你平时用大模型时还遇到过哪种离谱翻车？欢迎打在评论区聊聊。",
                        "mood": "sparkle",
                        "hold": 0.24,
                        "cues": [{"id": "takeaway_2", "match": "评论区", "sfx": "sparkle"}],
                    },
                ],
            },
        ],
    }


def _sample_oss_dossier(full_name: str = "localsend/localsend", language: str = "Dart") -> dict:
    owner, repo = full_name.split("/", 1)
    return {
        "schema_version": 1,
        "captured_at": "2026-12-18T18:00:00+08:00",
        "repo": {
            "owner": owner,
            "name": repo,
            "full_name": full_name,
            "url": f"https://github.com/{full_name}",
            "homepage": "https://localsend.org",
            "description": "An open-source cross-platform alternative to AirDrop",
            "stars": 58400,
            "forks": 3100,
            "open_issues": 120,
            "language": language,
            "languages_top": [{"name": language, "pct": 91.5}],
            "license": "MIT",
            "topics": ["airdrop", "cross-platform", "file-sharing"],
            "latest_release": "v1.16.1",
            "default_branch": "main",
        },
        "tree": [
            {"path": "app", "type": "dir"},
            {"path": "common", "type": "dir"},
            {"path": "README.md", "type": "file"},
        ],
        "manifest": {"name": "pubspec.yaml", "dependencies": ["flutter", "rhttp"]},
        "readme_headings": ["LocalSend", "Download", "How it works"],
        "readme_commands": ["brew install --cask localsend", "winget install LocalSend.LocalSend"],
        "readme_excerpt": "LocalSend lets you share files to nearby devices over local Wi-Fi without cloud uploads.",
        "media_assets": [
            {
                "kind": "readme_image",
                "caption": "LocalSend UI preview",
                "remotion_path": "episode_media/gh01-localsend/readme_01.png",
            }
        ],
    }


def _sample_oss_github_reply(
    title: str = "传文件还在充网盘会员？这款 5.8 万 Star 免费神器全平台秒传",
    cover_headline: str = "告别网盘传文件会员",
) -> dict:
    return {
        "title": title,
        "cover_headline": cover_headline,
        "cover_highlight": "免费平替",
        "cover_badge": "开源平替 · localsend/localsend",
        "pronunciation_map": {"Wi-Fi": "Wi Fi"},
        "scenes": [
            {
                "id": "s01_hero",
                "component": "RepoHeroScene",
                "chapter": "01 · 痛点引入与项目亮相",
                "title": "传个大文件为什么还要充会员？",
                "subtitle": "5.8 万 Star 开源免费局域网秒传神器",
                "props": {
                    "fullName": "localsend/localsend",
                    "stars": 58400,
                    "forks": 3100,
                    "language": "Dart",
                    "license": "MIT",
                    "tagline": "跨平台免费局域网传输，零广告无云端限速",
                    "highlights": ["全平台互通", "局域网直连不限速", "MIT 开源免费"],
                },
                "lines": [
                    {
                        "id": "l1_1",
                        "text": "手机和电脑互传大视频，微信压画质、网盘限速充会员，其实早就有免费开源平替。",
                        "cues": [{"id": "hero_stats", "match": "免费开源平替", "sfx": "wood_tick"}],
                    }
                ],
            },
            {
                "id": "s02_compare",
                "component": "CompareMatrixScene",
                "chapter": "02 · 收费方案对比",
                "title": "商业传文件工具 vs LocalSend",
                "subtitle": "价格、速度与隐私正面 PK",
                "props": {
                    "leftLabel": "常见网盘 / 商业工具",
                    "rightLabel": "LocalSend（开源平替）",
                    "rows": [
                        {
                            "cue": "row_1",
                            "dimension": "费用与广告",
                            "left": "限速弹广告，年费数百元",
                            "right": "MIT 协议永久免费无广告",
                            "winner": "right",
                        },
                        {
                            "cue": "row_2",
                            "dimension": "传输隐私",
                            "left": "文件经第三方云端中转",
                            "right": "纯局域网加密直连，不上传云端",
                            "winner": "right",
                        },
                    ],
                },
                "lines": [
                    {
                        "id": "l2_1",
                        "text": "对比商业网盘，LocalSend 直接走本地局域网加密传输，不花一分钱也不限速。",
                        "cues": [{"id": "row_1", "match": "局域网加密传输", "sfx": "stamp_hit"}],
                    }
                ],
            },
            {
                "id": "s03_takeaway",
                "component": "TakeawaySheetScene",
                "chapter": "03 · 抄作业总结",
                "title": "适不适合你？",
                "subtitle": "跨设备办公党闭眼冲",
                "props": {
                    "headline": "LocalSend 抄作业清单",
                    "cards": [
                        {"title": "适用人群", "body": "Windows / Mac / 手机混用用户"},
                        {"title": "使用前提", "body": "双方设备连在同一个局域网下"},
                    ],
                    "footerNote": "仓库地址已放简介区，点赞收藏防走丢",
                },
                "lines": [
                    {
                        "id": "l3_1",
                        "text": "仓库地址放在视频简介区，建议先点赞收藏防走丢，你还想找哪款收费软件的开源平替？评论区聊聊。",
                        "cues": [{"id": "takeaway_1", "match": "简介区", "sfx": "chime"}],
                    }
                ],
            },
        ],
    }


class GrowthSeriesCatalogTests(unittest.TestCase):
    def test_builtin_series_includes_counterintuitive_and_oss_alternatives(self) -> None:
        by_id = {s.id: s for s in BUILTIN_SERIES}
        self.assertIn("counterintuitive-lab", by_id)
        self.assertEqual(by_id["counterintuitive-lab"].title, "反直觉科普")
        self.assertEqual(by_id["counterintuitive-lab"].kind, "general")
        self.assertEqual(by_id["counterintuitive-lab"].editorial_preset, "counterintuitive")
        self.assertTrue(by_id["counterintuitive-lab"].builtin)

        self.assertIn("oss-alternatives", by_id)
        self.assertEqual(by_id["oss-alternatives"].title, "开源平替")
        self.assertEqual(by_id["oss-alternatives"].kind, "general")
        self.assertEqual(by_id["oss-alternatives"].editorial_preset, "oss_alt")
        self.assertTrue(by_id["oss-alternatives"].builtin)

    def test_resolve_editorial_preset_by_series_id_and_title(self) -> None:
        self.assertEqual(resolve_editorial_preset(series_id="counterintuitive-lab"), "counterintuitive")
        self.assertEqual(resolve_editorial_preset(series_id="oss-alternatives"), "oss_alt")
        self.assertEqual(resolve_editorial_preset(series_title="反直觉科普"), "counterintuitive")
        self.assertEqual(resolve_editorial_preset(series_title="反常识科技真相"), "counterintuitive")
        self.assertEqual(resolve_editorial_preset(series_title="开源平替"), "oss_alt")
        self.assertEqual(resolve_editorial_preset(series_title="打工人开源平替神器"), "oss_alt")
        self.assertEqual(resolve_editorial_preset(series_title="AI 黑盒手记"), "default")
        self.assertEqual(resolve_editorial_preset(series_title="3分钟开源拆解"), "default")

    def test_create_update_and_delete_guards_persist_editorial_preset_and_studio_defaults(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ep_dir = Path(tmp) / "episodes"
            out_dir = Path(tmp) / "out"
            ep_dir.mkdir(parents=True)
            out_dir.mkdir(parents=True)

            created = create_series(
                ep_dir,
                out_dir,
                {
                    "title": "数码怪现象",
                    "kind": "general",
                    "editorial_preset": "counterintuitive",
                    "accent": "#ff3b30",
                    "default_visual_style": "classic",
                    "default_studio_character": "momo",
                    "default_studio_mascot": False,
                    "default_studio_transitions": False,
                },
            )
            self.assertEqual(created.editorial_preset, "counterintuitive")
            self.assertEqual(created.default_visual_style, "classic")
            self.assertFalse(created.default_studio_mascot)

            reloaded = {s.id: s for s in load_series_catalog(ep_dir, out_dir)}
            self.assertIn(created.id, reloaded)
            self.assertEqual(reloaded[created.id].editorial_preset, "counterintuitive")
            self.assertEqual(reloaded[created.id].default_visual_style, "classic")

            updated, count = update_series(
                ep_dir,
                out_dir,
                created.id,
                {"editorial_preset": "oss_alt", "default_visual_style": "studio", "default_studio_mascot": True},
            )
            self.assertEqual(count, 0)
            self.assertEqual(updated.editorial_preset, "oss_alt")
            self.assertEqual(updated.default_visual_style, "studio")
            self.assertTrue(updated.default_studio_mascot)

            with self.assertRaises(ValueError):
                create_series(ep_dir, out_dir, {"title": "非法预设", "editorial_preset": "unknown"})

            with self.assertRaises(ValueError):
                delete_series(ep_dir, out_dir, "counterintuitive-lab")
            with self.assertRaises(ValueError):
                delete_series(ep_dir, out_dir, "oss-alternatives")


class GrowthPlannerPromptTests(unittest.TestCase):
    def test_counterintuitive_prompt_injects_hook_and_anti_academic_rules(self) -> None:
        captured_messages: list[dict[str, str]] = []

        def fake_llm(msgs: list[dict[str, str]], **kw):
            captured_messages.extend(msgs)
            return json.dumps(_sample_general_llm_reply(), ensure_ascii=False), "mock-model"

        script, report = generate_script_from_prompt(
            "为什么 AI 越聊越傻？",
            episode_id="ep01-context-rot",
            episode_number="01",
            series_title="反直觉科普",
            target_duration_sec=40,
            llm_fn=fake_llm,
        )
        self.assertTrue(report["ok"], report)
        self.assertEqual(script.series_title, "反直觉科普")
        sys_prompt = captured_messages[0]["content"]
        self.assertIn("反直觉科普", sys_prompt)
        self.assertIn("黄金前 5 秒铁律", sys_prompt)
        self.assertIn("去学术词条化破案结构", sys_prompt)
        self.assertIn("6~12 个汉字", sys_prompt)

    def test_oss_alt_roundup_prompt_injects_paid_vs_oss_rules(self) -> None:
        captured_messages: list[dict[str, str]] = []

        def fake_llm(msgs: list[dict[str, str]], **kw):
            captured_messages.extend(msgs)
            return (
                json.dumps(
                    _sample_general_llm_reply(
                        title="告别收费会员！这 5 个免费开源平替直接省下一年软件费",
                        cover_headline="告别收费软件会员",
                    ),
                    ensure_ascii=False,
                ),
                "mock-model",
            )

        script, report = generate_script_from_prompt(
            "5 款平替收费 PDF 和网盘的开源神器",
            episode_id="ep01-oss-pack",
            episode_number="01",
            series_title="开源平替",
            target_duration_sec=40,
            llm_fn=fake_llm,
        )
        self.assertTrue(report["ok"], report)
        self.assertEqual(script.series_title, "开源平替")
        sys_prompt = captured_messages[0]["content"]
        self.assertIn("开源平替专题/合集", sys_prompt)
        self.assertIn("抄作业清单", sys_prompt)

    def test_oss_alt_single_github_repo_prompt_and_fact_grounding(self) -> None:
        captured_messages: list[dict[str, str]] = []
        dossier = _sample_oss_dossier()

        def fake_llm(msgs: list[dict[str, str]], **kw):
            captured_messages.extend(msgs)
            return json.dumps(_sample_oss_github_reply(), ensure_ascii=False), "mock-model"

        script, report = generate_github_repo_script(
            dossier,
            episode_id="gh01-localsend",
            episode_number="01",
            series_title="开源平替",
            target_duration_sec=45,
            llm_fn=fake_llm,
        )
        self.assertTrue(report["ok"], report)
        self.assertEqual(script.series_title, "开源平替")
        self.assertIsNotNone(script.source_repo)
        assert script.source_repo is not None
        self.assertEqual(script.source_repo.full_name, "localsend/localsend")
        self.assertEqual(script.source_repo.stars, 58400)
        sys_prompt = captured_messages[0]["content"]
        self.assertIn("开源平替单品拆解", sys_prompt)
        self.assertIn("商业收费软件 vs 这款开源平替", sys_prompt)

    def test_default_series_does_not_leak_growth_preset_instructions(self) -> None:
        captured_messages: list[dict[str, str]] = []

        def fake_llm(msgs: list[dict[str, str]], **kw):
            captured_messages.extend(msgs)
            return json.dumps(_sample_general_llm_reply(), ensure_ascii=False), "mock-model"

        generate_script_from_prompt(
            "解释注意力机制",
            episode_id="ep99-attn",
            episode_number="99",
            series_title="AI 黑盒手记",
            target_duration_sec=40,
            llm_fn=fake_llm,
        )
        sys_prompt = captured_messages[0]["content"]
        self.assertNotIn("去学术词条化破案结构", sys_prompt)
        self.assertNotIn("开源平替专题/合集", sys_prompt)

    def test_counterintuitive_self_corrects_weak_opening_and_long_cover_headline(self) -> None:
        weak = _sample_general_llm_reply(
            cover_headline="这是一条故意写得很长很长超过十四个字会被手机折行的封面主标题",
        )
        weak["scenes"][0]["lines"][0]["text"] = "你有没有遇到过这种事：模型聊到三十轮突然胡言乱语？"
        strong = _sample_general_llm_reply(cover_headline="AI 越聊越傻？")
        replies = iter(
            [
                (json.dumps(weak, ensure_ascii=False), "mock-model"),
                (json.dumps(strong, ensure_ascii=False), "mock-model"),
            ]
        )
        seen_feedback: list[str] = []

        def fake_llm(msgs: list[dict[str, str]], **kw):
            if len(msgs) > 2:
                seen_feedback.append(msgs[-1]["content"])
            return next(replies)

        script, report = generate_script_from_prompt(
            "为什么 AI 越聊越傻？",
            episode_id="ep02-retry-hook",
            episode_number="02",
            series_title="反直觉科普",
            target_duration_sec=20,
            llm_fn=fake_llm,
        )
        self.assertTrue(report["ok"], report)
        self.assertEqual(len(seen_feedback), 1)
        self.assertIn("平淡铺垫开场", seen_feedback[0])
        self.assertIn("封面主标题", seen_feedback[0])
        self.assertEqual(script.cover_headline, "AI 越聊越傻？")
        self.assertFalse(script.scenes[0].lines[0].text.startswith("你有没有"))

    def test_media_upgrade_strips_stale_chart_jargon_and_avoids_axis_scenes(self) -> None:
        stale_scene = SceneSpec.model_validate(
            {
                "id": "s04_data",
                "component": "ThreeDMetricScene",
                "chapter": "04 · 数据反差",
                "title": "对话轮数越多，召回率掉得越狠",
                "subtitle": "把丑话摆在 3D 柱阵里，一眼看清衰减",
                "props": {"mode": "ranking", "bars": [{"label": "5轮", "value": 95}]},
                "lines": [
                    {"id": "l1", "text": "横轴是对话轮数，纵轴是模型召回率。", "cues": []},
                    {"id": "l2", "text": "前五轮对最初要求的遵守率能稳定在九成以上。", "cues": []},
                ],
            }
        )
        upgraded = upgrade_scene_to_media_showcase(
            stale_scene,
            {
                "imageFile": "episode_media/ep01/paper.png",
                "caption": "Lost in the Middle: How Language Models Use Long Contexts",
            },
        )
        self.assertEqual(upgraded.component, "MediaShowcaseScene")
        self.assertNotIn("3D 柱阵", upgraded.subtitle)
        self.assertNotIn("3D 柱阵", upgraded.props["calloutBody"])
        self.assertFalse(any("3D 柱阵" in b or "横轴" in b for b in upgraded.props["fallbackBullets"]))

        # Fallback intent planner avoids hijacking chart-axis ThreeDMetricScene when other scenes exist
        script, _ = generate_script_from_prompt(
            "测试",
            episode_id="ep03-axis",
            episode_number="03",
            series_title="反直觉科普",
            target_duration_sec=40,
            llm_fn=lambda msgs, **kw: (json.dumps(_sample_general_llm_reply(), ensure_ascii=False), "mock"),
        )
        paper_scene = SceneSpec.model_validate(
            {
                "id": "s03_paper",
                "component": "ScrapbookDeskScene",
                "chapter": "03 · 研究脉络",
                "title": "2023 年斯坦福论文揭示长文盲区",
                "subtitle": "Lost in the Middle 提出 U 型曲线",
                "props": {"stops": [{"id": "st1", "year": "2023", "title": "论文发表", "body": "U 型曲线"}]},
                "lines": [{"id": "l1", "text": "2023 年这篇 arXiv 论文把长文衰减摆上台面。", "cues": []}],
            }
        )
        combo = script.model_copy(
            update={"scenes": [script.scenes[0], paper_scene, stale_scene, script.scenes[1]]}
        )
        with mock.patch("explainer.media_director.llm_client.resolve_llm_config", return_value={"ready": False}):
            intents = plan_fallback_media_intents(combo, max_scenes=1)
        self.assertIn("s03_paper", intents)
        self.assertNotIn("s04_data", intents)


class GrowthBilibiliPackagingTests(unittest.TestCase):
    def _build_payload_for(self, script: ExplainerScript) -> dict:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ep_out = root / script.episode_id
            ep_out.mkdir(parents=True)
            (ep_out / f"{script.episode_id}.mp4").write_bytes(b"\x00\x00\x00\x20ftypmp42" + b"0" * 512)
            return build_explainer_bilibili_payload(script, ep_out, root)

    def test_counterintuitive_puts_hook_first_and_uses_growth_tags(self) -> None:
        script, _ = generate_script_from_prompt(
            "为什么 AI 越聊越傻",
            episode_id="ep01-ci",
            episode_number="01",
            series_title="反直觉科普",
            target_duration_sec=40,
            llm_fn=lambda msgs, **kw: (json.dumps(_sample_general_llm_reply(), ensure_ascii=False), "mock"),
        )
        payload = self._build_payload_for(script)
        self.assertTrue(payload["title"].startswith("为什么 AI 越聊越傻？"))
        self.assertTrue(payload["title"].endswith("｜反直觉科普"))
        self.assertNotIn("【反直觉科普", payload["title"])
        self.assertIn("反直觉科普", payload["tags"])
        self.assertIn("科学科普", payload["tags"])

    def test_oss_alt_single_repo_and_roundup_titles_and_tags(self) -> None:
        # Single GitHub repo in 开源平替
        gh_script, _ = generate_github_repo_script(
            _sample_oss_dossier(),
            episode_id="gh01-localsend",
            episode_number="01",
            series_title="开源平替",
            target_duration_sec=45,
            llm_fn=lambda msgs, **kw: (json.dumps(_sample_oss_github_reply(), ensure_ascii=False), "mock"),
        )
        gh_payload = self._build_payload_for(gh_script)
        self.assertTrue(gh_payload["title"].startswith("传文件还在充网盘会员？"))
        self.assertTrue(gh_payload["title"].endswith("｜开源平替"))
        self.assertIn("https://github.com/localsend/localsend", gh_payload["desc"])
        self.assertIn("开源平替", gh_payload["tags"])
        self.assertIn("GitHub", gh_payload["tags"])
        self.assertIn("免费软件", gh_payload["tags"])
        self.assertIn("Dart", gh_payload["tags"])

        # Roundup without source_repo where title already mentions 开源平替 (no duplicate suffix)
        roundup_script, _ = generate_script_from_prompt(
            "5 款开源平替神器",
            episode_id="ep02-oss-roundup",
            episode_number="02",
            series_title="开源平替",
            target_duration_sec=40,
            llm_fn=lambda msgs, **kw: (
                json.dumps(
                    _sample_general_llm_reply(
                        title="告别收费会员！5 个免费开源平替直接干翻流氓软件",
                        cover_headline="5个免费开源平替",
                    ),
                    ensure_ascii=False,
                ),
                "mock",
            ),
        )
        roundup_payload = self._build_payload_for(roundup_script)
        self.assertEqual(roundup_payload["title"], "告别收费会员！5 个免费开源平替直接干翻流氓软件")
        self.assertIn("开源平替", roundup_payload["tags"])
        self.assertIn("免费软件", roundup_payload["tags"])

    def test_default_series_keeps_legacy_bracket_prefix(self) -> None:
        script, _ = generate_script_from_prompt(
            "解释 KV Cache",
            episode_id="ep02-kv",
            episode_number="02",
            series_title="AI 黑盒手记",
            target_duration_sec=40,
            llm_fn=lambda msgs, **kw: (json.dumps(_sample_general_llm_reply(), ensure_ascii=False), "mock"),
        )
        payload = self._build_payload_for(script)
        self.assertTrue(payload["title"].startswith("【AI 黑盒手记 EP02】"))


class GrowthWebApiCliAndBatchTests(unittest.TestCase):
    def test_web_api_series_and_dual_mode_generation_for_growth_columns(self) -> None:
        from fastapi.testclient import TestClient

        from local_editor import create_app

        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            news_root = tmp_root / "news"
            ep_dir = tmp_root / "episodes"
            out_dir = tmp_root / "explainer_out"
            ep_dir.mkdir(parents=True)
            out_dir.mkdir(parents=True)

            app = create_app(
                news_root,
                explainer_episodes_dir=ep_dir,
                explainer_output_dir=out_dir,
            )
            client = TestClient(app)
            hdr = {"X-Editor": "studio"}

            # 1. GET /api/explainer/series exposes both new built-in series & presets
            series_list = client.get("/api/explainer/series").json()["series"]
            by_id = {s["id"]: s for s in series_list}
            self.assertEqual(by_id["counterintuitive-lab"]["editorial_preset"], "counterintuitive")
            self.assertEqual(by_id["oss-alternatives"]["editorial_preset"], "oss_alt")

            # Built-in delete guards return 422
            self.assertEqual(
                client.delete("/api/explainer/series/counterintuitive-lab", headers=hdr).status_code,
                422,
            )
            self.assertEqual(
                client.delete("/api/explainer/series/oss-alternatives", headers=hdr).status_code,
                422,
            )

            # 2. Generate in counterintuitive-lab
            captured_sys_prompts: list[str] = []

            def fake_complete_json(msgs, **kw):
                captured_sys_prompts.append(msgs[0]["content"])
                if "开源平替单品拆解" in msgs[0]["content"]:
                    return json.dumps(_sample_oss_github_reply(), ensure_ascii=False), "mock-gpt"
                return json.dumps(_sample_general_llm_reply(), ensure_ascii=False), "mock-gpt"

            def wait_done(job_id: str) -> dict:
                for _ in range(50):
                    jr = client.get(f"/api/explainer/jobs/{job_id}").json()
                    if jr["state"] in ("done", "failed"):
                        return jr
                    time.sleep(0.05)
                self.fail(f"Job {job_id} did not finish in time")

            with (
                mock.patch(
                    "explainer.web_api.llm_status",
                    return_value={"ready": True, "provider": "openai", "model": "mock-gpt", "is_local": False},
                ),
                mock.patch("explainer.planner.llm_client.complete_json", side_effect=fake_complete_json),
                mock.patch("explainer.web_api.fetch_github_dossier", return_value=_sample_oss_dossier()) as mock_fetch,
            ):
                # Counterintuitive episode
                r_ci = client.post(
                    "/api/explainer/generate",
                    headers=hdr,
                    json={
                        "prompt": "为什么微信轻松占掉手机 80G 空间？",
                        "series_id": "counterintuitive-lab",
                        "mode": "new",
                        "target_duration_sec": 40,
                        "auto_source_media": False,
                        "auto_build": False,
                    },
                )
                self.assertEqual(r_ci.status_code, 200, r_ci.text)
                j_ci = wait_done(r_ci.json()["job_id"])
                self.assertEqual(j_ci["state"], "done", j_ci.get("error"))
                self.assertEqual(j_ci["series_title"], "反直觉科普")
                self.assertEqual(j_ci["episode_number"], "01")

                # OSS Alternatives roundup mode (no GitHub URL required!)
                r_oss_roundup = client.post(
                    "/api/explainer/generate",
                    headers=hdr,
                    json={
                        "prompt": "5 款平替 Adobe 和商业网盘的开源神器",
                        "series_id": "oss-alternatives",
                        "mode": "new",
                        "target_duration_sec": 40,
                        "auto_source_media": False,
                        "auto_build": False,
                    },
                )
                self.assertEqual(r_oss_roundup.status_code, 200, r_oss_roundup.text)
                j_roundup = wait_done(r_oss_roundup.json()["job_id"])
                self.assertEqual(j_roundup["state"], "done", j_roundup.get("error"))
                self.assertEqual(j_roundup["series_title"], "开源平替")
                self.assertEqual(j_roundup["episode_number"], "01")
                self.assertEqual(mock_fetch.call_count, 0)

                # OSS Alternatives single-repo mode (with GitHub URL -> sequential EP02 + dossier ingest)
                r_oss_repo = client.post(
                    "/api/explainer/generate",
                    headers=hdr,
                    json={
                        "prompt": "重点对比网盘限速痛点",
                        "repo_url": "https://github.com/localsend/localsend",
                        "series_id": "oss-alternatives",
                        "mode": "new",
                        "target_duration_sec": 45,
                        "auto_source_media": False,
                        "auto_build": False,
                    },
                )
                self.assertEqual(r_oss_repo.status_code, 200, r_oss_repo.text)
                j_repo = wait_done(r_oss_repo.json()["job_id"])
                self.assertEqual(j_repo["state"], "done", j_repo.get("error"))
                self.assertEqual(j_repo["series_title"], "开源平替")
                self.assertEqual(j_repo["episode_number"], "02")
                self.assertEqual(mock_fetch.call_count, 1)

                ep_repo = client.get(f"/api/explainer/episodes/{j_repo['episode_id']}").json()
                self.assertEqual(ep_repo["script"]["source_repo"]["full_name"], "localsend/localsend")

                # Per-episode editorial_preset override inside default ai-blackbox series
                r_override = client.post(
                    "/api/explainer/generate",
                    headers=hdr,
                    json={
                        "prompt": "为什么 GPU 显存总是不够用？",
                        "series_id": "ai-blackbox",
                        "editorial_preset": "counterintuitive",
                        "mode": "new",
                        "target_duration_sec": 40,
                        "auto_source_media": False,
                        "auto_build": False,
                    },
                )
                self.assertEqual(r_override.status_code, 200, r_override.text)
                j_override = wait_done(r_override.json()["job_id"])
                self.assertEqual(j_override["state"], "done", j_override.get("error"))
                self.assertEqual(j_override["series_title"], "AI 黑盒手记")

            self.assertGreaterEqual(sum("反直觉科普" in p for p in captured_sys_prompts), 2)
            self.assertTrue(any("开源平替专题/合集" in p for p in captured_sys_prompts))
            self.assertTrue(any("开源平替单品拆解" in p for p in captured_sys_prompts))

    def test_cli_plan_supports_preset_and_series_scoped_numbering(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ep_dir = Path(tmp) / "episodes"
            parser = build_parser()
            args = parser.parse_args(
                [
                    "plan",
                    "为什么 1080P 视频会发糊",
                    "--series-title",
                    "反直觉科普",
                    "--preset",
                    "counterintuitive",
                    "--duration",
                    "40",
                    "--episodes-dir",
                    str(ep_dir),
                ]
            )
            captured: list[str] = []

            def fake_llm(msgs, **kw):
                captured.append(msgs[0]["content"])
                return json.dumps(_sample_general_llm_reply(), ensure_ascii=False), "mock-gpt"

            with mock.patch("explainer.planner.llm_client.complete_json", side_effect=fake_llm):
                rc = cmd_plan(args)
            self.assertEqual(rc, 0)
            files = list(ep_dir.glob("*.json"))
            self.assertEqual(len(files), 1)
            saved = json.loads(files[0].read_text(encoding="utf-8"))
            self.assertEqual(saved["series_title"], "反直觉科普")
            self.assertEqual(saved["episode_number"], "01")
            self.assertTrue(any("反直觉科普" in c for c in captured))

    def test_batch_template_and_runner_route_growth_presets(self) -> None:
        templates = {t["id"]: t for t in builtin_plan_templates()}
        self.assertIn("tpl_bili_growth_explainers", templates)
        series_ids = [it["series_id"] for it in templates["tpl_bili_growth_explainers"]["items"]]
        self.assertEqual(series_ids, ["counterintuitive-lab", "oss-alternatives"])

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ep_dir = root / "episodes"
            out_dir = root / "explainer_out"
            ctx = BatchExecutionContext(
                {
                    "default_root": str(root / "news"),
                    "explainer_episodes_dir": str(ep_dir),
                    "explainer_output_dir": str(out_dir),
                }
            )
            captured: list[str] = []

            def fake_llm(msgs, **kw):
                captured.append(msgs[0]["content"])
                if "开源平替单品拆解" in msgs[0]["content"]:
                    return json.dumps(_sample_oss_github_reply(), ensure_ascii=False), "mock-gpt"
                return json.dumps(_sample_general_llm_reply(), ensure_ascii=False), "mock-gpt"

            ci_cfg = BatchItemTemplate(
                id="it_ci_1",
                task_type="explainer_generate",
                label="反直觉科普测试",
                prompt="为什么 1TB 硬盘插上电脑只有 931GB？",
                series_id="counterintuitive-lab",
                target_duration_sec=40,
                auto_source_media=False,
                auto_build=False,
            ).model_dump()

            oss_cfg = BatchItemTemplate(
                id="it_oss_1",
                task_type="explainer_generate",
                label="开源平替单品测试",
                prompt="重点对比网盘传文件限速痛点",
                repo_url="https://github.com/localsend/localsend",
                series_id="oss-alternatives",
                target_duration_sec=45,
                auto_source_media=False,
                auto_build=False,
            ).model_dump()

            with (
                mock.patch("explainer.planner.llm_client.complete_json", side_effect=fake_llm),
                mock.patch("explainer.github_ingest.fetch_github_dossier", return_value=_sample_oss_dossier()),
            ):
                res_ci = execute_step(
                    ctx,
                    {"publish_policy": {}},
                    {"task_type": "explainer_generate", "config": ci_cfg, "outputs": {}},
                    "plan_script",
                    log_fn=lambda _m: None,
                )
                res_oss = execute_step(
                    ctx,
                    {"publish_policy": {}},
                    {"task_type": "explainer_generate", "config": oss_cfg, "outputs": {}},
                    "plan_script",
                    log_fn=lambda _m: None,
                )
            self.assertEqual(res_ci["outputs"]["series_title"], "反直觉科普")
            self.assertEqual(res_ci["outputs"]["episode_number"], "01")
            self.assertEqual(res_oss["outputs"]["series_title"], "开源平替")
            self.assertEqual(res_oss["outputs"]["episode_number"], "01")
            self.assertTrue(any("反直觉科普" in c for c in captured))
            self.assertTrue(any("开源平替单品拆解" in c for c in captured))


if __name__ == "__main__":
    unittest.main()
