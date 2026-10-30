#!/usr/bin/env python3
# Usage: start the app with ANNOVIBE_ENABLE_SMOKE=1 (`next dev` or `next start`)
# before running this script — otherwise /smoke/session-stream returns 404.
import os
import sys

from playwright.sync_api import sync_playwright


def expect(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def main() -> int:
    base_url = os.environ.get("ANNOVIBE_SMOKE_URL", "http://localhost:30141")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        auth_token = os.environ.get("ANNOVIBE_SMOKE_AUTH_TOKEN")
        context = browser.new_context(viewport={"width": 1000, "height": 700})
        if auth_token:
            context.add_cookies([{
                "name": os.environ.get("ANNOVIBE_SMOKE_AUTH_COOKIE", "annovibe-auth-30141"),
                "value": auth_token,
                "url": base_url,
            }])
        page = context.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        response = page.goto(f"{base_url}/smoke/session-stream", wait_until="networkidle", timeout=60000)
        if response is not None and response.status == 404:
            raise RuntimeError("/smoke/session-stream returned 404 — start the server with ANNOVIBE_ENABLE_SMOKE=1")

        running = page.locator("[data-smoke-running]")
        message_count = page.locator("[data-smoke-message-count]")
        assistant_count = page.locator("[data-smoke-assistant-count]")
        running.wait_for(state="visible")
        expect(running.get_attribute("data-smoke-running") == "false", "fixture should start idle")
        expect(message_count.get_attribute("data-smoke-message-count") == "1", "baseline message should load")

        page.get_by_role("button", name="Remote start").click()
        page.wait_for_function("document.querySelector('[data-smoke-running]')?.dataset.smokeRunning === 'true'")

        page.get_by_role("button", name="Remote finish with stale read").click()
        page.wait_for_function("document.querySelector('[data-smoke-running]')?.dataset.smokeRunning === 'false'")
        page.wait_for_function("document.querySelector('[data-smoke-assistant-count]')?.dataset.smokeAssistantCount === '1'")
        page.wait_for_timeout(800)

        expect(message_count.get_attribute("data-smoke-message-count") == "2", "final file baseline should contain two messages")
        expect(assistant_count.get_attribute("data-smoke-assistant-count") == "1", "message_end and file refresh must not duplicate assistant output")
        expect(
            page.locator("[data-smoke-assistant-regressed]").get_attribute("data-smoke-assistant-regressed") == "false",
            "an assistant response must not disappear while the file baseline catches up",
        )
        expect(page.locator("[data-smoke-error]").get_attribute("data-smoke-error") == "none", "hook should not report an agent error")

        page.get_by_role("button", name="Remote start").click()
        page.wait_for_function("document.querySelector('[data-smoke-running]')?.dataset.smokeRunning === 'true'")
        page.get_by_role("button", name="Prompt error").click()
        page.wait_for_function("document.querySelector('[data-smoke-running]')?.dataset.smokeRunning === 'false'")
        page.wait_for_function("document.querySelector('[data-smoke-error]')?.dataset.smokeError?.includes('No API key configured')")

        page.get_by_role("button", name="Remote tool start").click()
        page.wait_for_function("document.querySelector('[data-smoke-phase]')?.dataset.smokePhase === 'running_tools'")
        page.wait_for_function("window.__sessionStreamSmoke?.streamCount() > 0")

        page.evaluate("""
            Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
            document.dispatchEvent(new Event('visibilitychange'));
        """)
        page.wait_for_timeout(2_000)
        expect(page.evaluate("window.__sessionStreamSmoke?.streamCount()") > 0, "hidden tab should keep its agent SSE")
        page.get_by_role("button", name="Remote finish", exact=True).click()
        page.wait_for_function("document.querySelector('[data-smoke-running]')?.dataset.smokeRunning === 'false'")
        page.wait_for_function("document.querySelector('[data-smoke-assistant-count]')?.dataset.smokeAssistantCount === '1'")
        page.evaluate("""
            Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
            document.dispatchEvent(new Event('visibilitychange'));
        """)

        page.get_by_role("button", name="Remote tool start").click()
        page.wait_for_function("document.querySelector('[data-smoke-running]')?.dataset.smokeRunning === 'true'")
        page.wait_for_function("document.querySelector('[data-smoke-phase]')?.dataset.smokePhase === 'running_tools'")
        page.get_by_role("button", name="Switch away").click()
        page.locator("[data-smoke-switched-away]").wait_for(state="visible")
        page.get_by_role("button", name="Switch back").click()
        page.wait_for_function("document.querySelector('[data-smoke-running]')?.dataset.smokeRunning === 'true'")
        page.wait_for_function("document.querySelector('[data-smoke-phase]')?.dataset.smokePhase === 'running_tools'")
        page.get_by_role("button", name="Remote finish", exact=True).click()
        page.wait_for_function("document.querySelector('[data-smoke-running]')?.dataset.smokeRunning === 'false'")

        page.get_by_role("button", name="Concurrent prompt").click()
        page.wait_for_function("document.querySelector('[data-smoke-running]')?.dataset.smokeRunning === 'true'")
        page.wait_for_function("document.querySelector('[data-smoke-error]')?.dataset.smokeError?.includes('another tab')")
        expect(
            page.locator("[data-smoke-conflict-optimistic-count]").get_attribute("data-smoke-conflict-optimistic-count") == "0",
            "409 conflict must remove its optimistic user message even after a remote message_end",
        )
        expect(page.evaluate("window.__sessionStreamSmoke?.lastPromptModel()") == "smoke/smoke-model", "prompt must carry the displayed model")
        page.get_by_role("button", name="Remote finish", exact=True).click()
        page.wait_for_function("document.querySelector('[data-smoke-running]')?.dataset.smokeRunning === 'false'")

        expect(not errors, f"page errors: {errors}")
        browser.close()
    print("session stream smoke passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
