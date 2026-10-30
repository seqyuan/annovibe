/**
 * Browser smoke for the chat UI (composer menu, sidebar, models config).
 *
 * Run against a production build (dev-server hydration in headless Chromium is
 * unreliable, and `networkidle` never settles because the app keeps SSE open):
 *
 *     npm run build
 *     PI_CODING_AGENT_DIR=/tmp/ui-test ANNOVIBE_ENABLE_SMOKE=1 npx next start -p 31234 &
 *     scripts/ui-fixture.sh            # models.json + 2 projects + 1 chat
 *     npm run smoke:ui                 # UI_SMOKE_BASE overrides the URL
 *
 * `ANNOVIBE_ENABLE_SMOKE=1` is required: `/smoke` and `/api/smoke/*` answer 404
 * without it, including the widget/iframe check below.
 *
 * The regression guards cover the request loop that made selecting a session
 * spin forever, and shell mode (`!cmd`). Exit code is non-zero on any failure.
 */
import fs from "node:fs";
import { chromium } from "playwright";

const BASE = process.env.UI_SMOKE_BASE || "http://127.0.0.1:31234";
const SHOTS = process.env.UI_SMOKE_SHOTS || "/tmp/ui-shots";
const MODEL_SEAT = 'button[title="选择模型与推理强度"]';
const MENU = '[role="menu"][aria-label="模型与推理等级"]';

fs.mkdirSync(SHOTS, { recursive: true });

const report = [];
function check(name, ok, detail = "") {
  ok = Boolean(ok);
  report.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` | ${detail}` : ""}`);
}

const browser = await chromium.launch({ headless: true });

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  const apiCalls = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  page.on("request", (r) => {
    if (r.url().includes("/api/")) apiCalls.push(r.url());
  });

  await page.goto(BASE, { waitUntil: "load" });
  await page.waitForSelector(MODEL_SEAT, { timeout: 30000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${SHOTS}/20-baseline-shell.png` });

  let body = await page.innerText("body");
  check("sidebar shows fixture project", body.includes("fixture cwd-a"), body.slice(0, 60).replace(/\n/g, " "));
  check("composer shows a model", body.includes("Alpha Fast") || body.includes("Alpha Pro"));

  // --- model menu: open, drill in, escape twice ---
  await page.locator(MODEL_SEAT).first().click();
  await page.waitForSelector(MENU, { timeout: 5000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/21-menu-root.png` });
  let menu = page.locator(MENU).first();
  check("menu opens", await menu.isVisible());
  check("root pane lists 模型", (await menu.getByText("模型", { exact: true }).count()) > 0);
  check("root pane lists 推理强度", (await menu.getByText("推理强度", { exact: true }).count()) > 0);

  await menu.getByRole("menuitem").filter({ hasText: "模型" }).first().click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${SHOTS}/22-menu-models.png` });
  menu = page.locator(MENU).first();
  check("models pane lists Alpha Fast", (await menu.getByText("Alpha Fast").count()) > 0);
  check("models pane lists Beta One", (await menu.getByText("Beta One").count()) > 0);
  check("models pane groups by provider", (await menu.getByText("alpha", { exact: true }).count()) > 0);

  await page.keyboard.press("Escape");
  await page.waitForTimeout(350);
  check(
    "first Esc returns to root pane",
    (await page.locator(MENU).count()) > 0 &&
      (await page.locator(MENU).first().getByText("模型", { exact: true }).count()) > 0,
  );
  await page.keyboard.press("Escape");
  await page.waitForTimeout(350);
  check("second Esc closes menu", (await page.locator(MENU).count()) === 0);
  await page.screenshot({ path: `${SHOTS}/23-menu-closed.png` });

  // --- pick a model ---
  await page.locator(MODEL_SEAT).first().click();
  await page.waitForSelector(MENU, { timeout: 5000 });
  await page.locator(MENU).first().getByRole("menuitem").filter({ hasText: "模型" }).first().click();
  await page.waitForTimeout(300);
  await page.locator(MENU).first().getByRole("menuitemradio").filter({ hasText: "Alpha Pro" }).first().click();
  await page.waitForTimeout(1500);
  const seatText = await page.locator(MODEL_SEAT).first().innerText();
  check("selecting a model updates the seat", seatText.includes("Alpha Pro"), seatText.replace(/\n/g, " "));

  // --- settings -> models config ---
  await page.locator('button[title="Settings"]').first().click();
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${SHOTS}/24-settings.png` });
  const modelsTab = page.getByText("Models", { exact: true });
  check("settings has a Models tab", (await modelsTab.count()) > 0);
  if ((await modelsTab.count()) > 0) {
    await modelsTab.first().click();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${SHOTS}/25-models-config.png` });
    const cfg = await page.innerText("body");
    check("models config lists provider alpha", cfg.includes("alpha"));
    check("models config lists provider beta", cfg.includes("beta"));
    const provider = page.getByText("alpha", { exact: true });
    if ((await provider.count()) > 0) {
      await provider.first().click();
      await page.waitForTimeout(800);
      await page.screenshot({ path: `${SHOTS}/26-models-detail.png` });
      check("provider detail opens", (await page.innerText("body")).includes("alpha-fast"));
    }
  }

  // close the settings dialog before touching the sidebar
  await page.keyboard.press("Escape");
  await page.waitForTimeout(800);

  // project switcher: open the dropdown, see both fixture projects, pick one
  const switcher = page.locator('button.sidebar-project-trigger');
  check("project switcher trigger exists", (await switcher.count()) > 0);
  if ((await switcher.count()) > 0) {
    await switcher.first().click();
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${SHOTS}/24b-project-switcher.png` });
    const dropdownText = await page.innerText("body");
    check("project dropdown lists cwd-a", dropdownText.includes("cwd-a"));
    check("project dropdown lists cwd-b", dropdownText.includes("cwd-b"));
    // A large project list puts a search input in the dropdown; Escape may only
    // clear it, so close the menu with an outside click as well.
    await page.keyboard.press("Escape");
    await page.mouse.click(760, 320);
    await page.waitForTimeout(400);
  }

  // selecting the session row (SessionTreeItem -> SessionItem) loads the chat
  let after = body;
  const row = page.getByText("fixture cwd-a", { exact: false }).first();
  if ((await row.count()) > 0) {
    await row.click();
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${SHOTS}/20b-session-selected.png` });
    after = await page.innerText("body");
  }
  check(
    "clicking a session row selects it",
    after.includes("fixture cwd-a") && after.includes("Send"),
    after.slice(0, 60).replace(/\n/g, " "),
  );
  // Regression guard: selecting a session must not loop (was 3600+ requests)
  check("no request loop after selecting a session", apiCalls.length < 200, `${apiCalls.length} api calls`);

  // Paged session list: only with `scripts/ui-fixture.sh --many N`.
  if (process.env.UI_SMOKE_MANY === "1") {
    const loadMore = page.getByRole("button", { name: /^Load more/ }).first();
    check("paged session list shows Load more", (await loadMore.count()) > 0);
    const before = (await loadMore.count()) > 0 ? await loadMore.innerText() : "";
    if ((await loadMore.count()) > 0) {
      await loadMore.click();
      await page.waitForTimeout(1500);
      const afterLoadMore = page.getByRole("button", { name: /^Load more/ }).first();
      const after = (await afterLoadMore.count()) > 0 ? await afterLoadMore.innerText() : "";
      const remainingOf = (text) => {
        const match = /\((\d+) remaining\)/.exec(text);
        return match ? Number(match[1]) : 0;
      };
      const leftBefore = remainingOf(before);
      const leftAfter = remainingOf(after);
      // The button disappearing is only success when this page reached the end;
      // a failed refetch also drops it, so check the arithmetic.
      const grew = after === "" ? leftBefore <= 50 : leftBefore - leftAfter === 50;
      check("Load more grows the page", grew, `${before} -> ${after || "(all loaded)"}`);
    }
    check("no request loop after Load more", apiCalls.length < 200, `${apiCalls.length} api calls`);
  }

  // shell mode (`!cmd`) exercises handleBash -> useBashLive begin/finish
  const ta = page.locator("textarea").first();
  if ((await ta.count()) > 0) {
    await ta.click();
    await ta.type("!echo UI-BASH-OK", { delay: 15 });
    const send = page.getByRole("button", { name: "Send" });
    if ((await send.count()) > 0) await send.first().click();
    else await page.keyboard.press("Enter");
    await page.waitForTimeout(6000);
    check("shell mode runs and renders output", (await page.innerText("body")).includes("UI-BASH-OK"));
  }

  // Prompt path: the fixture providers are unreachable, so this exercises the
  // agent SSE connect + prompt_error handling without any model call.
  const marker = apiCalls.length;
  const ta2 = page.locator("textarea").first();
  if ((await ta2.count()) > 0) {
    await ta2.click();
    await ta2.type("hello there", { delay: 10 });
    const send2 = page.getByRole("button", { name: "Send" });
    if ((await send2.count()) > 0) await send2.first().click();
    else await page.keyboard.press("Enter");
    await page.waitForTimeout(6000);
    const newCalls = apiCalls.slice(marker);
    check(
      "prompt connects the agent SSE stream",
      newCalls.some((u) => u.includes("/api/agent/") && u.includes("/events")),
      `${newCalls.length} calls`,
    );
    check("prompt round-trip leaves no page error", errors.length === 0, errors.slice(0, 2).join("; "));
  }

  check("no request loop overall", apiCalls.length < 400, `${apiCalls.length} api calls`);
  check("no page errors", errors.length === 0, errors.slice(0, 2).join("; "));

  // --- workspace tabs: open a file tab, go back to chat, close the tab ---
  const rightPanel = page.locator(".right-panel-container");
  await page.locator('button[title="Show right panel"]').first().click();
  await page.waitForTimeout(1200);
  await page.locator(".right-panel-container").getByText("README.md", { exact: true }).first().click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${SHOTS}/30-file-tab.png` });
  const closeButtons = page.locator('.right-panel-container button[title="Close"]');
  check("opening a file adds a tab", (await closeButtons.count()) === 1);
  check("the file tab renders the file", (await page.innerText("body")).includes("workspace-tab smoke"));

  await page.locator('button[title="Hide right panel"]').first().click();
  await page.waitForTimeout(600);
  check("Chat returns from the right panel", !(await rightPanel.isVisible()));

  await page.locator('button[title="Show right panel"]').first().click();
  await page.waitForTimeout(800);
  await page.locator('.right-panel-container button[title="Close"]').first().click();
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/31-file-tab-closed.png` });
  check("closing the file tab returns to Files", (await page.locator('.right-panel-container button[title="Close"]').count()) === 0);

  // --- widget rendering: CSP-lite must not break the srcdoc iframe ---
  // The receiver is an inline script inside a srcdoc iframe, which inherits the
  // parent CSP. If a future header adds a restrictive script-src this fails.
  const smokeRes = await page.goto(`${BASE}/smoke`, { waitUntil: "load" });
  if (smokeRes?.status() === 404) {
    throw new Error("/smoke returned 404 — start the server with ANNOVIBE_ENABLE_SMOKE=1");
  }
  await page.waitForTimeout(2500);
  const widgetFrame = page.frameLocator('iframe[title="Smoke Widget"]');
  let widgetRendered = false;
  try {
    await widgetFrame.getByText("show-widget").first().waitFor({ state: "visible", timeout: 10000 });
    widgetRendered = true;
  } catch {
    widgetRendered = false;
  }
  check("widget iframe still renders under the response headers", widgetRendered);
  await page.screenshot({ path: `${SHOTS}/29-widget.png`, fullPage: true });

  // --- mobile ---
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const mobileErrors = [];
  mobile.on("pageerror", (e) => mobileErrors.push(String(e).slice(0, 200)));
  await mobile.goto(BASE, { waitUntil: "load" });
  await mobile.waitForTimeout(3000);
  await mobile.screenshot({ path: `${SHOTS}/27-mobile.png` });
  // the sidebar starts as an overlay on mobile: close it before touching the composer
  const backdrop = mobile.locator(".sidebar-overlay-backdrop");
  if ((await backdrop.count()) > 0) {
    // the backdrop sits under the sidebar, so dispatch the click directly
    await backdrop.first().dispatchEvent("click");
    await mobile.waitForTimeout(700);
  }
  const overflow = mobile.locator('button[title="更多设置"]');
  check("mobile overflow trigger exists", (await overflow.count()) > 0);
  if ((await overflow.count()) > 0) {
    await overflow.first().click();
    await mobile.waitForTimeout(600);
    await mobile.screenshot({ path: `${SHOTS}/28-mobile-overflow.png` });
    const mtxt = (await mobile.innerText("body")).toLowerCase();
    check("mobile overflow lists model/thinking/tools", ["model", "thinking", "tools"].every((k) => mtxt.includes(k)));
  }
  check("no mobile page errors", mobileErrors.length === 0, mobileErrors.slice(0, 2).join("; "));
} finally {
  await browser.close();
}

const expectedChecks = process.env.UI_SMOKE_MANY === "1" ? 36 : 33;
if (report.length < expectedChecks) {
  console.error(`expected ${expectedChecks} checks, ran ${report.length} — a guarded block was skipped`);
}
const failed = report.filter((r) => !r.ok);
console.log(`\n${report.length - failed.length}/${report.length} checks passed`);
process.exit(failed.length || report.length < expectedChecks ? 1 : 0);
