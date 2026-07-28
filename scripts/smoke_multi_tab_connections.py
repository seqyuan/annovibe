#!/usr/bin/env python3
import os
import sys
import time

from playwright.sync_api import BrowserContext, sync_playwright


def expect(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def running_subscriber_count(context: BrowserContext, base_url: str) -> int:
    response = context.request.get(f"{base_url}/api/agent/running")
    expect(response.ok, f"running status request failed: HTTP {response.status}")
    body = response.json()
    return int(body.get("subscriberCount", 0))


def wait_for_count(context: BrowserContext, base_url: str, predicate, timeout_seconds: float = 15.0) -> int:
    deadline = time.monotonic() + timeout_seconds
    count = running_subscriber_count(context, base_url)
    while time.monotonic() < deadline:
        if predicate(count):
            return count
        time.sleep(0.25)
        count = running_subscriber_count(context, base_url)
    return count


def main() -> int:
    base_url = os.environ.get("ANNOVIBE_SMOKE_URL", "http://localhost:30141")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        auth_token = os.environ.get("ANNOVIBE_SMOKE_AUTH_TOKEN")
        context = browser.new_context(viewport={"width": 900, "height": 600})
        if auth_token:
            context.add_cookies([{
                "name": os.environ.get("ANNOVIBE_SMOKE_AUTH_COOKIE", "annovibe-auth-30141"),
                "value": auth_token,
                "url": base_url,
            }])

        baseline = running_subscriber_count(context, base_url)
        pages = []
        try:
            for _ in range(10):
                page = context.new_page()
                page.goto(base_url, wait_until="domcontentloaded", timeout=60_000)
                pages.append(page)

            active_count = wait_for_count(context, base_url, lambda count: count >= baseline + 1)
            expect(
                active_count == baseline + 1,
                f"ten tabs should add one shared running SSE; baseline={baseline}, active={active_count}",
            )
        finally:
            for page in pages:
                page.close()

        final_count = wait_for_count(context, base_url, lambda count: count <= baseline)
        expect(
            final_count <= baseline,
            f"shared running SSE should close after all tabs close; baseline={baseline}, final={final_count}",
        )
        browser.close()

    print("multi-tab connection smoke passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
