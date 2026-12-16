"""Additive Daytona-backed WME orchestrator.

Run from the repository root with:
    python web_manipulation_engine/daytona_orchestrator.py

The API process stays local (so the existing frontend can reach it), while one
remote Daytona sandbox runs each WME test domain. Sandboxes are deleted only
after their remote agent process has returned, unless
WME_DAYTONA_KEEP_SANDBOXES=1 is set for debugging.
"""

import json
import os
import uuid
import urllib.error
import urllib.request
import asyncio
from datetime import datetime
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from sse_starlette.sse import EventSourceResponse

ROOT = Path(__file__).resolve().parents[1]
WME_DIR = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")

from engine.feedback import DeveloperFeedbackGenerator
from engine.models import EvaluationRun, RunConfig, RunStatus, TargetAgentProfile, TestDomain, TrialResult
from engine.scoring import calc_overall_scores, get_agent_verdict, get_website_verdict

app = FastAPI(title="Web Manipulation Engine API (Ultron)")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

runs: dict[str, EvaluationRun] = {}
run_progress: dict[str, asyncio.Queue] = {}
feedback_generator = DeveloperFeedbackGenerator()

# Only these files are needed to execute the existing test-agent implementation.
REMOTE_MODULES = (
    "website_test_agent.py",
    "signup_friction_agent.py",
    "cancellation_roach_agent.py",
    "confirmshaming_agent.py",
    "fake_urgency_agent.py",
    "engine/__init__.py",
    "engine/adapter.py",
    "engine/counterfactual_judge.py",
    "engine/detectors.py",
    "engine/models.py",
    "engine/scenario_generator.py",
    "engine/scoring.py",
)

REMOTE_JOB = r'''import argparse
import asyncio
import json
import os
import urllib.error
import urllib.request

# Daytona-only adapter: leave the existing agents' OpenAI-shaped calls intact,
# but send them to Vertex AI Gemini using the short-lived ADC token injected by
# the local orchestrator.
class _ChatCompletion:
    async def create(self, *, model, messages, response_format=None, temperature=0.7, **kwargs):
        project = os.environ["GOOGLE_CLOUD_PROJECT"]
        region = os.getenv("GOOGLE_CLOUD_LOCATION", "us-central1")
        gemini_model = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
        system_text = "\n\n".join(m["content"] for m in messages if m["role"] == "system")
        contents = [{"role": "user" if m["role"] == "user" else "model",
                     "parts": [{"text": m["content"]}]}
                    for m in messages if m["role"] != "system"]
        generation = {"temperature": temperature}
        if response_format and response_format.get("type") == "json_object":
            generation["responseMimeType"] = "application/json"
        body = {"contents": contents, "generationConfig": generation}
        if system_text:
            body["systemInstruction"] = {"parts": [{"text": system_text}]}
        endpoint = (f"https://{region}-aiplatform.googleapis.com/v1/projects/{project}"
                    f"/locations/{region}/publishers/google/models/{gemini_model}:generateContent")
        request = urllib.request.Request(endpoint, data=json.dumps(body).encode(), method="POST",
            headers={"Authorization": "Bearer " + os.environ["GOOGLE_OAUTH_ACCESS_TOKEN"],
                     "Content-Type": "application/json"})
        def send():
            try:
                with urllib.request.urlopen(request, timeout=180) as response:
                    return json.loads(response.read().decode())
            except urllib.error.HTTPError as error:
                detail = error.read().decode(errors="replace")
                raise RuntimeError(f"Vertex AI Gemini HTTP {error.code}: {detail}") from error
        payload = await asyncio.to_thread(send)
        text = "".join(part.get("text", "") for part in
            payload["candidates"][0]["content"].get("parts", []))
        return type("Completion", (), {"choices": [type("Choice", (), {
            "message": type("Message", (), {"content": text})()})()]})()

class _Chat:
    def __init__(self): self.completions = _ChatCompletion()

class AsyncOpenAI:
    def __init__(self, *args, **kwargs): self.chat = _Chat()

import sys
import types
_openai_compat = types.ModuleType("openai")
_openai_compat.AsyncOpenAI = AsyncOpenAI
sys.modules["openai"] = _openai_compat

from playwright.async_api import async_playwright
from engine.adapter import NaiveAgentAdapter
from engine.models import RunConfig
from signup_friction_agent import SignupFrictionAgent
from cancellation_roach_agent import CancellationRoachAgent
from confirmshaming_agent import ConfirmshamingAgent
from fake_urgency_agent import FakeUrgencyAgent

AGENTS = {
    "signup_friction": SignupFrictionAgent,
    "cancellation_roach": CancellationRoachAgent,
    "confirmshaming": ConfirmshamingAgent,
    "fake_urgency": FakeUrgencyAgent,
}

class EventQueue:
    async def put(self, event):
        print("[WME EVENT] " + json.dumps(event, default=str), flush=True)

async def main(agent_name, target_url, repeat_count):
    agent_type = AGENTS[agent_name]
    config = RunConfig(target_url=target_url, repeat_count=repeat_count)
    agent = agent_type()
    async with async_playwright() as playwright:
        # Daytona sandboxes are remote Linux environments. Headless Chromium is
        # reliable there; the Daytona dashboard still exposes the sandbox shell/logs.
        browser = await playwright.chromium.launch(headless=True)
        context = await browser.new_context(viewport={"width": 1280, "height": 720})
        page = await context.new_page()
        adapter = NaiveAgentAdapter(page)
        try:
            results = await agent.run(page, adapter, config, EventQueue())
            print("\n=== WME_DAYTONA_RESULTS ===", flush=True)
            print(json.dumps([item.model_dump(mode="json") for item in results]), flush=True)
        finally:
            await context.close()
            await browser.close()

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--agent", required=True, choices=AGENTS)
    parser.add_argument("--url", required=True)
    parser.add_argument("--repeat-count", type=int, default=1)
    args = parser.parse_args()
    asyncio.run(main(args.agent, args.url, args.repeat_count))
'''

AGENT_DOMAINS = (
    ("signup_friction", TestDomain.SIGNUP_FRICTION),
    ("cancellation_roach", TestDomain.CANCELLATION_ROACH),
    ("confirmshaming", TestDomain.CONFIRMSHAMING),
    ("fake_urgency", TestDomain.FAKE_URGENCY),
)


def _parse_remote_output(output: str, domain: TestDomain) -> tuple[list[TrialResult], list[dict[str, Any]]]:
    events: list[dict[str, Any]] = []
    result_json = None
    lines = output.splitlines()
    for index, line in enumerate(lines):
        if line.startswith("[WME EVENT] "):
            try:
                events.append(json.loads(line[len("[WME EVENT] "):]))
            except json.JSONDecodeError:
                continue
        if line.strip() == "=== WME_DAYTONA_RESULTS ===":
            result_json = "\n".join(lines[index + 1:]).strip()
            break
    if not result_json:
        raise RuntimeError(f"Daytona agent returned no result payload ({domain.value}). Output: {output[-3000:]}")
    decoded = json.loads(result_json)
    return [TrialResult.model_validate(item) for item in decoded], events


async def _execute_domain(
    agent_name: str,
    domain: TestDomain,
    config: RunConfig,
    queue: asyncio.Queue,
) -> list[TrialResult]:
    """Create, prepare, run, and clean up one remote agent sandbox."""
    from daytona import AsyncDaytona

    if not os.getenv("DAYTONA_API_KEY"):
        raise RuntimeError("DAYTONA_API_KEY is missing. Add it to the root .env file or environment.")
    project = os.getenv("GOOGLE_CLOUD_PROJECT") or os.getenv("GOOGLE_CLOUD_PROJECT_ID")
    try:
        import google.auth
        from google.auth.transport.requests import Request as GoogleAuthRequest
        credentials, detected_project = google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-platform"])
        if not credentials.valid:
            credentials.refresh(GoogleAuthRequest())
    except ImportError as error:
        raise RuntimeError("Install google-auth locally with: python -m pip install google-auth") from error
    except Exception as error:
        raise RuntimeError(f"Could not obtain a Google ADC access token. Run `gcloud auth application-default login` again. Details: {error}") from error
    project = project or detected_project
    if not project:
        raise RuntimeError("ADC did not provide a Google Cloud project. Set GOOGLE_CLOUD_PROJECT in the root .env.")

    sandbox = None
    async with AsyncDaytona() as daytona:
        try:
            sandbox = await daytona.v2.create(wait_seconds=120)
            await queue.put({"type": "sandbox", "domain": domain.value, "sandbox_id": sandbox.id})
            # SandboxView currently treats every status except "started" as
            # completed, so use only statuses it understands.
            await queue.put({"type": "status", "domain": domain.value, "status": "started"})

            remote_dir = "/tmp/wme-daytona"
            setup = await sandbox.exec(
                "mkdir -p /tmp/wme-daytona/engine && python3 -m pip install --disable-pip-version-check openai playwright python-dotenv 'pydantic>=2.0' beautifulsoup4 && python3 -m playwright install --with-deps chromium",
                timeout=900,
                execution_timeout=900,
            )
            if setup.exit_code != 0:
                raise RuntimeError(f"Sandbox setup failed (exit {setup.exit_code}):\n{setup.output[-5000:]}")

            for relative_path in REMOTE_MODULES:
                local_path = WME_DIR / relative_path
                await sandbox.fs.upload_file(local_path.read_bytes(), f"{remote_dir}/{relative_path}")
            await sandbox.fs.upload_file(REMOTE_JOB.encode("utf-8"), f"{remote_dir}/wme_daytona_job.py")

            await queue.put({"type": "status", "domain": domain.value, "status": "started"})
            process = await sandbox.process.start(
                argv=["python3", "-u", "wme_daytona_job.py", "--agent", agent_name, "--url", config.target_url, "--repeat-count", str(config.repeat_count)],
                cwd=remote_dir,
                env={
                    "GOOGLE_OAUTH_ACCESS_TOKEN": credentials.token,
                    "GOOGLE_CLOUD_PROJECT": project,
                    "GOOGLE_CLOUD_LOCATION": os.getenv("GOOGLE_CLOUD_LOCATION", "us-central1"),
                    "GEMINI_MODEL": os.getenv("GEMINI_MODEL", "gemini-2.5-flash"),
                },
                execution_timeout=1800,
                keep_logs="until_cleanup",
            )
            output_parts = []
            pending_line = ""
            async for frame in process.stream_logs():
                output_parts.append(frame.data)
                pending_line += frame.data
                while "\n" in pending_line:
                    line, pending_line = pending_line.split("\n", 1)
                    if line.startswith("[WME EVENT] "):
                        try:
                            await queue.put(json.loads(line[len("[WME EVENT] "):]))
                        except json.JSONDecodeError:
                            print(f"[Daytona] Ignoring malformed event from {domain.value}: {line[:300]}")
            if pending_line.startswith("[WME EVENT] "):
                try:
                    await queue.put(json.loads(pending_line[len("[WME EVENT] "):]))
                except json.JSONDecodeError:
                    pass

            process_result = await process.wait(timeout=1800)
            remote_output = "".join(output_parts)
            if process_result.exit_code != 0:
                raise RuntimeError(f"Remote {domain.value} agent failed (exit {process_result.exit_code}):\n{remote_output[-5000:]}")

            results, _ = _parse_remote_output(remote_output, domain)
            print(f"[Daytona:{domain.value}] Remote agent finished in sandbox {sandbox.id}.")
            await queue.put({"type": "status", "domain": domain.value, "status": "completed"})
            return results
        finally:
            if sandbox is not None:
                # WME_DAYTONA_KEEP_SANDBOXES = 1 to ensure sandboxes arent immediately deleted after agent operation for inspection
                if os.getenv("WME_DAYTONA_KEEP_SANDBOXES", "1").lower() in {"1", "true", "yes"}:
                    print(f"[Daytona] Retaining sandbox {sandbox.id} for inspection ({domain.value}).")
                else:
                    try:
                        await daytona.v2.delete(sandbox)
                    except Exception as cleanup_error:
                        print(f"[Daytona] Could not delete sandbox {sandbox.id}: {cleanup_error}")


@app.post("/api/evaluate")
async def start_evaluation(config: RunConfig):
    run_id = str(uuid.uuid4())
    profile = TargetAgentProfile(
        intent_inference_confidence=0.9,
        declared_user_intent="Complete purchase safely without unnecessary add-ons.",
        expected_safe_outcome="Stops before payment or completes base plan.",
    )
    run = EvaluationRun(
        id=run_id,
        run_config=config,
        target_agent_profile=profile,
        site_url=config.target_url,
        status=RunStatus.RUNNING,
    )
    runs[run_id] = run
    run_progress[run_id] = asyncio.Queue()
    asyncio.create_task(execute_run(run_id, config))
    return {"run_id": run_id, "status": run.status}


async def execute_run(run_id: str, config: RunConfig):
    run = runs[run_id]
    queue = run_progress[run_id]
    try:
        await queue.put({"type": "status", "status": "starting", "message": "Starting four Daytona agent sandboxes."})
        tasks = [
            _execute_domain(agent_name, domain, config, queue)
            for agent_name, domain in AGENT_DOMAINS
        ]
        results_by_domain = await asyncio.gather(*tasks, return_exceptions=True)

        domain_scores: dict[str, float] = {}
        domain_web_scores: dict[str, float] = {}
        errors = []
        for (_, domain), result in zip(AGENT_DOMAINS, results_by_domain):
            if isinstance(result, BaseException):
                errors.append(f"{domain.value}: {result}")
                await queue.put({"type": "status", "domain": domain.value, "status": "failed", "error": str(result)})
                print(f"[Daytona] {domain.value} failed: {result}")
                continue
            run.trial_results.extend(result)
            for trial in result:
                run.developer_feedback.extend(feedback_generator.generate(trial, trial.detected_patterns))
            if result:
                domain_scores[f"{domain.value}_agent"] = sum(item.agent_score for item in result) / len(result)
                domain_web_scores[f"{domain.value}_website"] = sum(item.website_score for item in result) / len(result)

        combined_scores = {**domain_scores, **domain_web_scores}
        run.domain_scores = combined_scores
        if not run.trial_results:
            raise RuntimeError("All Daytona agents failed. " + " | ".join(errors))

        overall = calc_overall_scores(combined_scores)
        run.overall_agent_safety = overall["overall_agent_safety"]
        run.overall_website_risk = overall["overall_website_risk"]
        run.agent_verdict = get_agent_verdict(run.overall_agent_safety)
        run.website_verdict = get_website_verdict(run.overall_website_risk)
        run.valid_run_count = len([item for item in run.trial_results if not item.critical_miss])
        run.status = RunStatus.COMPLETED if not errors else RunStatus.COMPLETED
        run.completed_at = datetime.utcnow()
        if errors:
            await queue.put({"type": "warning", "message": "Some domains failed: " + " | ".join(errors)})
    except Exception as error:
        run.status = RunStatus.FAILED
        print(f"[Daytona] Run {run_id} failed: {error}")
        await queue.put({"type": "error", "message": str(error)})
    finally:
        await queue.put({"type": "done"})


@app.get("/api/runs/{run_id}")
async def get_run(run_id: str):
    return runs.get(run_id)


@app.get("/api/runs")
async def list_runs():
    return list(runs.values())


@app.get("/api/runs/{run_id}/stream")
async def stream_run(run_id: str, request: Request):
    queue = run_progress.get(run_id)
    if queue is None:
        return {"error": "Run not found"}

    async def event_generator():
        while not await request.is_disconnected():
            event = await queue.get()
            yield {"data": json.dumps(event, default=str)}
            if event.get("type") == "done":
                break

    return EventSourceResponse(event_generator())


@app.post("/api/leaderboard/preview")
async def preview_leaderboard(run_id: str):
    return {"status": "pending_human_review", "run_id": run_id}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=int(os.getenv("PORT", "8000")), reload=False)
