"""Verified GitHub repository fact ingestion, README parsing, and Playwright capture."""

from __future__ import annotations

import base64
import io
import json
import os
import re
import shutil
import subprocess
import tempfile
import uuid
from collections.abc import Callable
from datetime import datetime
from html import unescape
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse
from zoneinfo import ZoneInfo

import httpx
from PIL import Image

from explainer.schema import SourceRepoMeta

ROOT = Path(__file__).resolve().parent.parent
TZ = ZoneInfo("Asia/Shanghai")
_GH_CLI_TOKEN_CACHE: str | None = None

RESERVED_GITHUB_OWNERS = frozenset(
    {
        "trending",
        "topics",
        "explore",
        "search",
        "settings",
        "marketplace",
        "sponsors",
        "orgs",
        "organizations",
        "features",
        "pricing",
        "login",
        "signup",
        "issues",
        "pulls",
        "notifications",
        "collections",
        "events",
        "about",
        "enterprise",
        "team",
        "security",
        "customer-stories",
        "readme",
        "solutions",
        "resources",
        "site",
        "contact",
    }
)

_GITHUB_URL_IN_TEXT_RE = re.compile(
    r"(?:https?://)?(?:www\.)?github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)(?:[^\s\u4e00-\u9fff\"'<>()\[\]{}，。！？、；：]*)",
    re.IGNORECASE,
)
_OWNER_REPO_SHORTHAND_RE = re.compile(r"^([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)$")
_FENCED_CODE_RE = re.compile(r"```([A-Za-z0-9_+.-]*)\s*\n(.*?)```", re.DOTALL)
_MD_HEADING_RE = re.compile(r"^(#{2,3})\s+(.+?)\s*$", re.MULTILINE)
_MD_IMAGE_RE = re.compile(r"!\[([^\]]*)\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
_HTML_IMAGE_RE = re.compile(r"<img\b[^>]*?\bsrc=[\"']([^\"']+)[\"'][^>]*>", re.IGNORECASE)
_HTML_ALT_RE = re.compile(r"\balt=[\"']([^\"']*)[\"']", re.IGNORECASE)
_HTML_COMMENT_RE = re.compile(r"<!--.*?-->", re.DOTALL)
_BADGE_LINE_RE = re.compile(
    r"^\s*(?:!\[[^\]]*\]\([^)]*(?:shields\.io|badgen\.net|codecov\.io|coveralls\.io|badge|travis|circleci|github\.com/.*/workflows)[^)]*\)|\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\))\s*$",
    re.IGNORECASE | re.MULTILINE,
)

_BADGE_URL_KEYWORDS = (
    "shields.io",
    "badgen.net",
    "codecov.io",
    "coveralls.io",
    "star-history",
    "img.shields",
    "badge",
    "avatars.githubusercontent.com",
    "github.com/sponsors",
)

_EXCLUDED_TREE_SEGMENTS = frozenset(
    {
        ".git",
        "node_modules",
        ".venv",
        "venv",
        "__pycache__",
        "dist",
        "build",
        "target",
    }
)
_LOCKFILE_NAMES = frozenset(
    {
        "package-lock.json",
        "pnpm-lock.yaml",
        "yarn.lock",
        "uv.lock",
        "poetry.lock",
        "cargo.lock",
        "go.sum",
    }
)

_MANIFEST_CANDIDATES = (
    "pyproject.toml",
    "package.json",
    "Cargo.toml",
    "go.mod",
    "Dockerfile",
)

_GITHUB_SCREENSHOT_CODE = r"""async page => {
  const spec = SPEC;
  await page.setViewportSize({width: 1440, height: 900});
  const resp = await page.goto(spec.url, {waitUntil: 'domcontentloaded', timeout: 24000});
  if (!resp || !resp.ok()) {
    throw Error('GitHub HTTP ' + (resp ? resp.status() : 'no response'));
  }
  await page.locator('main h1, #repository-container-header, strong[itemprop="name"] a').first().waitFor({timeout: 12000});
  await page.evaluate(() => Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 2000))]));
  await page.locator('.react-directory-commit-message, .markdown-body').first().waitFor({timeout: 2500}).catch(() => {});
  await page.waitForTimeout(1200);
  await page.screenshot({path: spec.outPath, animations: 'disabled'});
  return {url: page.url()};
}"""


def _emit_log(msg: str, log_fn: Callable[[str], None] | None) -> None:
    if log_fn is not None:
        log_fn(msg)


def _normalize_repo_name(raw_repo: str) -> str:
    clean = (raw_repo or "").strip()
    if clean.lower().endswith(".git"):
        clean = clean[:-4]
    return clean.strip("/")


def _is_valid_owner_repo(owner: str, repo: str) -> bool:
    if not owner or not repo:
        return False
    if owner.lower() in RESERVED_GITHUB_OWNERS:
        return False
    if owner in (".", "..") or repo in (".", ".."):
        return False
    return True


def parse_github_repo_url(raw: str) -> tuple[str, str] | None:
    """Parse a GitHub repository URL or `owner/repo` shorthand into `(owner, repo)`."""
    text = (raw or "").strip()
    if not text:
        return None

    shorthand = _OWNER_REPO_SHORTHAND_RE.fullmatch(text)
    if shorthand:
        owner = shorthand.group(1).strip()
        repo = _normalize_repo_name(shorthand.group(2))
        return (owner, repo) if _is_valid_owner_repo(owner, repo) else None

    candidate = text
    if not re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*://", candidate):
        if candidate.lower().startswith(("github.com/", "www.github.com/")):
            candidate = f"https://{candidate}"
        else:
            return None

    parsed = urlparse(candidate)
    host = (parsed.hostname or "").lower()
    if host not in ("github.com", "www.github.com"):
        return None

    parts = [p for p in parsed.path.split("/") if p]
    if len(parts) < 2:
        return None
    owner = parts[0].strip()
    repo = _normalize_repo_name(parts[1])
    if not _is_valid_owner_repo(owner, repo):
        return None
    return owner, repo


def extract_github_repo_from_text(text: str) -> tuple[str, str, str] | None:
    """Find an embedded GitHub repo URL inside user text and return `(owner, repo, extra_instruction)`."""
    raw = (text or "").strip()
    if not raw:
        return None

    for match in _GITHUB_URL_IN_TEXT_RE.finditer(raw):
        matched_str = match.group(0).rstrip(".,;:!?)\"'`")
        parsed = parse_github_repo_url(matched_str)
        if parsed is None:
            continue
        owner, repo = parsed
        before = raw[: match.start()]
        after = raw[match.start() + len(matched_str) :]
        extra = re.sub(r"\s{2,}", " ", f"{before} {after}").strip(" ，,。！？：:;；")
        return owner, repo, extra
    return None


def format_star_count(count: int) -> str:
    """Format star/fork integer counts cleanly for UI pills and video descriptions."""
    val = max(0, int(count))
    if val >= 10000:
        return f"{val / 1000:.1f}k"
    if val >= 1000:
        formatted = f"{val / 1000:.1f}k"
        return formatted.replace(".0k", "k")
    return str(val)


def _resolve_github_token() -> str:
    """Resolve GitHub token from env vars or local `gh` CLI (cached, never logged)."""
    global _GH_CLI_TOKEN_CACHE
    for key in ("GITHUB_TOKEN", "GH_TOKEN"):
        val = os.getenv(key, "").strip()
        if val:
            return val

    if _GH_CLI_TOKEN_CACHE is not None:
        return _GH_CLI_TOKEN_CACHE

    gh_bin = shutil.which("gh")
    if not gh_bin:
        _GH_CLI_TOKEN_CACHE = ""
        return ""
    try:
        res = subprocess.run(
            [gh_bin, "auth", "token"],
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
        token = res.stdout.strip() if res.returncode == 0 else ""
    except Exception:
        token = ""
    _GH_CLI_TOKEN_CACHE = token
    return token


def _github_headers() -> dict[str, str]:
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "CueStudio/0.2",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    token = _resolve_github_token()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def _is_badge_or_svg(url: str) -> bool:
    low = url.lower().split("?", 1)[0].split("#", 1)[0]
    if low.endswith(".svg"):
        return True
    return any(kw in url.lower() for kw in _BADGE_URL_KEYWORDS)


def _resolve_readme_image_url(
    raw_url: str, owner: str, repo: str, default_branch: str
) -> str | None:
    src = (raw_url or "").strip().strip("<>")
    if not src or src.startswith(("data:", "mailto:", "#")):
        return None

    if src.startswith("//"):
        src = f"https:{src}"
    elif not re.match(r"^https?://", src, re.IGNORECASE):
        base = f"https://raw.githubusercontent.com/{owner}/{repo}/{default_branch}/"
        src = urljoin(base, src.lstrip("./"))

    parsed = urlparse(src)
    host = (parsed.hostname or "").lower()
    if host in ("github.com", "www.github.com"):
        parts = [p for p in parsed.path.split("/") if p]
        if len(parts) >= 5 and parts[2] == "blob":
            raw_owner, raw_repo, _, ref = parts[:4]
            rest = "/".join(parts[4:])
            src = f"https://raw.githubusercontent.com/{raw_owner}/{raw_repo}/{ref}/{rest}"
        elif len(parts) >= 5 and parts[2] == "raw":
            raw_owner, raw_repo, _, ref = parts[:4]
            rest = "/".join(parts[4:])
            src = f"https://raw.githubusercontent.com/{raw_owner}/{raw_repo}/{ref}/{rest}"

    if _is_badge_or_svg(src):
        return None
    return src


def _extract_readme_insights(
    readme_text: str,
    *,
    owner: str,
    repo: str,
    default_branch: str,
) -> dict[str, Any]:
    headings: list[str] = []
    for m in _MD_HEADING_RE.finditer(readme_text):
        title = re.sub(r"[`*_~]+", "", m.group(2)).strip()
        if title and title not in headings:
            headings.append(title[:80])
        if len(headings) >= 16:
            break

    shell_langs = {"", "sh", "bash", "zsh", "shell", "console", "terminal", "powershell"}
    scored_blocks: list[tuple[int, dict[str, str]]] = []
    for idx, m in enumerate(_FENCED_CODE_RE.finditer(readme_text)):
        lang = (m.group(1) or "").strip().lower()
        code = m.group(2).strip()
        if not code or len(code) < 4:
            continue
        clipped_lines = code.splitlines()[:14]
        clipped = "\n".join(clipped_lines)[:600]
        is_shell = lang in shell_langs or any(
            kw in code.lower()
            for kw in (
                "pip install",
                "uv ",
                "npm ",
                "npx ",
                "pnpm ",
                "git clone",
                "docker ",
                "cargo ",
                "brew install",
                "curl ",
                "go install",
            )
        )
        priority = (0 if is_shell else 100) + idx
        scored_blocks.append((priority, {"lang": lang or "text", "code": clipped}))
    scored_blocks.sort(key=lambda item: item[0])
    commands = [item[1] for item in scored_blocks[:6]]

    image_candidates: list[dict[str, str]] = []
    seen_urls: set[str] = set()
    for m in _MD_IMAGE_RE.finditer(readme_text):
        alt = m.group(1).strip()
        resolved = _resolve_readme_image_url(m.group(2), owner, repo, default_branch)
        if resolved and resolved not in seen_urls:
            seen_urls.add(resolved)
            image_candidates.append({"url": resolved, "alt": alt or "README 配图"})
    for m in _HTML_IMAGE_RE.finditer(readme_text):
        alt_match = _HTML_ALT_RE.search(m.group(0))
        alt = alt_match.group(1).strip() if alt_match else ""
        resolved = _resolve_readme_image_url(m.group(1), owner, repo, default_branch)
        if resolved and resolved not in seen_urls:
            seen_urls.add(resolved)
            image_candidates.append({"url": resolved, "alt": alt or "README 配图"})

    cleaned = _HTML_COMMENT_RE.sub("", readme_text)
    cleaned = _BADGE_LINE_RE.sub("", cleaned)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()

    return {
        "headings": headings,
        "commands": commands,
        "image_candidates": image_candidates,
        "excerpt": cleaned[:7000],
    }


def _download_valid_readme_images(
    candidates: list[dict[str, str]],
    media_dir: Path,
    client: httpx.Client,
    *,
    max_images: int = 2,
    log_fn: Callable[[str], None] | None = None,
) -> list[dict[str, str]]:
    saved: list[dict[str, str]] = []
    media_dir.mkdir(parents=True, exist_ok=True)
    for item in candidates:
        if len(saved) >= max_images:
            break
        url = item["url"]
        try:
            resp = client.get(url, follow_redirects=True, timeout=15.0)
            if resp.status_code != 200 or not resp.content:
                continue
            ctype = (resp.headers.get("content-type") or "").lower()
            if "svg" in ctype or b"<svg" in resp.content[:256].lower():
                continue
            with Image.open(io.BytesIO(resp.content)) as im:
                width, height = im.size
                if width < 480 or height < 260:
                    continue
                aspect = width / max(1, height)
                if aspect < 0.55 or aspect > 3.2:
                    continue
                rgb = im.convert("RGBA" if im.mode in ("RGBA", "LA", "P") else "RGB")
                if rgb.width > 1600:
                    new_h = max(1, round(rgb.height * 1600 / rgb.width))
                    rgb = rgb.resize((1600, new_h), Image.Resampling.LANCZOS)
                fname = f"readme_visual_{len(saved) + 1:02d}.png"
                dest = media_dir / fname
                rgb.save(dest, format="PNG")
            saved.append(
                {
                    "id": f"readme_visual_{len(saved) + 1:02d}",
                    "filename": fname,
                    "kind": "readme_image",
                    "caption": item.get("alt") or "README 展示图",
                    "source_url": url,
                }
            )
            _emit_log(f"  [GitHub] 已下载 README 配图：{fname}", log_fn)
        except Exception:
            continue
    return saved


def capture_github_repo_screenshot(
    repo_url: str,
    out_png: Path,
    *,
    log_fn: Callable[[str], None] | None = None,
) -> bool:
    """Best-effort isolated Playwright screenshot of a GitHub repository page."""
    try:
        from hexmedia import playwright_env
        from media_utils import detect_browser

        local_pw = (
            ROOT / ".tools" / "playwright-cli" / "node_modules" / ".bin" / "playwright-cli"
        )
        installed_cli = str(local_pw) if local_pw.is_file() else shutil.which("playwright-cli")
        cli = (
            [installed_cli]
            if installed_cli
            else ["npx", "--yes", "--package", "@playwright/cli", "playwright-cli"]
        )
        cli.append("--session=gh-" + uuid.uuid4().hex[:9])

        out_path = Path(out_png).resolve()
        out_path.parent.mkdir(parents=True, exist_ok=True)
        work_dir = out_path.parent
        pw_env = playwright_env(cwd=work_dir)
        _, pw_browser, _ = detect_browser()

        def run_pw(*args: str, timeout: int = 60) -> None:
            done = subprocess.run(
                [*cli, *args],
                cwd=work_dir,
                env=pw_env,
                text=True,
                capture_output=True,
                timeout=timeout,
                check=False,
            )
            if done.returncode or "### Error" in done.stdout:
                raise RuntimeError((done.stdout + done.stderr)[-800:])

        with tempfile.TemporaryDirectory(dir=work_dir) as tmp:
            tmp_dir = Path(tmp)
            script_path = tmp_dir / "gh_capture.cjs"
            spec = {"url": repo_url, "outPath": str(out_path)}
            script_path.write_text(
                _GITHUB_SCREENSHOT_CODE.replace("SPEC", json.dumps(spec, ensure_ascii=False)),
                encoding="utf-8",
            )
            try:
                run_pw("open", "about:blank", "--browser", pw_browser, timeout=45)
                run_pw("run-code", "--filename", str(script_path), timeout=75)
            finally:
                subprocess.run(
                    [*cli, "close"],
                    cwd=work_dir,
                    env=pw_env,
                    capture_output=True,
                    timeout=15,
                    check=False,
                )
        if out_path.is_file() and out_path.stat().st_size > 4096:
            _emit_log(f"  [GitHub] 已截取仓库页面：{out_path.name}", log_fn)
            return True
    except Exception as exc:
        _emit_log(f"  [GitHub] Playwright 截图跳过（不影响剧本生成）：{exc}", log_fn)
    return False


def _filter_tree_paths(tree_items: list[dict[str, Any]], *, max_paths: int = 60) -> list[str]:
    depth1: list[str] = []
    depth2: list[str] = []
    for item in tree_items:
        raw_path = str(item.get("path") or "").strip()
        if not raw_path:
            continue
        parts = raw_path.split("/")
        if len(parts) > 2:
            continue
        if any(seg in _EXCLUDED_TREE_SEGMENTS or seg.startswith(".") for seg in parts):
            continue
        if parts[0].lower() == "changelogs":
            continue
        if parts[-1].lower() in _LOCKFILE_NAMES:
            continue
        suffix = "/" if item.get("type") == "tree" else ""
        entry = f"{raw_path}{suffix}"
        if len(parts) == 1:
            depth1.append(entry)
        else:
            depth2.append(entry)
    return (depth1 + depth2)[:max_paths]


def _parse_compact_int(raw: str) -> int:
    text = (raw or "").strip().lower().replace(",", "")
    if not text:
        return 0
    m = re.match(r"^(\d+(?:\.\d+)?)\s*([km])?$", text)
    if not m:
        digits = re.sub(r"[^\d]", "", text)
        return int(digits) if digits else 0
    num = float(m.group(1))
    suffix = m.group(2)
    if suffix == "k":
        num *= 1000
    elif suffix == "m":
        num *= 1_000_000
    return max(0, int(round(num)))


def _fetch_public_html_repo_fallback(
    client: httpx.Client,
    owner: str,
    repo: str,
    log_fn: Callable[[str], None] | None = None,
) -> dict[str, Any] | None:
    """Fallback scraper using GitHub web HTML + raw.githubusercontent.com when API returns 403."""
    html_url = f"https://github.com/{owner}/{repo}"
    _emit_log(f"  [GitHub] API 触发限流，切换公开页面与 Raw 回退采集：{html_url}", log_fn)
    page_resp = client.get(
        html_url,
        headers={
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
            "Accept": "text/html,application/xhtml+xml",
        },
    )
    if page_resp.status_code == 404:
        raise RuntimeError(f"找不到 GitHub 仓库 {owner}/{repo}（可能仓库不存在或为私有仓库）。")
    if page_resp.status_code != 200 or not page_resp.text:
        return None
    html_text = page_resp.text

    desc = ""
    og_m = re.search(
        r'<meta\s+property=["\']og:description["\']\s+content=["\']([^"\']*)["\']',
        html_text,
        re.IGNORECASE,
    ) or re.search(
        r'<meta\s+content=["\']([^"\']*)["\']\s+property=["\']og:description["\']',
        html_text,
        re.IGNORECASE,
    )
    if og_m:
        desc = unescape(og_m.group(1)).strip()
        suffix_re = re.compile(rf"\s*-\s*GitHub\s*-\s*{re.escape(owner)}/{re.escape(repo)}.*$", re.I)
        desc = suffix_re.sub("", desc).strip()
        if desc.startswith("Contribute to ") and "by creating an account on GitHub." in desc:
            desc = ""

    stars = 0
    star_m = re.search(
        r'id=["\']repo-stars-counter-star["\'][^>]*title=["\']([\d,]+)["\']', html_text
    ) or re.search(
        r'id=["\']repo-stars-counter-star["\'][^>]*>\s*([^<\s]+)\s*<', html_text
    ) or re.search(
        r'aria-label=["\']([\d,]+)\s+users\s+starred\s+this\s+repository["\']',
        html_text,
        re.IGNORECASE,
    )
    if star_m:
        stars = _parse_compact_int(star_m.group(1))

    forks = 0
    fork_m = re.search(
        r'id=["\']repo-network-counter["\'][^>]*title=["\']([\d,]+)["\']', html_text
    ) or re.search(
        r'id=["\']repo-network-counter["\'][^>]*>\s*([^<\s]+)\s*<', html_text
    )
    if fork_m:
        forks = _parse_compact_int(fork_m.group(1))

    languages_top: list[dict[str, Any]] = []
    for lang_m in re.finditer(
        r'itemprop=["\']programmingLanguage["\'][^>]*>([^<]+)<|'
        r'data-ga-click=["\']Repository, language stats[^"\']*["\'][^>]*>.*?<span[^>]*>([^<]+)</span>\s*<span[^>]*>([\d.]+)%</span>',
        html_text,
        re.DOTALL,
    ):
        if lang_m.group(2) and lang_m.group(3):
            languages_top.append(
                {"name": unescape(lang_m.group(2)).strip(), "pct": float(lang_m.group(3))}
            )
        elif lang_m.group(1):
            name = unescape(lang_m.group(1)).strip()
            if name and not any(x["name"] == name for x in languages_top):
                languages_top.append({"name": name, "pct": 100.0 if not languages_top else 0.0})
    languages_top = languages_top[:4]
    primary_language = languages_top[0]["name"] if languages_top else ""

    license_name = ""
    lic_m = re.search(
        r'([A-Za-z0-9._-]+(?:\s+[0-9.]+)?)\s+license\s*</a>',
        html_text,
        re.IGNORECASE,
    )
    if lic_m:
        license_name = unescape(lic_m.group(1)).strip()

    latest_release = ""
    rel_m = re.search(
        rf'href=["\']/{re.escape(owner)}/{re.escape(repo)}/releases/tag/([^"\']+)["\']',
        html_text,
    )
    if rel_m:
        latest_release = unescape(rel_m.group(1)).strip()

    topics = []
    for tm in re.finditer(
        r'class=["\'][^"\']*topic-tag[^"\']*["\'][^>]*>\s*([^<\n]+?)\s*</a>',
        html_text,
    ):
        t = unescape(tm.group(1)).strip()
        if t and t not in topics:
            topics.append(t)
        if len(topics) >= 8:
            break

    default_branch = "main"
    readme_text = ""
    for branch in ("main", "master"):
        try:
            raw_resp = client.get(
                f"https://raw.githubusercontent.com/{owner}/{repo}/{branch}/README.md"
            )
            if raw_resp.status_code == 200 and raw_resp.text.strip():
                default_branch = branch
                readme_text = raw_resp.text
                break
        except Exception:
            continue

    tree_paths: list[str] = []
    for tm in re.finditer(
        rf'href=["\']/{re.escape(owner)}/{re.escape(repo)}/(tree|blob)/{re.escape(default_branch)}/([^"\'#?]+)["\']',
        html_text,
    ):
        kind, rel = tm.group(1), unescape(tm.group(2)).strip("/")
        if "/" in rel or rel in _EXCLUDED_TREE_SEGMENTS or rel.lower() in _LOCKFILE_NAMES:
            continue
        entry = f"{rel}/" if kind == "tree" else rel
        if entry not in tree_paths:
            tree_paths.append(entry)
        if len(tree_paths) >= 40:
            break

    manifest_info: dict[str, str] | None = None
    for fname in _MANIFEST_CANDIDATES:
        if tree_paths and fname not in tree_paths:
            continue
        try:
            m_resp = client.get(
                f"https://raw.githubusercontent.com/{owner}/{repo}/{default_branch}/{fname}"
            )
            if m_resp.status_code == 200 and m_resp.text.strip():
                manifest_info = {"filename": fname, "excerpt": m_resp.text[:2500]}
                break
        except Exception:
            continue

    return {
        "full_name": f"{owner}/{repo}",
        "html_url": html_url,
        "description": desc,
        "stars": stars,
        "forks": forks,
        "language": primary_language,
        "languages_top": languages_top,
        "license": license_name,
        "homepage": "",
        "default_branch": default_branch,
        "latest_release": latest_release,
        "topics": topics,
        "readme_text": readme_text,
        "tree_paths": tree_paths,
        "manifest": manifest_info,
    }


def fetch_github_dossier(
    owner: str,
    repo: str,
    *,
    media_dir: Path | None = None,
    episode_id: str | None = None,
    capture_screenshot: bool = True,
    http_client: httpx.Client | None = None,
    log_fn: Callable[[str], None] | None = None,
) -> dict[str, Any]:
    """Fetch verified metadata, directory structure, README commands/visuals, and optional screenshot."""
    clean_owner = owner.strip()
    clean_repo = _normalize_repo_name(repo)
    if not _is_valid_owner_repo(clean_owner, clean_repo):
        raise ValueError(f"无效的 GitHub 仓库路径：{owner}/{repo}")

    api_base = f"https://api.github.com/repos/{clean_owner}/{clean_repo}"
    headers = _github_headers()
    close_client = http_client is None
    client = http_client or httpx.Client(timeout=20.0, follow_redirects=True)

    try:
        _emit_log(f"  [GitHub] 读取仓库元数据 {clean_owner}/{clean_repo}...", log_fn)
        repo_resp = client.get(api_base, headers=headers)
        if repo_resp.status_code == 404:
            raise RuntimeError(
                f"找不到 GitHub 仓库 {clean_owner}/{clean_repo}（可能仓库不存在或为私有仓库）。"
            )

        fallback_data: dict[str, Any] | None = None
        if repo_resp.status_code == 403:
            fallback_data = _fetch_public_html_repo_fallback(
                client, clean_owner, clean_repo, log_fn=log_fn
            )
            if fallback_data is None:
                raise RuntimeError(
                    "GitHub API 访问受限或触发速率限制（403），可在 .env 中配置 GITHUB_TOKEN 后重试。"
                )
        elif repo_resp.status_code >= 400:
            raise RuntimeError(
                f"读取 GitHub 仓库失败（HTTP {repo_resp.status_code}）。"
            )

        if fallback_data is not None:
            full_name = fallback_data["full_name"]
            default_branch = fallback_data["default_branch"]
            html_url = fallback_data["html_url"]
            license_name = fallback_data["license"]
            languages_top = fallback_data["languages_top"]
            primary_language = fallback_data["language"]
            latest_release = fallback_data["latest_release"]
            readme_text = fallback_data["readme_text"]
            tree_paths = fallback_data["tree_paths"]
            manifest_info = fallback_data["manifest"]
            repo_desc = fallback_data["description"]
            repo_stars = fallback_data["stars"]
            repo_forks = fallback_data["forks"]
            repo_homepage = fallback_data["homepage"]
            repo_topics = fallback_data["topics"]
        else:
            repo_data = repo_resp.json()
            full_name = str(repo_data.get("full_name") or f"{clean_owner}/{clean_repo}")
            default_branch = str(repo_data.get("default_branch") or "main")
            html_url = str(repo_data.get("html_url") or f"https://github.com/{full_name}")
            license_info = repo_data.get("license") or {}
            license_name = ""
            if isinstance(license_info, dict):
                license_name = str(
                    license_info.get("spdx_id") or license_info.get("name") or ""
                ).strip()
                if license_name.upper() == "NOASSERTION":
                    license_name = ""

            # Languages breakdown
            languages_top = []
            try:
                lang_resp = client.get(f"{api_base}/languages", headers=headers)
                if lang_resp.status_code == 200:
                    lang_map = lang_resp.json()
                    if isinstance(lang_map, dict) and lang_map:
                        total_bytes = sum(
                            int(v) for v in lang_map.values() if isinstance(v, (int, float))
                        )
                        if total_bytes > 0:
                            sorted_langs = sorted(
                                ((str(k), int(v)) for k, v in lang_map.items()),
                                key=lambda kv: kv[1],
                                reverse=True,
                            )[:4]
                            languages_top = [
                                {
                                    "name": name,
                                    "pct": round(val * 100.0 / total_bytes, 1),
                                }
                                for name, val in sorted_langs
                            ]
            except Exception:
                pass

            primary_language = str(repo_data.get("language") or "").strip()
            if not primary_language and languages_top:
                primary_language = languages_top[0]["name"]

            # Latest release tag
            latest_release = ""
            try:
                rel_resp = client.get(f"{api_base}/releases/latest", headers=headers)
                if rel_resp.status_code == 200:
                    rel_data = rel_resp.json()
                    if isinstance(rel_data, dict):
                        latest_release = str(
                            rel_data.get("tag_name") or rel_data.get("name") or ""
                        ).strip()
            except Exception:
                pass

            # README content
            readme_text = ""
            try:
                rm_resp = client.get(f"{api_base}/readme", headers=headers)
                if rm_resp.status_code == 200:
                    rm_json = rm_resp.json()
                    if isinstance(rm_json, dict) and rm_json.get("content"):
                        readme_text = base64.b64decode(rm_json["content"]).decode(
                            "utf-8", errors="replace"
                        )
            except Exception:
                pass
            if not readme_text:
                try:
                    raw_url = f"https://raw.githubusercontent.com/{clean_owner}/{clean_repo}/{default_branch}/README.md"
                    raw_resp = client.get(raw_url)
                    if raw_resp.status_code == 200:
                        readme_text = raw_resp.text
                except Exception:
                    pass

            # Repository directory tree (depth <= 2)
            tree_paths = []
            try:
                tree_resp = client.get(
                    f"{api_base}/git/trees/{default_branch}",
                    params={"recursive": "1"},
                    headers=headers,
                )
                if tree_resp.status_code == 200:
                    tree_data = tree_resp.json()
                    if isinstance(tree_data, dict) and isinstance(tree_data.get("tree"), list):
                        tree_paths = _filter_tree_paths(tree_data["tree"], max_paths=60)
            except Exception:
                pass

            # Top-level manifest file excerpt
            manifest_info = None
            top_files = {p.rstrip("/") for p in tree_paths if "/" not in p.rstrip("/")}
            candidates = [c for c in _MANIFEST_CANDIDATES if not top_files or c in top_files]
            for fname in candidates[:2]:
                try:
                    c_resp = client.get(f"{api_base}/contents/{fname}", headers=headers)
                    if c_resp.status_code == 200:
                        c_json = c_resp.json()
                        if isinstance(c_json, dict) and c_json.get("content"):
                            decoded = base64.b64decode(c_json["content"]).decode(
                                "utf-8", errors="replace"
                            )
                            manifest_info = {
                                "filename": fname,
                                "excerpt": decoded[:2500],
                            }
                            break
                except Exception:
                    continue

            repo_desc = str(repo_data.get("description") or "").strip()
            repo_stars = int(repo_data.get("stargazers_count") or 0)
            repo_forks = int(repo_data.get("forks_count") or 0)
            repo_homepage = str(repo_data.get("homepage") or "").strip()
            repo_topics = [
                str(t).strip()
                for t in (repo_data.get("topics") or [])[:8]
                if str(t).strip()
            ]

        readme_insights = _extract_readme_insights(
            readme_text,
            owner=clean_owner,
            repo=clean_repo,
            default_branch=default_branch,
        )

        # Media downloads & optional Playwright screenshot
        media_assets: list[dict[str, str]] = []
        if media_dir is not None:
            resolved_media = Path(media_dir).resolve()
            downloaded = _download_valid_readme_images(
                readme_insights["image_candidates"],
                resolved_media,
                client,
                max_images=2,
                log_fn=log_fn,
            )
            for item in downloaded:
                rem_path = (
                    f"episode_media/{episode_id}/{item['filename']}"
                    if episode_id
                    else item["filename"]
                )
                media_assets.append({**item, "remotion_path": rem_path})

            if capture_screenshot:
                shot_name = "repo_home.png"
                shot_ok = capture_github_repo_screenshot(
                    html_url, resolved_media / shot_name, log_fn=log_fn
                )
                if shot_ok:
                    rem_path = (
                        f"episode_media/{episode_id}/{shot_name}"
                        if episode_id
                        else shot_name
                    )
                    media_assets.append(
                        {
                            "id": "repo_home",
                            "filename": shot_name,
                            "kind": "repo_page",
                            "caption": f"{full_name} GitHub 仓库主页实拍",
                            "remotion_path": rem_path,
                        }
                    )

        captured_at = datetime.now(TZ).isoformat(timespec="seconds")
        dossier: dict[str, Any] = {
            "repo": {
                "url": html_url,
                "full_name": full_name,
                "owner": clean_owner,
                "name": clean_repo,
                "description": repo_desc,
                "stars": repo_stars,
                "forks": repo_forks,
                "language": primary_language,
                "languages_top": languages_top,
                "license": license_name,
                "homepage": repo_homepage,
                "default_branch": default_branch,
                "latest_release": latest_release,
                "topics": repo_topics,
                "captured_at": captured_at,
            },
            "tree": tree_paths,
            "manifest": manifest_info,
            "readme_headings": readme_insights["headings"],
            "readme_commands": readme_insights["commands"],
            "readme_excerpt": readme_insights["excerpt"],
            "media_assets": media_assets,
        }

        if media_dir is not None:
            dossier_path = Path(media_dir).resolve().parent / "repo_dossier.json"
            dossier_path.parent.mkdir(parents=True, exist_ok=True)
            dossier_path.write_text(
                json.dumps(dossier, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
        return dossier
    finally:
        if close_client:
            client.close()


def dossier_to_source_repo_meta(dossier: dict[str, Any]) -> SourceRepoMeta:
    """Convert a fetched repository dossier into validated `SourceRepoMeta`."""
    repo = dossier.get("repo") or {}
    return SourceRepoMeta(
        url=str(repo.get("url") or "").strip(),
        full_name=str(repo.get("full_name") or "").strip(),
        description=str(repo.get("description") or "").strip(),
        stars=max(0, int(repo.get("stars") or 0)),
        forks=max(0, int(repo.get("forks") or 0)),
        language=str(repo.get("language") or "").strip(),
        license=str(repo.get("license") or "").strip(),
        homepage=str(repo.get("homepage") or "").strip(),
        latest_release=str(repo.get("latest_release") or "").strip(),
        topics=[str(t).strip() for t in (repo.get("topics") or []) if str(t).strip()],
        captured_at=str(repo.get("captured_at") or "").strip(),
    )
