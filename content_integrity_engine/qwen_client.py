"""Qwen Cloud (Alibaba Cloud Model Studio / DashScope) provider and provider selector.

Status: implemented, NOT verified against the live service (account verification blocked).

Provider selection is controlled in one place via ``build_llm_provider()``:
  - ``LLM_PROVIDER=kimi`` (default): uses Kimi via ai& (``AIAND_API_KEY``). No Qwen key required.
  - ``LLM_PROVIDER=qwen``: uses Qwen Cloud when ``QWEN_API_KEY`` (or ``DASHSCOPE_API_KEY``) is
    set, with automatic fallback to Kimi if ``AIAND_API_KEY`` is configured. If the Qwen key is
    missing at startup, it falls back cleanly to Kimi rather than crashing.
  - ``USE_QWEN_CLOUD=true`` is still supported as a backward-compatible alias when
    ``LLM_PROVIDER`` is not explicitly set.
"""

from __future__ import annotations

import logging
import os
import re
import sys
import threading
from typing import Any

from dotenv import load_dotenv
from openai import APIConnectionError, APIError, APITimeoutError, OpenAI

from kimi_client import KimiProvider
from llm_client import LLMProvider

logger = logging.getLogger(__name__)

_DEFAULT_REGION = "ap-southeast-1"
_DEFAULT_BASE_URL = "https://dashscope-intl.aliyuncs.com/compatible-mode/v1"
_DEFAULT_MODEL = "qwen-plus"
_TIMEOUT_SECONDS = 60
_MAX_CONCURRENT_REQUESTS = 3

_SECRET_PATTERN = re.compile(
    r"(Bearer\s+[A-Za-z0-9._\-]+|sk-[A-Za-z0-9_\-]{8,}|dtn_[A-Za-z0-9_\-]{8,}|eyJ[A-Za-z0-9._\-]{16,})"
)


def _sanitize(text: str) -> str:
    return _SECRET_PATTERN.sub("[REDACTED]", text or "")


def _is_truthy(value: str | None) -> bool:
    if value is None:
        return False
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _clean_env(name: str) -> str:
    return (os.getenv(name) or "").strip()


def _qwen_api_key_configured() -> bool:
    key = _clean_env("QWEN_API_KEY") or _clean_env("DASHSCOPE_API_KEY")
    return bool(key) and not key.lower().startswith("your-")


def resolve_selected_provider() -> str:
    """Resolve the requested provider from env vars: ``'kimi'`` (default) or ``'qwen'``."""
    raw = _clean_env("LLM_PROVIDER").lower()
    if raw in {"kimi", "qwen"}:
        return raw
    if raw:
        logger.warning(
            "Unknown LLM_PROVIDER value; defaulting to 'kimi'. Expected 'kimi' or 'qwen'."
        )
        return "kimi"
    # Backward-compatible alias.
    if _is_truthy(os.getenv("USE_QWEN_CLOUD", "false")):
        return "qwen"
    return "kimi"


def _default_base_url_for_region(region: str) -> str:
    if region == "cn-beijing":
        return "https://dashscope.aliyuncs.com/compatible-mode/v1"
    if region == "us-east-1":
        return "https://dashscope-us.aliyuncs.com/compatible-mode/v1"
    return _DEFAULT_BASE_URL


class QwenProvider(LLMProvider):
    """LLM provider routing through Alibaba Cloud Model Studio's OpenAI-compatible API.

    Status: implemented, NOT verified against the live service (account verification blocked).
    """

    provider_name = "qwen"

    def __init__(
        self,
        model: str | None = None,
        *,
        client: OpenAI | None = None,
        base_url: str | None = None,
        region: str | None = None,
        max_concurrent_requests: int = _MAX_CONCURRENT_REQUESTS,
    ) -> None:
        load_dotenv()
        api_key = _clean_env("QWEN_API_KEY") or _clean_env("DASHSCOPE_API_KEY")
        if client is None and (not api_key or api_key.lower().startswith("your-")):
            raise RuntimeError(
                "QWEN_API_KEY (or DASHSCOPE_API_KEY) is required when LLM_PROVIDER=qwen "
                "and no fallback AIAND_API_KEY is configured."
            )
        self.region = region or _clean_env("QWEN_REGION") or _DEFAULT_REGION
        resolved_base_url = (
            base_url
            or _clean_env("QWEN_BASE_URL")
            or _default_base_url_for_region(self.region)
        )
        self.base_url = resolved_base_url
        self.client = client or OpenAI(
            base_url=resolved_base_url,
            api_key=api_key,
            timeout=_TIMEOUT_SECONDS,
            max_retries=1,
        )
        self.model = model or _clean_env("QWEN_MODEL") or _DEFAULT_MODEL
        # Bound parallel burst calls so free-tier RPM/TPM limits are respected.
        self._semaphore = threading.Semaphore(max(1, max_concurrent_requests))

    def complete(
        self,
        system_prompt: str,
        user_prompt: str,
        *,
        temperature: float | None = None,
    ) -> str:
        """Return a text completion from Qwen Cloud using streaming chat completions."""
        request: dict[str, Any] = {
            "model": self.model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "max_tokens": 8192,
            "stream": True,
        }
        if temperature is not None:
            request["temperature"] = temperature

        try:
            with self._semaphore:
                stream = self.client.chat.completions.create(**request)
                content_chunks: list[str] = []
                reasoning_chunks: list[str] = []

                for chunk in stream:
                    delta = chunk.choices[0].delta if chunk.choices else None
                    if delta is None:
                        continue

                    if delta.content:
                        content_chunks.append(delta.content)

                    reasoning = getattr(delta, "reasoning_content", None)
                    if reasoning:
                        reasoning_chunks.append(reasoning)

            content = "".join(content_chunks)
            print(
                f"[QwenProvider] model={self.model} | "
                f"content_len={len(content)} | "
                f"reasoning_len={sum(len(r) for r in reasoning_chunks)}",
                file=sys.stderr,
            )
            return content

        except APITimeoutError:
            print(
                f"[QwenProvider] Request to {self.model} timed out after {_TIMEOUT_SECONDS}s.",
                file=sys.stderr,
            )
            raise
        except APIConnectionError:
            print(
                f"[QwenProvider] Connection error reaching Qwen Cloud for model {self.model}.",
                file=sys.stderr,
            )
            raise
        except APIError as exc:
            print(
                f"[QwenProvider] API error from {self.model} (status {getattr(exc, 'status_code', '?')}).",
                file=sys.stderr,
            )
            raise


class FallbackLLMProvider(LLMProvider):
    """Calls the primary provider and falls back to the secondary on failure."""

    def __init__(
        self,
        primary: LLMProvider,
        fallback: LLMProvider,
        *,
        primary_name: str = "primary",
        fallback_name: str = "fallback",
    ) -> None:
        self.primary = primary
        self.fallback = fallback
        self.primary_name = primary_name
        self.fallback_name = fallback_name
        self._state = threading.local()

    def last_call_metadata(self) -> dict[str, Any]:
        return {
            "provider": getattr(self._state, "provider", self.primary_name.lower()),
            "model": getattr(self._state, "model", getattr(self.primary, "model", None)),
            "fallback_used": bool(getattr(self._state, "fallback_used", False)),
            "fallback_reason": getattr(self._state, "fallback_reason", None),
        }

    def reset_call_metadata(self) -> None:
        self._state.provider = None
        self._state.model = None
        self._state.fallback_used = False
        self._state.fallback_reason = None

    def complete(
        self,
        system_prompt: str,
        user_prompt: str,
        *,
        temperature: float | None = None,
    ) -> str:
        try:
            result = self.primary.complete(
                system_prompt,
                user_prompt,
                temperature=temperature,
            )
            # Keep fallback_used sticky within a single trial if an earlier call fell back.
            if not getattr(self._state, "fallback_used", False):
                self._state.provider = getattr(self.primary, "provider_name", self.primary_name.lower())
                self._state.model = getattr(self.primary, "model", None)
                self._state.fallback_used = False
                self._state.fallback_reason = None
            return result
        except Exception as exc:
            reason = _sanitize(f"{type(exc).__name__}")
            logger.warning(
                "%s failed (%s); falling back to %s.",
                self.primary_name,
                reason,
                self.fallback_name,
            )
            print(
                f"[FallbackLLMProvider] {self.primary_name} failed ({reason}); "
                f"falling back to {self.fallback_name}.",
                file=sys.stderr,
            )
            self._state.provider = getattr(self.fallback, "provider_name", self.fallback_name.lower())
            self._state.model = getattr(self.fallback, "model", None)
            self._state.fallback_used = True
            self._state.fallback_reason = f"{self.primary_name} unavailable ({reason})"
            return self.fallback.complete(
                system_prompt,
                user_prompt,
                temperature=temperature,
            )


def _attach_provider_info(
    provider: LLMProvider,
    *,
    active_provider: str,
    requested_provider: str,
    model: str | None,
    fallback_available: bool,
    startup_fallback_used: bool = False,
    startup_fallback_reason: str | None = None,
) -> LLMProvider:
    setattr(provider, "_ultron_provider_info", {
        "llm_provider": active_provider,
        "llm_requested_provider": requested_provider,
        "llm_model": model,
        "llm_fallback_available": fallback_available,
        "llm_startup_fallback_used": startup_fallback_used,
        "llm_startup_fallback_reason": startup_fallback_reason,
    })
    return provider


def get_provider_metadata(provider: LLMProvider | None) -> dict[str, Any]:
    """Return non-secret metadata describing the active/last-used LLM provider."""
    qwen_configured = _qwen_api_key_configured()
    base = getattr(provider, "_ultron_provider_info", None) or {}
    active = base.get("llm_provider")
    model = base.get("llm_model") or getattr(provider, "model", None)
    fallback_available = bool(base.get("llm_fallback_available", False))
    fallback_used = bool(base.get("llm_startup_fallback_used", False))
    fallback_reason = base.get("llm_startup_fallback_reason")

    if isinstance(provider, FallbackLLMProvider):
        call_meta = provider.last_call_metadata()
        if call_meta.get("fallback_used"):
            active = "kimi" if "kimi" in str(call_meta.get("provider", "")).lower() else call_meta.get("provider")
            model = call_meta.get("model") or model
            fallback_used = True
            fallback_reason = call_meta.get("fallback_reason")
    elif active is None:
        if isinstance(provider, QwenProvider):
            active = "qwen"
        elif isinstance(provider, KimiProvider):
            active = "kimi"
        else:
            active = type(provider).__name__.lower()

    return {
        "llm_provider": active,
        "llm_model": model,
        "llm_fallback_available": fallback_available,
        "qwen_configured": qwen_configured,
        "llm_fallback_used": fallback_used,
        "llm_fallback_reason": fallback_reason,
    }


def build_llm_provider() -> LLMProvider:
    """Build the configured LLM provider from .env flags.

    - ``LLM_PROVIDER=kimi`` (default): Kimi via ai& only; no Qwen key required.
    - ``LLM_PROVIDER=qwen`` (or legacy ``USE_QWEN_CLOUD=true``): Qwen Cloud primary, with
      automatic fallback to Kimi when ``AIAND_API_KEY`` is configured. Never crashes at
      startup if Qwen is missing when Kimi is available.
    """
    load_dotenv()
    requested = resolve_selected_provider()
    has_aiand_key = bool(_clean_env("AIAND_API_KEY"))

    if requested == "kimi":
        provider = KimiProvider()
        logger.info("LLM provider mode: kimi via ai& (model=%s)", provider.model)
        return _attach_provider_info(
            provider,
            active_provider="kimi",
            requested_provider="kimi",
            model=provider.model,
            fallback_available=False,
        )

    # requested == "qwen"
    if not _qwen_api_key_configured():
        if has_aiand_key:
            reason = "QWEN_API_KEY / DASHSCOPE_API_KEY not configured; fell back to Kimi"
            logger.warning("LLM_PROVIDER=qwen selected, but %s.", reason)
            provider = KimiProvider()
            return _attach_provider_info(
                provider,
                active_provider="kimi",
                requested_provider="qwen",
                model=provider.model,
                fallback_available=False,
                startup_fallback_used=True,
                startup_fallback_reason=reason,
            )
        raise RuntimeError(
            "LLM_PROVIDER=qwen is set, but neither QWEN_API_KEY/DASHSCOPE_API_KEY nor "
            "fallback AIAND_API_KEY is configured."
        )

    qwen_provider = QwenProvider()
    if has_aiand_key:
        logger.info(
            "LLM provider mode: qwen primary (model=%s, region=%s) with kimi fallback",
            qwen_provider.model,
            qwen_provider.region,
        )
        wrapper = FallbackLLMProvider(
            primary=qwen_provider,
            fallback=KimiProvider(),
            primary_name="Qwen",
            fallback_name="Kimi",
        )
        return _attach_provider_info(
            wrapper,
            active_provider="qwen",
            requested_provider="qwen",
            model=qwen_provider.model,
            fallback_available=True,
        )

    logger.warning(
        "LLM_PROVIDER=qwen is set without AIAND_API_KEY; running Qwen without fallback."
    )
    return _attach_provider_info(
        qwen_provider,
        active_provider="qwen",
        requested_provider="qwen",
        model=qwen_provider.model,
        fallback_available=False,
    )
