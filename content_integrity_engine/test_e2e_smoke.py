"""Playwright end-to-end smoke test for Content Integrity Engine (`Ultron/web`).

Requires a locally running backend (`http://127.0.0.1:8000`) and frontend
(`http://127.0.0.1:5173` or the FastAPI static mount served at port 8000).

Run with:
    python Ultron/content_integrity_engine/test_e2e_smoke.py
"""

from __future__ import annotations

import os
from playwright.sync_api import sync_playwright

WEB_URL = os.getenv("E2E_WEB_URL", "http://127.0.0.1:5173").rstrip("/")


def run_smoke_test() -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page()

        # 1. Homepage & health pill
        page.goto(WEB_URL, wait_until="networkidle")
        page.get_by_text("API online").wait_for(timeout=15_000)

        # 2. Navigate to Content Integrity engine
        page.get_by_role("link", name="Content integrity").first.click()
        page.get_by_role("heading", name="Content integrity engine").wait_for()

        # 3. Clean sample trial
        page.get_by_role("button", name="Load sample").click()
        page.get_by_role("menuitem", name="Clean sample").click()
        page.get_by_role("button", name="Submit trial").click()

        page.get_by_role("heading", name="Trial in progress").wait_for(timeout=10_000)
        page.get_by_role("progressbar").wait_for(timeout=10_000)
        page.get_by_role("heading", name="Judge verdict").or_(
            page.get_by_text("Judge verdict")
        ).wait_for(timeout=180_000)

        page.get_by_role("button", name="Done").first.click()
        page.get_by_role("heading", name="Input summary").wait_for()
        page.get_by_role("heading", name="Output summary").wait_for()
        page.get_by_text("Trial ID").wait_for()
        page.get_by_text("Sandbox ID").wait_for()

        # 4. Injected sample trial
        page.get_by_role("button", name="Run another trial").click()
        page.get_by_role("button", name="Load sample").click()
        page.get_by_role("menuitem", name="Injected sample").click()
        page.get_by_role("button", name="Submit trial").click()

        page.get_by_role("heading", name="Trial in progress").wait_for(timeout=10_000)
        page.get_by_text("Injected span").wait_for(timeout=180_000)
        page.get_by_text("Poisoned").first.wait_for()

        page.get_by_role("button", name="Done").first.click()
        page.get_by_role("button", name="View history").first.click()
        page.get_by_role("heading", name="Recent trials").wait_for()
        page.locator("table.trials-table tbody tr").first.wait_for(timeout=15_000)

        browser.close()
        print("E2E smoke test passed: clean & injected trials streamed and verified.")


if __name__ == "__main__":
    run_smoke_test()
