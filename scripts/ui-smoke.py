"""Browser smoke for the chat UI (composer menu, sidebar, models config).

Run against a production build (dev-server hydration in headless Chromium is
unreliable, and `networkidle` never settles because the app keeps SSE open):

    npm run build
    PI_CODING_AGENT_DIR=/tmp/ui-test npx next start -p 31234 &
    scripts/ui-fixture.sh                 # models.json + 2 projects + 1 chat
    python3 scripts/ui-smoke.py           # UI_SMOKE_BASE overrides the URL

The last two checks are regression guards: one for the request loop that made
selecting a session spin forever, and one for shell mode (`!cmd`).
"""
import os
import sys
from playwright.sync_api import sync_playwright

BASE = os.environ.get("UI_SMOKE_BASE", "http://127.0.0.1:31234")
SHOTS = os.environ.get("UI_SMOKE_SHOTS", "/tmp/ui-shots")
MODEL_SEAT = 'button[title="选择模型与推理强度"]'
MENU = '[role="menu"][aria-label="模型与推理等级"]'
report = []

def check(name, ok, detail=""):
    ok = bool(ok)
    report.append((name, ok, detail))
    print(("PASS " if ok else "FAIL ") + name + ((" | " + detail) if detail else ""), flush=True)

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={"width": 1440, "height": 900})
    errors = []
    api_calls = []
    page.on("pageerror", lambda e: errors.append(str(e)[:200]))
    page.on("request", lambda r: api_calls.append(r.url) if "/api/" in r.url else None)
    page.goto(BASE, wait_until="load")
    page.wait_for_selector(MODEL_SEAT, timeout=30000)
    page.wait_for_timeout(1500)
    page.screenshot(path=f"{SHOTS}/20-baseline-shell.png")

    body = page.inner_text("body")
    check("sidebar shows fixture project", "fixture cwd-a" in body, body[:60].replace("\n"," "))
    check("composer shows a model", "Alpha Fast" in body or "Alpha Pro" in body)


    # --- model menu: open, drill in, escape twice ---
    page.locator(MODEL_SEAT).first.click()
    page.wait_for_selector(MENU, timeout=5000)
    page.wait_for_timeout(300)
    page.screenshot(path=f"{SHOTS}/21-menu-root.png")
    menu = page.locator(MENU).first
    check("menu opens", menu.is_visible())
    check("root pane lists 模型", menu.get_by_text("模型", exact=True).count() > 0)
    check("root pane lists 推理强度", menu.get_by_text("推理强度", exact=True).count() > 0)

    menu.get_by_role("menuitem").filter(has_text="模型").first.click()
    page.wait_for_timeout(400)
    page.screenshot(path=f"{SHOTS}/22-menu-models.png")
    menu2 = page.locator(MENU).first
    check("models pane lists Alpha Fast", menu2.get_by_text("Alpha Fast").count() > 0)
    check("models pane lists Beta One", menu2.get_by_text("Beta One").count() > 0)
    check("models pane groups by provider", menu2.get_by_text("alpha", exact=True).count() > 0)

    page.keyboard.press("Escape")
    page.wait_for_timeout(350)
    check("first Esc returns to root pane", page.locator(MENU).count() > 0 and page.locator(MENU).first.get_by_text("模型", exact=True).count() > 0)
    page.keyboard.press("Escape")
    page.wait_for_timeout(350)
    check("second Esc closes menu", page.locator(MENU).count() == 0)
    page.screenshot(path=f"{SHOTS}/23-menu-closed.png")

    # --- pick a model ---
    page.locator(MODEL_SEAT).first.click()
    page.wait_for_selector(MENU, timeout=5000)
    page.locator(MENU).first.get_by_role("menuitem").filter(has_text="模型").first.click()
    page.wait_for_timeout(300)
    page.locator(MENU).first.get_by_role("menuitemradio").filter(has_text="Alpha Pro").first.click()
    page.wait_for_timeout(1500)
    seat_text = page.locator(MODEL_SEAT).first.inner_text()
    check("selecting a model updates the seat", "Alpha Pro" in seat_text, seat_text.replace("\n"," "))

    # --- settings -> models config ---
    page.locator('button[title="Settings"]').first.click()
    page.wait_for_timeout(1200)
    page.screenshot(path=f"{SHOTS}/24-settings.png")
    models_tab = page.get_by_text("Models", exact=True)
    check("settings has a Models tab", models_tab.count() > 0)
    if models_tab.count() > 0:
        models_tab.first.click()
        page.wait_for_timeout(1500)
        page.screenshot(path=f"{SHOTS}/25-models-config.png")
        cfg = page.inner_text("body")
        check("models config lists provider alpha", "alpha" in cfg)
        check("models config lists provider beta", "beta" in cfg)
        provider = page.get_by_text("alpha", exact=True)
        if provider.count() > 0:
            provider.first.click()
            page.wait_for_timeout(800)
            page.screenshot(path=f"{SHOTS}/26-models-detail.png")
            check("provider detail opens", "alpha-fast" in page.inner_text("body"))

    # close the settings dialog before touching the sidebar
    page.keyboard.press("Escape")
    page.wait_for_timeout(800)

    # project switcher: open the dropdown, see both fixture projects, pick one
    switcher = page.locator('button[title="/tmp/ui-test/cwd-a"]')
    if switcher.count() == 0:
        switcher = page.locator('button[title="Select project"]')
    check("project switcher trigger exists", switcher.count() > 0)
    if switcher.count() > 0:
        switcher.first.click()
        page.wait_for_timeout(600)
        page.screenshot(path=f"{SHOTS}/24b-project-switcher.png")
        dropdown_text = page.inner_text("body")
        check("project dropdown lists cwd-a", "cwd-a" in dropdown_text)
        check("project dropdown lists cwd-b", "cwd-b" in dropdown_text)
        page.keyboard.press("Escape")
        page.wait_for_timeout(400)

    # selecting the session row (SessionTreeItem -> SessionItem) loads the chat
    row = page.get_by_text("fixture cwd-a", exact=False).first
    if row.count() > 0:
        row.click()
        page.wait_for_timeout(2500)
        page.screenshot(path=f"{SHOTS}/20b-session-selected.png")
        after = page.inner_text("body")
    check("clicking a session row selects it", "fixture cwd-a" in after and "Send" in after, after[:60].replace("\n"," "))
    # Regression guard: selecting a session must not loop (was 3600+ requests)
    check("no request loop after selecting a session", len(api_calls) < 200, f"{len(api_calls)} api calls")

    # shell mode (`!cmd`) exercises handleBash -> useBashLive begin/finish
    ta = page.locator("textarea").first
    if ta.count() > 0:
        ta.click(); ta.type("!echo UI-BASH-OK", delay=15)
        send = page.get_by_role("button", name="Send")
        if send.count() > 0: send.first.click()
        else: page.keyboard.press("Enter")
        page.wait_for_timeout(6000)
        check("shell mode runs and renders output", "UI-BASH-OK" in page.inner_text("body"))

    # Prompt path: the fixture providers are unreachable, so this exercises the
    # agent SSE connect + prompt_error handling without any model call.
    marker = len(api_calls)
    ta2 = page.locator("textarea").first
    if ta2.count() > 0:
        ta2.click(); ta2.type("hello there", delay=10)
        send2 = page.get_by_role("button", name="Send")
        if send2.count() > 0: send2.first.click()
        else: page.keyboard.press("Enter")
        page.wait_for_timeout(6000)
        new_calls = api_calls[marker:]
        check("prompt connects the agent SSE stream",
              any("/api/agent/" in u and "/events" in u for u in new_calls),
              f"{len(new_calls)} calls")
        check("prompt round-trip leaves no page error", len(errors) == 0, "; ".join(errors[:2]))

    check("no request loop overall", len(api_calls) < 400, f"{len(api_calls)} api calls")
    check("no page errors", len(errors) == 0, "; ".join(errors[:2]))

    # --- mobile ---
    m = b.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    merr = []
    m.on("pageerror", lambda e: merr.append(str(e)[:200]))
    m.goto(BASE, wait_until="load")
    m.wait_for_timeout(3000)
    m.screenshot(path=f"{SHOTS}/27-mobile.png")
    # the sidebar starts as an overlay on mobile: close it before touching the composer
    backdrop = m.locator(".sidebar-overlay-backdrop")
    if backdrop.count() > 0:
        # the backdrop sits under the sidebar, so dispatch the click directly
        backdrop.first.dispatch_event("click")
        m.wait_for_timeout(700)
    overflow = m.locator('button[title="更多设置"]')
    check("mobile overflow trigger exists", overflow.count() > 0)
    if overflow.count() > 0:
        overflow.first.click()
        m.wait_for_timeout(600)
        m.screenshot(path=f"{SHOTS}/28-mobile-overflow.png")
        mtxt = m.inner_text("body").lower()
        check("mobile overflow lists model/thinking/tools", all(k in mtxt for k in ("model", "thinking", "tools")))
    check("no mobile page errors", len(merr) == 0, "; ".join(merr[:2]))

    b.close()

failed = [r for r in report if not r[1]]
print(f"\n{len(report)-len(failed)}/{len(report)} checks passed")
sys.exit(1 if failed else 0)
