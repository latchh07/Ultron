"""Provider-neutral interface used by Module 1 language-model components."""

from abc import ABC, abstractmethod


class LLMProvider(ABC):
    @abstractmethod
    def complete(
        self,
        system_prompt: str,
        user_prompt: str,
        *,
        temperature: float | None = None,
    ) -> str:
        """Return a text completion for the supplied prompts."""
        raise NotImplementedError
