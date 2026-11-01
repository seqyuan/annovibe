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
// Same default as scripts/ui-fixture.sh; set UI_FIXTURE_DIR to both or to neither.
const FIXTURE = process.env.UI_FIXTURE_DIR || "/tmp/ui-test";
const PDF_PATH = `${FIXTURE}/cwd-a/smoke.pdf`;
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

  // --- PDF: preview canvas + attachment text extraction ---
  //
  // `pdfjs-dist` is a devDependency whose worker ships inside `.next`, and both
  // of its browser-only call sites are invisible to `npm test` (no worker, no
  // canvas):
  //   preview     components/viewers/PdfViewer.tsx   page.render({ canvas, viewport })
  //   attachment  components/ChatInput.tsx           page.getTextContent()
  // scripts/ui-fixture.sh writes one deterministic page to cwd-a/smoke.pdf, so a
  // major pdf.js bump (the GHSA-hq66-cqwq-w95j fix is 6.x) cannot silently break
  // either path. Both checks fail on a broken implementation: no ink on the
  // canvas, and `· no text` instead of `· text` on the attachment chip.
  if (!fs.existsSync(PDF_PATH)) {
    throw new Error(`${PDF_PATH} missing — run scripts/ui-fixture.sh first`);
  }

  // A) preview: `.pdf` is in AppShell's PREVIEW_FILE_EXTS, so opening the file
  //    spawns a FilePreviewWindow whose PdfViewer must paint real ink.
  const pdfConsole = [];
  const pdfWarnings = [];
  page.on("console", (message) => {
    if (message.type() === "error") pdfConsole.push(message.text().slice(0, 160));
    if (message.type() === "warning") pdfWarnings.push(message.text().slice(0, 160));
  });
  const previewScope = 'div[role="dialog"][aria-label="Preview smoke.pdf"]';
  await page.locator(".right-panel-container").getByText("smoke.pdf", { exact: true }).first().click();
  let painted = { error: "preview window never appeared" };
  try {
    await page.waitForSelector(previewScope, { timeout: 20000 });
    const canvasSelector = `${previewScope} [data-document-surface="canvas-stage"] canvas`;
    await page.waitForSelector(canvasSelector, { timeout: 20000 });
    // `page.render()` resolves a frame or two after the canvas element exists, and a
    // cold pdf.js worker can take longer than a fixed sleep. Poll for ink instead:
    // a timeout here is a real failure ("nothing painted"), not a racing sleep.
    await page.waitForFunction((selector) => {
      const canvas = document.querySelector(selector);
      if (!canvas || !canvas.width || !canvas.height) return false;
      const ctx = canvas.getContext("2d");
      if (!ctx) return false;
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] !== 0 && (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240)) return true;
      }
      return false;
    }, canvasSelector, { timeout: 20000 });
    painted = await page.evaluate((selector) => {
      const canvas = document.querySelector(selector);
      if (!canvas) return { error: "canvas not found" };
      const ctx = canvas.getContext("2d");
      if (!ctx) return { error: "no 2d context" };
      const { width, height } = canvas;
      if (!width || !height) return { error: "canvas has no size", width, height };
      const { data } = ctx.getImageData(0, 0, width, height);
      let ink = 0;
      let opaque = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 0) continue;
        opaque += 1;
        if (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240) ink += 1;
      }
      return { width, height, ink, opaque };
    }, canvasSelector);
  } catch (error) {
    painted = { error: String(error).replace(/\s+/g, " ").slice(0, 140) };
  }
  await page.screenshot({ path: `${SHOTS}/32-pdf-preview.png` });
  const previewDialog = page.locator(previewScope);
  const pdfPanelText = (await previewDialog.count()) ? await previewDialog.innerText() : "";
  const pdfPageInfo = pdfPanelText.includes("Page 1 / 1");
  const pdfErrorText = /Loading PDF|InvalidPDF|Invalid PDF|PDF render error|API version/i.test(pdfPanelText);
  const pdfConsoleErrors = pdfConsole.filter((line) => /pdf/i.test(line));
  // pdf.js silently falls back to a main-thread "fake worker" when the worker file
  // cannot be resolved. It still paints, so ink alone would not catch a broken
  // workerSrc path — assert the fallback never happened.
  const pdfFakeWorker = pdfWarnings.some((line) => /fake worker/i.test(line));
  check(
    "PDF preview paints the canvas without a pdf error",
    !painted.error && painted.ink > 0 && pdfPageInfo && !pdfErrorText
      && pdfConsoleErrors.length === 0 && !pdfFakeWorker,
    painted.error ??
      `${painted.width}x${painted.height} ink=${painted.ink}/${painted.opaque} opaque, pageInfo=${pdfPageInfo}, errorText=${pdfErrorText}, fakeWorker=${pdfFakeWorker}, console=${pdfConsoleErrors.slice(0, 1).join("; ")}`,
  );
  // Close the floating preview so the attachment chip below is in the foreground.
  const closePreview = previewDialog.locator('button[aria-label="Close preview"]').first();
  if ((await closePreview.count()) > 0) {
    await closePreview.click();
    await page.waitForTimeout(600);
  }

  // B) attachment: the composer extracts the PDF text client-side; the chip
  //    renders `EXT · size · text`, and a failed extraction renders `· no text`.
  let chipText = "";
  let chipError = "";
  try {
    // The picker input is `display:none`; setInputFiles fills it directly.
    await page.locator('input[type="file"][accept*=".pdf"]').first().setInputFiles(PDF_PATH);
    const chipLine = page.getByText(/^PDF · /).first();
    await chipLine.waitFor({ state: "visible", timeout: 30000 });
    chipText = (await chipLine.innerText()).trim();
  } catch (error) {
    chipError = String(error).replace(/\s+/g, " ").slice(0, 160);
  }
  await page.screenshot({ path: `${SHOTS}/33-pdf-attachment.png` });
  check(
    "PDF attachment chip reports extracted text",
    /· text$/.test(chipText),
    chipError || chipText,
  );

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

  // --- fork + in-session branch: the browser paths behind `MessageView` /
  //     `BranchNavigator` (the API contract already lives in api-smoke R1) ---
  //
  // Two things only a browser can cover:
  //   fork    `MessageView` "Fork from here" -> `window.confirm` ->
  //           `POST /api/agent/<id> {type:"fork"}` -> a new file whose header
  //           points back at the original session (`parentSessionId`);
  //   branch  right panel -> Status tab -> `BranchNavigator` (embedded) ->
  //           `GET /api/sessions/<id>/context?leafId=` swaps the message list.
  //
  // Session state is read with `page.evaluate(fetch)` in the page's own cookie
  // context, never scraped from the sidebar (its refresh is SSE/timer driven).
  // The fixture is the plain JSONL from `scripts/ui-fixture.sh` ("branch root"
  // -> "answer A" -> two assistant leaves sharing a parentId, "fork me" under
  // branch one): no model call, no credentials.
  const cwdA = `${FIXTURE}/cwd-a`;
  const sessionListPath = `/api/sessions?cwd=${encodeURIComponent(cwdA)}&limit=1000`;
  // Message-area text only: every user/assistant row is wrapped in a
  // `[data-message-hovered]` shell (components/MessageViewParts.tsx
  // `MessageShell`), so the branch card's own labels ("fork me" / "branch two")
  // can never satisfy a body assertion.
  const readMessageArea = (target) =>
    target.evaluate(() =>
      Array.from(document.querySelectorAll("[data-message-hovered]"))
        .map((el) => el.textContent ?? "")
        .join("\n"),
    );
  const readSessionList = (target) =>
    target.evaluate(async (path) => {
      const res = await fetch(path, { headers: { accept: "application/json" } });
      const json = await res.json().catch(() => null);
      return {
        ok: res.ok,
        total: typeof json?.total === "number" ? json.total : -1,
        sessions: Array.isArray(json?.sessions) ? json.sessions : [],
      };
    }, sessionListPath);
  // Poll an observable instead of sleeping: a timeout is a failure that carries
  // the last observed state, never a pass.
  const pollUntil = async (read, done, timeoutMs = 60000, intervalMs = 400) => {
    const startedAt = Date.now();
    for (;;) {
      const value = await read();
      if (done(value)) return { value, elapsedMs: Date.now() - startedAt, timedOut: false };
      if (Date.now() - startedAt > timeoutMs) {
        return { value, elapsedMs: Date.now() - startedAt, timedOut: true };
      }
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  };

  // A dedicated page keeps the request/error counters of the main page clean.
  const forkPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  // `MessageView` asks for confirmation before forking; without a handler
  // Playwright *dismisses* the dialog and the fork is silently cancelled.
  forkPage.on("dialog", (dialog) => void dialog.accept());
  let fixtureSessionId = null;
  try {
    await forkPage.goto(BASE, { waitUntil: "load" });
    // Discover the fixture session instead of hardcoding its id: this also
    // proves the seeded JSONL is readable as a session. A fork child repeats
    // the same first message, so children are filtered out by parentSessionId.
    const listed = await pollUntil(
      () => readSessionList(forkPage),
      (list) => list.ok && list.sessions.some((s) => !s.parentSessionId && s.firstMessage === "branch root"),
      60000,
    );
    fixtureSessionId =
      listed.value.sessions.find((s) => !s.parentSessionId && s.firstMessage === "branch root")?.id ?? null;

    // fork: hover reveals the button (MessageHoverReveal is opacity +
    // pointer-events), the confirm dialog is accepted by the page handler above.
    let forkDetail = fixtureSessionId ? "" : `fixture session not found in ${sessionListPath} — run scripts/ui-fixture.sh`;
    let forkOk = false;
    if (fixtureSessionId) {
      await forkPage.goto(`${BASE}/?session=${encodeURIComponent(fixtureSessionId)}`, { waitUntil: "load" });
      const opened = await pollUntil(
        () => readMessageArea(forkPage),
        (text) => text.includes("branch root") && text.includes("fork me"),
        60000,
      );
      if (!opened.timedOut) {
        const before = await readSessionList(forkPage);
        const beforeIds = new Set(before.sessions.map((s) => s.id));
        const forkMessage = forkPage.locator("[data-message-hovered]").filter({ hasText: "fork me" }).first();
        await forkMessage.hover();
        const forkButton = forkPage.locator('button[title^="Fork from here"]').first();
        await forkButton.waitFor({ state: "attached", timeout: 30000 });
        await forkPage.waitForFunction(() => {
          const reveal = document.querySelector('button[title^="Fork from here"]')?.parentElement;
          if (!reveal) return false;
          const style = getComputedStyle(reveal);
          return style.opacity === "1" && style.pointerEvents !== "none";
        }, null, { timeout: 30000 });
        await forkPage.screenshot({ path: `${SHOTS}/48-fork-hover.png` });
        await forkButton.click();
        const forked = await pollUntil(
          () => readSessionList(forkPage),
          (list) =>
            list.ok &&
            list.sessions.some((s) => !beforeIds.has(s.id) && s.parentSessionId === fixtureSessionId),
          90000,
        );
        const child = forked.value.sessions.find(
          (s) => !beforeIds.has(s.id) && s.parentSessionId === fixtureSessionId,
        );
        // `total` (not `sessions.length`) so the `limit=1000` page can never
        // make the +1 arithmetic lie in a large cwd.
        forkOk = !!child && forked.value.total === before.total + 1;
        forkDetail = child
          ? `${before.total} -> ${forked.value.total} sessions, child=${child.id.slice(0, 8)}, parent=${child.parentSessionId.slice(0, 8)}, ${forked.elapsedMs}ms`
          : `timedOut=${forked.timedOut} ${before.total} -> ${forked.value.total} sessions, ${forked.elapsedMs}ms`;
        await forkPage.screenshot({ path: `${SHOTS}/49-fork-created.png` });
      } else {
        forkDetail = `fixture session messages did not render, ${opened.elapsedMs}ms`;
      }
    }
    check(
      "fork creates a child session whose parentSessionId points at the fixture",
      forkOk,
      forkDetail,
    );

    // branch: reopen the fixture (the fork switched the UI to the child), then
    // right panel -> Status tab -> the embedded Branches card -> other leaf.
    let branchOk = false;
    let branchDetail = fixtureSessionId ? "" : "fixture session not found — run scripts/ui-fixture.sh";
    if (fixtureSessionId) {
      try {
        await forkPage.goto(`${BASE}/?session=${encodeURIComponent(fixtureSessionId)}`, { waitUntil: "load" });
        const initial = await pollUntil(
          () => readMessageArea(forkPage),
          (text) => text.includes("branch root") && text.includes("fork me"),
          60000,
        );
        const beforeText = initial.value;
        await forkPage.locator('button[title="Show right panel"]').first().click();
        const panel = forkPage.locator(".right-panel-container");
        await panel.waitFor({ state: "visible", timeout: 30000 });
        // TabBar labels the tools tab "Status" (id "tools"); it is the first
        // "Status" in the panel, the ToolsPanel heading comes after it.
        await panel.getByText("Status", { exact: true }).first().click();
        const branchRow = panel.getByText("branch two", { exact: true }).first();
        await branchRow.waitFor({ state: "visible", timeout: 30000 });
        await forkPage.screenshot({ path: `${SHOTS}/50-branches-card.png` });
        await branchRow.click();
        const switched = await pollUntil(
          () => readMessageArea(forkPage),
          (text) => text.includes("branch two") && !text.includes("branch one") && !text.includes("fork me"),
          30000,
        );
        const afterText = switched.value;
        branchOk =
          !initial.timedOut &&
          beforeText.includes("branch one") &&
          !beforeText.includes("branch two") &&
          !switched.timedOut;
        branchDetail = switched.timedOut
          ? `message body did not switch, ${switched.elapsedMs}ms`
          : `before[branch one=${beforeText.includes("branch one")} branch two=${beforeText.includes("branch two")} fork me=${beforeText.includes("fork me")}] after[branch one=${afterText.includes("branch one")} branch two=${afterText.includes("branch two")} fork me=${afterText.includes("fork me")}], ${switched.elapsedMs}ms`;
        await forkPage.screenshot({ path: `${SHOTS}/51-branch-switched.png` });
      } catch (error) {
        branchDetail = String(error).replace(/\s+/g, " ").slice(0, 160);
      }
    }
    check(
      "switching the Branches card leaf replaces the message body in the same session",
      branchOk,
      branchDetail,
    );
  } finally {
    await forkPage.close();
  }

  // --- model menu: search box / empty state, and the headers placeholder ---
  //
  // The fixture deliberately stays small (3 models, no `headers` in models.json):
  // the search box only renders above `totalModelCount > 8`, and a saved header row
  // only shows up when models.json carries a key. Fattening the fixture would move
  // every assertion above, so these interactions are pinned with route mocks instead:
  // the response shapes come from `app/api/models` (GET) and `app/api/models-config`
  // (GET), and only the *page under test* is affected — the server keeps its real
  // fixture, and no model/credential is ever exercised.
  //
  // A dedicated page keeps the request/error counters of the main page clean and
  // lets us `reload()` freely (the composer reads /api/models on mount).
  const menuPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const menuErrors = [];
  menuPage.on("pageerror", (e) => menuErrors.push(String(e).slice(0, 200)));
  // Anchored on the `?`/end so `/api/models-config` (a different route, same prefix) never matches.
  const MODELS_API = /\/api\/models(\?|$)/;
  const MODELS_CONFIG_API = /\/api\/models-config(\?|$)/;
  const mockedCatalog = ["One", "Two", "Three", "Four", "Five", "Six"].flatMap((suffix) => [
    { provider: "gamma", id: `gamma-${suffix.toLowerCase()}`, name: `Gamma ${suffix}` },
    { provider: "delta", id: `delta-${suffix.toLowerCase()}`, name: `Delta ${suffix}` },
  ]);
  const modelsResponse = (modelList) => ({
    models: Object.fromEntries(modelList.map((m) => [`${m.provider}:${m.id}`, m.name])),
    modelList,
    defaultModel: modelList[0] ? { provider: modelList[0].provider, modelId: modelList[0].id } : null,
    thinkingLevels: Object.fromEntries(modelList.map((m) => [`${m.provider}:${m.id}`, ["off", "low", "medium", "high"]])),
    thinkingLevelMaps: {},
    thinkingLevelPins: {},
    modelScopeWarnings: [],
  });

  // 1) > 8 models -> search box renders, filters, and reaches both empty states.
  await menuPage.route(MODELS_API, (route) => route.fulfill({ json: modelsResponse(mockedCatalog) }));
  await menuPage.goto(BASE, { waitUntil: "load" });
  await menuPage.waitForSelector(MODEL_SEAT, { timeout: 30000 });
  await menuPage.waitForTimeout(1500);
  await menuPage.locator(MODEL_SEAT).first().click();
  await menuPage.waitForSelector(MENU, { timeout: 5000 });
  await menuPage.locator(MENU).first().getByRole("menuitem").filter({ hasText: "模型" }).first().click();
  await menuPage.waitForTimeout(400);
  await menuPage.screenshot({ path: `${SHOTS}/44-menu-search.png` });
  const searchBox = menuPage.locator(`${MENU} input[aria-label="搜索模型"]`).first();
  check(
    "model search box appears for a catalog above 8 models",
    (await searchBox.count()) === 1,
    `models=${mockedCatalog.length}`,
  );
  if ((await searchBox.count()) > 0) {
    await searchBox.fill("delta");
    await menuPage.waitForTimeout(350);
    let filtered = await menuPage.locator(MENU).first().innerText();
    check(
      "search narrows the list to the matching provider",
      filtered.includes("Delta One") && !filtered.includes("Gamma One"),
      filtered.replace(/\n/g, " ").slice(0, 90),
    );

    await searchBox.fill("zzz-no-such-model");
    await menuPage.waitForTimeout(350);
    filtered = await menuPage.locator(MENU).first().innerText();
    await menuPage.screenshot({ path: `${SHOTS}/45-menu-search-empty.png` });
    check(
      "search with no hit renders 无匹配模型",
      filtered.includes("无匹配模型"),
      filtered.replace(/\n/g, " ").slice(0, 90),
    );

    // Focus lives in the search box on open; the first ↓ must land on a menu item.
    await searchBox.fill("");
    await menuPage.waitForTimeout(300);
    await menuPage.keyboard.press("ArrowDown");
    await menuPage.waitForTimeout(250);
    const focusMoved = await menuPage.evaluate((selector) => {
      const active = document.activeElement;
      const panel = document.querySelector(selector);
      return Boolean(
        active &&
          panel?.contains(active) &&
          (active.getAttribute("role") ?? "").startsWith("menuitem"),
      );
    }, MENU);
    check("ArrowDown moves focus from the search box into the list", focusMoved);
  }

  // 2) empty catalog -> the menu explains what to do instead of showing nothing.
  await menuPage.unroute(MODELS_API);
  await menuPage.route(MODELS_API, (route) => route.fulfill({ json: modelsResponse([]) }));
  await menuPage.reload({ waitUntil: "load" });
  await menuPage.waitForSelector(MODEL_SEAT, { timeout: 30000 });
  await menuPage.waitForTimeout(1500);
  await menuPage.locator(MODEL_SEAT).first().click();
  await menuPage.waitForSelector(MENU, { timeout: 5000 });
  await menuPage.locator(MENU).first().getByRole("menuitem").filter({ hasText: "模型" }).first().click();
  await menuPage.waitForTimeout(400);
  await menuPage.screenshot({ path: `${SHOTS}/46-menu-no-models.png` });
  const emptyMenu = menuPage.locator(MENU).first();
  check("empty catalog explains 尚未配置模型", (await emptyMenu.getByText("尚未配置模型").count()) > 0);
  // Only asserts the entry point is rendered/clickable — opening settings here would
  // cascade into the models-config section below.
  const emptySettingsEntry = emptyMenu.getByRole("menuitem").filter({ hasText: "打开设置 › 模型" }).first();
  check(
    "empty catalog offers a 打开设置 › 模型 entry point",
    (await emptySettingsEntry.count()) === 1 && (await emptySettingsEntry.isEnabled()),
  );

  // 3) a saved provider header keeps the value input's “已保存，留空保持不变” placeholder.
  //    Values are write-only (GET redacts them to ""), so the key alone must produce it.
  await menuPage.unroute(MODELS_API);
  await menuPage.route(MODELS_CONFIG_API, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    const alpha = { ...(json.providers?.alpha ?? {}), headers: { "X-Tenant": "" } };
    await route.fulfill({
      response,
      json: {
        ...json,
        providers: { ...(json.providers ?? {}), alpha },
        headersConfiguredProvider: { ...(json.headersConfiguredProvider ?? {}), alpha: true },
      },
    });
  });
  await menuPage.reload({ waitUntil: "load" });
  await menuPage.waitForSelector(MODEL_SEAT, { timeout: 30000 });
  await menuPage.waitForTimeout(1200);
  await menuPage.locator('button[title="Settings"]').first().click();
  await menuPage.waitForTimeout(1200);
  const menuModelsTab = menuPage.getByText("Models", { exact: true });
  if ((await menuModelsTab.count()) > 0) {
    await menuModelsTab.first().click();
    await menuPage.waitForTimeout(1500);
    const menuProvider = menuPage.getByText("alpha", { exact: true });
    if ((await menuProvider.count()) > 0) {
      await menuProvider.first().click();
      await menuPage.waitForTimeout(900);
      // The row is `[name input] [value input wrapper] [delete button]`; the value
      // input's placeholder is decided per row (saved name vs. freshly added).
      const headerRow = await menuPage.evaluate(() => {
        const nameInput = [...document.querySelectorAll('input[placeholder="Header-Name"]')]
          .find((el) => el.value === "X-Tenant");
        if (!nameInput) return null;
        const row = nameInput.parentElement;
        const inputs = [...(row?.querySelectorAll("input") ?? [])];
        const valueInput = inputs.find((el) => el !== nameInput);
        return { placeholders: inputs.map((el) => el.placeholder), value: valueInput?.placeholder ?? "" };
      });
      await menuPage.screenshot({ path: `${SHOTS}/47-headers-placeholder.png`, fullPage: true });
      check(
        "saved provider header shows the 已保存，留空保持不变 placeholder",
        headerRow?.value === "已保存，留空保持不变",
        headerRow ? `row=${headerRow.placeholders.join(",")}` : "X-Tenant row not found",
      );
    } else {
      check("saved provider header shows the 已保存，留空保持不变 placeholder", false, "alpha tile not found");
    }
  } else {
    check("saved provider header shows the 已保存，留空保持不变 placeholder", false, "Models tab not found");
  }

  check("no page errors in the mocked model-menu checks", menuErrors.length === 0, menuErrors.slice(0, 2).join("; "));
  await menuPage.close();
} finally {
  await browser.close();
}

// 35 base + 8 model-menu/headers checks + 2 fork/branch checks (45);
// `--many` adds 3 paging checks (48).
const expectedChecks = process.env.UI_SMOKE_MANY === "1" ? 48 : 45;
// Strict equality: an extra check is drift too (the count is quoted in the docs).
if (report.length !== expectedChecks) {
  console.error(`expected ${expectedChecks} checks, ran ${report.length} — update expectedChecks if this is intentional`);
}
const failed = report.filter((r) => !r.ok);
console.log(`\n${report.length - failed.length}/${report.length} checks passed`);
process.exit(failed.length || report.length !== expectedChecks ? 1 : 0);
