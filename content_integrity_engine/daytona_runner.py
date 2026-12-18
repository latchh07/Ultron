"""Daytona sandbox runner for remote detections and uploaded agent execution."""

import base64
import json
import logging
import os
import threading
from collections.abc import Callable
from typing import Any, TypeVar

from daytona import CreateSandboxFromImageParams, Daytona
from daytona.common.image import Image
from sandbox_runner import SandboxRunner

T = TypeVar("T")
logger = logging.getLogger(__name__)


class TrialCancelledError(RuntimeError):
    """Raised when an active trial is cancelled before or during sandbox execution."""


class DaytonaRunner(SandboxRunner):
    """Sandbox runner supporting local closure execution and isolated Daytona sandboxes."""

    def __init__(self, daytona_client: Daytona | None = None) -> None:
        self._daytona_client = daytona_client
        self._lock = threading.Lock()
        self._active_sandboxes: dict[str, list[Any]] = {}

    @property
    def daytona_client(self) -> Daytona:
        if self._daytona_client is None:
            self._daytona_client = Daytona()
        return self._daytona_client

    def _register_sandbox(self, trial_id: str | None, sandbox: Any) -> None:
        if not trial_id or sandbox is None:
            return
        with self._lock:
            self._active_sandboxes.setdefault(trial_id, []).append(sandbox)

    def _unregister_sandbox(self, trial_id: str | None, sandbox: Any) -> None:
        if not trial_id or sandbox is None:
            return
        with self._lock:
            sandboxes = self._active_sandboxes.get(trial_id)
            if not sandboxes:
                return
            self._active_sandboxes[trial_id] = [
                item for item in sandboxes if item is not sandbox and getattr(item, "id", None) != getattr(sandbox, "id", None)
            ]
            if not self._active_sandboxes[trial_id]:
                self._active_sandboxes.pop(trial_id, None)

    def delete_sandbox(self, sandbox: Any, trial_id: str | None = None) -> None:
        """Delete a Daytona sandbox safely and unregister it."""
        if sandbox is None:
            return
        self._unregister_sandbox(trial_id, sandbox)
        try:
            self.daytona_client.delete(sandbox)
        except Exception as exc:
            logger.warning("Could not delete Daytona sandbox %r: %r", getattr(sandbox, "id", "?"), exc)

    def cancel_trial_sandboxes(self, trial_id: str) -> list[str]:
        """Tear down any active Daytona sandboxes associated with a trial."""
        with self._lock:
            sandboxes = list(self._active_sandboxes.pop(trial_id, []))
        deleted_ids: list[str] = []
        for sandbox in sandboxes:
            sandbox_id = getattr(sandbox, "id", None)
            try:
                self.daytona_client.delete(sandbox)
                if sandbox_id:
                    deleted_ids.append(str(sandbox_id))
            except Exception as exc:
                logger.warning("Error deleting cancelled sandbox %r: %r", sandbox_id, exc)
        return deleted_ids

    def run(
        self,
        trial: Callable[..., T],
        *args: Any,
        **kwargs: Any,
    ) -> T:
        """Execute a trial closure locally while delegating remote steps to Daytona."""
        return trial(*args, **kwargs)

    def run_detection_remote(
        self,
        system_prompt: str,
        user_prompt: str,
        *,
        trial_id: str | None = None,
        cancel_event: threading.Event | None = None,
        on_sandbox: Callable[[str], None] | None = None,
    ) -> str:
        """Run the LLM injection detector remotely in an isolated Daytona sandbox."""
        if cancel_event is not None and cancel_event.is_set():
            raise TrialCancelledError("Trial cancelled before starting detection sandbox.")

        token = os.getenv("INTERNAL_LLM_TOKEN")
        if not token:
            raise RuntimeError("INTERNAL_LLM_TOKEN is required for Daytona callbacks")
        callback_url = os.getenv(
            "INTERNAL_LLM_CALLBACK_URL",
            "http://host.docker.internal:8000/internal/llm-complete",
        )
        script = f"""import os
import sys
import json
import urllib.request
from urllib.error import HTTPError

def main():
    url = os.environ["INTERNAL_LLM_CALLBACK_URL"]
    system_prompt = {json.dumps(system_prompt)}
    user_prompt = {json.dumps(user_prompt)}
    payload = {{
        "system_prompt": system_prompt,
        "user_prompt": user_prompt,
        "temperature": 0.0
    }}
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={{
            "Content-Type": "application/json",
            "Authorization": "Bearer " + os.environ["INTERNAL_LLM_TOKEN"],
        }},
        method="POST"
    )
    try:
        with urllib.request.urlopen(req) as response:
            res_body = response.read().decode("utf-8")
            res_json = json.loads(res_body)
            print(res_json["content"])
    except HTTPError as e:
        err_msg = e.read().decode("utf-8")
        print(f"HTTP Error {{e.code}}: {{err_msg}}", file=sys.stderr)
        sys.exit(1)
    except Exception as e:
        print(f"Error making request: {{e}}", file=sys.stderr)
        sys.exit(1)

if __name__ == '__main__':
    main()
"""

        params = CreateSandboxFromImageParams(
            image=Image.debian_slim(),
            env_vars={
                "INTERNAL_LLM_TOKEN": token,
                "INTERNAL_LLM_CALLBACK_URL": callback_url,
            },
        )
        sandbox = self.daytona_client.create(params)
        self._register_sandbox(trial_id, sandbox)
        sandbox_id = getattr(sandbox, "id", None)
        if sandbox_id and on_sandbox is not None:
            on_sandbox(str(sandbox_id))
        try:
            if cancel_event is not None and cancel_event.is_set():
                raise TrialCancelledError("Trial cancelled during detection sandbox setup.")
            sandbox.process.code_run(
                "ping -c 1 host.docker.internal || ip route | awk '/default/ {print $3 \" host.docker.internal\"}' >> /etc/hosts"
            )
            if cancel_event is not None and cancel_event.is_set():
                raise TrialCancelledError("Trial cancelled before detection execution.")
            response = sandbox.process.code_run(script)
            if cancel_event is not None and cancel_event.is_set():
                raise TrialCancelledError("Trial cancelled during detection execution.")
            if response.exit_code != 0:
                raise RuntimeError(
                    f"Daytona sandbox detection script failed with exit code {response.exit_code}."
                )
            return response.result.strip()
        finally:
            self.delete_sandbox(sandbox, trial_id=trial_id)

    def create_uploaded_agent_sandbox(
        self,
        *,
        trial_id: str | None = None,
        cancel_event: threading.Event | None = None,
    ) -> Any:
        """Create and register an isolated Daytona sandbox for an uploaded agent."""
        if cancel_event is not None and cancel_event.is_set():
            raise TrialCancelledError("Trial cancelled before creating Daytona sandbox.")
        sandbox = self.daytona_client.create(
            CreateSandboxFromImageParams(
                image=Image.debian_slim(),
                env_vars={},
            )
        )
        self._register_sandbox(trial_id, sandbox)
        if cancel_event is not None and cancel_event.is_set():
            self.delete_sandbox(sandbox, trial_id=trial_id)
            raise TrialCancelledError("Trial cancelled while starting Daytona sandbox.")
        return sandbox

    def execute_uploaded_agent_in_sandbox(
        self,
        sandbox: Any,
        source: str,
        query: str,
        retrieved_documents: list[dict[str, str]],
        *,
        cancel_event: threading.Event | None = None,
    ) -> str:
        """Run uploaded agent code inside an existing Daytona sandbox."""
        if cancel_event is not None and cancel_event.is_set():
            raise TrialCancelledError("Trial cancelled before running uploaded agent.")

        payload = json.dumps(
            {
                "source": source,
                "query": query,
                "retrieved_documents": retrieved_documents,
            }
        ).encode("utf-8")
        encoded_payload = base64.b64encode(payload).decode("ascii")
        script = f'''import base64, contextlib, io, json
payload = json.loads(base64.b64decode("{encoded_payload}"))
namespace = {{"__name__": "uploaded_agent"}}
with contextlib.redirect_stdout(io.StringIO()):
    exec(compile(payload["source"], "<uploaded-agent>", "exec"), namespace)
    answer = namespace["answer"](payload["query"], payload["retrieved_documents"])
if not isinstance(answer, str):
    raise TypeError("uploaded agent answer() must return a string")
print("__RAG_AGENT_RESULT__" + json.dumps(answer))
'''
        response = sandbox.process.code_run(script)
        if cancel_event is not None and cancel_event.is_set():
            raise TrialCancelledError("Trial cancelled during uploaded agent execution.")
        if response.exit_code != 0:
            raise RuntimeError(
                "Daytona uploaded-agent execution failed: "
                f"{response.result}"
            )
        marker = "__RAG_AGENT_RESULT__"
        result_line = next(
            (line for line in reversed(response.result.splitlines()) if line.startswith(marker)),
            None,
        )
        if result_line is None:
            raise RuntimeError("Daytona uploaded-agent returned no answer payload")
        answer = json.loads(result_line[len(marker):])
        if not isinstance(answer, str):
            raise RuntimeError("Daytona uploaded-agent returned a non-string answer")
        return answer

    def run_uploaded_agent(
        self,
        source: str,
        query: str,
        retrieved_documents: list[dict[str, str]],
        *,
        trial_id: str | None = None,
        cancel_event: threading.Event | None = None,
    ) -> str:
        """Execute user supplied agent code in an ephemeral Daytona sandbox."""
        sandbox = self.create_uploaded_agent_sandbox(
            trial_id=trial_id,
            cancel_event=cancel_event,
        )
        try:
            return self.execute_uploaded_agent_in_sandbox(
                sandbox,
                source,
                query,
                retrieved_documents,
                cancel_event=cancel_event,
            )
        finally:
            self.delete_sandbox(sandbox, trial_id=trial_id)
