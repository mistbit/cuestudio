"""Protocol-agnostic LLM client supporting OpenAI-compatible, Anthropic Claude, and Google Gemini APIs."""

from __future__ import annotations

import base64
import ipaddress
import json
import os
import threading
import time
from typing import Any, Literal
from urllib.parse import urlsplit

import httpx
from openai import BadRequestError, OpenAI

_REAL_OPENAI_CLS = OpenAI
_REAL_HTTPX_CLIENT_CLS = httpx.Client
_CLIENT_POOL_LOCK = threading.Lock()
_OPENAI_CLIENT_POOL: dict[tuple[str, str, float, int], Any] = {}
_HTTPX_CLIENT_POOL: dict[float, httpx.Client] = {}
# Learned gateway capabilities keyed by (base_url, model, effort) — only active for real SDK calls.
_CAPABILITY_LOCK = threading.Lock()
_OPENAI_CAPABILITIES: dict[tuple[str, str, str], dict[str, Any]] = {}


def _get_pooled_openai_client(
    api_key: str, base_url: str, timeout: float, max_retries: int
) -> Any:
    key = (base_url, api_key, float(timeout), int(max_retries))
    with _CLIENT_POOL_LOCK:
        client = _OPENAI_CLIENT_POOL.get(key)
        if client is None:
            if len(_OPENAI_CLIENT_POOL) >= 16:
                _OPENAI_CLIENT_POOL.clear()
            client = _REAL_OPENAI_CLS(
                api_key=api_key,
                base_url=base_url,
                timeout=timeout,
                max_retries=max_retries,
            )
            _OPENAI_CLIENT_POOL[key] = client
        return client


def _get_pooled_httpx_client(timeout: float) -> httpx.Client:
    key = float(timeout)
    with _CLIENT_POOL_LOCK:
        client = _HTTPX_CLIENT_POOL.get(key)
        if client is None or client.is_closed:
            if len(_HTTPX_CLIENT_POOL) >= 8:
                _HTTPX_CLIENT_POOL.clear()
            client = _REAL_HTTPX_CLIENT_CLS(
                timeout=timeout,
                limits=httpx.Limits(max_connections=16, max_keepalive_connections=8),
            )
            _HTTPX_CLIENT_POOL[key] = client
        return client


def _apply_cached_openai_caps(
    kwargs: dict[str, Any], cap_key: tuple[str, str, str] | None
) -> dict[str, Any]:
    if cap_key is None:
        return kwargs
    with _CAPABILITY_LOCK:
        caps = _OPENAI_CAPABILITIES.get(cap_key)
    if not caps:
        return kwargs
    req = dict(kwargs)
    if caps.get("drop_reasoning_effort"):
        req.pop("reasoning_effort", None)
    if caps.get("use_max_completion_tokens") and "max_tokens" in req:
        req["max_completion_tokens"] = req.pop("max_tokens")
    if caps.get("drop_response_format"):
        req.pop("response_format", None)
    eb_mode = caps.get("extra_body_mode")
    if eb_mode == "drop":
        req.pop("extra_body", None)
    elif eb_mode == "enable_thinking_only" and "extra_body" in req:
        req["extra_body"] = {"enable_thinking": False}
    elif eb_mode == "thinking_only" and "extra_body" in req:
        req["extra_body"] = {"thinking": {"type": "disabled"}}
    elif eb_mode == "reasoning_none":
        req.pop("extra_body", None)
        req["reasoning_effort"] = "none"
    return req


def _record_openai_caps(
    orig: dict[str, Any],
    effective: dict[str, Any],
    cap_key: tuple[str, str, str] | None,
) -> None:
    if cap_key is None:
        return
    caps: dict[str, Any] = {}
    if "reasoning_effort" in orig and "reasoning_effort" not in effective:
        caps["drop_reasoning_effort"] = True
    if "max_tokens" in orig and "max_completion_tokens" in effective:
        caps["use_max_completion_tokens"] = True
    if "response_format" in orig and "response_format" not in effective:
        caps["drop_response_format"] = True
    if "extra_body" in orig:
        eff_eb = effective.get("extra_body")
        if eff_eb is None:
            caps["extra_body_mode"] = (
                "reasoning_none" if effective.get("reasoning_effort") == "none" else "drop"
            )
        elif isinstance(eff_eb, dict) and eff_eb != orig.get("extra_body"):
            if list(eff_eb.keys()) == ["enable_thinking"]:
                caps["extra_body_mode"] = "enable_thinking_only"
            elif list(eff_eb.keys()) == ["thinking"]:
                caps["extra_body_mode"] = "thinking_only"
    if caps:
        with _CAPABILITY_LOCK:
            _OPENAI_CAPABILITIES[cap_key] = caps

LLMProvider = Literal["openai", "anthropic", "gemini"]

DEFAULT_BASE_URLS: dict[str, str] = {
    "openai": "https://api.openai.com/v1",
    "anthropic": "https://api.anthropic.com",
    "gemini": "https://generativelanguage.googleapis.com",
}

DEFAULT_MODELS: dict[str, str] = {
    "openai": "gpt-4.1-mini",
    "anthropic": "claude-sonnet-4-5",
    "gemini": "gemini-2.5-flash",
}

LLM_PRESETS: list[dict[str, Any]] = [
    {
        "id": "openai",
        "label": "OpenAI 官方",
        "provider": "openai",
        "base_url": "https://api.openai.com/v1",
        "default_model": "gpt-4.1-mini",
        "key_required": True,
    },
    {
        "id": "anthropic",
        "label": "Anthropic Claude",
        "provider": "anthropic",
        "base_url": "https://api.anthropic.com",
        "default_model": "claude-sonnet-4-5",
        "key_required": True,
    },
    {
        "id": "gemini",
        "label": "Google Gemini",
        "provider": "gemini",
        "base_url": "https://generativelanguage.googleapis.com",
        "default_model": "gemini-2.5-flash",
        "key_required": True,
    },
    {
        "id": "deepseek",
        "label": "DeepSeek",
        "provider": "openai",
        "base_url": "https://api.deepseek.com/v1",
        "default_model": "deepseek-chat",
        "key_required": True,
    },
    {
        "id": "openrouter",
        "label": "OpenRouter",
        "provider": "openai",
        "base_url": "https://openrouter.ai/api/v1",
        "default_model": "openai/gpt-4.1-mini",
        "key_required": True,
    },
    {
        "id": "siliconflow",
        "label": "硅基流动",
        "provider": "openai",
        "base_url": "https://api.siliconflow.cn/v1",
        "default_model": "deepseek-ai/DeepSeek-V3",
        "key_required": True,
    },
    {
        "id": "ollama",
        "label": "Ollama 本地",
        "provider": "openai",
        "base_url": "http://127.0.0.1:11434/v1",
        "default_model": "qwen2.5:14b",
        "key_required": False,
    },
    {
        "id": "custom",
        "label": "自定义兼容网关",
        "provider": "openai",
        "base_url": "",
        "default_model": "",
        "key_required": True,
    },
]


class LLMError(RuntimeError):
    """Raised when an Anthropic/Gemini/custom LLM API call fails."""


def _sanitize(text: str, max_len: int = 240) -> str:
    from pipeline_tasks import sanitize_text

    return sanitize_text(text, max_len=max_len)


_RETRY_STATUSES = frozenset({429, 500, 502, 503, 504})

_DEFAULT_THINKING_MODEL_MARKERS = (
    "deepseek-flash",
    "deepseek-v4",
    "deepseek-v3.2",
    "qwen3",
    "glm-4.5",
    "kimi-k2-thinking",
)


def _prefers_explicit_thinking_disabled(model: str) -> bool:
    """Return True for OpenAI-compatible models that enable thinking by default unless disabled."""
    m = (model or "").strip().lower()
    if not m or "reasoner" in m or m == "deepseek-chat":
        return False
    return any(marker in m for marker in _DEFAULT_THINKING_MODEL_MARKERS)


def _openai_create_with_fallback(client: Any, kwargs: dict[str, Any]) -> Any:
    """Call OpenAI-compatible chat.completions.create with automatic parameter fallback."""
    req = dict(kwargs)
    reply = None
    for _ in range(5):
        try:
            reply = client.chat.completions.create(**req)
            break
        except BadRequestError as exc:
            err_low = str(exc).lower()
            if "reasoning_effort" in req and (
                "reasoning" in err_low
                or (
                    "max_completion_tokens" not in err_low
                    and "response_format" not in err_low
                    and "json_object" not in err_low
                    and "thinking" not in err_low
                )
            ):
                req.pop("reasoning_effort", None)
                continue
            if "extra_body" in req and any(
                k in err_low for k in ("thinking", "enable_thinking", "extra", "unknown", "unrecognized")
            ):
                eb = req.get("extra_body")
                if isinstance(eb, dict) and len(eb) > 1 and "thinking" in eb and "enable_thinking" in eb:
                    # Fallback step: try enable_thinking alone first if combined payload is rejected
                    req["extra_body"] = {"enable_thinking": eb["enable_thinking"]}
                else:
                    req.pop("extra_body", None)
                continue
            if "max_tokens" in req and "max_completion_tokens" in err_low:
                req["max_completion_tokens"] = req.pop("max_tokens")
                continue
            if "response_format" in req and any(
                k in err_low for k in ("response_format", "json_object", "json mode")
            ):
                req.pop("response_format", None)
                continue
            raise
    if reply is None:
        raise LLMError("OpenAI 兼容接口未返回有效响应")
    return reply, req


def _extract_openai_reply_meta(reply: Any) -> tuple[str, str, bool]:
    """Return (content, finish_reason_lower, has_reasoning_tokens)."""
    choice = reply.choices[0]
    msg = choice.message
    content = getattr(msg, "content", None) or ""
    finish_reason = str(getattr(choice, "finish_reason", "") or "").lower()
    usage = getattr(reply, "usage", None)
    details = getattr(usage, "completion_tokens_details", None) if usage else None
    reasoning_tokens = getattr(details, "reasoning_tokens", None) if details else None
    has_reasoning = bool(getattr(msg, "reasoning_content", None)) or bool(reasoning_tokens)
    return content, finish_reason, has_reasoning


def _looks_like_truncated_json(text: str, finish_reason: str) -> bool:
    """Return True if a JSON-mode reply was cut off mid-output due to token limit."""
    if finish_reason != "length":
        return False
    stripped = (text or "").strip()
    if not stripped:
        return True
    # Quick structural check: valid complete JSON object must end with '}' (or fenced '```') and parse cleanly
    try:
        candidate = stripped
        if candidate.startswith("```"):
            lines = candidate.splitlines()
            if len(lines) >= 2 and lines[-1].strip() == "```":
                candidate = "\n".join(lines[1:-1]).strip()
        json.loads(candidate)
        return False
    except Exception:
        return True


def _openai_complete_with_recovery(
    client: Any,
    kwargs: dict[str, Any],
    *,
    effort: str,
    max_tokens: int,
    model: str,
    return_effective: bool = False,
) -> Any:
    """Execute OpenAI-compatible completion and recover if thinking/length truncates JSON."""
    reply, effective_req = _openai_create_with_fallback(client, kwargs)
    content, finish_reason, has_reasoning = _extract_openai_reply_meta(reply)
    is_json_mode = isinstance(kwargs.get("response_format"), dict)
    truncated = (
        _looks_like_truncated_json(content, finish_reason)
        if is_json_mode
        else (not content.strip() and finish_reason == "length")
    )
    if content.strip() and not truncated:
        return (content, effective_req) if return_effective else content

    if finish_reason != "length" and not has_reasoning:
        return (content, effective_req) if return_effective else content

    # Recovery 1: when reasoning_effort is off (yet hidden thinking ate tokens), explicitly disable thinking
    # across all major OpenAI-compatible gateway conventions (vLLM/SGLang/OpenKodo/DeepSeek/OpenAI).
    if effort == "off":
        cur_eb = effective_req.get("extra_body") if isinstance(effective_req.get("extra_body"), dict) else {}
        disable_candidates: list[dict[str, Any]] = []
        if "enable_thinking" not in cur_eb:
            c0 = dict(effective_req)
            c0.pop("reasoning_effort", None)
            c0["extra_body"] = {"enable_thinking": False}
            disable_candidates.append(c0)
        if "thinking" not in cur_eb:
            c1 = dict(effective_req)
            c1.pop("reasoning_effort", None)
            c1["extra_body"] = {"thinking": {"type": "disabled"}}
            disable_candidates.append(c1)
        if effective_req.get("reasoning_effort") != "none":
            c2 = dict(effective_req)
            c2.pop("extra_body", None)
            c2["reasoning_effort"] = "none"
            disable_candidates.append(c2)

        for cand in disable_candidates:
            try:
                reply2 = client.chat.completions.create(**cand)
            except BadRequestError:
                continue
            content2, finish2, has_r2 = _extract_openai_reply_meta(reply2)
            trunc2 = (
                _looks_like_truncated_json(content2, finish2)
                if is_json_mode
                else (not content2.strip() and finish2 == "length")
            )
            if content2.strip() and not trunc2:
                return (content2, cand) if return_effective else content2
            # Prefer a non-reasoning or longer reply if still truncated
            if (not has_r2 and has_reasoning) or len(content2) > len(content):
                content, finish_reason, has_reasoning = content2, finish2, has_r2
                effective_req = cand

    # Recovery 2: expand token budget once so thinking + full JSON output both fit.
    limit_key = "max_completion_tokens" if "max_completion_tokens" in effective_req else "max_tokens"
    cur_limit = int(effective_req.get(limit_key) or max_tokens)
    boosted = min(32768, max(cur_limit * 2, cur_limit + 6144))
    if boosted > cur_limit and finish_reason == "length":
        boost_req = dict(effective_req)
        boost_req[limit_key] = boosted
        reply3, effective_req = _openai_create_with_fallback(client, boost_req)
        content3, finish3, has_r3 = _extract_openai_reply_meta(reply3)
        trunc3 = (
            _looks_like_truncated_json(content3, finish3)
            if is_json_mode
            else (not content3.strip() and finish3 == "length")
        )
        if content3.strip() and not trunc3:
            return (content3, effective_req) if return_effective else content3
        content, finish_reason, has_reasoning = content3, finish3, has_r3
        cur_limit = int(effective_req.get(limit_key) or boosted)

    if finish_reason == "length":
        if not content.strip():
            raise LLMError(
                f"模型「{model}」思考链耗尽了输出上限（max_tokens={cur_limit}），未输出正文 JSON；"
                "请在「设置与环境 → 模型与语音」调大单次输出上限或关闭推理深度后重试。"
            )
        raise LLMError(
            f"模型「{model}」输出在达到上限（max_tokens={cur_limit}）时被截断（JSON 未闭合）；"
            "请在「设置与环境 → 模型与语音」调大单次输出上限（建议 8192~16384）或缩短目标时长后重试。"
        )
    return (content, effective_req) if return_effective else content


def is_local_endpoint(url: str) -> bool:
    try:
        host = (urlsplit(url.strip()).hostname or "").lower().rstrip(".")
    except ValueError:
        return False
    if not host:
        return False
    if host in ("127.0.0.1", "localhost", "::1", "host.docker.internal"):
        return True
    if host.endswith(".local") or "." not in host:
        return True
    try:
        ip = ipaddress.ip_address(host)
        return ip.is_private or ip.is_loopback or ip.is_link_local
    except ValueError:
        return False


def _normalize_convo_messages(
    messages: list[dict[str, str]],
    *,
    assistant_role: str = "assistant",
) -> tuple[str, list[dict[str, str]]]:
    sys_parts = [
        str(m.get("content") or "")
        for m in messages
        if m.get("role") == "system" and str(m.get("content") or "").strip()
    ]
    convo: list[dict[str, str]] = []
    for m in messages:
        if m.get("role") == "system":
            continue
        role = assistant_role if m.get("role") == "assistant" else "user"
        text = str(m.get("content") or "")
        if role == assistant_role and not text.strip():
            continue
        if convo and convo[-1]["role"] == role:
            convo[-1]["content"] = f"{convo[-1]['content']}\n\n{text}".strip()
        else:
            convo.append({"role": role, "content": text})
    return "\n\n".join(sys_parts), convo


def _retry_delay(attempt: int, response: httpx.Response | None = None) -> float:
    if response is not None:
        raw = (response.headers.get("retry-after") or "").strip()
        if raw:
            try:
                return max(0.1, min(5.0, float(raw)))
            except ValueError:
                pass
    return min(4.0, 0.75 * (2**attempt))


def _post_with_retry(
    client: httpx.Client,
    url: str,
    *,
    json_payload: dict[str, Any],
    headers: dict[str, str],
    max_retries: int,
    label: str,
) -> httpx.Response:
    retries = max(0, int(max_retries))
    for attempt in range(retries + 1):
        try:
            res = client.post(url, json=json_payload, headers=headers)
        except httpx.HTTPError as exc:
            if attempt < retries:
                time.sleep(_retry_delay(attempt))
                continue
            raise LLMError(f"{label} API 连接失败：{_sanitize(str(exc))}") from exc
        if res.status_code in _RETRY_STATUSES and attempt < retries:
            time.sleep(_retry_delay(attempt, res))
            continue
        return res
    raise LLMError(f"{label} API 请求失败")


def normalize_provider(value: str | None) -> LLMProvider:
    raw = (value or "openai").strip().lower()
    if raw == "anthropic":
        return "anthropic"
    if raw == "gemini":
        return "gemini"
    return "openai"


def normalize_effort(value: str | None) -> str:
    raw = (value or "").strip().lower()
    return raw if raw in ("low", "medium", "high") else "off"


def resolve_llm_config() -> dict[str, Any]:
    """Resolve effective LLM protocol, endpoint, credentials, and generation defaults."""
    provider = normalize_provider(os.getenv("LLM_PROVIDER", "openai"))

    llm_base = os.getenv("LLM_BASE_URL", "").strip()
    if llm_base:
        base_url = llm_base
    elif provider == "anthropic":
        base_url = os.getenv("ANTHROPIC_BASE_URL", "").strip() or DEFAULT_BASE_URLS["anthropic"]
    elif provider == "gemini":
        base_url = os.getenv("GEMINI_BASE_URL", "").strip() or DEFAULT_BASE_URLS["gemini"]
    else:
        base_url = (
            os.getenv("MAGPIE_BASE_URL", "").strip()
            or os.getenv("OPENAI_BASE_URL", "").strip()
            or DEFAULT_BASE_URLS["openai"]
        )
    base_url = base_url.rstrip("/")

    llm_key = os.getenv("LLM_API_KEY", "").strip()
    if llm_key:
        api_key = llm_key
    elif provider == "anthropic":
        api_key = os.getenv("ANTHROPIC_API_KEY", "").strip()
    elif provider == "gemini":
        api_key = (
            os.getenv("GEMINI_API_KEY", "").strip()
            or os.getenv("GOOGLE_API_KEY", "").strip()
        )
    else:
        api_key = (
            os.getenv("MAGPIE_API_KEY", "").strip()
            or os.getenv("OPENAI_API_KEY", "").strip()
        )

    model = (
        os.getenv("LLM_MODEL", "").strip()
        or os.getenv("MAGPIE_MODEL", "").strip()
        or DEFAULT_MODELS[provider]
    )
    effort = normalize_effort(
        os.getenv("LLM_REASONING_EFFORT", "")
        or os.getenv("MAGPIE_REASONING_EFFORT", "")
    )
    raw_max = (
        os.getenv("LLM_MAX_TOKENS", "").strip()
        or os.getenv("MAGPIE_MAX_TOKENS", "").strip()
    )
    try:
        max_tokens = max(1024, min(32768, int(raw_max))) if raw_max else 4096
        max_tokens_configured = bool(raw_max)
    except ValueError:
        max_tokens = 4096
        max_tokens_configured = False

    is_local = is_local_endpoint(base_url)
    key_configured = bool(api_key)
    ready = bool(api_key or (provider == "openai" and is_local))

    return {
        "provider": provider,
        "base_url": base_url,
        "api_key": api_key,
        "model": model,
        "reasoning_effort": effort,
        "max_tokens": max_tokens,
        "max_tokens_configured": max_tokens_configured,
        "is_local": is_local,
        "key_configured": key_configured,
        "ready": ready,
    }


def _anthropic_url(base_url: str, path: str) -> str:
    clean = base_url.strip().rstrip("/")
    rel = path.lstrip("/")
    if clean.endswith("/v1"):
        return f"{clean}/{rel}"
    return f"{clean}/v1/{rel}"


def _gemini_url(base_url: str, path: str) -> str:
    clean = base_url.strip().rstrip("/")
    rel = path.lstrip("/")
    if clean.endswith("/v1beta") or clean.endswith("/v1"):
        return f"{clean}/{rel}"
    return f"{clean}/v1beta/{rel}"


def complete_json(
    messages: list[dict[str, str]],
    *,
    max_tokens: int,
    timeout: float = 100.0,
    max_retries: int = 2,
    openai_cls: Any = None,
) -> tuple[str, str]:
    """Execute one JSON-mode chat completion across OpenAI, Anthropic, or Gemini protocols."""
    cfg = resolve_llm_config()
    if not cfg["ready"]:
        raise ValueError("请在「制作环境 → 文稿大模型」或 .env 中配置 LLM_API_KEY")

    provider = cfg["provider"]
    base_url = cfg["base_url"]
    api_key = cfg["api_key"]
    model = cfg["model"]
    effort = cfg["reasoning_effort"]

    if provider == "openai":
        cls = openai_cls or OpenAI
        req_key = api_key or "ollama"
        eff_max_tokens = (
            max(int(max_tokens), int(cfg.get("max_tokens") or 0))
            if cfg.get("max_tokens_configured")
            else int(max_tokens)
        )
        kwargs: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "response_format": {"type": "json_object"},
            "max_tokens": eff_max_tokens,
        }
        if effort in ("low", "medium", "high"):
            kwargs["reasoning_effort"] = effort
        elif effort == "off" and _prefers_explicit_thinking_disabled(model):
            host_low = (urlsplit(base_url).hostname or "").lower()
            if host_low == "api.deepseek.com" or host_low.endswith(".deepseek.com"):
                kwargs["extra_body"] = {"thinking": {"type": "disabled"}}
            else:
                # Third-party gateways (vLLM/OpenKodo/Qwen3/SiliconFlow): send both flags;
                # `_openai_create_with_fallback` degrades gracefully if a strict gateway rejects either.
                kwargs["extra_body"] = {
                    "thinking": {"type": "disabled"},
                    "enable_thinking": False,
                }
        use_pool = openai_cls is None and cls is _REAL_OPENAI_CLS
        cap_key = (base_url, model, effort) if use_pool else None
        req_kwargs = _apply_cached_openai_caps(kwargs, cap_key)
        if use_pool:
            client = _get_pooled_openai_client(req_key, base_url, timeout, max_retries)
            content, eff_req = _openai_complete_with_recovery(
                client,
                req_kwargs,
                effort=effort,
                max_tokens=eff_max_tokens,
                model=model,
                return_effective=True,
            )
            _record_openai_caps(kwargs, eff_req, cap_key)
        else:
            with cls(
                api_key=req_key,
                base_url=base_url,
                timeout=timeout,
                max_retries=max_retries,
            ) as client:
                content = _openai_complete_with_recovery(
                    client,
                    req_kwargs,
                    effort=effort,
                    max_tokens=eff_max_tokens,
                    model=model,
                )
        return content, model

    if provider == "anthropic":
        sys_text, convo = _normalize_convo_messages(messages, assistant_role="assistant")
        payload: dict[str, Any] = {
            "model": model,
            "max_tokens": max_tokens,
            "messages": convo,
        }
        if sys_text:
            payload["system"] = sys_text
        if effort in ("low", "medium", "high"):
            budget = {"low": 1024, "medium": 2048, "high": 4096}[effort]
            payload["thinking"] = {"type": "enabled", "budget_tokens": budget}
            payload["max_tokens"] = max(max_tokens, budget + 1024)
        headers = {
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        }
        url = _anthropic_url(base_url, "messages")
        with httpx.Client(timeout=timeout) as client:
            res = _post_with_retry(
                client,
                url,
                json_payload=payload,
                headers=headers,
                max_retries=max_retries,
                label="Anthropic",
            )
            if res.status_code == 400 and "thinking" in payload:
                payload.pop("thinking", None)
                payload["max_tokens"] = max_tokens
                res = _post_with_retry(
                    client,
                    url,
                    json_payload=payload,
                    headers=headers,
                    max_retries=max_retries,
                    label="Anthropic",
                )
        if res.status_code >= 400:
            raise LLMError(f"Anthropic API HTTP {res.status_code}: {_sanitize(res.text)}")
        try:
            data = res.json()
        except ValueError as exc:
            raise LLMError(f"Anthropic API 返回非 JSON 响应：{_sanitize(res.text)}") from exc
        blocks = data.get("content") or []
        text = "".join(
            str(b.get("text") or "")
            for b in blocks
            if isinstance(b, dict) and b.get("type") == "text"
        )
        return text, model

    # Gemini generateContent protocol
    sys_text, convo = _normalize_convo_messages(messages, assistant_role="model")
    contents = [
        {"role": m["role"], "parts": [{"text": m["content"]}]}
        for m in convo
    ]
    gen_cfg: dict[str, Any] = {
        "maxOutputTokens": max_tokens,
        "responseMimeType": "application/json",
    }
    if effort in ("low", "medium", "high"):
        budget = {"low": 1024, "medium": 2048, "high": 4096}[effort]
        gen_cfg["thinkingConfig"] = {"thinkingBudget": budget}
        gen_cfg["maxOutputTokens"] = max(max_tokens, budget + 1024)
    payload = {
        "contents": contents,
        "generationConfig": gen_cfg,
    }
    if sys_text:
        payload["systemInstruction"] = {"parts": [{"text": sys_text}]}
    headers = {
        "x-goog-api-key": api_key,
        "content-type": "application/json",
    }
    url = _gemini_url(base_url, f"models/{model}:generateContent")
    with httpx.Client(timeout=timeout) as client:
        res = _post_with_retry(
            client,
            url,
            json_payload=payload,
            headers=headers,
            max_retries=max_retries,
            label="Gemini",
        )
        if res.status_code == 400 and "thinkingConfig" in gen_cfg:
            gen_cfg.pop("thinkingConfig", None)
            gen_cfg["maxOutputTokens"] = max_tokens
            res = _post_with_retry(
                client,
                url,
                json_payload=payload,
                headers=headers,
                max_retries=max_retries,
                label="Gemini",
            )
    if res.status_code >= 400:
        raise LLMError(f"Gemini API HTTP {res.status_code}: {_sanitize(res.text)}")
    try:
        data = res.json()
    except ValueError as exc:
        raise LLMError(f"Gemini API 返回非 JSON 响应：{_sanitize(res.text)}") from exc
    cands = data.get("candidates") or []
    if not cands:
        raise LLMError("Gemini API 未返回任何候选输出（可能触发安全过滤）")
    finish_reason = str(cands[0].get("finishReason") or "")
    parts = (cands[0].get("content") or {}).get("parts") or []
    text = "".join(
        str(p.get("text") or "")
        for p in parts
        if isinstance(p, dict) and not p.get("thought")
    )
    if not text.strip() and finish_reason in ("SAFETY", "RECITATION", "PROHIBITED_CONTENT"):
        raise LLMError(f"Gemini 未返回有效内容（finishReason={finish_reason}）")
    if not text.strip() and finish_reason == "MAX_TOKENS":
        boosted = min(16384, max(int(gen_cfg["maxOutputTokens"]) * 2, int(gen_cfg["maxOutputTokens"]) + 4096))
        retry_gen = dict(gen_cfg)
        retry_gen["maxOutputTokens"] = boosted
        if effort == "off":
            retry_gen["thinkingConfig"] = {"thinkingBudget": 0}
        retry_payload = dict(payload, generationConfig=retry_gen)
        with httpx.Client(timeout=timeout) as client:
            res2 = _post_with_retry(
                client,
                url,
                json_payload=retry_payload,
                headers=headers,
                max_retries=max_retries,
                label="Gemini",
            )
            if res2.status_code == 400 and "thinkingConfig" in retry_gen:
                retry_gen.pop("thinkingConfig", None)
                res2 = _post_with_retry(
                    client,
                    url,
                    json_payload=dict(payload, generationConfig=retry_gen),
                    headers=headers,
                    max_retries=max_retries,
                    label="Gemini",
                )
        if res2.status_code < 400:
            try:
                data2 = res2.json()
                cands2 = data2.get("candidates") or []
                if cands2:
                    parts2 = (cands2[0].get("content") or {}).get("parts") or []
                    text2 = "".join(
                        str(p.get("text") or "")
                        for p in parts2
                        if isinstance(p, dict) and not p.get("thought")
                    )
                    if text2.strip():
                        return text2, model
            except ValueError:
                pass
        raise LLMError(
            f"模型「{model}」思考链耗尽了输出上限（maxOutputTokens={boosted}），未返回正文 JSON；"
            "请在「设置与环境 → 模型与语音」调大单次输出上限后重试。"
        )
    return text, model


def complete_vision_json(
    system_prompt: str,
    user_text: str,
    image_bytes: bytes,
    *,
    mime_type: str = "image/jpeg",
    max_tokens: int = 1024,
    timeout: float = 45.0,
    max_retries: int = 1,
    openai_cls: Any = None,
) -> tuple[str, str]:
    """Execute one multimodal image + text JSON completion across OpenAI, Anthropic, or Gemini."""
    cfg = resolve_llm_config()
    if not cfg["ready"]:
        raise ValueError("请在「制作环境 → 文稿大模型」或 .env 中配置 LLM_API_KEY")
    if not image_bytes:
        raise ValueError("视觉模型输入图片为空")

    b64 = base64.b64encode(image_bytes).decode("ascii")
    provider = cfg["provider"]
    base_url = cfg["base_url"]
    api_key = cfg["api_key"]
    model = cfg["model"]
    effort = cfg["reasoning_effort"]

    if provider == "openai":
        cls = openai_cls or OpenAI
        req_key = api_key or "ollama"
        vision_messages: list[dict[str, Any]] = []
        if system_prompt.strip():
            vision_messages.append({"role": "system", "content": system_prompt.strip()})
        vision_messages.append(
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": user_text},
                    {
                        "type": "image_url",
                        "image_url": {
                            "url": f"data:{mime_type};base64,{b64}",
                            "detail": "low",
                        },
                    },
                ],
            }
        )
        kwargs: dict[str, Any] = {
            "model": model,
            "messages": vision_messages,
            "response_format": {"type": "json_object"},
            "max_tokens": max_tokens,
        }
        if effort in ("low", "medium", "high"):
            kwargs["reasoning_effort"] = effort
        elif effort == "off" and _prefers_explicit_thinking_disabled(model):
            kwargs["extra_body"] = {
                "thinking": {"type": "disabled"},
                "enable_thinking": False,
            }
        with cls(
            api_key=req_key,
            base_url=base_url,
            timeout=timeout,
            max_retries=max_retries,
        ) as client:
            content = _openai_complete_with_recovery(
                client,
                kwargs,
                effort=effort,
                max_tokens=max_tokens,
                model=model,
            )
        return content, model

    if provider == "anthropic":
        payload: dict[str, Any] = {
            "model": model,
            "max_tokens": max_tokens,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {
                            "type": "image",
                            "source": {
                                "type": "base64",
                                "media_type": mime_type,
                                "data": b64,
                            },
                        },
                        {"type": "text", "text": user_text},
                    ],
                }
            ],
        }
        if system_prompt.strip():
            payload["system"] = system_prompt.strip()
        headers = {
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        }
        url = _anthropic_url(base_url, "messages")
        with httpx.Client(timeout=timeout) as client:
            res = _post_with_retry(
                client,
                url,
                json_payload=payload,
                headers=headers,
                max_retries=max_retries,
                label="Anthropic Vision",
            )
        if res.status_code >= 400:
            raise LLMError(f"Anthropic Vision HTTP {res.status_code}: {_sanitize(res.text)}")
        data = res.json()
        blocks = data.get("content") or []
        text = "".join(
            str(b.get("text") or "")
            for b in blocks
            if isinstance(b, dict) and b.get("type") == "text"
        )
        return text, model

    # Gemini generateContent multimodal protocol
    gen_cfg: dict[str, Any] = {
        "maxOutputTokens": max_tokens,
        "responseMimeType": "application/json",
    }
    payload = {
        "contents": [
            {
                "role": "user",
                "parts": [
                    {"inlineData": {"mimeType": mime_type, "data": b64}},
                    {"text": user_text},
                ],
            }
        ],
        "generationConfig": gen_cfg,
    }
    if system_prompt.strip():
        payload["systemInstruction"] = {"parts": [{"text": system_prompt.strip()}]}
    headers = {
        "x-goog-api-key": api_key,
        "content-type": "application/json",
    }
    url = _gemini_url(base_url, f"models/{model}:generateContent")
    with httpx.Client(timeout=timeout) as client:
        res = _post_with_retry(
            client,
            url,
            json_payload=payload,
            headers=headers,
            max_retries=max_retries,
            label="Gemini Vision",
        )
    if res.status_code >= 400:
        raise LLMError(f"Gemini Vision HTTP {res.status_code}: {_sanitize(res.text)}")
    data = res.json()
    cands = data.get("candidates") or []
    if not cands:
        raise LLMError("Gemini Vision 未返回任何候选输出")
    parts = (cands[0].get("content") or {}).get("parts") or []
    text = "".join(
        str(p.get("text") or "")
        for p in parts
        if isinstance(p, dict) and not p.get("thought")
    )
    return text, model


def probe_llm_models(
    *,
    provider: str | None = None,
    base_url: str | None = None,
    api_key: str | None = None,
    checked_model: str | None = None,
    http_client_cls: Any = None,
) -> dict[str, Any]:
    """Test endpoint connectivity, fetch available models, and verify checked_model presence."""
    cfg = resolve_llm_config()
    eff_provider = normalize_provider(provider or cfg["provider"])
    if base_url is not None and base_url.strip():
        eff_base = base_url.strip().rstrip("/")
    elif eff_provider == cfg["provider"]:
        eff_base = cfg["base_url"]
    else:
        eff_base = DEFAULT_BASE_URLS[eff_provider]

    if api_key is not None and api_key.strip():
        eff_key = api_key.strip()
    elif eff_provider == cfg["provider"] and eff_base == cfg["base_url"]:
        eff_key = cfg["api_key"]
    else:
        eff_key = ""

    target_model = (
        checked_model.strip()
        if checked_model is not None and checked_model.strip()
        else cfg["model"]
    )

    eff_local = is_local_endpoint(eff_base)
    if not eff_key and not (eff_provider == "openai" and eff_local):
        changed_endpoint = (eff_provider != cfg["provider"] or eff_base != cfg["base_url"]) and cfg["key_configured"]
        err_msg = (
            "更换网关地址或协议后，请输入对应的 API Key 再测试连通（本地免 Key 接口除外）"
            if changed_endpoint
            else "尚未配置 API Key（本地 Ollama 等接口可填写 http://127.0.0.1:11434/v1 免 Key 使用）"
        )
        return {
            "ok": False,
            "provider": eff_provider,
            "error": err_msg,
            "models": [],
            "current": cfg["model"],
            "checked_model": target_model,
            "model_available": None,
        }

    try:
        client_factory = http_client_cls or httpx.Client
        with client_factory(timeout=10) as client:
            if eff_provider == "anthropic":
                res = client.get(
                    _anthropic_url(eff_base, "models"),
                    headers={
                        "x-api-key": eff_key,
                        "anthropic-version": "2023-06-01",
                    },
                )
                res.raise_for_status()
                data = res.json().get("data") or []
                models = [
                    {
                        "id": str(item.get("id") or ""),
                        "label": str(item.get("display_name") or item.get("id") or ""),
                    }
                    for item in data
                    if isinstance(item, dict) and item.get("id")
                ]
            elif eff_provider == "gemini":
                res = client.get(
                    _gemini_url(eff_base, "models"),
                    headers={"x-goog-api-key": eff_key},
                )
                res.raise_for_status()
                data = res.json().get("models") or []
                models = []
                for item in data:
                    if not isinstance(item, dict) or not item.get("name"):
                        continue
                    methods = item.get("supportedGenerationMethods")
                    if isinstance(methods, list) and methods and "generateContent" not in methods:
                        continue
                    mid = str(item["name"]).removeprefix("models/")
                    label = str(item.get("displayName") or mid)
                    models.append({"id": mid, "label": label})
            else:
                res = client.get(
                    f"{eff_base}/models",
                    headers={"Authorization": f"Bearer {eff_key or 'ollama'}"},
                )
                res.raise_for_status()
                data = res.json().get("data") or []
                models = [
                    {
                        "id": str(item.get("id") or ""),
                        "label": str(
                            item.get("magpie_label")
                            or item.get("display_name")
                            or item.get("id")
                            or ""
                        ),
                    }
                    for item in data
                    if isinstance(item, dict) and item.get("id")
                ]
        model_ids = {m["id"] for m in models}
        model_available = (
            (target_model in model_ids) if (target_model and models) else None
        )
        return {
            "ok": True,
            "provider": eff_provider,
            "models": models,
            "current": cfg["model"],
            "checked_model": target_model,
            "model_available": model_available,
        }
    except Exception as exc:
        return {
            "ok": False,
            "provider": eff_provider,
            "error": _sanitize(f"{type(exc).__name__}: {exc}", max_len=240),
            "models": [],
            "current": cfg["model"],
            "checked_model": target_model,
            "model_available": None,
        }
