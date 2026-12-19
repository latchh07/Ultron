"""Unit tests for QwenProvider, FallbackLLMProvider, and build_llm_provider (mocks only)."""

import io
import os
import unittest
from contextlib import redirect_stderr
from types import SimpleNamespace
from unittest.mock import patch

from openai import APIConnectionError

from kimi_client import KimiProvider
from llm_client import LLMProvider
from qwen_client import (
    FallbackLLMProvider,
    QwenProvider,
    build_llm_provider,
    get_provider_metadata,
)


class StubProvider(LLMProvider):
    def __init__(
        self,
        response: str | None = None,
        exc: Exception | None = None,
        *,
        provider_name: str = "stub",
        model: str = "stub-model",
    ) -> None:
        self.response = response or ""
        self.exc = exc
        self.provider_name = provider_name
        self.model = model
        self.calls: list[tuple[str, str, float | None]] = []

    def complete(
        self,
        system_prompt: str,
        user_prompt: str,
        *,
        temperature: float | None = None,
    ) -> str:
        self.calls.append((system_prompt, user_prompt, temperature))
        if self.exc is not None:
            raise self.exc
        return self.response


class FakeCompletions:
    def __init__(self, chunks: list[SimpleNamespace]) -> None:
        self.chunks = chunks
        self.last_kwargs: dict | None = None

    def create(self, **kwargs):
        self.last_kwargs = kwargs
        return iter(self.chunks)


class FakeOpenAIClient:
    def __init__(self, chunks: list[SimpleNamespace]) -> None:
        self.completions = FakeCompletions(chunks)
        self.chat = SimpleNamespace(completions=self.completions)


def _chunk(content: str | None = None, reasoning_content: str | None = None) -> SimpleNamespace:
    delta = SimpleNamespace(content=content, reasoning_content=reasoning_content)
    return SimpleNamespace(choices=[SimpleNamespace(delta=delta)])


class QwenProviderTests(unittest.TestCase):
    def test_qwen_provider_streams_without_reasoning_effort(self) -> None:
        fake_client = FakeOpenAIClient(
            [
                _chunk(reasoning_content="thinking..."),
                _chunk(content="Hello "),
                _chunk(content="Qwen!"),
            ]
        )
        with (
            patch("qwen_client.load_dotenv"),
            patch.dict(os.environ, {"QWEN_API_KEY": "qwen-secret"}, clear=True),
        ):
            provider = QwenProvider(client=fake_client)  # type: ignore[arg-type]
            result = provider.complete("sys", "usr", temperature=0.2)

        self.assertEqual(result, "Hello Qwen!")
        assert fake_client.completions.last_kwargs is not None
        self.assertNotIn("reasoning_effort", fake_client.completions.last_kwargs)
        self.assertEqual(fake_client.completions.last_kwargs["model"], "qwen-plus")
        self.assertEqual(fake_client.completions.last_kwargs["temperature"], 0.2)
        self.assertTrue(fake_client.completions.last_kwargs["stream"])

    def test_qwen_provider_accepts_dashscope_api_key_fallback(self) -> None:
        fake_client = FakeOpenAIClient([_chunk(content="ok")])
        with (
            patch("qwen_client.load_dotenv"),
            patch.dict(os.environ, {"DASHSCOPE_API_KEY": "dash-secret"}, clear=True),
        ):
            provider = QwenProvider(client=fake_client)  # type: ignore[arg-type]
            self.assertEqual(provider.complete("s", "u"), "ok")

    def test_default_provider_is_kimi_without_qwen_key(self) -> None:
        with (
            patch("qwen_client.load_dotenv"),
            patch("kimi_client.load_dotenv"),
            patch.dict(os.environ, {"AIAND_API_KEY": "kimi-secret-12345"}, clear=True),
        ):
            provider = build_llm_provider()
            meta = get_provider_metadata(provider)

        self.assertIsInstance(provider, KimiProvider)
        self.assertEqual(meta["llm_provider"], "kimi")
        self.assertFalse(meta["qwen_configured"])
        self.assertFalse(meta["llm_fallback_available"])
        self.assertFalse(meta["llm_fallback_used"])
        self.assertNotIn("kimi-secret-12345", str(meta))

    def test_fallback_returns_primary_when_healthy(self) -> None:
        primary = StubProvider(response="from-qwen", provider_name="qwen", model="qwen-plus")
        fallback = StubProvider(response="from-kimi", provider_name="kimi", model="moonshotai/kimi-k3")
        wrapper = FallbackLLMProvider(primary, fallback, primary_name="Qwen", fallback_name="Kimi")

        result = wrapper.complete("sys", "usr", temperature=0.0)

        self.assertEqual(result, "from-qwen")
        self.assertEqual(len(primary.calls), 1)
        self.assertEqual(len(fallback.calls), 0)
        self.assertFalse(wrapper.last_call_metadata()["fallback_used"])

    def test_fallback_switches_on_upstream_error_and_records_sanitized_metadata(self) -> None:
        secret = "sk-super-secret-value-999999"
        primary = StubProvider(
            exc=APIConnectionError(request=None, message=f"Failed with Bearer {secret}"),  # type: ignore[arg-type]
            provider_name="qwen",
            model="qwen-plus",
        )
        fallback = StubProvider(
            response="from-kimi",
            provider_name="kimi",
            model="moonshotai/kimi-k3",
        )
        wrapper = FallbackLLMProvider(primary, fallback, primary_name="Qwen", fallback_name="Kimi")
        stderr_buf = io.StringIO()
        with redirect_stderr(stderr_buf):
            result = wrapper.complete("sys", "usr", temperature=0.5)

        self.assertEqual(result, "from-kimi")
        self.assertEqual(len(primary.calls), 1)
        self.assertEqual(fallback.calls, [("sys", "usr", 0.5)])
        meta = get_provider_metadata(wrapper)
        self.assertEqual(meta["llm_provider"], "kimi")
        self.assertTrue(meta["llm_fallback_used"])
        self.assertNotIn(secret, stderr_buf.getvalue())
        self.assertNotIn(secret, str(meta))

    def test_build_provider_false_uses_kimi_only_without_qwen_key(self) -> None:
        with (
            patch("qwen_client.load_dotenv"),
            patch("kimi_client.load_dotenv"),
            patch.dict(
                os.environ,
                {"USE_QWEN_CLOUD": "false", "AIAND_API_KEY": "kimi-secret"},
                clear=True,
            ),
        ):
            provider = build_llm_provider()

        self.assertIsInstance(provider, KimiProvider)

    def test_build_provider_qwen_with_key_and_aiand_wraps_fallback(self) -> None:
        with (
            patch("qwen_client.load_dotenv"),
            patch("kimi_client.load_dotenv"),
            patch.dict(
                os.environ,
                {
                    "LLM_PROVIDER": "qwen",
                    "QWEN_API_KEY": "qwen-secret",
                    "QWEN_REGION": "ap-southeast-1",
                    "AIAND_API_KEY": "kimi-secret",
                },
                clear=True,
            ),
        ):
            provider = build_llm_provider()
            meta = get_provider_metadata(provider)

        self.assertIsInstance(provider, FallbackLLMProvider)
        assert isinstance(provider, FallbackLLMProvider)
        self.assertIsInstance(provider.primary, QwenProvider)
        self.assertIsInstance(provider.fallback, KimiProvider)
        self.assertTrue(meta["qwen_configured"])
        self.assertTrue(meta["llm_fallback_available"])
        self.assertEqual(meta["llm_provider"], "qwen")

    def test_build_provider_qwen_missing_key_falls_back_to_kimi(self) -> None:
        with (
            patch("qwen_client.load_dotenv"),
            patch("kimi_client.load_dotenv"),
            patch.dict(
                os.environ,
                {"LLM_PROVIDER": "qwen", "AIAND_API_KEY": "kimi-secret"},
                clear=True,
            ),
        ):
            provider = build_llm_provider()
            meta = get_provider_metadata(provider)

        self.assertIsInstance(provider, KimiProvider)
        self.assertEqual(meta["llm_provider"], "kimi")
        self.assertTrue(meta["llm_fallback_used"])
        self.assertFalse(meta["qwen_configured"])

    def test_build_provider_qwen_without_any_key_raises_friendly_error(self) -> None:
        with (
            patch("qwen_client.load_dotenv"),
            patch.dict(os.environ, {"LLM_PROVIDER": "qwen"}, clear=True),
        ):
            with self.assertRaises(RuntimeError) as ctx:
                build_llm_provider()
        self.assertIn("QWEN_API_KEY", str(ctx.exception))

    def test_build_provider_true_works_without_aiand_key(self) -> None:
        with (
            patch("qwen_client.load_dotenv"),
            patch.dict(
                os.environ,
                {"USE_QWEN_CLOUD": "true", "QWEN_API_KEY": "qwen-secret"},
                clear=True,
            ),
        ):
            provider = build_llm_provider()
            meta = get_provider_metadata(provider)

        self.assertIsInstance(provider, QwenProvider)
        self.assertFalse(meta["llm_fallback_available"])


if __name__ == "__main__":
    unittest.main()
