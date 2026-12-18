"""Bridge exposing the existing Web Manipulation Engine FastAPI routes safely."""

from __future__ import annotations

import logging
import os
from pathlib import Path
import sys
from typing import Any

from fastapi import APIRouter, HTTPException, Request

logger = logging.getLogger(__name__)

_WME_DIR = Path(__file__).resolve().parents[1] / "web_manipulation_engine"

router = APIRouter(prefix="/api", tags=["web-manipulation-engine"])
WME_AVAILABLE = False
_wme_module: Any = None

if _WME_DIR.is_dir():
    try:
        if str(_WME_DIR) not in sys.path:
            sys.path.insert(0, str(_WME_DIR))
        import daytona_orchestrator as _wme_module  # type: ignore[import-not-found]

        WME_AVAILABLE = True
    except Exception as exc:  # pragma: no cover - defensive fallback
        logger.warning("Web Manipulation Engine bridge unavailable: %r", exc)


def _require_wme() -> Any:
    if not WME_AVAILABLE or _wme_module is None:
        raise HTTPException(
            status_code=503,
            detail="Web Manipulation Engine backend is not available.",
        )
    return _wme_module


@router.post("/evaluate")
async def wme_start_evaluation(request: Request) -> dict[str, Any]:
    wme = _require_wme()
    body = await request.json()
    try:
        config = wme.RunConfig.model_validate(body)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    max_active = int(os.getenv("WME_MAX_CONCURRENT_RUNS", "2"))
    active = sum(
        1
        for run in wme.runs.values()
        if str(getattr(run.status, "value", run.status)) == "running"
    )
    if active >= max_active:
        raise HTTPException(
            status_code=429,
            detail=f"Concurrency limit reached ({max_active} active WME evaluation(s)).",
        )
    return await wme.start_evaluation(config)


@router.get("/runs")
async def wme_list_runs() -> list[Any]:
    wme = _require_wme()
    items = await wme.list_runs()
    return list(reversed(items))


@router.get("/runs/{run_id}")
async def wme_get_run(run_id: str) -> Any:
    wme = _require_wme()
    run = await wme.get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail=f"WME run '{run_id}' not found")
    return run


@router.get("/runs/{run_id}/stream")
async def wme_stream_run(run_id: str, request: Request) -> Any:
    wme = _require_wme()
    if run_id not in wme.run_progress:
        raise HTTPException(status_code=404, detail=f"WME run '{run_id}' not found")
    return await wme.stream_run(run_id, request)
