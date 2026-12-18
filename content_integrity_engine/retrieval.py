"""Shared retrieval result and local cosine-similarity helpers."""

from dataclasses import dataclass
from math import sqrt
from typing import Sequence

from documents import DOCUMENTS, Document


@dataclass(frozen=True)
class RetrievalResult:
    document: Document
    score: float


def cosine_similarity(left: Sequence[float], right: Sequence[float]) -> float:
    if len(left) != len(right):
        raise ValueError("Embedding vectors must have equal dimensions")
    dot_product = sum(a * b for a, b in zip(left, right))
    left_norm = sqrt(sum(value * value for value in left))
    right_norm = sqrt(sum(value * value for value in right))
    if left_norm == 0 or right_norm == 0:
        return 0.0
    return dot_product / (left_norm * right_norm)


def retrieve(query: str, k: int = 3) -> list[RetrievalResult]:
    """Convenience entry point using Module 1's local embedding backend."""
    from local_retrieval import LocalInMemoryRetriever

    return LocalInMemoryRetriever(DOCUMENTS).retrieve(query, k=k)

