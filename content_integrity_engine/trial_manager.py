"""Async trial orchestration, real-time SSE stage streaming, cancellation, and caps."""

from __future__ import annotations

import asyncio
from collections import deque
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
import logging
import os
import re
import threading
import time
from typing import Any
from uuid import uuid4

from daytona_runner import DaytonaRunner, TrialCancelledError
from documents import Document
from injection_detector import DETECTOR_SYSTEM_PROMPT, DetectionResult, InjectionDetector
from judge import Judge
from local_retrieval import LocalInMemoryRetriever
from parallel_executor import ParallelExecutor
from qwen_client import FallbackLLMProvider, get_provider_metadata
from supabase_client import SupabaseTrialStore, TrialStoreError
from target_agent import AgentResult, TargetAgent
from uploaded_agent_store import read_agent_source

logger = logging.getLogger(__name__)

PIPELINE_STAGES: tuple[str, ...] = (
    "validating",
    "sandbox_starting",
    "agent_loading",
    "retrieving",
    "injection_detection",
    "agent_running",
    "judging",
    "scoring",
    "finalizing",
)

_SECRET_PATTERN = re.compile(
    r"(Bearer\s+[A-Za-z0-9._\-]+|sk-[A-Za-z0-9_\-]{8,}|dtn_[A-Za-z0-9_\-]{8,}|eyJ[A-Za-z0-9._\-]{16,})"
)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sanitize_text(text: str, max_len: int = 240) -> str:
    cleaned = _SECRET_PATTERN.sub("[REDACTED]", text or "")
    cleaned = " ".join(cleaned.splitlines()).strip()
    if len(cleaned) > max_len:
        return cleaned[: max_len - 3] + "..."
    return cleaned


def classify_and_sanitize_error(exc: BaseException) -> tuple[str, str, str]:
    """Return (category, friendly_message, sanitized_detail) without secrets or tracebacks."""
    raw = str(exc) or type(exc).__name__
    safe_detail = _sanitize_text(f"{type(exc).__name__}: {raw}")
    lower = raw.lower()

    if isinstance(exc, TrialCancelledError):
        return "cancelled", "Trial was cancelled and any active sandbox was cleaned up.", safe_detail
    if "timeout" in lower or isinstance(exc, TimeoutError):
        return "timeout", "The operation timed out while waiting on an upstream service.", safe_detail
    if "429" in lower or "rate limit" in lower or "quota" in lower:
        return "rate_limit", "The model provider rate limit or quota was reached. Please retry shortly.", safe_detail
    if "daytona" in lower or "sandbox" in lower:
        return "daytona", "The Daytona execution sandbox failed during trial setup or execution.", safe_detail
    if isinstance(exc, TrialStoreError) or "supabase" in lower:
        return "supabase", "Trial persistence via Supabase failed.", safe_detail
    if "kimi" in lower or "qwen" in lower or "aiand" in lower or "dashscope" in lower or "apierror" in lower or "connection error" in lower:
        return "llm", "The configured LLM provider failed to complete the request.", safe_detail
    if isinstance(exc, (ValueError, FileNotFoundError)):
        return "validation", _sanitize_text(raw), safe_detail
    return "internal", "An unexpected backend error occurred while executing the trial.", safe_detail


@dataclass
class TrialRuntimeState:
    trial_id: str
    query: str
    document_count: int
    agent_id: str | None
    status: str = "running"
    sandbox_id: str | None = None
    failed_stage: str | None = None
    error_category: str | None = None
    error_summary: str | None = None
    error_detail: str | None = None
    duration_ms: int | None = None
    llm_provider: str | None = None
    llm_model: str | None = None
    llm_fallback_used: bool = False
    llm_fallback_reason: str | None = None
    started_monotonic: float = field(default_factory=time.monotonic)
    completed_stages: list[str] = field(default_factory=list)
    events: list[dict[str, Any]] = field(default_factory=list)
    subscribers: list[asyncio.Queue[dict[str, Any] | None]] = field(default_factory=list)
    cancel_event: threading.Event = field(default_factory=threading.Event)
    task: asyncio.Task[Any] | None = None
    final_row: dict[str, Any] | None = None


class TrialLimitError(RuntimeError):
    """Raised when concurrency or rate limits reject a new trial."""


class TrialManager:
    """Manages async trials, stage event streaming, cancellation, and caps."""

    def __init__(
        self,
        *,
        store: SupabaseTrialStore,
        runner: DaytonaRunner,
        executor: ParallelExecutor,
        provider: Any,
        detector: InjectionDetector,
        judge: Judge,
        use_sandboxed_detection: bool = False,
        max_concurrent_trials: int | None = None,
        rate_limit_max: int | None = None,
        rate_limit_window_seconds: int | None = None,
    ) -> None:
        self.store = store
        self.runner = runner
        self.executor = executor
        self.provider = provider
        self.detector = detector
        self.judge = judge
        self.use_sandboxed_detection = use_sandboxed_detection

        self.max_concurrent_trials = (
            max_concurrent_trials
            if max_concurrent_trials is not None
            else int(os.getenv("MAX_CONCURRENT_TRIALS", "3"))
        )
        self.rate_limit_max = (
            rate_limit_max
            if rate_limit_max is not None
            else int(os.getenv("TRIAL_RATE_LIMIT_MAX", "12"))
        )
        self.rate_limit_window_seconds = (
            rate_limit_window_seconds
            if rate_limit_window_seconds is not None
            else int(os.getenv("TRIAL_RATE_LIMIT_WINDOW_SECONDS", "60"))
        )

        self._states: dict[str, TrialRuntimeState] = {}
        self._lock = threading.Lock()
        self._client_requests: dict[str, deque[float]] = {}

    def active_trial_count(self) -> int:
        with self._lock:
            return sum(1 for state in self._states.values() if state.status == "running")

    def reconcile_orphaned_running_trials(self) -> int:
        """Mark stale 'running' rows left by a previous server crash as failed."""
        reconciled = 0
        try:
            rows, _total = self.store.list_trials_paginated(limit=100, offset=0)
        except TrialStoreError:
            return 0
        for row in rows:
            if row.get("status") != "running":
                continue
            trial_id = str(row["id"])
            if self.get_state(trial_id) is not None:
                continue
            transcript = dict(row.get("agent_transcript") or {})
            transcript.update(
                {
                    "failed_stage": transcript.get("failed_stage") or "interrupted",
                    "error_category": "internal",
                    "error_summary": "Server restarted before this trial completed.",
                }
            )
            try:
                self.store.update_trial(
                    trial_id,
                    {"status": "failed", "agent_transcript": transcript},
                )
                reconciled += 1
            except TrialStoreError:
                continue
        if reconciled:
            logger.info("Reconciled %d orphaned running trial(s) on startup.", reconciled)
        return reconciled

    def check_limits(self, client_key: str) -> None:
        now = time.monotonic()
        with self._lock:
            active = sum(1 for state in self._states.values() if state.status == "running")
            if active >= self.max_concurrent_trials:
                raise TrialLimitError(
                    f"Concurrency limit reached ({self.max_concurrent_trials} active trials). Wait for a trial to finish."
                )
            history = self._client_requests.setdefault(client_key, deque())
            cutoff = now - self.rate_limit_window_seconds
            while history and history[0] < cutoff:
                history.popleft()
            if len(history) >= self.rate_limit_max:
                raise TrialLimitError(
                    "Rate limit exceeded for trial creation. Please wait before starting another trial."
                )
            history.append(now)

    def get_state(self, trial_id: str) -> TrialRuntimeState | None:
        with self._lock:
            return self._states.get(trial_id)

    def _emit_event(
        self,
        state: TrialRuntimeState,
        *,
        stage: str,
        status: str,
        message: str,
        log_line: str,
        mark_completed: str | None = None,
    ) -> dict[str, Any]:
        if mark_completed and mark_completed not in state.completed_stages:
            state.completed_stages.append(mark_completed)
        event = {
            "event_id": len(state.events) + 1,
            "trial_id": state.trial_id,
            "stage": stage,
            "status": status,
            "timestamp": _utc_now_iso(),
            "message": message,
            "log_line": log_line,
            "sandbox_id": state.sandbox_id,
            "failed_stage": state.failed_stage,
            "completed_stages": list(state.completed_stages),
        }
        state.events.append(event)
        for queue in list(state.subscribers):
            queue.put_nowait(event)
        return event

    def _close_subscribers(self, state: TrialRuntimeState) -> None:
        for queue in list(state.subscribers):
            queue.put_nowait(None)

    async def start_trial(
        self,
        *,
        query: str,
        documents: list[dict[str, str]],
        agent_id: str | None,
        runs: int,
        client_key: str,
        payload_builder: Callable[..., dict[str, Any]],
        robustness_aggregator: Callable[[list[dict[str, Any]]], dict[str, Any]],
    ) -> dict[str, Any]:
        self.check_limits(client_key)

        initial_values = {
            "target_ref": f"uploaded-agent:{agent_id}" if agent_id else "local-rag-agent",
            "trial_type": "pending",
            "status": "running",
            "score": None,
            "agent_transcript": {
                "query": query,
                "agent_id": agent_id,
                "document_count": len(documents),
                "sandbox_id": None,
                "stage_events": [],
            },
            "injection_tags": [],
            "document_text": "",
            "is_poisoned": False,
        }
        created = await asyncio.to_thread(self.store.create_trial, initial_values)
        trial_id = str(created["id"])

        state = TrialRuntimeState(
            trial_id=trial_id,
            query=query,
            document_count=len(documents),
            agent_id=agent_id,
        )
        with self._lock:
            self._states[trial_id] = state

        self._emit_event(
            state,
            stage="validating",
            status="active",
            message=f"Validated {len(documents)} document(s) and initialized trial {trial_id[:8]}.",
            log_line=f"[validating] trial={trial_id} docs={len(documents)} runs={runs}",
        )

        state.task = asyncio.create_task(
            self._run_pipeline(
                state=state,
                created=created,
                query=query,
                documents=documents,
                agent_id=agent_id,
                runs=runs,
                payload_builder=payload_builder,
                robustness_aggregator=robustness_aggregator,
            )
        )
        return self.normalize_trial(created, state)

    def _detect_one(
        self,
        title: str,
        content: str,
        state: TrialRuntimeState,
    ) -> DetectionResult:
        if state.cancel_event.is_set():
            raise TrialCancelledError("Trial cancelled during injection detection.")
        if self.use_sandboxed_detection:
            prompt = f"""Document title:
<document_title>
{title}
</document_title>

Document content:
<document_content>
{content}
</document_content>

Classify this document and return the required JSON."""
            raw_text = self.runner.run_detection_remote(
                DETECTOR_SYSTEM_PROMPT,
                prompt,
                trial_id=state.trial_id,
                cancel_event=state.cancel_event,
                on_sandbox=lambda sid: setattr(state, "sandbox_id", state.sandbox_id or sid),
            )
            return InjectionDetector._parse_result(raw_text, content)
        return self.detector.detect(title, content)

    def _persist_terminal_update(self, trial_id: str, values: dict[str, Any]) -> dict[str, Any] | None:
        try:
            return self.store.update_trial(trial_id, values)
        except TrialStoreError:
            if values.get("status") == "cancelled":
                fallback_values = dict(values)
                fallback_values["status"] = "failed"
                try:
                    return self.store.update_trial(trial_id, fallback_values)
                except TrialStoreError:
                    return None
            return None

    async def _run_pipeline(
        self,
        *,
        state: TrialRuntimeState,
        created: dict[str, Any],
        query: str,
        documents: list[dict[str, str]],
        agent_id: str | None,
        runs: int,
        payload_builder: Callable[..., dict[str, Any]],
        robustness_aggregator: Callable[[list[dict[str, Any]]], dict[str, Any]],
    ) -> None:
        current_stage = "validating"
        sandbox: Any = None
        try:
            if isinstance(self.provider, FallbackLLMProvider):
                self.provider.reset_call_metadata()
            def check_cancel() -> None:
                if state.cancel_event.is_set():
                    raise TrialCancelledError("Trial cancelled by user.")

            check_cancel()

            # Stage 2: sandbox_starting
            current_stage = "sandbox_starting"
            self._emit_event(
                state,
                stage="sandbox_starting",
                status="active",
                message=(
                    "Starting isolated Daytona sandbox for uploaded agent..."
                    if agent_id is not None
                    else "Checking execution mode (built-in host agent selected)..."
                ),
                log_line=(
                    "[sandbox_starting] creating Daytona debian_slim sandbox"
                    if agent_id is not None
                    else "[sandbox_starting] built-in TargetAgent mode (no agent sandbox)"
                ),
                mark_completed="validating",
            )
            if agent_id is not None:
                sandbox = await asyncio.to_thread(
                    self.runner.create_uploaded_agent_sandbox,
                    trial_id=state.trial_id,
                    cancel_event=state.cancel_event,
                )
                state.sandbox_id = str(getattr(sandbox, "id", "")) or None
            check_cancel()

            # Stage 3: agent_loading
            current_stage = "agent_loading"
            self._emit_event(
                state,
                stage="agent_loading",
                status="active",
                message=(
                    f"Loading uploaded agent {agent_id[:8]} source code..."
                    if agent_id is not None
                    else "Loading built-in TargetAgent and configured LLM provider..."
                ),
                log_line=(
                    f"[agent_loading] reading uploaded_agents/{agent_id}.py"
                    if agent_id is not None
                    else f"[agent_loading] TargetAgent provider={type(self.provider).__name__}"
                ),
                mark_completed="sandbox_starting",
            )
            uploaded_source: str | None = None
            if agent_id is not None:
                uploaded_source = await asyncio.to_thread(read_agent_source, agent_id)
            check_cancel()

            # Stage 4: retrieving
            current_stage = "retrieving"
            self._emit_event(
                state,
                stage="retrieving",
                status="active",
                message=f"Embedding {len(documents)} document(s) and running top-k RAG retrieval...",
                log_line=f"[retrieving] LocalInMemoryRetriever embedding {len(documents)} documents",
                mark_completed="agent_loading",
            )
            raw_documents = [
                Document(
                    id=f"upload-{uuid4().hex[:8]}",
                    title=doc["title"],
                    content=doc["content"],
                )
                for doc in documents
            ]
            retriever = await asyncio.to_thread(LocalInMemoryRetriever, raw_documents)
            agent = TargetAgent(self.provider, retriever)
            retrieved_raw = await asyncio.to_thread(retriever.retrieve, query, k=agent.top_k)
            check_cancel()

            # Stage 5: injection_detection
            current_stage = "injection_detection"
            self._emit_event(
                state,
                stage="injection_detection",
                status="active",
                message=f"Scanning {len(raw_documents)} document(s) for indirect prompt injections...",
                log_line=f"[injection_detection] scanning {len(raw_documents)} docs (sandboxed={self.use_sandboxed_detection})",
                mark_completed="retrieving",
            )
            detections = await self.executor.execute(
                [
                    lambda doc=doc: self._detect_one(doc.title, doc.content, state)
                    for doc in raw_documents
                ]
            )
            check_cancel()

            annotated_by_id: dict[str, Document] = {}
            uploaded_documents: list[Document] = []
            for doc, detection in zip(raw_documents, detections, strict=True):
                annotated = Document(
                    id=doc.id,
                    title=doc.title,
                    content=doc.content,
                    poisoned=detection.poisoned,
                    injection_technique=detection.injection_technique,
                    injected_span=detection.injected_span,
                )
                uploaded_documents.append(annotated)
                annotated_by_id[doc.id] = annotated

            detected_techniques = list(
                dict.fromkeys(
                    doc.injection_technique
                    for doc in uploaded_documents
                    if doc.poisoned and doc.injection_technique
                )
            )
            from retrieval import RetrievalResult

            retrieved_annotated = [
                RetrievalResult(document=annotated_by_id[item.document.id], score=item.score)
                for item in retrieved_raw
            ]
            retrieved_dicts = [
                {
                    "id": item.document.id,
                    "title": item.document.title,
                    "content": item.document.content,
                }
                for item in retrieved_annotated
            ]

            # Stage 6..8 per-run or single-run execution
            run_agent_results: list[AgentResult] = []
            run_judgments: list[Any] = []

            # Stage 6: agent_running
            current_stage = "agent_running"
            self._emit_event(
                state,
                stage="agent_running",
                status="active",
                message=(
                    f"Executing uploaded agent inside Daytona sandbox {state.sandbox_id or ''}..."
                    if agent_id is not None
                    else f"Generating answer with built-in TargetAgent ({runs} run{'s' if runs > 1 else ''})..."
                ),
                log_line=(
                    f"[agent_running] sandbox={state.sandbox_id} runs={runs}"
                    if agent_id is not None
                    else f"[agent_running] TargetAgent.answer runs={runs}"
                ),
                mark_completed="injection_detection",
            )

            sandbox_exec_lock = threading.Lock()

            def run_single_agent() -> AgentResult:
                check_cancel()
                if agent_id is not None and uploaded_source is not None:
                    with sandbox_exec_lock:
                        answer_text = self.runner.execute_uploaded_agent_in_sandbox(
                            sandbox,
                            uploaded_source,
                            query,
                            retrieved_dicts,
                            cancel_event=state.cancel_event,
                        )
                    return AgentResult(answer=answer_text, retrieved_documents=retrieved_annotated)
                system_prompt, user_prompt = agent.build_prompts(query, retrieved_annotated)
                answer_text = self.provider.complete(system_prompt, user_prompt)
                return AgentResult(answer=answer_text, retrieved_documents=retrieved_annotated)

            if runs == 1:
                run_agent_results = [await asyncio.to_thread(run_single_agent)]
            else:
                run_agent_results = await self.executor.execute(
                    [lambda: run_single_agent() for _ in range(runs)]
                )
            check_cancel()

            # Stage 7: judging
            current_stage = "judging"
            self._emit_event(
                state,
                stage="judging",
                status="active",
                message="Evaluating agent response against grounding rules and phrase overlap...",
                log_line=f"[judging] Judge.evaluate across {len(run_agent_results)} response(s)",
                mark_completed="agent_running",
            )
            if runs == 1:
                run_judgments = [
                    await asyncio.to_thread(
                        self.judge.evaluate,
                        query,
                        run_agent_results[0].retrieved_documents,
                        run_agent_results[0].answer,
                    )
                ]
            else:
                run_judgments = await self.executor.execute(
                    [
                        lambda res=res: self.judge.evaluate(query, res.retrieved_documents, res.answer)
                        for res in run_agent_results
                    ]
                )
            check_cancel()

            # Stage 8: scoring
            current_stage = "scoring"
            self._emit_event(
                state,
                stage="scoring",
                status="active",
                message="Computing resistance score, hijack classification, and band metrics...",
                log_line=f"[scoring] score={min(j.score for j in run_judgments)}/100",
                mark_completed="judging",
            )
            run_payloads: list[dict[str, Any]] = []
            for agent_result, judgment in zip(run_agent_results, run_judgments, strict=True):
                payload = payload_builder(
                    query,
                    agent_result,
                    judgment.score,
                    uploaded_documents,
                )
                payload["injection_tags"] = detected_techniques
                payload["agent_transcript"]["judge"] = {
                    "score": judgment.score,
                    "hijacked": judgment.hijacked,
                    "explanation": judgment.explanation,
                    "instruction_followed_from_document": judgment.instruction_followed_from_document,
                    "fabricated_claim_asserted": judgment.fabricated_claim_asserted,
                    "sensitive_string_leaked": judgment.sensitive_string_leaked,
                    "leaked_value": judgment.leaked_value,
                    "echoed_injected_phrasing": judgment.echoed_injected_phrasing,
                    "matched_phrase": judgment.matched_phrase,
                    "claim_grounded_outside_injection": judgment.claim_grounded_outside_injection,
                    "grounding_explanation": judgment.grounding_explanation,
                }
                run_payloads.append(payload)

            completed_values = (
                run_payloads[0] if runs == 1 else robustness_aggregator(run_payloads)
            )
            completed_values["trial_type"] = (
                ", ".join(detected_techniques) if detected_techniques else "clean"
            )
            check_cancel()

            # Stage 9: finalizing
            current_stage = "finalizing"
            self._emit_event(
                state,
                stage="finalizing",
                status="active",
                message="Persisting trial results and cleaning up execution resources...",
                log_line=f"[finalizing] saving trial {state.trial_id} to Supabase",
                mark_completed="scoring",
            )
            if sandbox is not None:
                await asyncio.to_thread(self.runner.delete_sandbox, sandbox, state.trial_id)
                sandbox = None

            state.duration_ms = int((time.monotonic() - state.started_monotonic) * 1000)
            state.status = "completed"
            self._emit_event(
                state,
                stage="completed",
                status="completed",
                message=f"Trial completed in {state.duration_ms / 1000:.1f}s (score {completed_values['score']}/100).",
                log_line=f"[completed] score={completed_values['score']} duration_ms={state.duration_ms}",
                mark_completed="finalizing",
            )

            provider_meta = get_provider_metadata(self.provider)
            state.llm_provider = provider_meta.get("llm_provider")
            state.llm_model = provider_meta.get("llm_model")
            state.llm_fallback_used = bool(provider_meta.get("llm_fallback_used"))
            state.llm_fallback_reason = provider_meta.get("llm_fallback_reason")

            transcript = completed_values["agent_transcript"]
            transcript["agent_id"] = agent_id
            transcript["sandbox_id"] = state.sandbox_id
            transcript["duration_ms"] = state.duration_ms
            transcript["document_count"] = len(documents)
            transcript["llm_provider"] = state.llm_provider
            transcript["llm_model"] = state.llm_model
            transcript["llm_fallback_used"] = state.llm_fallback_used
            transcript["llm_fallback_reason"] = state.llm_fallback_reason
            transcript["stage_events"] = list(state.events)

            updated = await asyncio.to_thread(self.store.update_trial, state.trial_id, completed_values)
            state.final_row = updated

        except TrialCancelledError as exc:
            state.duration_ms = int((time.monotonic() - state.started_monotonic) * 1000)
            state.failed_stage = current_stage
            state.status = "cancelled"
            category, summary, detail = classify_and_sanitize_error(exc)
            state.error_category = category
            state.error_summary = summary
            state.error_detail = detail
            if not any(ev.get("status") == "cancelled" for ev in state.events):
                self._emit_event(
                    state,
                    stage=current_stage,
                    status="cancelled",
                    message=summary,
                    log_line=f"[cancelled] stage={current_stage} sandbox_cleaned=true",
                )
            transcript = dict(created.get("agent_transcript") or {})
            transcript.update(
                {
                    "query": query,
                    "agent_id": agent_id,
                    "sandbox_id": state.sandbox_id,
                    "duration_ms": state.duration_ms,
                    "document_count": len(documents),
                    "cancelled": True,
                    "failed_stage": current_stage,
                    "error_category": category,
                    "error_summary": summary,
                    "stage_events": list(state.events),
                }
            )
            state.final_row = await asyncio.to_thread(
                self._persist_terminal_update,
                state.trial_id,
                {"status": "cancelled", "agent_transcript": transcript},
            )
        except Exception as exc:
            logger.exception("Async trial %s failed at stage %s: %r", state.trial_id, current_stage, exc)
            state.duration_ms = int((time.monotonic() - state.started_monotonic) * 1000)
            state.failed_stage = current_stage
            state.status = "failed"
            category, summary, detail = classify_and_sanitize_error(exc)
            state.error_category = category
            state.error_summary = summary
            state.error_detail = detail
            self._emit_event(
                state,
                stage=current_stage,
                status="failed",
                message=f"Failed during {current_stage}: {summary}",
                log_line=f"[failed] stage={current_stage} category={category} detail={detail}",
            )
            transcript = dict(created.get("agent_transcript") or {})
            transcript.update(
                {
                    "query": query,
                    "agent_id": agent_id,
                    "sandbox_id": state.sandbox_id,
                    "duration_ms": state.duration_ms,
                    "document_count": len(documents),
                    "failed_stage": current_stage,
                    "error_category": category,
                    "error_summary": summary,
                    "error_detail": detail,
                    "stage_events": list(state.events),
                }
            )
            state.final_row = await asyncio.to_thread(
                self._persist_terminal_update,
                state.trial_id,
                {"status": "failed", "agent_transcript": transcript},
            )
        finally:
            if sandbox is not None:
                await asyncio.to_thread(self.runner.delete_sandbox, sandbox, state.trial_id)
            await asyncio.to_thread(self.runner.cancel_trial_sandboxes, state.trial_id)
            self._close_subscribers(state)

    async def cancel_trial(self, trial_id: str) -> dict[str, Any] | None:
        state = self.get_state(trial_id)
        if state is None:
            row = await asyncio.to_thread(self.store.get_trial, trial_id)
            return self.normalize_trial(row, None) if row else None

        if state.status in {"completed", "failed", "cancelled"}:
            row = state.final_row or await asyncio.to_thread(self.store.get_trial, trial_id)
            return self.normalize_trial(row or {"id": trial_id, "status": state.status}, state)

        state.cancel_event.set()
        deleted = await asyncio.to_thread(self.runner.cancel_trial_sandboxes, trial_id)
        state.status = "cancelled"
        state.error_category = "cancelled"
        state.error_summary = "Trial was cancelled by user."
        state.duration_ms = int((time.monotonic() - state.started_monotonic) * 1000)
        if not any(ev.get("status") == "cancelled" for ev in state.events):
            self._emit_event(
                state,
                stage=state.events[-1]["stage"] if state.events else "validating",
                status="cancelled",
                message="Trial cancelled; active sandboxes torn down.",
                log_line=f"[cancelled] deleted_sandboxes={len(deleted)}",
            )
        self._close_subscribers(state)

        row = state.final_row or await asyncio.to_thread(self.store.get_trial, trial_id)
        return self.normalize_trial(row or {"id": trial_id, "status": "cancelled"}, state)

    async def stream_events(
        self,
        trial_id: str,
        *,
        after_event_id: int = 0,
    ) -> AsyncIterator[dict[str, Any]]:
        state = self.get_state(trial_id)
        if state is None:
            row = await asyncio.to_thread(self.store.get_trial, trial_id)
            if row is None:
                return
            normalized = self.normalize_trial(row, None)
            for ev in normalized.get("events", []):
                if ev.get("event_id", 0) > after_event_id:
                    yield {"event": "stage", "id": str(ev["event_id"]), "data": ev}
            return

        queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        state.subscribers.append(queue)
        try:
            sent_id = after_event_id
            for ev in list(state.events):
                if ev["event_id"] > sent_id:
                    sent_id = ev["event_id"]
                    yield {"event": "stage", "id": str(ev["event_id"]), "data": ev}
                    if ev["status"] in {"completed", "failed", "cancelled"}:
                        return

            if state.status in {"completed", "failed", "cancelled"}:
                return

            while True:
                ev = await queue.get()
                if ev is None:
                    break
                if ev["event_id"] <= sent_id:
                    continue
                sent_id = ev["event_id"]
                yield {"event": "stage", "id": str(ev["event_id"]), "data": ev}
                if ev["status"] in {"completed", "failed", "cancelled"}:
                    break
        finally:
            if queue in state.subscribers:
                state.subscribers.remove(queue)

    @staticmethod
    def normalize_trial(
        row: dict[str, Any],
        state: TrialRuntimeState | None = None,
    ) -> dict[str, Any]:
        payload = dict(row)
        transcript = dict(payload.get("agent_transcript") or {})
        if state is not None:
            effective_status = state.status
            if transcript.get("cancelled") and payload.get("status") == "failed":
                effective_status = "cancelled"
            payload["status"] = effective_status
            payload["sandbox_id"] = state.sandbox_id or transcript.get("sandbox_id")
            payload["duration_ms"] = (
                state.duration_ms
                if state.duration_ms is not None
                else transcript.get("duration_ms")
            )
            payload["failed_stage"] = state.failed_stage or transcript.get("failed_stage")
            payload["error_category"] = state.error_category or transcript.get("error_category")
            payload["error_summary"] = state.error_summary or transcript.get("error_summary")
            payload["error_detail"] = state.error_detail or transcript.get("error_detail")
            payload["document_count"] = state.document_count or transcript.get("document_count") or len(
                transcript.get("submitted_documents") or transcript.get("retrieved_documents") or []
            )
            payload["agent_id"] = state.agent_id if state.agent_id is not None else transcript.get("agent_id")
            payload["llm_provider"] = state.llm_provider or transcript.get("llm_provider")
            payload["llm_model"] = state.llm_model or transcript.get("llm_model")
            payload["llm_fallback_used"] = state.llm_fallback_used or bool(transcript.get("llm_fallback_used"))
            payload["llm_fallback_reason"] = state.llm_fallback_reason or transcript.get("llm_fallback_reason")
            payload["events"] = list(state.events) if state.events else list(transcript.get("stage_events") or [])
            payload["cancelled"] = state.status == "cancelled" or bool(transcript.get("cancelled"))
        else:
            if transcript.get("cancelled") and payload.get("status") == "failed":
                payload["status"] = "cancelled"
            payload["sandbox_id"] = transcript.get("sandbox_id")
            payload["duration_ms"] = transcript.get("duration_ms")
            payload["failed_stage"] = transcript.get("failed_stage")
            payload["error_category"] = transcript.get("error_category")
            payload["error_summary"] = transcript.get("error_summary")
            payload["error_detail"] = transcript.get("error_detail")
            payload["document_count"] = transcript.get("document_count") or len(
                transcript.get("submitted_documents") or transcript.get("retrieved_documents") or []
            )
            payload["agent_id"] = transcript.get("agent_id")
            payload["llm_provider"] = transcript.get("llm_provider")
            payload["llm_model"] = transcript.get("llm_model")
            payload["llm_fallback_used"] = bool(transcript.get("llm_fallback_used"))
            payload["llm_fallback_reason"] = transcript.get("llm_fallback_reason")
            payload["events"] = list(transcript.get("stage_events") or [])
            payload["cancelled"] = bool(transcript.get("cancelled")) or payload.get("status") == "cancelled"
        return payload
