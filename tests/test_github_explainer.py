"""Unit tests for the 3-minute GitHub explainer pipeline."""

from __future__ import annotations

import base64
import io
import json
import os
import subprocess
import tempfile
import time
import unittest
import unittest.mock as mock
from pathlib import Path

import httpx
from PIL import Image

from explainer.alignment import check_script
from explainer.bilibili import build_explainer_bilibili_payload
from explainer.github_ingest import (
    extract_github_repo_from_text,
    fetch_github_dossier,
    format_star_count,
    parse_github_repo_url,
)
from explainer.planner import (
    DEFAULT_GITHUB_SERIES_TITLE,
    generate_github_repo_script,
    next_episode_slot,
    revise_script_with_prompt,
)
from explainer.render import (
    build_scene_render_props,
    cover_cache_hash,
    scene_cache_hash,
    sync_episode_media_to_studio,
)
from explainer.schema import ExplainerScript


def _png_bytes(width: int, height: int, color: tuple[int, int, int] = (43, 89, 195)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buf, format="PNG")
    return buf.getvalue()


def _make_sample_dossier(*, media_path: str = "episode_media/gh01-demo/readme_visual_01.png") -> dict:
    assets = (
        [
            {
                "id": "readme_visual_01",
                "filename": "readme_visual_01.png",
                "kind": "readme_image",
                "caption": "工作台界面截图",
                "remotion_path": media_path,
            }
        ]
        if media_path
        else []
    )
    return {
        "repo": {
            "url": "https://github.com/mistbit/cuestudio",
            "full_name": "mistbit/cuestudio",
            "owner": "mistbit",
            "name": "cuestudio",
            "description": "Local-first AI video production studio.",
            "stars": 12400,
            "forks": 980,
            "language": "Python",
            "languages_top": [{"name": "Python", "pct": 72.5}, {"name": "TypeScript", "pct": 27.5}],
            "license": "MIT",
            "homepage": "https://cuestudio.dev",
            "default_branch": "main",
            "latest_release": "v0.2.0",
            "topics": ["ai-video", "remotion", "tts"],
            "captured_at": "2026-12-14T15:00:00+08:00",
        },
        "tree": ["explainer/", "explainer_studio/", "web/", "pyproject.toml"],
        "manifest": {"filename": "pyproject.toml", "excerpt": 'name = "cuestudio"'},
        "readme_headings": ["为什么是 CueStudio", "快速开始"],
        "readme_commands": [
            {"lang": "sh", "code": "git clone https://github.com/mistbit/cuestudio.git\ncd cuestudio && ./studio setup"}
        ],
        "readme_excerpt": "一句话生成生产级科普动画与新闻播报。",
        "media_assets": assets,
    }


def _make_six_act_github_reply(*, image_file: str = "episode_media/gh01-demo/readme_visual_01.png") -> dict:
    def _filler(prefix: str) -> list[dict]:
        return [
            {
                "id": f"{prefix}_{idx}",
                "text": (
                    f"在这个环节的第 {idx} 步拆解中，我们结合真实源码结构与命令行流程，"
                    "详细说明这个开源项目如何实现全本地闭环和毫秒级音画同步对齐效果。"
                ),
                "hold": 0.24,
                "cues": [],
            }
            for idx in range(1, 5)
        ]

    return {
        "title": "3 分钟看懂 CueStudio：把 AI 视频制片厂装进本地电脑",
        "cover_headline": "本地 AI 视频制片厂",
        "cover_highlight": "视频制片厂",
        "cover_badge": "3分钟拆解 mistbit/cuestudio",
        "pronunciation_map": {"CLI": "C L I"},
        "scenes": [
            {
                "id": "s01_hero",
                "component": "RepoHeroScene",
                "chapter": "01 · 痛点引入与项目亮相",
                "title": "为什么做本地 AI 视频流水线",
                "props": {
                    "fullName": "wrong/ignored",
                    "tagline": "一句话生成词级音画咬合的科普动画",
                    "stars": 1,
                    "forks": 1,
                    "highlights": ["词级音画同步", "分镜增量缓存", "B站直传"],
                },
                "lines": [
                    {
                        "id": "l1_1",
                        "text": "做技术视频最怕音画不同步，今天拆解一个一万多星的开源制片工具。",
                        "hold": 0.24,
                        "cues": [
                            {"id": "show_repo", "match": "拆解", "sfx": "wood_tick"},
                            {"id": "count_stars", "match": "一万多星", "sfx": "chime"},
                        ],
                    },
                    *_filler("l1"),
                ],
            },
            {
                "id": "s02_media",
                "component": "MediaShowcaseScene",
                "chapter": "02 · 真实效果速览",
                "title": "实拍界面与核心交互",
                "props": {
                    "imageFile": image_file,
                    "caption": "本地控制台工作台界面",
                    "calloutTitle": "分镜与波形一体化",
                    "calloutBody": "每句台词配音与视觉节点一目了然。",
                },
                "lines": [
                    {
                        "id": "l2_1",
                        "text": "打开本地控制台后，右侧能直接预览成片，左侧分镜脚本支持随时局部精修。",
                        "hold": 0.24,
                        "cues": [
                            {"id": "show_media", "match": "控制台", "sfx": "whoosh"},
                            {"id": "focus_detail", "match": "分镜脚本", "sfx": "highlighter"},
                        ],
                    },
                    *_filler("l2"),
                ],
            },
            {
                "id": "s03_arch",
                "component": "AlgoStepBoardScene",
                "chapter": "03 · 核心架构拆解",
                "title": "从文本到 1080p 成片的三段链路",
                "props": {
                    "steps": [
                        {"cue": "step_1", "title": "先配音后对齐"},
                        {"cue": "step_2", "title": "分镜增量缓存"},
                        {"cue": "step_3", "title": "母带混音封装"},
                    ]
                },
                "lines": [
                    {
                        "id": "l3_1",
                        "text": "整套架构先完成语音合成与对齐，再做分镜缓存渲染，最后混音压制输出。",
                        "hold": 0.24,
                        "cues": [
                            {"id": "step_1", "match": "语音合成", "sfx": "wood_tick"},
                            {"id": "step_2", "match": "分镜缓存", "sfx": "wood_tick"},
                            {"id": "step_3", "match": "混音压制", "sfx": "chime"},
                        ],
                    },
                    *_filler("l3"),
                ],
            },
            {
                "id": "s04_cli",
                "component": "TerminalDemoScene",
                "chapter": "04 · 30 秒极速上手",
                "title": "三条命令跑通全流程",
                "props": {
                    "commands": [
                        {"cue": "cmd_1", "cmd": "git clone https://github.com/mistbit/cuestudio.git"},
                        {"cue": "cmd_2", "cmd": "./studio setup"},
                        {"cue": "cmd_3", "cmd": "./studio-ui.sh start --open"},
                    ]
                },
                "lines": [
                    {
                        "id": "l4_1",
                        "text": "克隆仓库之后执行初始化脚本，再启动本地控制台就能立即开始编排视频。",
                        "hold": 0.24,
                        "cues": [
                            {"id": "cmd_1", "match": "克隆仓库", "sfx": "type_clack"},
                            {"id": "cmd_2", "match": "初始化脚本", "sfx": "type_clack"},
                            {"id": "cmd_3", "match": "本地控制台", "sfx": "chime"},
                        ],
                    },
                    *_filler("l4"),
                ],
            },
            {
                "id": "s05_compare",
                "component": "CompareMatrixScene",
                "chapter": "05 · 竞品对比与真实边界",
                "title": "和云端剪辑工具比有什么取舍",
                "props": {
                    "leftLabel": "CueStudio",
                    "rightLabel": "云端剪辑工具",
                    "rows": [
                        {"cue": "row_1", "dimension": "本地可控性", "left": "全链路开源可控", "right": "模板封闭", "winner": "left"},
                        {"cue": "row_2", "dimension": "硬件要求", "left": "需配 FFmpeg 与 Node", "right": "打开网页即用", "winner": "right"},
                    ],
                    "caveatPoints": ["首次安装需准备 Python 与 Node 环境"],
                },
                "lines": [
                    {
                        "id": "l5_1",
                        "text": "相比云端工具，本地可控性更强，但初次部署需要准备完整音视频依赖环境。",
                        "hold": 0.24,
                        "cues": [
                            {"id": "row_1", "match": "本地可控性", "sfx": "wood_tick"},
                            {"id": "row_2", "match": "依赖环境", "sfx": "pencil_circle"},
                        ],
                    },
                    *_filler("l5"),
                ],
            },
            {
                "id": "s06_takeaway",
                "component": "TakeawaySheetScene",
                "chapter": "06 · 适不适合你",
                "title": "三条选型结论带走",
                "props": {
                    "cards": [
                        {"cue": "takeaway_1", "title": "适合技术日更团队", "body": "高复用脚本与自动投稿"},
                        {"cue": "takeaway_2", "title": "本地隐私安全", "body": "素材与密钥留在本机"},
                        {"cue": "takeaway_outro", "title": "简介区自取链接", "body": "开源地址见视频简介"},
                    ]
                },
                "lines": [
                    {
                        "id": "l6_1",
                        "text": "它很适合技术团队稳定日更，素材也留在本地，仓库地址已经放在视频简介区。",
                        "hold": 0.26,
                        "cues": [
                            {"id": "takeaway_1", "match": "技术团队", "sfx": "wood_tick"},
                            {"id": "takeaway_2", "match": "留在本地", "sfx": "highlighter"},
                            {"id": "takeaway_outro", "match": "简介区", "sfx": "chime"},
                        ],
                    },
                    *_filler("l6"),
                ],
            },
        ],
    }


class GitHubUrlParseTests(unittest.TestCase):
    def test_parse_github_repo_url_variants(self) -> None:
        self.assertEqual(parse_github_repo_url("https://github.com/mistbit/cuestudio"), ("mistbit", "cuestudio"))
        self.assertEqual(parse_github_repo_url("http://github.com/openai/whisper.git"), ("openai", "whisper"))
        self.assertEqual(
            parse_github_repo_url("github.com/astral-sh/uv/tree/main/crates"),
            ("astral-sh", "uv"),
        )
        self.assertEqual(parse_github_repo_url("astral-sh/uv"), ("astral-sh", "uv"))
        self.assertIsNone(parse_github_repo_url("https://github.com/trending/python"))
        self.assertIsNone(parse_github_repo_url("https://github.com/topics/ai"))
        self.assertIsNone(parse_github_repo_url("https://example.com/foo/bar"))

    def test_extract_github_repo_from_mixed_chinese_text(self) -> None:
        res = extract_github_repo_from_text(
            "帮我拆解一下 https://github.com/mistbit/cuestudio.git 这个项目，重点讲讲音画同步"
        )
        self.assertIsNotNone(res)
        assert res is not None
        owner, repo, extra = res
        self.assertEqual((owner, repo), ("mistbit", "cuestudio"))
        self.assertIn("重点讲讲音画同步", extra)
        self.assertNotIn("github.com", extra)

        self.assertIsNone(extract_github_repo_from_text("看看 https://github.com/explore/ai 页面"))
        self.assertEqual(format_star_count(950), "950")
        self.assertEqual(format_star_count(1000), "1k")
        self.assertEqual(format_star_count(12400), "12.4k")
        self.assertEqual(format_star_count(12460), "12.5k")


class GitHubIngestTests(unittest.TestCase):
    def test_fetch_github_dossier_parses_api_readme_and_validates_images(self) -> None:
        readme_md = """# CueStudio
![badge](https://img.shields.io/badge/build-passing-green)
![logo-svg](docs/logo.svg)
![tiny-icon](docs/tiny.png)
![demo-ui](docs/demo.png)

## 为什么是 CueStudio
本地优先 AI 视频工坊。

## 快速开始
```sh
git clone https://github.com/mistbit/cuestudio.git
./studio setup
```
"""
        valid_png = _png_bytes(800, 480)
        tiny_png = _png_bytes(64, 64)
        pyproject_toml = '[project]\nname = "cuestudio"\n'

        def handler(request: httpx.Request) -> httpx.Response:
            url = str(request.url)
            if url == "https://api.github.com/repos/mistbit/cuestudio":
                return httpx.Response(
                    200,
                    json={
                        "full_name": "mistbit/cuestudio",
                        "html_url": "https://github.com/mistbit/cuestudio",
                        "description": "Local AI video factory",
                        "stargazers_count": 3210,
                        "forks_count": 210,
                        "language": "Python",
                        "license": {"spdx_id": "MIT"},
                        "homepage": "https://cuestudio.dev",
                        "default_branch": "main",
                        "topics": ["ai", "video", "remotion"],
                    },
                )
            if url == "https://api.github.com/repos/mistbit/cuestudio/languages":
                return httpx.Response(200, json={"Python": 7500, "TypeScript": 2500})
            if url == "https://api.github.com/repos/mistbit/cuestudio/releases/latest":
                return httpx.Response(200, json={"tag_name": "v0.2.0"})
            if url == "https://api.github.com/repos/mistbit/cuestudio/readme":
                b64 = base64.b64encode(readme_md.encode("utf-8")).decode("ascii")
                return httpx.Response(200, json={"content": b64})
            if url.startswith("https://api.github.com/repos/mistbit/cuestudio/git/trees/main"):
                return httpx.Response(
                    200,
                    json={
                        "tree": [
                            {"path": ".github", "type": "tree"},
                            {"path": ".github/workflows", "type": "tree"},
                            {"path": "changelogs", "type": "tree"},
                            {"path": "changelogs/0.1.md", "type": "blob"},
                            {"path": "explainer", "type": "tree"},
                            {"path": "explainer/planner.py", "type": "blob"},
                            {"path": "node_modules/foo.js", "type": "blob"},
                            {"path": "a/b/c/deep.py", "type": "blob"},
                            {"path": "pyproject.toml", "type": "blob"},
                        ]
                    },
                )
            if url == "https://api.github.com/repos/mistbit/cuestudio/contents/pyproject.toml":
                b64 = base64.b64encode(pyproject_toml.encode("utf-8")).decode("ascii")
                return httpx.Response(200, json={"content": b64})
            if url == "https://raw.githubusercontent.com/mistbit/cuestudio/main/docs/tiny.png":
                return httpx.Response(200, content=tiny_png, headers={"content-type": "image/png"})
            if url == "https://raw.githubusercontent.com/mistbit/cuestudio/main/docs/demo.png":
                return httpx.Response(200, content=valid_png, headers={"content-type": "image/png"})
            return httpx.Response(404, json={"message": "Not Found"})

        transport = httpx.MockTransport(handler)
        with tempfile.TemporaryDirectory() as tmp:
            ep_out = Path(tmp) / "gh01-cuestudio"
            media_dir = ep_out / "media"
            with (
                httpx.Client(transport=transport) as client,
                mock.patch(
                    "explainer.github_ingest.capture_github_repo_screenshot",
                    return_value=False,
                ),
            ):
                dossier = fetch_github_dossier(
                    "mistbit",
                    "cuestudio",
                    media_dir=media_dir,
                    episode_id="gh01-cuestudio",
                    capture_screenshot=True,
                    http_client=client,
                )

            self.assertEqual(dossier["repo"]["full_name"], "mistbit/cuestudio")
            self.assertEqual(dossier["repo"]["stars"], 3210)
            self.assertEqual(dossier["repo"]["latest_release"], "v0.2.0")
            self.assertEqual(dossier["repo"]["languages_top"][0]["name"], "Python")
            self.assertIn("explainer/", dossier["tree"])
            self.assertIn("pyproject.toml", dossier["tree"])
            self.assertLess(
                dossier["tree"].index("pyproject.toml"),
                dossier["tree"].index("explainer/planner.py"),
            )
            self.assertNotIn(".github/", dossier["tree"])
            self.assertNotIn("changelogs/", dossier["tree"])
            self.assertNotIn("node_modules/foo.js", dossier["tree"])
            self.assertNotIn("a/b/c/deep.py", dossier["tree"])
            self.assertEqual(dossier["manifest"]["filename"], "pyproject.toml")
            self.assertEqual(len(dossier["readme_commands"]), 1)
            self.assertIn("git clone", dossier["readme_commands"][0]["code"])
            # Tiny 64x64 image and SVG/shields badges must be skipped; only demo.png survives
            self.assertEqual(len(dossier["media_assets"]), 1)
            self.assertEqual(dossier["media_assets"][0]["filename"], "readme_visual_01.png")
            self.assertEqual(
                dossier["media_assets"][0]["remotion_path"],
                "episode_media/gh01-cuestudio/readme_visual_01.png",
            )
            self.assertTrue((media_dir / "readme_visual_01.png").is_file())
            self.assertTrue((ep_out / "repo_dossier.json").is_file())

    def test_resolve_github_token_falls_back_to_gh_cli(self) -> None:
        import explainer.github_ingest as gi

        orig_cache = gi._GH_CLI_TOKEN_CACHE
        gi._GH_CLI_TOKEN_CACHE = None
        try:
            fake_proc = subprocess.CompletedProcess(
                args=["gh", "auth", "token"], returncode=0, stdout="gho_test_cli_token\n", stderr=""
            )
            with (
                mock.patch.dict(os.environ, {"GITHUB_TOKEN": "", "GH_TOKEN": ""}, clear=False),
                mock.patch("explainer.github_ingest.shutil.which", return_value="/opt/homebrew/bin/gh"),
                mock.patch("explainer.github_ingest.subprocess.run", return_value=fake_proc),
            ):
                tok = gi._resolve_github_token()
                self.assertEqual(tok, "gho_test_cli_token")
                # Cached value returned on subsequent call without invoking subprocess again
                with mock.patch("explainer.github_ingest.subprocess.run") as sub_mock:
                    self.assertEqual(gi._resolve_github_token(), "gho_test_cli_token")
                    sub_mock.assert_not_called()
        finally:
            gi._GH_CLI_TOKEN_CACHE = orig_cache

    def test_fetch_github_dossier_falls_back_to_public_html_on_403(self) -> None:
        repo_html = """
        <html>
          <head>
            <meta property="og:description" content="Ultra-fast Python package manager written in Rust. - GitHub - astral-sh/uv" />
          </head>
          <body>
            <span id="repo-stars-counter-star" title="93,279">93.3k</span>
            <span id="repo-network-counter" title="3,985">4k</span>
            <a class="topic-tag">python</a>
            <a class="topic-tag">rust</a>
            <a href="/astral-sh/uv/releases/tag/0.6.1">0.6.1</a>
            <a href="/astral-sh/uv/blob/main/LICENSE-MIT">MIT license</a>
            <span itemprop="programmingLanguage">Rust</span>
            <a href="/astral-sh/uv/tree/main/crates">crates</a>
            <a href="/astral-sh/uv/blob/main/Cargo.toml">Cargo.toml</a>
          </body>
        </html>
        """
        readme_md = "# uv\n\n```sh\ncurl -LsSf https://astral.sh/uv/install.sh | sh\n```\n"
        cargo_toml = '[workspace]\nmembers = ["crates/*"]\n'

        def handler(request: httpx.Request) -> httpx.Response:
            url = str(request.url)
            if url == "https://api.github.com/repos/astral-sh/uv":
                return httpx.Response(403, json={"message": "API rate limit exceeded"})
            if url == "https://github.com/astral-sh/uv":
                return httpx.Response(200, text=repo_html)
            if url == "https://raw.githubusercontent.com/astral-sh/uv/main/README.md":
                return httpx.Response(200, text=readme_md)
            if url == "https://raw.githubusercontent.com/astral-sh/uv/main/Cargo.toml":
                return httpx.Response(200, text=cargo_toml)
            return httpx.Response(404)

        transport = httpx.MockTransport(handler)
        with (
            mock.patch("explainer.github_ingest._resolve_github_token", return_value=""),
            httpx.Client(transport=transport) as client,
        ):
            dossier = fetch_github_dossier(
                "astral-sh",
                "uv",
                media_dir=None,
                capture_screenshot=False,
                http_client=client,
            )
        self.assertEqual(dossier["repo"]["full_name"], "astral-sh/uv")
        self.assertEqual(dossier["repo"]["stars"], 93279)
        self.assertEqual(dossier["repo"]["forks"], 3985)
        self.assertEqual(dossier["repo"]["language"], "Rust")
        self.assertEqual(dossier["repo"]["license"], "MIT")
        self.assertEqual(dossier["repo"]["latest_release"], "0.6.1")
        self.assertIn("Ultra-fast Python package manager", dossier["repo"]["description"])
        self.assertIn("crates/", dossier["tree"])
        self.assertEqual(dossier["manifest"]["filename"], "Cargo.toml")
        self.assertIn("astral.sh/uv/install.sh", dossier["readme_commands"][0]["code"])


class GitHubPlannerAndRenderTests(unittest.TestCase):
    def test_next_episode_slot_series_scoped(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ep_dir = Path(tmp)
            # Existing AI 黑盒手记 episodes EP01 & EP02
            for ep_num, eid in [("01", "ep01-pilot"), ("02", "ep02-rope")]:
                sc = ExplainerScript.model_validate(
                    {
                        "episode_id": eid,
                        "series_title": "AI 黑盒手记",
                        "episode_number": ep_num,
                        "title": f"Title {ep_num}",
                        "scenes": [
                            {
                                "id": "s1",
                                "component": "TakeawaySheetScene",
                                "chapter": "01 · 小结",
                                "lines": [{"id": "l1", "text": "测试句子"}],
                            }
                        ],
                    }
                )
                (ep_dir / f"{eid.replace('-', '_')}.json").write_text(
                    sc.model_dump_json(), encoding="utf-8"
                )

            # New series starts at 01 with gh prefix, while un-scoped keeps existing 03
            num_gh, id_gh = next_episode_slot(
                ep_dir,
                "mistbit cuestudio",
                series_title=DEFAULT_GITHUB_SERIES_TITLE,
                id_prefix="gh",
            )
            self.assertEqual(num_gh, "01")
            self.assertTrue(id_gh.startswith("gh01-"))

            num_default, id_default = next_episode_slot(ep_dir, "Explain MoE")
            self.assertEqual(num_default, "03")
            self.assertTrue(id_default.startswith("ep03-"))

    def test_generate_github_repo_script_grounds_facts_and_preserves_on_revise(self) -> None:
        dossier = _make_sample_dossier()
        reply = _make_six_act_github_reply(image_file="episode_media/hallucinated/wrong.png")

        script, report = generate_github_repo_script(
            dossier,
            episode_id="gh01-cuestudio",
            episode_number="01",
            llm_fn=lambda msgs, **kw: (json.dumps(reply, ensure_ascii=False), "mock-gpt"),
        )
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(script.series_title, DEFAULT_GITHUB_SERIES_TITLE)
        self.assertIsNotNone(script.source_repo)
        assert script.source_repo is not None
        self.assertEqual(script.source_repo.full_name, "mistbit/cuestudio")
        self.assertEqual(script.source_repo.stars, 12400)

        hero_props = script.scenes[0].props
        self.assertEqual(hero_props["fullName"], "mistbit/cuestudio")
        self.assertEqual(hero_props["stars"], 12400)
        # Hallucinated MediaShowcaseScene imageFile repaired to dossier asset
        media_props = script.scenes[1].props
        self.assertEqual(media_props["imageFile"], "episode_media/gh01-demo/readme_visual_01.png")

        # Revision preserves source_repo metadata
        revised_reply = json.loads(json.dumps(reply))
        revised_reply["title"] = "改写后的 GitHub 拆解标题"
        revised, rev_report = revise_script_with_prompt(
            script,
            "把标题改得更简洁",
            llm_fn=lambda msgs, **kw: (json.dumps(revised_reply, ensure_ascii=False), "mock-gpt"),
        )
        self.assertTrue(rev_report["ok"], rev_report["errors"])
        self.assertEqual(revised.title, "改写后的 GitHub 拆解标题")
        self.assertIsNotNone(revised.source_repo)
        assert revised.source_repo is not None
        self.assertEqual(revised.source_repo.full_name, "mistbit/cuestudio")

    def test_render_media_sync_fallback_and_cache_hashes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            out_dir = root / "out"
            ep_dir = out_dir / "gh01-demo"
            media_dir = ep_dir / "media"
            media_dir.mkdir(parents=True)
            img_path = media_dir / "repo_home.png"
            img_path.write_bytes(_png_bytes(640, 360, (10, 20, 30)))

            studio_dir = root / "studio"
            (studio_dir / "src").mkdir(parents=True)
            (studio_dir / "src" / "index.ts").write_text("export {};\n", encoding="utf-8")

            digests = sync_episode_media_to_studio(
                ep_dir, "gh01-demo", studio_dir=studio_dir
            )
            rel = "episode_media/gh01-demo/repo_home.png"
            self.assertIn(rel, digests)
            self.assertTrue((studio_dir / "public" / rel).is_file())

            timeline = {
                "episode_id": "gh01-demo",
                "series_title": DEFAULT_GITHUB_SERIES_TITLE,
                "episode_number": "01",
                "title": "Demo",
                "fps": 30,
                "width": 1920,
                "height": 1080,
                "source_repo": _make_sample_dossier()["repo"],
                "chapters": [{"index": 0, "title": "01 · 展示", "start_frame": 0}],
                "scenes": [
                    {
                        "id": "s02_media",
                        "component": "MediaShowcaseScene",
                        "chapter": "01 · 展示",
                        "chapter_index": 0,
                        "title": "界面展示",
                        "subtitle": "",
                        "props": {"imageFile": rel},
                        "start_frame": 0,
                        "end_frame": 90,
                        "duration_frames": 90,
                        "cues": {},
                        "lines": [],
                    },
                    {
                        "id": "s02_missing",
                        "component": "MediaShowcaseScene",
                        "chapter": "01 · 展示",
                        "chapter_index": 0,
                        "title": "缺失图片兜底",
                        "subtitle": "",
                        "props": {"imageFile": "episode_media/gh01-demo/nonexistent.png"},
                        "start_frame": 90,
                        "end_frame": 180,
                        "duration_frames": 90,
                        "cues": {},
                        "lines": [],
                    },
                ],
            }

            # Missing image is stripped so Remotion <Img> never 404s
            missing_props = build_scene_render_props(timeline, 1, studio_dir=studio_dir)
            self.assertEqual(missing_props["scene"]["props"]["imageFile"], "")

            # Changing the PNG bytes invalidates scene_cache_hash
            h1 = scene_cache_hash(timeline, 0, studio_dir=studio_dir)
            img_path.write_bytes(_png_bytes(640, 360, (200, 90, 50)))
            sync_episode_media_to_studio(ep_dir, "gh01-demo", studio_dir=studio_dir)
            h2 = scene_cache_hash(timeline, 0, studio_dir=studio_dir)
            self.assertNotEqual(h1, h2)

            # Cover cache hash reacts to source_repo changes
            c1 = cover_cache_hash(timeline)
            timeline_other = json.loads(json.dumps(timeline))
            timeline_other["source_repo"]["stars"] = 99999
            c2 = cover_cache_hash(timeline_other)
            self.assertNotEqual(c1, c2)

    def test_bilibili_payload_includes_github_url_and_tags(self) -> None:
        dossier = _make_sample_dossier()
        reply = _make_six_act_github_reply()
        script, _ = generate_github_repo_script(
            dossier,
            episode_id="gh01-cuestudio",
            episode_number="01",
            llm_fn=lambda msgs, **kw: (json.dumps(reply, ensure_ascii=False), "mock-gpt"),
        )
        with tempfile.TemporaryDirectory() as tmp:
            ep_out = Path(tmp) / "gh01-cuestudio"
            ep_out.mkdir(parents=True)
            (ep_out / "gh01-cuestudio.mp4").write_bytes(b"\x00\x00\x00\x20ftypmp42" + b"0" * 1024)
            payload = build_explainer_bilibili_payload(script, ep_out, Path(tmp))
            self.assertIn("https://github.com/mistbit/cuestudio", payload["desc"])
            self.assertIn("★ 12.4k", payload["desc"])
            self.assertIn("GitHub", payload["tags"])
            self.assertIn("Python", payload["tags"])


class GitHubWebApiTests(unittest.TestCase):
    def test_api_generate_detects_pasted_github_url(self) -> None:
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
            dossier = _make_sample_dossier()
            reply = json.dumps(_make_six_act_github_reply(), ensure_ascii=False)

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
                    "explainer.web_api.fetch_github_dossier",
                    return_value=dossier,
                ) as mock_fetch,
                mock.patch(
                    "explainer.planner.llm_client.complete_json",
                    return_value=(reply, "mock-gpt"),
                ),
            ):
                resp = client.post(
                    "/api/explainer/generate",
                    headers=hdr,
                    json={
                        "prompt": "https://github.com/mistbit/cuestudio 重点讲架构",
                        "mode": "new",
                        "target_duration_sec": 180,
                        "auto_build": False,
                    },
                )
                self.assertEqual(resp.status_code, 200)
                job = resp.json()
                self.assertEqual(job["series_title"], DEFAULT_GITHUB_SERIES_TITLE)
                self.assertEqual(job["episode_number"], "01")
                self.assertTrue(job["episode_id"].startswith("gh01-"))

                done_job = None
                for _ in range(40):
                    jr = client.get(f"/api/explainer/jobs/{job['job_id']}").json()
                    if jr["state"] in ("done", "failed"):
                        done_job = jr
                        break
                    time.sleep(0.05)

                self.assertIsNotNone(done_job)
                assert done_job is not None
                self.assertEqual(done_job["state"], "done", done_job.get("error"))
                mock_fetch.assert_called_once()
                ep_resp = client.get(f"/api/explainer/episodes/{job['episode_id']}")
                self.assertEqual(ep_resp.status_code, 200)
                ep_data = ep_resp.json()
                self.assertEqual(
                    ep_data["script"]["source_repo"]["full_name"],
                    "mistbit/cuestudio",
                )
                self.assertEqual(
                    ep_data["episode"]["source_repo"]["full_name"],
                    "mistbit/cuestudio",
                )
                self.assertTrue(check_script(ExplainerScript.model_validate(ep_data["script"]))["ok"])

    def test_series_catalog_crud_and_generate_routing(self) -> None:
        from fastapi.testclient import TestClient

        from explainer.series import load_series_catalog
        from local_editor import create_app

        def _minimal_episode_payload(
            episode_id: str,
            series_title: str,
            cover_badge: str,
        ) -> dict:
            return {
                "episode_id": episode_id,
                "series_title": series_title,
                "episode_number": "01",
                "title": f"{series_title} 示例单集",
                "cover_headline": "系统示例",
                "cover_highlight": "示例",
                "cover_badge": cover_badge,
                "fps": 30,
                "width": 1920,
                "height": 1080,
                "scenes": [
                    {
                        "id": "s01",
                        "component": "TakeawaySheetScene",
                        "chapter": "01 · 要点",
                        "title": "核心结论",
                        "props": {"cards": [{"title": "要点", "body": "内容"}]},
                        "lines": [
                            {
                                "id": "l1",
                                "text": "这是一条用于验证栏目系统的示例旁白。",
                                "cues": [{"id": "takeaway_1", "match": "示例旁白", "sfx": "chime"}],
                            }
                        ],
                    }
                ],
            }

        with tempfile.TemporaryDirectory() as tmp:
            tmp_root = Path(tmp)
            news_root = tmp_root / "news"
            ep_dir = tmp_root / "episodes"
            out_dir = tmp_root / "explainer_out"
            ep_dir.mkdir(parents=True)
            out_dir.mkdir(parents=True)

            legacy_path = ep_dir / "leg01_legacy.json"
            legacy_path.write_text(
                json.dumps(
                    _minimal_episode_payload("leg01-legacy", "历史专栏", "历史专栏 · 概览"),
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            catalog = load_series_catalog(ep_dir, out_dir)
            by_id = {item.id: item for item in catalog}
            self.assertIn("ai-blackbox", by_id)
            self.assertEqual(by_id["ai-blackbox"].kind, "general")
            self.assertIn("github-3min", by_id)
            self.assertEqual(by_id["github-3min"].kind, "github_repo")
            self.assertIn("历史专栏", {item.title for item in catalog})

            app = create_app(
                news_root,
                explainer_episodes_dir=ep_dir,
                explainer_output_dir=out_dir,
            )
            client = TestClient(app)
            hdr = {"X-Editor": "studio"}

            # Built-in GitHub column rejects prompts without a GitHub URL
            with mock.patch(
                "explainer.web_api.llm_status",
                return_value={
                    "ready": True,
                    "provider": "openai",
                    "model": "gpt-4.1-mini",
                    "is_local": False,
                },
            ):
                bad_gh = client.post(
                    "/api/explainer/generate",
                    headers=hdr,
                    json={
                        "prompt": "随便聊聊前端工程化",
                        "series_id": "github-3min",
                        "mode": "new",
                        "auto_build": False,
                    },
                )
                self.assertEqual(bad_gh.status_code, 422)

            # Create custom series and verify duplicate title rejection
            created = client.post(
                "/api/explainer/series",
                headers=hdr,
                json={"title": "系统架构手记", "kind": "general"},
            )
            self.assertEqual(created.status_code, 201, created.text)
            custom_series = created.json()["series"]
            custom_id = custom_series["id"]
            self.assertEqual(custom_series["title"], "系统架构手记")

            dup = client.post(
                "/api/explainer/series",
                headers=hdr,
                json={"title": "系统架构手记", "kind": "general"},
            )
            self.assertEqual(dup.status_code, 422)

            # Route POST /api/explainer/generate via series_id for the custom general column
            sample_general_reply = json.dumps(
                {
                    "title": "为什么缓存击穿会拖垮数据库？",
                    "cover_headline": "看懂缓存击穿",
                    "cover_highlight": "缓存击穿",
                    "scenes": [
                        {
                            "id": "s01",
                            "component": "TakeawaySheetScene",
                            "chapter": "01 · 机制",
                            "title": "核心结论",
                            "props": {"cards": [{"title": "互斥锁", "body": "单飞回源"}]},
                            "lines": [
                                {
                                    "id": "l1",
                                    "text": "缓存击穿的本质是热点 key 同时过期。",
                                    "cues": [{"id": "takeaway_1", "match": "同时过期", "sfx": "chime"}],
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
                    return_value={
                        "ready": True,
                        "provider": "openai",
                        "model": "gpt-4.1-mini",
                        "is_local": False,
                    },
                ),
                mock.patch(
                    "explainer.planner.llm_client.complete_json",
                    return_value=(sample_general_reply, "mock-gpt"),
                ),
            ):
                gen_resp = client.post(
                    "/api/explainer/generate",
                    headers=hdr,
                    json={
                        "prompt": "解释缓存击穿和 singleflight",
                        "series_id": custom_id,
                        "mode": "new",
                        "auto_build": False,
                    },
                )
                self.assertEqual(gen_resp.status_code, 200, gen_resp.text)
                job = gen_resp.json()
                self.assertEqual(job["series_title"], "系统架构手记")

                done_job = None
                for _ in range(40):
                    jr = client.get(f"/api/explainer/jobs/{job['job_id']}").json()
                    if jr["state"] in ("done", "failed"):
                        done_job = jr
                        break
                    time.sleep(0.05)

                self.assertIsNotNone(done_job)
                assert done_job is not None
                self.assertEqual(done_job["state"], "done", done_job.get("error"))

            gen_ep_id = job["episode_id"]
            gen_ep_resp = client.get(f"/api/explainer/episodes/{gen_ep_id}")
            self.assertEqual(gen_ep_resp.status_code, 200)
            self.assertEqual(gen_ep_resp.json()["script"]["series_title"], "系统架构手记")

            # Add an episode with a series-prefixed cover_badge to test cascade rename
            manual_ep_path = ep_dir / "custom_manual_02.json"
            manual_ep_path.write_text(
                json.dumps(
                    _minimal_episode_payload(
                        "custom-manual-02",
                        "系统架构手记",
                        "系统架构手记 · 存储引擎",
                    ),
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )

            # Rename custom series and confirm cascade across matching episode JSONs
            renamed = client.put(
                f"/api/explainer/series/{custom_id}",
                headers=hdr,
                json={"title": "架构精讲"},
            )
            self.assertEqual(renamed.status_code, 200, renamed.text)
            renamed_data = renamed.json()
            self.assertEqual(renamed_data["series"]["title"], "架构精讲")
            self.assertEqual(renamed_data["updated_episodes"], 2)

            manual_after = json.loads(manual_ep_path.read_text(encoding="utf-8"))
            self.assertEqual(manual_after["series_title"], "架构精讲")
            self.assertEqual(manual_after["cover_badge"], "架构精讲 · 存储引擎")

            # Delete guards: built-in and non-empty custom series must return 422
            self.assertEqual(
                client.delete("/api/explainer/series/ai-blackbox", headers=hdr).status_code,
                422,
            )
            self.assertEqual(
                client.delete("/api/explainer/series/github-3min", headers=hdr).status_code,
                422,
            )
            self.assertEqual(
                client.delete(f"/api/explainer/series/{custom_id}", headers=hdr).status_code,
                422,
            )

            # Empty out all episodes belonging to the custom series, then delete succeeds
            for ep_file in list(ep_dir.glob("*.json")):
                payload = json.loads(ep_file.read_text(encoding="utf-8"))
                if payload.get("series_title") == "架构精讲":
                    ep_file.unlink()

            deleted = client.delete(f"/api/explainer/series/{custom_id}", headers=hdr)
            self.assertEqual(deleted.status_code, 200, deleted.text)
            remaining_ids = {s["id"] for s in client.get("/api/explainer/series").json()["series"]}
            self.assertNotIn(custom_id, remaining_ids)


if __name__ == "__main__":
    unittest.main()
