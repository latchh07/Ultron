"""Qwen Cloud (Alibaba Cloud Model Studio / DashScope) provider and demo fallback."""

import logging
import os
import sys
import threading
from dotenv import load_dotenv
from openai import APIConnectionError, APIError, APITimeoutError, OpenAI

from kimi_client import KimiProvider
from llm_client import LLMProvider

logger = logging.getLogger(__name__)

_DEFAULT_BASE_URL = "https://dashscope-intl.aliyuncs.com/compatible-mode/v1"
_DEFAULT_MODEL = "qwen-plus"
_TIMEOUT_SECONDS = 60
_MAX_CONCURRENT_REQUESTS = 3


def _is_truthy(value: str | None) -> bool:
    if value is None:
        return False
    return value.strip().lower() in {"1", "true", "yes", "on"}


class QwenProvider(LLMProvider):
    """LLM provider routing through Alibaba Cloud Model Studio's OpenAI-compatible API."""

    def __init__(
        self,
        model: str | None = None,
        *,
        client: OpenAI | None = None,
        base_url: str | None = None,
        max_concurrent_requests: int = _MAX_CONCURRENT_REQUESTS,
    ) -> None:
        load_dotenv()
        api_key = os.getenv("QWEN_API_KEY") or os.getenv("DASHSCOPE_API_KEY")
        if client is None and not api_key:
            raise RuntimeError(
                "QWEN_API_KEY (or DASHSCOPE_API_KEY) is required when USE_QWEN_CLOUD=true."
            )
        resolved_base_url = base_url or os.getenv("QWEN_BASE_URL") or _DEFAULT_BASE_URL
        self.client = client or OpenAI(
            base_url=resolved_base_url,
            api_key=api_key,
            timeout=_TIMEOUT_SECONDS,
            max_retries=1,
        )
        self.model = model or os.getenv("QWEN_MODEL") or _DEFAULT_MODEL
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
        request: dict = {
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

        except APITimeoutError as exc:
            print(
                f"[QwenProvider] Request to {self.model} timed out after {_TIMEOUT_SECONDS}s: {exc}",
                file=sys.stderr,
            )
            raise
        except APIConnectionError as exc:
            print(
                f"[QwenProvider] Connection error reaching Qwen Cloud for model {self.model}: {exc}",
                file=sys.stderr,
            )
            raise
        except APIError as exc:
            print(
                f"[QwenProvider] API error from {self.model} (status {getattr(exc, 'status_code', '?')}): {exc}",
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

    def complete(
        self,
        system_prompt: str,
        user_prompt: str,
        *,
        temperature: float | None = None,
    ) -> str:
        try:
            return self.primary.complete(
                system_prompt,
                user_prompt,
                temperature=temperature,
            )
        except Exception as exc:
            logger.warning(
                "%s failed (%r); falling back to %s.",
                self.primary_name,
                exc,
                self.fallback_name,
            )
            print(
                f"[FallbackLLMProvider] {self.primary_name} failed ({type(exc).__name__}); "
                f"falling back to {self.fallback_name}.",
                file=sys.stderr,
            )
            return self.fallback.complete(
                system_prompt,
                user_prompt,
                temperature=temperature,
            )


def build_llm_provider() -> LLMProvider:
    """Build the configured LLM provider from .env flags.

    - USE_QWEN_CLOUD=false (default): Kimi only, keeping Qwen free-tier quota untouched.
    - USE_QWEN_CLOUD=true: Qwen Cloud primary, with Kimi as automatic fallback if
      AIAND_API_KEY is configured.
    """
    load_dotenv()
    use_qwen_cloud = _is_truthy(os.getenv("USE_QWEN_CLOUD", "false"))
    if not use_qwen_cloud:
        logger.info("LLM provider mode: KimiProvider only (USE_QWEN_CLOUD=false)")
        return KimiProvider()

    qwen_provider = QwenProvider()
    if os.getenv("AIAND_API_KEY"):
        logger.info(
            "LLM provider mode: QwenProvider primary with KimiProvider fallback (USE_QWEN_CLOUD=true)"
        )
        return FallbackLLMProvider(
            primary=qwen_provider,
            fallback=KimiProvider(),
            primary_name="QwenProvider",
            fallback_name="KimiProvider",
        )

    logger.warning(
        "USE_QWEN_CLOUD=true but AIAND_API_KEY is not set; running QwenProvider without fallback."
    )
    return qwen_provider
