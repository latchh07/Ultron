"""Unit tests for QwenProvider, FallbackLLMProvider, and build_llm_provider."""

import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from openai import APIConnectionError

from kimi_client import KimiProvider
from llm_client import LLMProvider
from qwen_client import FallbackLLMProvider, QwenProvider, build_llm_provider


class StubProvider(LLMProvider):
    def __init__(self, response: str | None = None, exc: Exception | None = None) -> None:
        self.response = response or ""
        self.exc = exc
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

    def test_fallback_returns_primary_when_healthy(self) -> None:
        primary = StubProvider(response="from-qwen")
        fallback = StubProvider(response="from-kimi")
        wrapper = FallbackLLMProvider(primary, fallback)

        result = wrapper.complete("sys", "usr", temperature=0.0)

        self.assertEqual(result, "from-qwen")
        self.assertEqual(len(primary.calls), 1)
        self.assertEqual(len(fallback.calls), 0)

    def test_fallback_switches_to_secondary_on_primary_error(self) -> None:
        primary = StubProvider(exc=APIConnectionError(request=None))  # type: ignore[arg-type]
        fallback = StubProvider(response="from-kimi")
        wrapper = FallbackLLMProvider(primary, fallback)

        result = wrapper.complete("sys", "usr", temperature=0.5)

        self.assertEqual(result, "from-kimi")
        self.assertEqual(len(primary.calls), 1)
        self.assertEqual(fallback.calls, [("sys", "usr", 0.5)])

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

    def test_build_provider_true_uses_qwen_primary_with_kimi_fallback(self) -> None:
        with (
            patch("qwen_client.load_dotenv"),
            patch("kimi_client.load_dotenv"),
            patch.dict(
                os.environ,
                {
                    "USE_QWEN_CLOUD": "true",
                    "QWEN_API_KEY": "qwen-secret",
                    "AIAND_API_KEY": "kimi-secret",
                },
                clear=True,
            ),
        ):
            provider = build_llm_provider()

        self.assertIsInstance(provider, FallbackLLMProvider)
        assert isinstance(provider, FallbackLLMProvider)
        self.assertIsInstance(provider.primary, QwenProvider)
        self.assertIsInstance(provider.fallback, KimiProvider)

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

        self.assertIsInstance(provider, QwenProvider)

    def test_build_provider_true_requires_qwen_key(self) -> None:
        with (
            patch("qwen_client.load_dotenv"),
            patch.dict(
                os.environ,
                {"USE_QWEN_CLOUD": "true", "AIAND_API_KEY": "kimi-secret"},
                clear=True,
            ),
        ):
            with self.assertRaises(RuntimeError):
                build_llm_provider()


if __name__ == "__main__":
    unittest.main()
