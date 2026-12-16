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
import http from "node:http";
import { chromium } from "playwright";

const BASE = process.env.UI_SMOKE_BASE || "http://127.0.0.1:31234";
const SHOTS = process.env.UI_SMOKE_SHOTS || "/tmp/ui-shots";
// Same defaults as scripts/ui-fixture.sh; set UI_FIXTURE_DIR / UI_FIXTURE_PROJECTS
// to both or to neither.
//
// FIXTURE is the **agent dir** (skills, trust.json, automations.json, sessions/);
// PROJECTS holds the fixture workspaces and must sit *outside* it — the file API
// refuses every path inside the agent dir (`isAgentDirTarget()`), so a project
// there would make the workspace/file-index assertions fail for the wrong reason.
const FIXTURE = process.env.UI_FIXTURE_DIR || "/tmp/ui-test";
const PROJECTS = process.env.UI_FIXTURE_PROJECTS || `${FIXTURE}-projects`;
const PDF_PATH = `${PROJECTS}/cwd-a/smoke.pdf`;
/**
 * Vertical gap between the ring panel's bottom edge and the trigger's top.
 *
 * "Panel is above the trigger" is NOT the invariant — a stale anchor leaves the
 * panel above but drifting away (measured: 45px after the composer grew, 105px
 * after a resize, both still "above"). The design pins `bottom = vh - top + 6`,
 * so the honest assertion is that the 6px gap survives. Negative-controlled:
 * removing the follow effect turns exactly the two gap checks red.
 */
function panelGapPx(panelBox, ringBox) {
  if (!panelBox || !ringBox) return null;
  return ringBox.y - (panelBox.y + panelBox.height);
}

const MODEL_SEAT = 'button[title="选择模型"]';
const MENU = '[role="menu"][aria-label="模型"]';

fs.mkdirSync(SHOTS, { recursive: true });

const report = [];
function check(name, ok, detail = "") {
  ok = Boolean(ok);
  report.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` | ${detail}` : ""}`);
}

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

const waitForSendButton = async (target, timeoutMs) => {
  const startedAt = Date.now();
  for (;;) {
    if ((await target.getByRole("button", { name: "Send" }).count()) > 0) return true;
    if (Date.now() - startedAt > timeoutMs) return false;
    await target.waitForTimeout(200);
  }
};

// The fixture providers are unreachable, so the prompt below can leave the turn
// sitting in the `waiting_model` retry loop. That state outlives the run that
// created it: on the same long-lived server the next run opens the same session
// with a Steer/Follow-up composer (no `Send` button) and an already-open agent
// SSE stream. It is leftover run state, not what the current assertion is about,
// so reset it and report what was reset. Returns a detail string, never throws.
//
// **Do not read the state once and call it a day.** The client connects the SSE
// stream *before* it POSTs the prompt (`hooks/useAgentSession.ts`: prepareAgent
// Session -> connectEvents -> POST prompt), and `busyOperations.add("prompt")`
// only runs inside the POST handler (`lib/rpc-manager.ts`). A single immediate
// `GET /api/agent/<id>` therefore lands in the window where `running` is still
// false: no abort is sent, the old code reported "already idle", and the run
// started right afterwards and outlived the smoke run. So:
//   1. poll until the run is really registered (`running === true`) — the run
//      that a leftover turn started is already running, so it shows up at once;
//   2. only then POST abort and poll until `running === false`.
// Only `running === true` counts as started: `apiErrorResponse` bodies carry no
// `running` field, and treating those as "still running" would blow the timeout
// and then mislabel it as "still running after 15s".
const settleSession = (target, sessionId, { startTimeoutMs = 15000, idleTimeoutMs = 15000 } = {}) =>
  target
    .evaluate(
      async ({ id, startTimeoutMs, idleTimeoutMs }) => {
        const agentPath = `/api/agent/${encodeURIComponent(id)}`;
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const startedAt = Date.now();
        let lastError = "";
        const readRunning = async () => {
          try {
            const res = await fetch(agentPath);
            if (!res.ok) {
              lastError = `GET ${res.status}`;
              return false;
            }
            const json = await res.json();
            return json?.running === true;
          } catch (error) {
            lastError = String(error).replace(/\s+/g, " ").slice(0, 60);
            return false;
          }
        };

        // 1) wait for the run to register (the race described above)
        let started = false;
        for (;;) {
          if (await readRunning()) {
            started = true;
            break;
          }
          if (Date.now() - startedAt > startTimeoutMs) break;
          await sleep(200);
        }
        const startMs = Date.now() - startedAt;
        if (!started) {
          // Not an error: no run means nothing to clean up. Say so honestly.
          return `never started (${startMs}ms${lastError ? `, last GET ${lastError}` : ""})`;
        }

        // 2) abort, then wait for idle — this is the closed loop the old code lacked
        const abortAt = Date.now();
        let abortError = "";
        try {
          const res = await fetch(agentPath, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ type: "abort" }),
          });
          if (!res.ok) abortError = `, abort POST ${res.status}`;
        } catch (error) {
          abortError = `, abort POST failed: ${String(error).replace(/\s+/g, " ").slice(0, 60)}`;
        }
        for (;;) {
          if (!(await readRunning())) {
            return `started in ${startMs}ms, aborted in ${Date.now() - abortAt}ms${abortError}`;
          }
          if (Date.now() - abortAt > idleTimeoutMs) {
            return `started in ${startMs}ms, still running after ${idleTimeoutMs}ms${abortError}${lastError ? `, last GET ${lastError}` : ""}`;
          }
          await sleep(250);
        }
      },
      { id: sessionId, startTimeoutMs, idleTimeoutMs },
    )
    .catch((error) => `settle failed: ${String(error).replace(/\s+/g, " ").slice(0, 80)}`);

const browser = await chromium.launch({ headless: true });

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  const apiCalls = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  // Record `METHOD url`: the SSE assertion only proves a stream was opened (the
  // client connects it *before* the prompt POST), so the method is what lets the
  // prompt check below prove the prompt was really sent.
  page.on("request", (r) => {
    if (r.url().includes("/api/")) apiCalls.push(`${r.method()} ${r.url()}`);
  });

  // 工作台状态条（§5 节奏）：从**第一次导航**就开始数，末尾那条“折叠 ⇒ 不轮询”
  // 的断言因此看到的是整轮流量，而不是某个时点之后的切片。
  let workbenchRequests = 0;
  page.on("request", (r) => {
    if (r.url().includes("/api/workbench/status")) workbenchRequests += 1;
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
  check("root pane no longer lists 推理强度 (moved to the context ring)", (await menu.getByText("推理强度", { exact: true }).count()) === 0);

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

  // --- context ring: the single pressure surface + thinking entry (review doc §7) ---
  const ring = page.locator("[data-context-ring-trigger]");
  check("context ring trigger exists", (await ring.count()) > 0);
  check("ring renders an SVG progress circle", (await ring.locator("svg circle").count()) >= 2);
  const ringBox = await ring.first().boundingBox();
  // R9 dual channel: hover opens a PREVIEW; click PINS it. The pinned panel
  // must survive the pointer leaving — a one-state implementation closes it
  // via the hover-leave timer, which is the exact bug this pair pins down.
  await page.mouse.move(ringBox.x + ringBox.width / 2, ringBox.y + ringBox.height / 2);
  await page.waitForTimeout(650);
  const ringPanel = page.locator('[role="dialog"][aria-label="上下文窗口"]');
  check("hover opens ring preview", (await ringPanel.count()) > 0);
  // Third hover path: leave the trigger and come BACK inside the 400ms close
  // grace. The preview must stay open — `handleTriggerEnter` used to return
  // early while `open`, leaving the armed close timer to fire with the pointer
  // sitting on the trigger (and `mouseenter` never fires again). Wait past the
  // grace so a regression is observed, not raced.
  await page.mouse.move(5, 5);
  await page.waitForTimeout(120);
  await page.mouse.move(ringBox.x + ringBox.width / 2, ringBox.y + ringBox.height / 2);
  await page.waitForTimeout(700);
  check("re-entering the trigger inside the grace keeps the preview open", (await ringPanel.count()) > 0);
  await ring.first().click();
  await page.mouse.move(5, 5);
  await page.waitForTimeout(700);
  check("click pins panel against hover-leave", (await ringPanel.count()) > 0 && await ringPanel.first().isVisible());
  const panelBox = await ringPanel.first().boundingBox();
  check(
    "ring panel opens UPWARD from the composer",
    !!panelBox && !!ringBox && panelBox.y + panelBox.height <= ringBox.y + 1,
    `panel bottom=${panelBox ? (panelBox.y + panelBox.height).toFixed(0) : "?"} ring top=${ringBox ? ringBox.y.toFixed(0) : "?"}`,
  );
  // The panel must FOLLOW the trigger while it stays open. Measuring only at
  // open time left it behind when the composer grew or the window resized. The
  // composer-growth case is the one a ResizeObserver on the trigger cannot see:
  // the trigger's own 28px box never changes size, only position.
  const composerTa = page.locator("textarea").first();
  // `fill`, not `keyboard.type`: a typed "\n" is Enter, which SENDS the prompt
  // and remounts ChatInput under a new session key — the ring would vanish for
  // reasons that have nothing to do with anchoring.
  await composerTa.fill("line one\nline two\nline three\nline four\nline five");
  await page.waitForTimeout(500);
  const grownRing = await ring.first().boundingBox();
  const grownPanel = await ringPanel.first().boundingBox();
  check(
    "ring panel follows the trigger when the composer grows",
    panelGapPx(grownPanel, grownRing) !== null && panelGapPx(grownPanel, grownRing) <= 8,
    `gap=${panelGapPx(grownPanel, grownRing)} ring top=${grownRing ? grownRing.y.toFixed(0) : "?"}`,
  );
  await composerTa.fill("");
  await page.waitForTimeout(300);

  const viewportBefore = page.viewportSize();
  await page.setViewportSize({ width: viewportBefore.width, height: viewportBefore.height - 120 });
  await page.waitForTimeout(400);
  const resizedRing = await ring.first().boundingBox();
  const resizedPanel = await ringPanel.first().boundingBox();
  check(
    "ring panel follows a viewport resize",
    panelGapPx(resizedPanel, resizedRing) !== null && panelGapPx(resizedPanel, resizedRing) <= 8,
    `gap=${panelGapPx(resizedPanel, resizedRing)} ring top=${resizedRing ? resizedRing.y.toFixed(0) : "?"}`,
  );
  await page.setViewportSize(viewportBefore);
  await page.waitForTimeout(300);

  const ringPanelText = await ringPanel.first().innerText();
  check("ring panel carries 推理强度 (single entry)", ringPanelText.includes("推理强度"));
  // The fixture models declare no `reasoning`, so pi offers only ["off"] — the
  // panel must SAY the model takes no reasoning parameter instead of silently
  // offering levels it will clamp. `composerLevelsFor(null)` returns all seven
  // for an undeclared model, which is why the hint is not optional.
  const availabilityHint = ringPanel.locator("[data-thinking-availability-hint]");
  check(
    "ring panel shows the thinking availability hint",
    (await availabilityHint.count()) > 0
      && (await availabilityHint.first().getAttribute("data-thinking-availability-hint")) === "unsupported",
  );
  check("ring panel carries 压缩上下文", ringPanelText.includes("压缩上下文"));
  const compactBtn = ringPanel.locator("[data-context-compact-button]");
  check("compact button enabled while idle", (await compactBtn.count()) > 0 && await compactBtn.first().isEnabled());
  // thinking chip: local state flips even before a session exists (hook sets state first).
  // `off` is used instead of `low`: the fixture models are non-reasoning, so pi only
  // offers `off` — `auto` + `off` are the two chips guaranteed to exist.
  const offChip = ringPanel.locator('button[role="radio"]', { hasText: /^off$/ });
  if ((await offChip.count()) > 0) {
    await offChip.first().click();
    await page.waitForTimeout(400);
    check("thinking chip selects off", (await offChip.first().getAttribute("aria-checked")) === "true");
  } else {
    check("thinking chip selects off", false, "off chip not rendered");
  }
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  check("Esc closes ring panel", (await page.locator('[role="dialog"][aria-label="上下文窗口"]').count()) === 0);
  await page.screenshot({ path: `${SHOTS}/23b-context-ring.png` });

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
  //
  // `scripts/ui-fixture.sh` 里那个名字固定的会话（`sessionName: "fixture cwd-a"`），
  // 也是下面点的那一行。点击之前先把它上一轮遗留的 run 清掉：fixture provider 不可达，
  // 上一轮的 turn 可能还在 `waiting_model` 重试里（~15-60s），那样这一轮打开会话时
  // composer 是 Steer/Follow-up 而不是 Send。遗留 run 早就在跑，`running === true`
  // 立刻可见，所以 start 窗口只给 2s；这时的 `never started` 就是「干净状态」，
  // 不进断言，只进 detail。
  const fixtureCwdA = `${PROJECTS}/cwd-a`;
  const leftoverSessionId = await page
    .evaluate(async (cwd) => {
      const res = await fetch(`/api/sessions?cwd=${encodeURIComponent(cwd)}&limit=200`);
      const json = await res.json().catch(() => null);
      const sessions = Array.isArray(json?.sessions) ? json.sessions : [];
      return sessions.find((s) => s.name === "fixture cwd-a" && !s.parentSessionId)?.id ?? null;
    }, fixtureCwdA)
    .catch(() => null);
  const leftoverSettle = leftoverSessionId
    ? await settleSession(page, leftoverSessionId, { startTimeoutMs: 2000 })
    : `fixture session not discoverable in ${fixtureCwdA}`;

  // 侧栏在 SSE/timer 驱动下会重排：点击可能落在正被替换的行上，所以
  // 「点 → 等 URL 出现 ?session= → 失败再点」按 deadline 循环，断言的是可观测状态。
  // 之前是 `click()` 之后 sleep 2500ms 再读 body 子串：行被换掉时 URL 没变，
  // 而 body 里的侧栏文字（截断成 `fixtu`）照样能命中，失败信息也读不出原因。
  // 固定 3 次 × 800ms 在 `--many 300` 冷启动时不够（侧栏要好几秒才稳定），所以按
  // 12s deadline 反复尝试；每次失败都记下原因（row=0 / click=… / url=timeout），
  // 否则三种失败在 detail 里长得完全一样。
  const pickDeadlineMs = 12000;
  const pickStartedAt = Date.now();
  const pickFailures = [];
  let sessionPickAttempts = 0;
  let sessionPickedUrl = null;
  while (Date.now() - pickStartedAt < pickDeadlineMs) {
    sessionPickAttempts += 1;
    const row = page.getByText("fixture cwd-a", { exact: false }).first();
    // count() === 0 是「侧栏正在重取」，不是失败：等一拍再看。
    if ((await row.count()) === 0) {
      pickFailures.push("row=0");
      await page.waitForTimeout(600);
      continue;
    }
    try {
      await row.click({ timeout: 5000 });
    } catch (error) {
      // 行在 count() 与 click() 之间被替换 -> detached，重试
      const reason = String(error).replace(/\s+/g, " ");
      pickFailures.push(reason.includes("detached") ? "click=detached" : `click=${reason.slice(0, 50)}`);
      continue;
    }
    try {
      // 选中会话会 `router.replace("?session=…")`；这是可观测的事实，不是 sleep。
      await page.waitForFunction(() => window.location.search.includes("session="), null, {
        timeout: 4000,
        polling: 100,
      });
    } catch {
      // 点到了正在被替换的行（URL 没变），重试
      pickFailures.push("url=timeout");
      continue;
    }
    sessionPickedUrl = page.url();
    break;
  }
  const pickFailureDetail = (() => {
    const tally = new Map();
    for (const reason of pickFailures) tally.set(reason, (tally.get(reason) ?? 0) + 1);
    return [...tally].map(([reason, n]) => `${reason}${n > 1 ? `x${n}` : ""}`).join(",");
  })();
  // 选中会话的 composer 可能还在挂载，也可能开在上一轮遗留的 `waiting_model`
  // 运行上（见 `settleSession`）：先有界等 Send，再清一次遗留运行重等。
  let settled = "";
  let sendReady = false;
  const pickedSessionId = sessionPickedUrl
    ? new URL(sessionPickedUrl).searchParams.get("session")
    : null;
  if (pickedSessionId) {
    sendReady = await waitForSendButton(page, 6000);
    if (!sendReady) {
      settled = await settleSession(page, pickedSessionId);
      sendReady = await waitForSendButton(page, 6000);
    }
  }
  await page.screenshot({ path: `${SHOTS}/20b-session-selected.png` });
  const sendButtons = await page.getByRole("button", { name: "Send" }).count();
  check(
    "clicking a session row selects it",
    Boolean(sessionPickedUrl) && sendReady && sendButtons > 0,
    `${sessionPickAttempts} attempt(s) in ${Date.now() - pickStartedAt}ms${pickFailureDetail ? `, attempts failed: ${pickFailureDetail}` : ""}, url=${(sessionPickedUrl ?? page.url()).replace(BASE, "")}, send=${sendButtons}, before-click: ${leftoverSettle}${settled ? `, after-click: ${settled}` : ""}`,
  );
  // Regression guard: selecting a session must not loop (was 3600+ requests)
  check("no request loop after selecting a session", apiCalls.length < 200, `${apiCalls.length} api calls`);

  // Paged session list: only with `scripts/ui-fixture.sh --many N`.
  if (process.env.UI_SMOKE_MANY === "1") {
    // 选中会话会让侧栏重取列表（300 个会话的 project 要一会儿）；固定 sleep 会读到
    // 半加载状态，所以这里也是“有界轮询可观测状态”。
    const loadMore = page.getByRole("button", { name: /^Load more/ }).first();
    const loadMorePoll = await pollUntil(() => loadMore.count(), (count) => count > 0, 10000, 200);
    const loadMoreVisible = !loadMorePoll.timedOut;
    check(
      "paged session list shows Load more",
      loadMoreVisible,
      loadMoreVisible ? "" : `no Load more button after ${loadMorePoll.elapsedMs}ms`,
    );
    // 按钮没出现时这条也要跑（且是 FAIL）：靠上面的 expectedChecks 等值保护兜底
    // 只会报「expected N checks, ran N-1」，读不出「分页没出现」这个原因。
    let grew = false;
    let grewDetail = `no Load more button after ${loadMorePoll.elapsedMs}ms`;
    if (loadMoreVisible) {
      const before = await loadMore.innerText();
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
      grew = after === "" ? leftBefore <= 50 : leftBefore - leftAfter === 50;
      grewDetail = `${before} -> ${after || "(all loaded)"}`;
    }
    check("Load more grows the page", grew, grewDetail);
    check("no request loop after Load more", apiCalls.length < 200, `${apiCalls.length} api calls`);
  }

  // shell mode (`!cmd`) exercises handleBash -> useBashLive begin/finish.
  //
  // textarea 缺失以前是静默少跑一条 check（靠 expectedChecks 的等值保护兜底，
  // 只报「ran N-1」）：现在它自己就是一条 check，后面的断言在缺失时也照样跑成 FAIL。
  const ta = page.locator("textarea").first();
  const composerReady = (await ta.count()) > 0;
  check("composer textarea is available", composerReady, composerReady ? "" : "no textarea in the composer");

  // The slash menu lists every skill / prompt template / extension command, so it is
  // unbounded. 0.8.205: the panel used to be a content-sized box with `overflow: hidden`
  // and no height cap — desktop pushed the tail off the top of the window (it opens
  // upward), mobile clipped it, and neither could scroll. Pin the structure that fixes it:
  // a capped flex column plus a real scroll container.
  let slashScrollOk = false;
  let slashScrollDetail = "slash trigger not found";
  const slashTrigger = page.locator('button[title="插入斜杠命令"]').first();
  if ((await slashTrigger.count()) > 0) {
    await slashTrigger.click();
    await page.waitForTimeout(300);
    const pane = page.locator(".slash-dropdown-scroll").first();
    if ((await pane.count()) === 0) {
      slashScrollDetail = "no .slash-dropdown-scroll container";
    } else {
      const shape = await pane.evaluate((node) => {
        const style = getComputedStyle(node);
        const panel = node.parentElement;
        return {
          overflowY: style.overflowY,
          minHeight: style.minHeight,
          maxHeight: panel ? getComputedStyle(panel).maxHeight : "none",
          panelOverflow: panel ? getComputedStyle(panel).overflow : "",
        };
      });
      slashScrollOk = shape.overflowY === "auto"
        && shape.maxHeight !== "none"
        && shape.panelOverflow === "hidden"
        && shape.minHeight === "0px";
      slashScrollDetail = JSON.stringify(shape);
    }
    // close it again: an open dropdown would swallow the shell-mode typing below
    // (clicking the textarea is intercepted by the panel — toggle the trigger instead)
    await slashTrigger.click();
    await page.waitForTimeout(200);
  }
  check("slash menu list has a capped, scrollable container", slashScrollOk, slashScrollOk ? "" : slashScrollDetail);

  // Keyboard walk (0.8.206): the menu opens from a button, so the handler lives on the
  // wrapper and sees the trigger's keydowns. Nothing may be highlighted on open (a
  // stray Enter must not fire the first row), arrows walk, End jumps to the last row
  // *and scrolls it into view*, Escape never inserts.
  let slashKeysOk = false;
  let slashKeysDetail = "slash trigger not found";
  const activeRowIndex = () => page.evaluate(() => {
    const rows = [...document.querySelectorAll("[data-slash-index]" )];
    const active = document.querySelector('[data-slash-index][data-active="true"]');
    return rows.indexOf(active);
  });
  if ((await slashTrigger.count()) > 0) {
    await slashTrigger.click();
    await page.waitForTimeout(250);
    const openIndex = await activeRowIndex();
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(200);
    const firstIndex = await activeRowIndex();
    await page.keyboard.press("End");
    await page.waitForTimeout(300);
    const lastIndex = await activeRowIndex();
    const rowCount = await page.locator("[data-slash-index]").count();
    const lastInView = await page.evaluate(() => {
      const row = document.querySelector('[data-slash-index][data-active="true"]');
      const pane = document.querySelector(".slash-dropdown-scroll");
      if (!row || !pane) return false;
      const a = row.getBoundingClientRect(), b = pane.getBoundingClientRect();
      return a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
    });
    const valueBeforeEscape = await page.locator("textarea").first().inputValue();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
    const closed = (await page.locator(".slash-dropdown-scroll").count()) === 0;
    const valueAfterEscape = await page.locator("textarea").first().inputValue();
    slashKeysOk = openIndex === -1
      && firstIndex === 0
      && lastIndex === rowCount - 1
      && rowCount > 0
      && lastInView
      && closed
      && valueAfterEscape === valueBeforeEscape;
    slashKeysDetail = `open=${openIndex} down=${firstIndex} end=${lastIndex}/${rowCount - 1} inView=${lastInView} closed=${closed} value="${valueAfterEscape}"`;
  }
  check("slash menu keyboard walk highlights, scrolls and never inserts on Escape", slashKeysOk, slashKeysOk ? "" : slashKeysDetail);

  // Enter on the highlighted row is the real activation path.
  let slashEnterOk = false;
  let slashEnterDetail = "slash trigger not found";
  if ((await slashTrigger.count()) > 0) {
    await page.locator("textarea").first().fill("");
    await slashTrigger.click();
    await page.waitForTimeout(250);
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(150);
    const highlighted = await page.locator('[data-slash-index][data-active="true"]').first().innerText().catch(() => "");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    const value = await page.locator("textarea").first().inputValue();
    const closed = (await page.locator(".slash-dropdown-scroll").count()) === 0;
    slashEnterOk = closed && value.trim().startsWith("/");
    slashEnterDetail = `closed=${closed} value="${value.trim()}" row="${highlighted.replace(/\n/g, " ").slice(0, 30)}"`;
    await page.locator("textarea").first().fill("");
  }
  check("slash menu Enter inserts the highlighted command", slashEnterOk, slashEnterOk ? "" : slashEnterDetail);

  // Type-to-filter: the filter box sits at the top of the panel, narrows every section
  // (an empty section drops its header too) and its keydowns reach the same wrapper
  // handler. Enter on the highlighted filtered row must insert *that* row — the offsets
  // are recomputed from the filtered lengths, which is the whole point here.
  //
  // **Never hard-code a command name.** The smoke server runs on a throwaway
  // PI_CODING_AGENT_DIR (`/tmp/ui-test`), so the skill list is whatever is installed in
  // *this* environment — a check pinned to `/skill:gzh-design` passes on a dev box and
  // fails on CI. The query is derived from the longest command actually rendered.
  let slashFilterOk = false;
  let slashFilterDetail = "slash trigger not found";
  if ((await slashTrigger.count()) > 0) {
    await page.locator("textarea").first().fill("");
    await slashTrigger.click();
    await page.waitForTimeout(250);
    // Rows render the command after an icon span; some sections use "/" as the icon
    // glyph, so row text can start with a lone slash on its own line. Take the first
    // slash-token of two or more chars anywhere in the row.
    const commandOf = (text) => (String(text).match(/(\/[A-Za-z0-9_:-]{2,})/) || [])[1] || "";
    const beforeTexts = await page.locator("[data-slash-index]").allInnerTexts();
    const beforeRows = beforeTexts.length;
    // **Skip `/skill:` rows on purpose.** pi's `_expandSkillCommand()` expands exactly
    // one command per prompt, so a skill pick does not insert text any more — it becomes a
    // chip (asserted by the next check). This check is about the three section offsets
    // being recomputed from the *filtered* lengths, so it needs a command that still
    // inserts text.
    const commands = beforeTexts.map(commandOf).filter((c) => c && !c.startsWith("/skill:"));
    const slashFilter = page.locator("[data-slash-filter]").first();
    if ((await slashFilter.count()) === 0) {
      slashFilterDetail = "no [data-slash-filter] input";
    } else if (commands.length < 2) {
      slashFilterDetail = `need >=2 rows to prove narrowing, saw ${beforeRows}`;
    } else {
      // The longest command is the most distinctive query: it narrows to itself.
      const longest = commands.slice().sort((a, b) => b.length - a.length)[0];
      const query = longest.replace(/^\/+/, "");
      await slashFilter.fill(query);
      await page.waitForTimeout(250);
      const afterTexts = await page.locator("[data-slash-index]").allInnerTexts();
      const afterRows = afterTexts.length;
      // The row ArrowDown will highlight is row 0 — assert against *that* command, not
      // against the query, because another row may share the query as a prefix.
      const firstCommand = commandOf(afterTexts[0]);
      const allMatch = afterTexts.length > 0
        && afterTexts.every((text) => text.toLowerCase().includes(query.toLowerCase()));
      // 0.8.206 semantics: nothing is highlighted until the first Arrow key.
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(150);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(300);
      const closed = (await page.locator(".slash-dropdown-scroll").count()) === 0;
      const value = (await page.locator("textarea").first().inputValue()).trim();
      slashFilterOk = afterRows < beforeRows
        && afterRows >= 1
        && allMatch
        && Boolean(firstCommand)
        && closed
        && value.startsWith(firstCommand);
      slashFilterDetail = `rows ${beforeRows}->${afterRows} q="${query}" match=${allMatch} closed=${closed} value="${value}" expected="${firstCommand}"`;
    }
    // Escape clears the query first and only then closes — loop so a failed flow does
    // not leave an open panel swallowing the shell-mode typing below.
    for (let attempt = 0; attempt < 3 && (await page.locator(".slash-dropdown-scroll").count()) > 0; attempt += 1) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);
    }
    await page.locator("textarea").first().fill("");
  }
  check("slash filter narrows the list and Enter inserts the filtered row", slashFilterOk, slashFilterOk ? "" : slashFilterDetail);

  // Work package D: a `/skill:x` picked from the slash menu becomes a **chip** above the
  // composer, not text — and it is expanded back into text on send (pi's prompt protocol
  // is text-only, so the wire format is unchanged).
  //
  // **The one literal command name allowed here.** `scripts/ui-fixture.sh` seeds a global
  // (agent-dir level, trust-free) skill `composer-chip-demo`; the fixture, not this
  // machine's installed skills, is what makes this deterministic.
  //
  // It navigates to a clean page, so it lives in its own block *outside* the
  // `slashTrigger.count() > 0` gate above.
  const SKILL_CHIP_COMMAND = "/skill:composer-chip-demo";
  let skillChipOk = false;
  let skillChipDetail = "no session to open";
  // Reuse the session the rest of the script selected; fall back to the fixed branch
  // fixture in cwd-a (`scripts/ui-fixture.sh` b1a1) so this check still runs if the
  // sidebar row click above failed.
  const skillSessionId = pickedSessionId ?? "5eed0000-0000-4000-8000-00000000b1a1";
  try {
    await page.goto(`${BASE}/?session=${skillSessionId}`, { waitUntil: "load" });
    await page.waitForSelector("textarea", { timeout: 30000 });
    await page.waitForTimeout(600);
    const chipTextarea = page.locator("textarea").first();
    await chipTextarea.fill("");
    const chipTrigger = page.locator('button[title="插入斜杠命令"]').first();
    if ((await chipTrigger.count()) === 0) {
      skillChipDetail = "slash trigger not found";
    } else {
      await chipTrigger.click();
      await page.waitForTimeout(250);
      const chipFilter = page.locator("[data-slash-filter]").first();
      await chipFilter.fill("composer-chip");
      await page.waitForTimeout(250);
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(150);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(300);
      const chips = page.locator("[data-composer-skill]");
      const chipCount = await chips.count();
      const chipCommand = chipCount > 0
        ? await chips.first().getAttribute("data-composer-skill-command")
        : null;
      const valueAfterPick = await chipTextarea.inputValue();
      // The evidence has to be the **request body**, not the DOM: the optimistic user
      // bubble is replaced by the server's authoritative transcript (the SDK expands the
      // skill into `<skill name=…>` before the entry is written), so looking for the
      // command in `document.body.innerText` was a race that only won because the fixture
      // provider is slow. `POST /api/agent/<id>` (or `/new`) carries what was sent.
      const sentBodies = [];
      const captureSent = (request) => {
        if (request.method() !== "POST") return;
        if (!/\/api\/agent\/(new|[^/]+)$/.test(new URL(request.url()).pathname)) return;
        const body = request.postData();
        if (body) sentBodies.push(body);
      };
      page.on("request", captureSent);
      const chipSend = page.getByRole("button", { name: "Send" });
      if ((await chipSend.count()) > 0) await chipSend.first().click();
      // Only the *request* is polled. The composer state after the send is not usable
      // evidence: the fixture provider is unreachable, so a failed send restores the chip
      // and its text (prompt recovery), and `chips === 0 && value === ""` is a transient
      // window that a poll may miss — which is the race this check exists to remove.
      const sentPoll = await pollUntil(
        () => sentBodies.some((body) => body.includes(SKILL_CHIP_COMMAND)),
        (sent) => sent,
        10000,
        300,
      );
      page.off("request", captureSent);
      skillChipOk = chipCount === 1
        && chipCommand === SKILL_CHIP_COMMAND
        && valueAfterPick === ""
        && sentPoll.value === true;
      skillChipDetail = `chips=${chipCount} command=${chipCommand} value="${valueAfterPick}" posts=${sentBodies.length} sent=${sentPoll.value}`;
    }
  } catch (error) {
    skillChipDetail = `threw: ${String(error).replace(/\s+/g, " ").slice(0, 120)}`;
  }
  check("a skill picked from the slash menu becomes a chip, not text", skillChipOk, skillChipOk ? "" : skillChipDetail);
  // Clean up: the shell-mode / prompt checks below assume a settled composer, and this
  // check may have started a run on the (unreachable) fixture provider — a failed send
  // hands the chip back, and a chip left over would ride along on their next send.
  const skillSettle = await settleSession(page, skillSessionId, { startTimeoutMs: 2000 });
  console.log(`… skill-chip check cleaned up: ${skillSettle}`);
  const leftoverChip = page.locator('[data-composer-skill] button[aria-label^="移除"]').first();
  if ((await leftoverChip.count()) > 0) await leftoverChip.click().catch(() => {});
  await page.waitForTimeout(200);
  await page.locator("textarea").first().fill("").catch(() => {});
  await page.waitForTimeout(300);

  let shellOk = false;
  let shellDetail = "composer textarea not found";
  if (composerReady) {
    await ta.click();
    await ta.type("!echo UI-BASH-OK", { delay: 15 });
    const send = page.getByRole("button", { name: "Send" });
    if ((await send.count()) > 0) await send.first().click();
    else await page.keyboard.press("Enter");
    await page.waitForTimeout(6000);
    shellOk = (await page.innerText("body")).includes("UI-BASH-OK");
    shellDetail = shellOk ? "" : "UI-BASH-OK never rendered";
  }
  check("shell mode runs and renders output", shellOk, shellDetail);

  // Prompt path: the fixture providers are unreachable, so this exercises the
  // agent SSE connect + prompt_error handling without any model call.
  //
  // The SSE assertion is pinned to the session the row click actually selected
  // (`/api/agent/<id>/events`) and polled, not "any /api/agent/*/events within a
  // fixed 6 s": a prompt sent from the *new chat* composer would open a stream
  // for a session nobody clicked, which is exactly the failure being guarded.
  const selectedSessionId = new URL(page.url()).searchParams.get("session");
  const marker = apiCalls.length;
  // apiCalls 里存的是 `METHOD url`（见 `page.on("request")`）：SSE 断言只看“流开了”，
  // 而客户端在 POST prompt **之前**就连流，所以再加一条“prompt 真的 POST 出去了”。
  const isAgentSse = (call) =>
    call.includes(`/api/agent/${selectedSessionId}`) && call.includes("/events");
  const isPromptPost = (call) => call === `POST ${BASE}/api/agent/${selectedSessionId}`;
  const ta2 = page.locator("textarea").first();
  if (!selectedSessionId) {
    check(
      "prompt connects the agent SSE stream",
      false,
      "会话未选中（URL 没有 ?session=），SSE 断言无从谈起",
    );
    check(
      "prompt POSTs to the selected session",
      false,
      "会话未选中（URL 没有 ?session=），prompt 断言无从谈起",
    );
  } else if ((await ta2.count()) === 0) {
    check("prompt connects the agent SSE stream", false, "composer textarea not found");
    check("prompt POSTs to the selected session", false, "composer textarea not found");
  } else {
    await ta2.click();
    await ta2.type("hello there", { delay: 10 });
    const send2 = page.getByRole("button", { name: "Send" });
    if ((await send2.count()) > 0) await send2.first().click();
    else await page.keyboard.press("Enter");
    const promptPoll = await pollUntil(
      () => Promise.resolve(apiCalls.slice(marker)),
      (calls) => calls.some(isAgentSse) && calls.some(isPromptPost),
      15000,
    );
    const afterMarker = promptPoll.value;
    const sseCall = afterMarker.find(isAgentSse);
    const promptPost = afterMarker.find(isPromptPost);
    // 连跑可重复：这条 prompt 会撞上不可达的 fixture provider，重试状态会活过本次
    // 运行。断言结果已经拿到，收尾把它 abort 到 idle，下一次运行从干净状态开始。
    // `still running` 不能只进 detail：那意味着 abort 没生效，要么本次运行的 fixture
    // 会话被污染，要么 abort 真的坏了。
    const promptCleanup = await settleSession(page, selectedSessionId);
    const settledOk = !/still running|settle failed/.test(promptCleanup);
    check(
      "prompt connects the agent SSE stream",
      Boolean(sseCall) && settledOk,
      sseCall
        ? `${promptPoll.elapsedMs}ms ${sseCall.replace(BASE, "")}, ${promptCleanup}`
        : `${promptPoll.elapsedMs}ms, no /api/agent/${selectedSessionId.slice(0, 8)}…/events in ${afterMarker.length} calls, ${promptCleanup}`,
    );
    check(
      "prompt POSTs to the selected session",
      Boolean(promptPost),
      promptPost
        ? `${promptPoll.elapsedMs}ms POST /api/agent/${selectedSessionId.slice(0, 8)}…`
        : `${promptPoll.elapsedMs}ms, no POST /api/agent/${selectedSessionId.slice(0, 8)}… after the marker (${afterMarker.length} calls)`,
    );
  }
  check("prompt round-trip leaves no page error", errors.length === 0, errors.slice(0, 2).join("; "));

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

  // --- 粘贴超大图：浏览器端降采样（方案 C-2） ---
  //
  // 整条链路只在浏览器里存在：`createImageBitmap` → canvas → `toBlob`。`lib/image-downscale.test.mjs`
  // 只证明「该不该缩」，缩不缩得动、chip 上有没有标记，只有渲染器能答。所以在这里生成一张
  // 3000×2000 的 PNG（超长边，但体积不大 —— 触发的是**像素**那条规则），用真实的 paste 事件
  // 喂给 composer，然后断言三件事：
  //   1. 附件 chip 上出现「已压缩」（可见的字，不是 tooltip）；
  //   2. 缩略图本身已经换成了缩后的图（naturalWidth ≤ 1568，`previewUrl` 取自缩后的 blob，
  //      所以「所见即所发」）；原图是 3000px，这条没缩就必然红；
  //   3. 真正会 POST 出去的 base64 < 2MB（直接量 blob，不真发 prompt —— 那会起一个不可达
  //      fixture provider 上的 run，把后面的断言拖进重试状态）。
  let imageDownscaleOk = false;
  let imageDownscaleDetail = "";
  try {
    const generated = await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 3000;
      canvas.height = 2000;
      const ctx = canvas.getContext("2d");
      if (!ctx) return { error: "no 2d context" };
      // 渐变 + 色块：解码后像素够大，PNG 也不会小到能走「体积 ≤2MB」那条 keep 分支。
      const gradient = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
      gradient.addColorStop(0, "#123a5a");
      gradient.addColorStop(0.5, "#7ad1c0");
      gradient.addColorStop(1, "#f0b429");
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#0b1020";
      for (let i = 0; i < 24; i += 1) ctx.fillRect(i * 120, i * 80, 300, 90);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) return { width: canvas.width, height: canvas.height, error: "toBlob returned null" };
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      }
      return { width: canvas.width, height: canvas.height, bytes: bytes.length, b64: btoa(binary) };
    });
    if (generated.error) throw new Error(generated.error);

    const pasted = await page.evaluate(({ b64, name }) => {
      const binary = atob(b64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const file = new File([bytes], name, { type: "image/png" });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      const textarea = document.querySelector("textarea");
      if (!textarea) return { error: "composer textarea not found" };
      textarea.focus();
      // 真走 `onPaste` → `processFiles` → `processImageFiles`，与用户粘贴同一条路。
      textarea.dispatchEvent(new ClipboardEvent("paste", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      }));
      return { size: file.size };
    }, { b64: generated.b64, name: "big-screenshot.png" });
    if (pasted.error) throw new Error(pasted.error);

    // 降采样是异步的（createImageBitmap + 至多两次 toBlob），轮询 chip 而不是 sleep。
    const badge = page.locator("[data-image-compressed]").first();
    const measure = async () => {
      if ((await badge.count()) === 0) return null;
      return page.evaluate(async () => {
        const node = document.querySelector("[data-image-compressed]");
        const chip = node?.parentElement;
        const img = chip?.querySelector("img");
        if (!node || !img) return { error: "no img in the attachment chip" };
        let blobBytes = 0;
        try {
          blobBytes = (await (await fetch(img.src)).blob()).size;
        } catch (error) {
          return { error: `blob unreadable: ${String(error).slice(0, 60)}` };
        }
        return {
          marker: (node.textContent ?? "").trim(),
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          blobBytes,
        };
      });
    };
    const measured = await pollUntil(
      measure,
      (value) => Boolean(value) && !value.error && (value.naturalWidth ?? 0) > 0 && (value.blobBytes ?? 0) > 0,
      20000,
    );
    const seen = measured.value ?? {};
    const base64Bytes = Math.ceil((seen.blobBytes ?? 0) / 3) * 4;
    imageDownscaleOk = !measured.timedOut
      && !seen.error
      && seen.marker === "已压缩"
      && Math.max(seen.naturalWidth ?? 0, seen.naturalHeight ?? 0) <= 1568
      && base64Bytes < 2 * 1024 * 1024;
    imageDownscaleDetail = seen.error
      ? seen.error
      : `source=${generated.width}x${generated.height}/${generated.bytes}B pasted=${pasted.size}B "${seen.marker}" chip=${seen.naturalWidth}x${seen.naturalHeight} payload=${(base64Bytes / 1024 / 1024).toFixed(2)}MB`;
  } catch (error) {
    imageDownscaleDetail = `threw: ${String(error).replace(/\s+/g, " ").slice(0, 160)}`;
  }
  await page.screenshot({ path: `${SHOTS}/34-image-downscale.png` });
  check("a pasted oversized image is downscaled and marked 已压缩", imageDownscaleOk, imageDownscaleDetail);
  // 收尾：附件留在 composer 里会跟着后面的检查一起发出去，摘掉它。
  await page.evaluate(() => {
    const badge = document.querySelector("[data-image-compressed]");
    badge?.parentElement?.querySelector("button")?.click();
  }).catch(() => {});
  await page.waitForTimeout(300);

  // --- project trust: the banner appears only for an untrusted project ---
  // tech-debt §3's last missing browser assertion. cwd-c carries `.agents/skills`
  // (one of the resources that require trust) and has no trust entry; cwd-a has no
  // such resources, so the negative half of this check is what proves the banner is
  // not simply always-on.
  {
    const UNTRUSTED_SESSION_ID = "5eed0000-0000-4000-8000-00000000b1a5";
    const trustBannerText = "This project contains untrusted pi resources";
    const trustButton = page.getByRole("button", { name: /^Trust project$/ });

    await page.goto(`${BASE}/?session=${UNTRUSTED_SESSION_ID}`, { waitUntil: "load" });
    await page.waitForTimeout(2500);
    const shownBody = await page.locator("body").innerText();
    check(
      "an untrusted project shows the trust banner",
      shownBody.includes(trustBannerText) && (await trustButton.count()) > 0,
      shownBody.replace(/\n+/g, " | ").slice(0, 160),
    );
    await page.screenshot({ path: `${SHOTS}/37-project-trust.png`, fullPage: true });

    // Trusting it must make the banner go away (and persist in the shared store).
    if ((await trustButton.count()) > 0) {
      await trustButton.first().click();
      await page.waitForTimeout(1500);
    }
    const afterBody = await page.locator("body").innerText();
    check(
      "trusting the project dismisses the banner",
      !afterBody.includes(trustBannerText) && (await trustButton.count()) === 0,
      afterBody.replace(/\n+/g, " | ").slice(0, 160),
    );

    // Negative half: a project without trust-requiring resources shows nothing.
    const PLAIN_SESSION_ID = "5eed0000-0000-4000-8000-00000000b1a4";
    await page.goto(`${BASE}/?session=${PLAIN_SESSION_ID}`, { waitUntil: "load" });
    await page.waitForTimeout(2500);
    const plainBody = await page.locator("body").innerText();
    check(
      "a project without project-local resources shows no trust banner",
      !plainBody.includes(trustBannerText),
      plainBody.replace(/\n+/g, " | ").slice(0, 160),
    );
  }

  // --- session titles: the API placeholder must never be shown as a name ---
  // 103 of 614 real sessions were unnamed for one of three reasons: the prompt sat
  // past the 5 KB head window (15), the prompt line was cut by that window (33), or
  // there was no prompt at all (55). The first two are fixed by a bounded retry in
  // lib/session-reader.ts, the third is labelled by lib/session-display.ts.
  //
  // Both assertions read the **title element**, never `body.innerText`: the session
  // transcript contains the same prompt text, so a body-wide substring match passes
  // even when the title is still the placeholder (that mistake made the first version
  // of this check useless — verified by the reverse control below).
  {
    const topBarTitle = page.locator(".topbar-session-title").first();
    const titleOf = async () => ((await topBarTitle.count()) > 0 ? (await topBarTitle.innerText()).trim() : "");

    const UNTITLED_SESSION_ID = "5eed0000-0000-4000-8000-00000000b1a3";
    await page.goto(`${BASE}/?session=${UNTITLED_SESSION_ID}`, { waitUntil: "load" });
    await page.waitForTimeout(3000);
    const untitled = await titleOf();
    check(
      "an unnamed session is labelled, not shown as \"(no messages)\"",
      untitled === "未命名会话",
      `title=${JSON.stringify(untitled)}`,
    );
    await page.screenshot({ path: `${SHOTS}/36-untitled-session.png`, fullPage: true });

    // The other half: a prompt beyond the 5 KB head window must still name the session.
    const BEYOND_SESSION_ID = "5eed0000-0000-4000-8000-00000000b1a4";
    await page.goto(`${BASE}/?session=${BEYOND_SESSION_ID}`, { waitUntil: "load" });
    await page.waitForTimeout(3000);
    const beyond = await titleOf();
    check(
      "a prompt beyond the 5 KB head window still names the session",
      beyond === "recovered prompt title",
      `title=${JSON.stringify(beyond)}`,
    );
  }

  // --- scheduler-created sessions carry a data marker, not just a name prefix ---
  // `⏱ <task name>` is renameable (`SessionItem`'s `commitRename`), so the sidebar keys
  // the clock icon on `createdBy: "automation"` from the session meta file. The negative
  // half (b1a5 has no meta file) is what proves the icon is not simply always-on.
  {
    const AUTOMATION_SESSION_ID = "5eed0000-0000-4000-8000-00000000b1a4";
    const PLAIN_PROJECT_SESSION_ID = "5eed0000-0000-4000-8000-00000000b1a5";

    await page.goto(`${BASE}/?session=${AUTOMATION_SESSION_ID}`, { waitUntil: "load" });
    await page.waitForTimeout(2500);
    const markedTitle = page.locator('[title*="由定时任务创建"]');
    const markedCount = await markedTitle.count();
    const markedTitleAttr = markedCount === 1 ? await markedTitle.first().getAttribute("title") : null;
    const markedIcon = markedCount === 1 ? await markedTitle.first().locator("[data-automation-session]").count() : 0;
    const markedAllIcons = await page.locator("[data-automation-session]").count();

    // The negative half is read **inside b1a5's own row**, not page-wide: another
    // project's row being expanded must not be able to pass or fail this check.
    await page.goto(`${BASE}/?session=${PLAIN_PROJECT_SESSION_ID}`, { waitUntil: "load" });
    await page.waitForTimeout(2500);
    const plainTitle = page.locator('[title="untrusted project question"]');
    const plainRowPresent = (await plainTitle.count()) > 0;
    const plainTitleAttr = plainRowPresent ? await plainTitle.first().getAttribute("title") : null;
    const plainRowIcons = plainRowPresent ? await plainTitle.first().locator("[data-automation-session]").count() : -1;

    check(
      "a session created by the scheduler shows a clock marker",
      markedCount === 1
        && markedIcon === 1
        && markedTitleAttr === "recovered prompt title · 由定时任务创建"
        && plainRowPresent
        && plainRowIcons === 0
        && plainTitleAttr === "untrusted project question",
      `marked=${markedCount}/${markedIcon} (page icons ${markedAllIcons}) `
        + `title=${JSON.stringify(markedTitleAttr)} plainRow=${plainRowPresent} `
        + `plainTitle=${JSON.stringify(plainTitleAttr)} plainIcons=${plainRowIcons}`,
    );
    await page.screenshot({ path: `${SHOTS}/38-automation-session-marker.png`, fullPage: true });
  }

  // --- deferred media: the browser must fetch the stripped payload back and render it ---
  // The server blanks inline base64 (`deferMedia=1`) and keeps the block index; the
  // client re-fetches by (toolCallId, blockIndex) and only then has an <img>. The API
  // contract is pinned by test:api 23a-23c — this is the other half: does the picture
  // actually appear? (tech-debt §3: "浏览器版只做「展开后图片真的出现」这一条".)
  //
  // Two expansions are required before the tile even mounts — the process panel, then
  // the tool row. Skipping the second one makes this check fail for the wrong reason
  // (the tool result simply is not rendered), which is why the assertion walks the
  // real click path instead of reading the page for an image.
  {
    const MEDIA_SESSION_ID = "5eed0000-0000-4000-8000-00000000b1a2";
    const mediaRequests = [];
    const recordMedia = (request) => {
      if (request.url().includes("/media?kind=image")) mediaRequests.push(request.url());
    };
    page.on("request", recordMedia);
    await page.goto(`${BASE}/?session=${MEDIA_SESSION_ID}`, { waitUntil: "load" });
    await page.waitForTimeout(3000);

    const expandProcess = page.locator('[title="Expand process"]').first();
    if ((await expandProcess.count()) > 0) {
      await expandProcess.click();
      await page.waitForTimeout(900);
      const toolRow = page.locator('button[aria-expanded]:has-text("screenshot")').first();
      if ((await toolRow.count()) > 0) {
        await toolRow.click();
        await page.waitForTimeout(2000);
      }
    }

    const mediaImage = page.locator('img[src^="data:image/png"]').first();
    let rendered = false;
    try {
      await mediaImage.waitFor({ state: "visible", timeout: 15000 });
      rendered = await mediaImage.evaluate((node) => node.complete && node.naturalWidth > 0);
    } catch {
      rendered = false;
    }
    // The request parameters are the contract: the block index must survive deferral.
    const requestUrl = mediaRequests[0] ?? "";
    check(
      "a deferred tool-result image is fetched back and renders",
      rendered
        && requestUrl.includes(`/api/sessions/${MEDIA_SESSION_ID}/media`)
        && requestUrl.includes("blockIndex=1")
        && requestUrl.includes("toolCallId=call-media-smoke"),
      `rendered=${rendered} requests=${mediaRequests.length} url=${requestUrl.slice(-60)}`,
    );
    check(
      "the tool-result text next to a deferred image is still shown",
      (await page.locator("body").innerText()).includes("captured one frame"),
      "",
    );
    await page.screenshot({ path: `${SHOTS}/35-deferred-media.png`, fullPage: true });
    page.off("request", recordMedia);
  }

  // --- widget bridge: a transcript widget must not be able to send a prompt ---
  // The iframe is `sandbox="allow-scripts"` + srcdoc, so its origin is opaque and an
  // origin check cannot distinguish it from a trusted frame. The fixture widget calls
  // `__widgetSendMessage` **on load**, with no user gesture: before the fix that turned
  // a model-authored widget into a prompt the user never typed. The iframe-rendered
  // half is the negative control — without it the check would also pass on a page where
  // the widget never ran at all.
  {
    const WIDGET_SESSION_ID = "5eed0000-0000-4000-8000-00000000b1a7";
    const PROBE_TEXT = "widget bridge probe text";
    const promptPosts = [];
    const recordPrompt = (request) => {
      if (request.method() !== "POST") return;
      if (!request.url().includes("/api/agent")) return;
      const body = request.postData() ?? "";
      if (body.includes('"type":"prompt"')) promptPosts.push(request.url());
    };
    page.on("request", recordPrompt);
    await page.goto(`${BASE}/?session=${WIDGET_SESSION_ID}`, { waitUntil: "load" });
    await page.waitForTimeout(3000);

    const probeFrame = page.frameLocator('iframe[title="Bridge probe"]');
    let probeRendered = false;
    try {
      await probeFrame.getByText("widget bridge probe").first().waitFor({ state: "visible", timeout: 10000 });
      probeRendered = true;
    } catch {
      probeRendered = false;
    }
    await page.waitForTimeout(1500);
    const composerValue = await page.locator("textarea").first().inputValue();
    check(
      "a transcript widget's send request only fills the composer",
      probeRendered && composerValue.includes(PROBE_TEXT),
      `rendered=${probeRendered} composer=${JSON.stringify(composerValue.slice(0, 60))}`,
    );
    check(
      "a transcript widget sends no prompt on its own",
      promptPosts.length === 0,
      `promptPosts=${promptPosts.length}`,
    );
    await page.screenshot({ path: `${SHOTS}/36-widget-bridge.png`, fullPage: true });
    page.off("request", recordPrompt);
  }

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

  // --- extension strip: a protocol payload must render as a chip, never as text ---
  // 0.8.174 shipped a `belowEditor` widget that never reached the space below the
  // composer, and 0.8.173's strip printed the raw `PI_SUBAGENT_ASYNC_JSON:` line.
  // Both were invisible to the unit tests and to DOM-text assertions; these three
  // checks are here because only a rendered page caught them.
  const aboveStrip = page.locator('[data-smoke="extension-above"]');
  const belowStrip = page.locator('[data-smoke="extension-below"]');
  const composerBox = await page.locator('[data-smoke="extension-composer"]').boundingBox();
  const aboveText = await aboveStrip.innerText();
  const belowText = await belowStrip.innerText();
  check(
    "subagent snapshot renders as one chip, not a payload",
    /subagents: 2 running · 1 failed/.test(aboveText)
      && !/PI_|async-status-snapshot|maxSerializedBytes/.test(aboveText),
    aboveText.replace(/\n+/g, " | ").slice(0, 120),
  );
  const belowBox = await belowStrip.boundingBox();
  check(
    "a belowEditor widget lands below the composer",
    !!belowBox && !!composerBox && belowBox.y >= composerBox.y + composerBox.height - 1 && /2 tasks left/.test(belowText),
    `composer.bottom=${composerBox ? Math.round(composerBox.y + composerBox.height) : "?"} below.y=${belowBox ? Math.round(belowBox.y) : "?"}`,
  );

  // --- retry banner: the provider payload stays collapsed ---
  const banner = page.locator('[data-testid="retry-banner"]').first();
  const collapsedText = await banner.innerText();
  check(
    "the retry banner hides the provider payload until 详情 is opened",
    /temporarily unavailable/.test(collapsedText) && !/[{}]/.test(collapsedText),
    collapsedText.replace(/\n+/g, " | ").slice(0, 120),
  );
  await page.locator('[data-testid="retry-banner"] summary').first().click();
  await page.waitForTimeout(150);
  const detailText = await page.locator('[data-testid="retry-banner-detail"]').first().innerText();
  check("opening 详情 reveals the payload", /Service is too busy/.test(detailText), detailText.slice(0, 80));
  await page.screenshot({ path: `${SHOTS}/34-extension-retry.png`, fullPage: true });

  // --- subagent control: capability gating, stop → stopping, cost line ---
  //
  // Three things no unit test can see:
  //   1. a running row really renders the stop control when the capability says
  //      so, and clicking it moves the row to `stopping` — **never** `stopped`
  //      (a stop receipt is acceptance, not termination);
  //   2. the same panel with `available: false` renders **zero** control
  //      buttons, which is what keeps an install without pi-subagents looking
  //      exactly like it did before this feature;
  //   3. the expanded row prints a real `$` amount from the cost ledger.
  //
  // Both blocks are props-driven fixtures on `/smoke` (no extension, no session).
  const controlAvailable = page.locator('[data-smoke="subagent-control-available"]');
  const controlMissing = page.locator('[data-smoke="subagent-control-missing"]');
  const readAttr = async (locator, name) => {
    try {
      return await locator.first().getAttribute(name);
    } catch {
      return null;
    }
  };
  const readText = async (locator) => {
    try {
      return (await locator.first().innerText()).replace(/\n+/g, " | ");
    } catch {
      return "";
    }
  };

  // ① capability present -> the stop control exists, and clicking it moves the
  //    row to `stopping` (the receipt is acceptance, never termination).
  const stopButton = controlAvailable.locator('[data-testid="subagent-stop"]');
  const stopRendered = (await stopButton.count()) === 1;
  if (stopRendered) {
    // `stop` asks for confirmation first (same convention as fork). Scoped
    // handler: without one Playwright dismisses the dialog and nothing happens.
    const acceptStop = (dialog) => void dialog.accept();
    page.on("dialog", acceptStop);
    try {
      await stopButton.first().click();
    } finally {
      page.off("dialog", acceptStop);
    }
  }
  const stoppedPoll = stopRendered
    ? await pollUntil(
      () => readAttr(controlAvailable.locator('[data-testid="subagent-row-status"]'), "data-state"),
      (state) => state === "stopping" || state === "stopped",
      5000,
      150,
    )
    : { value: null };
  check(
    "stop on a running row moves it to stopping, never stopped",
    stopRendered && stoppedPoll.value === "stopping",
    `stop buttons=${stopRendered ? 1 : 0} state=${stoppedPoll.value ?? "none"}`,
  );

  const missingStopCount = await controlMissing.locator('[data-testid="subagent-stop"]').count();
  const missingControlCount = await controlMissing
    .locator('[data-testid="subagent-stop"], [data-testid="subagent-interrupt"], [data-testid="subagent-steer-submit"]')
    .count();
  check(
    "a missing capability renders no control buttons at all",
    missingStopCount === 0 && missingControlCount === 0,
    `stop=${missingStopCount} controls=${missingControlCount}`,
  );

  await controlAvailable.locator('[data-testid="subagent-run-header"]').first().click();
  const costPoll = await pollUntil(
    () => readText(controlAvailable.locator('[data-testid="subagent-cost"]')),
    (text) => /\$\d+\.\d{4}/.test(text ?? ""),
    5000,
    150,
  );
  check(
    "the expanded row prints a $ cost ledger line",
    /\$\d+\.\d{4}/.test(costPoll.value ?? ""),
    costPoll.value || "no cost line",
  );
  await page.screenshot({ path: `${SHOTS}/35-subagent-control.png`, fullPage: true });

  // --- subagent capability ceiling: the hint line, in both readings that matter ---
  //
  // `get_state.subagentCeiling` 从 0.8.195 起就在了，但**客户端读不到它**：ceiling 的
  // 失败模式是 fail-open（loader 坏掉以后子 agent 照旧拿到全部工具），而唯一的痕迹是
  // 一个 JSON 字段 + 一行 console.warn。这两条只能靠真渲染看见：
  //   1. `dry-run`（默认）必须明说“未强制”，而不是让人以为已经限制住了；
  //   2. `enforce` + `not-synced`（reload 窗口）必须 warn，且**不能**出现“已强制”——
  //      那正是把 fail-open 说成约束的描述。
  const ceilingDryRun = page.locator('[data-smoke="subagent-ceiling-dryrun"] [data-testid="subagent-ceiling-hint"]');
  const ceilingDryRunText = await readText(ceilingDryRun);
  check(
    "the ceiling hint says a dry-run ceiling is not enforced",
    (await ceilingDryRun.count()) === 1
      && (await readAttr(ceilingDryRun, "data-tone")) === "muted"
      && /dry-run/.test(ceilingDryRunText)
      && /未强制/.test(ceilingDryRunText)
      && !/已强制/.test(ceilingDryRunText),
    `tone=${await readAttr(ceilingDryRun, "data-tone")} text="${ceilingDryRunText}"`,
  );
  const ceilingNotSynced = page
    .locator('[data-smoke="subagent-ceiling-notsynced"] [data-testid="subagent-ceiling-hint"]');
  const ceilingNotSyncedText = await readText(ceilingNotSynced);
  check(
    "an enforce ceiling that is not synced warns, and never claims it is enforced",
    (await ceilingNotSynced.count()) === 1
      && (await readAttr(ceilingNotSynced, "data-tone")) === "warn"
      && /未生效/.test(ceilingNotSyncedText)
      && !/已强制/.test(ceilingNotSyncedText),
    `tone=${await readAttr(ceilingNotSynced, "data-tone")} text="${ceilingNotSyncedText}"`,
  );
  await page.screenshot({ path: `${SHOTS}/38-subagent-ceiling.png`, fullPage: true });

  // --- subagent tree: container rows, depth, and the honest `+N not shown` ---
  //
  // `mergeSnapshotRuns()` 只留叶子，面板曾经因此把 `workflow` / `step` 容器整个丢掉：
  // 用户看到一排平行 agent，既不知道谁属于哪个 workflow，也看不出里面还有几条没展开。
  // 这三条只在**真渲染**下才能判断：
  //   1. 容器行存在，且**没有** agent 芯片（`subagent-run-header`）、没有控制按钮
  //      —— 容器在扩展里不是可寻址对象；同时叶子必须真的有 stop 按钮，否则「没有
  //      按钮」可能只是能力缺失，断言就没意义；
  //   2. 层级靠 `data-subagent-depth` 看得见（容器 0 / 三条 lane 1）；
  //   3. 快照钳掉的 2 条必须在同层最后一个兄弟**之后**说出 `+2 not shown`。
  const treePanel = page.locator('[data-smoke="subagent-tree"]');
  const treeRowLocator = treePanel.locator(
    '[data-testid="subagent-container-row"], [data-testid="subagent-run-row"], [data-testid="subagent-hidden-row"]',
  );
  const treeSeq = await treeRowLocator.evaluateAll((rows) => rows.map(
    (row) => `${row.getAttribute("data-testid")}@${row.getAttribute("data-subagent-depth")}`,
  ));
  const containerLocator = treePanel.locator('[data-testid="subagent-container-row"]');
  const containerRow = containerLocator.first();
  const containerText = await readText(containerRow);
  const containerControls = await containerRow.locator(
    '[data-testid="subagent-run-header"], [data-testid="subagent-stop"], [data-testid="subagent-interrupt"], [data-testid="subagent-steer-submit"]',
  ).count();
  const laneStops = await treePanel.locator('[data-testid="subagent-run-row"] [data-testid="subagent-stop"]').count();
  check(
    "a workflow container renders its own row, with no agent chip and no control buttons",
    (await containerLocator.count()) === 1
      && containerControls === 0
      && laneStops > 0
      && /workflow/i.test(containerText)
      && !/reviewer/.test(containerText)
      && /2 running · 1 failed · 3 children/.test(containerText),
    `rows=${treeSeq.length} laneStops=${laneStops} controls=${containerControls} container="${containerText.slice(0, 120)}"`,
  );
  const containerDepth = await readAttr(containerLocator, "data-subagent-depth");
  const laneDepths = await treePanel.locator('[data-testid="subagent-run-row"]').evaluateAll(
    (rows) => rows.map((row) => row.getAttribute("data-subagent-depth")),
  );
  check(
    "the workflow's lanes indent one level under the container",
    containerDepth === "0" && laneDepths.length === 3 && laneDepths.every((depth) => depth === "1"),
    `container=${containerDepth} lanes=${laneDepths.join(",") || "none"} seq=${treeSeq.join(" ")}`,
  );
  const hiddenRow = treePanel.locator('[data-testid="subagent-hidden-row"]');
  const hiddenText = await readText(hiddenRow);
  const hiddenIndex = treeSeq.findIndex((row) => row.startsWith("subagent-hidden-row"));
  const lastSiblingIndex = treeSeq.reduce(
    (last, row, index) => (row.startsWith("subagent-run-row") ? index : last),
    -1,
  );
  check(
    "a truncated layer prints +N not shown after its last sibling",
    (await hiddenRow.count()) === 1
      && /\+2 not shown/.test(hiddenText)
      && hiddenIndex > lastSiblingIndex,
    `text="${hiddenText}" hidden=${hiddenIndex} lastSibling=${lastSiblingIndex} seq=${treeSeq.join(" ")}`,
  );
  await page.screenshot({ path: `${SHOTS}/36-subagent-tree.png`, fullPage: true });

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
    check("mobile overflow lists model/tools (thinking moved to ring)", ["model", "tools"].every((k) => mtxt.includes(k)));
  }
  check("mobile context ring exists", (await mobile.locator("[data-context-ring-trigger]").count()) > 0);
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
  const cwdA = `${PROJECTS}/cwd-a`;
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
        // 连跑可重复：fork 断言完了就把子会话删掉。否则同一份 fixture 每跑一次
        // 侧栏就多一行（跑到 60+ 会放大会话行重排 / 点击落空的竞态，见
        // docs/tech-debt.md §9）。删除失败不改变断言结果，只记 detail。
        if (child) {
          const cleanup = await forkPage
            .evaluate(async (id) => {
              const res = await fetch(`/api/sessions/${id}`, { method: "DELETE" });
              return res.status;
            }, child.id)
            .catch((error) => `error ${String(error).replace(/\s+/g, " ").slice(0, 60)}`);
          forkDetail += cleanup === 200 ? ", child deleted" : `, cleanup DELETE=${cleanup}`;
        }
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

  // 4) 打开一个「手写、没有 api 字段」的 provider 不能把编辑器变成 dirty。
  //    旧实现里 ProviderDetail 挂了 `useEffect(() => { if (!provider.api) onChange({...}) })`，
  //    一打开就把 `api: "openai-completions"` 写进 config → `stableJson(config)` 立刻偏离基线，
  //    Cancel 每次都弹「放弃未保存的修改？」，embedded 回滚又让它永不收敛。
  await menuPage.unroute(MODELS_CONFIG_API);
  await menuPage.route(MODELS_CONFIG_API, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    const alphaWithoutApi = { ...(json.providers?.alpha ?? {}) };
    delete alphaWithoutApi.api;
    await route.fulfill({
      response,
      json: { ...json, providers: { ...(json.providers ?? {}), alpha: alphaWithoutApi } },
    });
  });
  let confirmFired = 0;
  const countDialog = (dialog) => { confirmFired += 1; void dialog.dismiss(); };
  menuPage.on("dialog", countDialog);
  // 设置里的 ModelsConfig 是 embedded（Cancel 只回退到列表，不关设置），所以第二次尝试
  // 直接在列表里再点一次 alpha，而不是重新点 Settings（否则会点到已打开对话框的遮罩上）。
  const openAlphaAndCancel = async (attempt) => {
    if (attempt === 1) {
      await menuPage.locator('button[title="Settings"]').first().click();
      await menuPage.waitForTimeout(1000);
      const tab = menuPage.getByText("Models", { exact: true });
      if ((await tab.count()) === 0) return false;
      await tab.first().click();
      await menuPage.waitForTimeout(1200);
    }
    const tile = menuPage.getByText("alpha", { exact: true });
    if ((await tile.count()) === 0) return false;
    await tile.first().click();
    await menuPage.waitForTimeout(700);
    const cancel = menuPage.getByRole("button", { name: "Cancel" }).last();
    if ((await cancel.count()) === 0) return false;
    await cancel.click();
    await menuPage.waitForTimeout(500);
    await menuPage.screenshot({ path: `${SHOTS}/48-clean-open-${attempt}.png` });
    return true;
  };
  await menuPage.reload({ waitUntil: "load" });
  await menuPage.waitForSelector(MODEL_SEAT, { timeout: 30000 });
  await menuPage.waitForTimeout(1200);
  const firstAttempt = await openAlphaAndCancel(1);
  const secondAttempt = await openAlphaAndCancel(2);
  menuPage.off("dialog", countDialog);
  // 5) 保存成功后编辑器采用**回读**的配置作为基线。服务端 sanitize 会改写形状（补 cost 四键、
  //    收敛 input 模态、滤掉空 id 行），用本地 payload 当基线就会「保存成功却立刻 dirty」，
  //    再点 Cancel 又要确认一次。
  let savedConfirm = 0;
  const countSavedDialog = (dialog) => { savedConfirm += 1; void dialog.dismiss(); };
  menuPage.on("dialog", countSavedDialog);
  await menuPage.unroute(MODELS_CONFIG_API);
  // 关键：只有**保存之后**的 GET 才补 cost。第一次 GET 必须给出编辑器能原样收下的形状，
  // 否则编辑器一开始就带着 cost，脏判断永远相等、这条检查会变成空转（实测过）。
  let modelsConfigGets = 0;
  await menuPage.route(MODELS_CONFIG_API, async (route) => {
    if (route.request().method() === "PUT") return route.fulfill({ json: { success: true } });
    modelsConfigGets += 1;
    const response = await route.fetch();
    const json = await response.json();
    if (modelsConfigGets === 1) return route.fulfill({ response, json });
    const alpha = { ...(json.providers?.alpha ?? {}) };
    // 服务端总会给每个 model 补上 cost 四键；编辑器从不发送这个字段。
    alpha.models = (Array.isArray(alpha.models) ? alpha.models : []).map((model) => ({
      ...model,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    }));
    await route.fulfill({ response, json: { ...json, providers: { ...(json.providers ?? {}), alpha } } });
  });
  await menuPage.reload({ waitUntil: "load" });
  await menuPage.waitForSelector(MODEL_SEAT, { timeout: 30000 });
  await menuPage.waitForTimeout(1200);
  await menuPage.locator('button[title="Settings"]').first().click();
  await menuPage.waitForTimeout(1000);
  const savedTab = menuPage.getByText("Models", { exact: true });
  let saveClicked = false;
  if ((await savedTab.count()) > 0) {
    await savedTab.first().click();
    await menuPage.waitForTimeout(1200);
    const savedTile = menuPage.getByText("alpha", { exact: true });
    if ((await savedTile.count()) > 0) {
      await savedTile.first().click();
      await menuPage.waitForTimeout(700);
      const save = menuPage.getByRole("button", { name: /^(Save|Saved|Saving…)$/ }).last();
      if ((await save.count()) > 0 && (await save.isEnabled())) {
        await save.click();
        await menuPage.waitForTimeout(1500);
        saveClicked = true;
      }
    }
  }
  const cancelAfterSave = menuPage.getByRole("button", { name: "Cancel" }).last();
  if ((await cancelAfterSave.count()) > 0) {
    await cancelAfterSave.click();
    await menuPage.waitForTimeout(500);
  }
  await menuPage.screenshot({ path: `${SHOTS}/49-saved-not-dirty.png` });
  menuPage.off("dialog", countSavedDialog);
  check(
    "a saved config becomes the editor baseline (Cancel right after Save never confirms)",
    saveClicked && savedConfirm === 0,
    `saved=${saveClicked} confirms=${savedConfirm}`,
  );

  check(
    "a provider saved without an api field opens clean (Cancel never confirms)",
    firstAttempt && secondAttempt && confirmFired === 0,
    `attempts=${firstAttempt}/${secondAttempt} confirms=${confirmFired}`,
  );

  // 6) §16: the Save button's *state* was never asserted. `saveBlocked` could be
  //    pinned to true (nobody can save) or the footer issue line deleted, and every
  //    other check stayed green — the server-side gate is covered by test:api
  //    22c-22h, the client side was not covered at all.
  //    Assert button state and copy only: a PUT here would pollute the fixture.
  await menuPage.unroute(MODELS_CONFIG_API);
  await menuPage.route(MODELS_CONFIG_API, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    const alpha = { ...(json.providers?.alpha ?? {}) };
    // A valid config on purpose: exactly one model with a non-empty, unique id.
    alpha.models = [{ id: "alpha-fast", name: "Alpha Fast" }];
    await route.fulfill({ response, json: { ...json, providers: { ...(json.providers ?? {}), alpha } } });
  });
  await menuPage.reload({ waitUntil: "load" });
  await menuPage.waitForSelector(MODEL_SEAT, { timeout: 30000 });
  await menuPage.waitForTimeout(1200);
  await menuPage.locator('button[title="Settings"]').first().click();
  await menuPage.waitForTimeout(1000);
  const saveTab = menuPage.getByText("Models", { exact: true });
  let saveState = "Models tab not found";
  let saveEnabled = false;
  if ((await saveTab.count()) > 0) {
    await saveTab.first().click();
    await menuPage.waitForTimeout(1200);
    const alphaTile = menuPage.getByText("alpha", { exact: true });
    if ((await alphaTile.count()) > 0) {
      await alphaTile.first().click();
      await menuPage.waitForTimeout(700);
      const saveButton = menuPage.getByRole("button", { name: /^(Save|Saved|Saving…)$/ }).last();
      if ((await saveButton.count()) > 0) {
        saveEnabled = await saveButton.isEnabled();
        saveState = saveEnabled ? "enabled" : "disabled";
      } else {
        saveState = "Save button not found";
      }
    } else {
      saveState = "alpha tile not found";
    }
  }
  check("a valid config leaves Save clickable", saveEnabled, saveState);

  // Now invalidate it the way a user does: add a model row and leave its id empty.
  let blockedState = "previous step failed";
  let blockedEnabled = true;
  let footerIssue = "";
  if (saveEnabled) {
    const addModel = menuPage.getByText("+ model", { exact: true }).first();
    if ((await addModel.count()) > 0) {
      await addModel.click();
      await menuPage.waitForTimeout(800);
      const saveButton = menuPage.getByRole("button", { name: /^(Save|Saved|Saving…)$/ }).last();
      blockedEnabled = (await saveButton.count()) > 0 ? await saveButton.isEnabled() : true;
      footerIssue = await menuPage.evaluate(() => {
        const footer = document.querySelector(".models-config-footer");
        return footer ? footer.textContent ?? "" : "";
      });
      blockedState = `enabled=${blockedEnabled} footer=${footerIssue.slice(0, 80)}`;
      await menuPage.screenshot({ path: `${SHOTS}/50-save-blocked.png` });
    } else {
      blockedState = "+ model button not found";
    }
  }
  check(
    "an empty model id disables Save and names the field",
    blockedEnabled === false && /models\.1\.id/.test(footerIssue) && /非空/.test(footerIssue),
    blockedState,
  );
  const cancelBlocked = menuPage.getByRole("button", { name: "Cancel" }).last();
  if ((await cancelBlocked.count()) > 0) {
    menuPage.once("dialog", (dialog) => { void dialog.accept(); });
    await cancelBlocked.click();
    await menuPage.waitForTimeout(500);
  }

  // 7) `configError`（models.json 读不出来）必须在客户端就止住保存：服务端 PUT 会直接拒绝
  //    写盘，让用户点进去只会撞一个必然失败的请求。这一条只有渲染后的页面看得见 ——
  //    `test:api` 22k 只断言服务端的 500，按钮状态与 footer 文案在浏览器里。
  await menuPage.unroute(MODELS_CONFIG_API);
  await menuPage.route(MODELS_CONFIG_API, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({
      response,
      json: {
        ...json,
        configError: "models.json 解析失败：当前按空配置显示，保存会被拒绝（请先修复文件语法）",
      },
    });
  });
  await menuPage.reload({ waitUntil: "load" });
  await menuPage.waitForSelector(MODEL_SEAT, { timeout: 30000 });
  await menuPage.waitForTimeout(1200);
  await menuPage.locator('button[title="Settings"]').first().click();
  await menuPage.waitForTimeout(1000);
  let errorBlocked = "Models tab not found";
  let errorSaveEnabled = true;
  let errorFooter = "";
  let errorReloadable = false;
  const errorTab = menuPage.getByText("Models", { exact: true });
  if ((await errorTab.count()) > 0) {
    await errorTab.first().click();
    await menuPage.waitForTimeout(1200);
    const errorSave = menuPage.getByRole("button", { name: /^(Save|Saved|Saving…)$/ }).last();
    errorSaveEnabled = (await errorSave.count()) > 0 ? await errorSave.isEnabled() : true;
    errorFooter = await menuPage.evaluate(() => {
      const footer = document.querySelector(".models-config-footer");
      return footer ? footer.textContent ?? "" : "";
    });
    // 横幅里那个「重新载入」是这条死路的唯一出口（外面修好文件后不必关掉面板）：
    // 它存在才说明横幅不是一块死文案。
    errorReloadable = await menuPage.evaluate(() => {
      const alert = document.querySelector('.models-config-root [role="alert"]');
      return Boolean(alert && [...alert.querySelectorAll("button")].some((el) => el.textContent?.includes("重新载入")));
    });
    errorBlocked = `enabled=${errorSaveEnabled} reloadable=${errorReloadable} footer=${errorFooter.slice(0, 80)}`;
    await menuPage.screenshot({ path: `${SHOTS}/52-save-blocked-by-config-error.png` });
  }
  check(
    "an unreadable models.json disables Save, says why, and offers a reload",
    errorSaveEnabled === false && /解析失败/.test(errorFooter) && errorReloadable,
    errorBlocked,
  );

  // 8) 向导第三步：批量校验徽章（通过 + 失败）与结果步移除失败行（借鉴方案 v2 P2）。
  //    fixture 的 example.invalid 只能出失败徽章；通过徽章需要本地 stub 返回合法
  //    OpenAI SSE completion（completeSimple = streamSimple().result()，走流式）。
  //    stub 按请求体 model 分流：stub-model → 200 SSE；其余 → 404。
  const wizardStub = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      let modelId = "";
      try { modelId = JSON.parse(body).model ?? ""; } catch {}
      if (modelId === "stub-model") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (delta, finish) => `data: ${JSON.stringify({ id: "chatcmpl-stub", object: "chat.completion.chunk", created: 1, model: modelId, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
        res.write(chunk({ role: "assistant", content: "OK" }, null));
        res.write(chunk({}, "stop"));
        res.end("data: [DONE]\n\n");
      } else {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: `The model '${modelId}' does not exist`, type: "invalid_request_error" } }));
      }
    });
  });
  await new Promise((resolve) => wizardStub.listen(0, "127.0.0.1", resolve));
  const wizardStubPort = wizardStub.address().port;
  await menuPage.unroute(MODELS_CONFIG_API);
  await menuPage.reload({ waitUntil: "load" });
  await menuPage.waitForSelector(MODEL_SEAT, { timeout: 30000 });
  await menuPage.waitForTimeout(1200);
  await menuPage.locator('button[title="Settings"]').first().click();
  await menuPage.waitForTimeout(1000);
  let wizardBadgeState = "Models tab not found";
  let wizardImportOk = false;
  const wizardTab = menuPage.getByText("Models", { exact: true });
  if ((await wizardTab.count()) > 0) {
    await wizardTab.first().click();
    await menuPage.waitForTimeout(1200);
    await menuPage.getByRole("button", { name: "+ Add provider" }).first().click();
    await menuPage.waitForTimeout(600);
    await menuPage.getByText("添加模型向导", { exact: true }).first().click();
    await menuPage.waitForTimeout(600);
    // 步骤 ①：连接字段 + 两个 Model ID（一个会通过、一个会 404）。
    // 向导是覆盖在编辑器之上的 overlay（z-index 1100，DOM 在最后）；编辑器里同名
    // placeholder 的输入框（baseUrl / model-id）会干扰 strict mode，全部限定在向导根内。
    const wizardRoot = menuPage.locator('div[style*="z-index: 1100"]').last();
    await wizardRoot.locator('input[placeholder="my-relay"]').fill("wizard-probe");
    await wizardRoot.locator('input[placeholder="https://api.example.com/v1"]').fill(`http://127.0.0.1:${wizardStubPort}/v1`);
    await wizardRoot.locator('input[placeholder="_literal key / ENV_VAR / !command_"]').fill("sk-probe");
    // P4a 免鉴权（tech-debt §64）：勾选后 key 输入框被禁用并清空，清单换成占位 key 说明。
    await wizardRoot.getByText("无需鉴权（本地端点，如 ollama / vllm）").click();
    await menuPage.waitForTimeout(200);
    const noAuthKeyInput = wizardRoot.locator('input[placeholder="_literal key / ENV_VAR / !command_"]');
    const noAuthDisabled = await noAuthKeyInput.isDisabled();
    const noAuthCleared = (await noAuthKeyInput.inputValue()) === "";
    const noAuthHint = await wizardRoot.innerText();
    check(
      "no-auth checkbox disables the API key input and explains the placeholder",
      noAuthDisabled && noAuthCleared && noAuthHint.includes("unused"),
      `disabled=${noAuthDisabled} cleared=${noAuthCleared}`,
    );
    await wizardRoot.locator('input[placeholder="model-id"]').first().fill("stub-model");
    await wizardRoot.getByRole("button", { name: "+ 添加一行" }).click();
    await wizardRoot.locator('input[placeholder="model-id"]').nth(1).fill("dead-model");
    await wizardRoot.getByRole("button", { name: "下一步", exact: true }).click();
    await menuPage.waitForTimeout(900);
    await wizardRoot.getByRole("button", { name: "校验并添加", exact: true }).click();
    // 队列并发 2，本地 stub 很快；给足余量后读徽章。
    await menuPage.waitForTimeout(2500);
    const step3Text = await menuPage.evaluate(() => document.body.innerText);
    wizardBadgeState = `pass=${step3Text.includes("通过")} fail=${step3Text.includes("失败")}`;
    await menuPage.screenshot({ path: `${SHOTS}/53-wizard-batch-badges.png` });
    check(
      "wizard step 3 renders per-model pass and fail badges from the batch queue",
      step3Text.includes("stub-model") && step3Text.includes("dead-model")
        && step3Text.includes("通过") && step3Text.includes("失败"),
      wizardBadgeState,
    );
    // 结果步移除失败行（第二行 = dead-model），再添加：注入的 models[] 不含它。
    await wizardRoot.getByRole("button", { name: "移除", exact: true }).nth(1).click();
    await menuPage.waitForTimeout(400);
    await wizardRoot.getByRole("button", { name: /添加到编辑器/ }).click();
    await menuPage.waitForTimeout(900);
    const afterImport = await menuPage.evaluate(() => document.body.innerText);
    wizardImportOk = afterImport.includes("stub-model") && !afterImport.includes("dead-model");
    // 免鉴权导入后：占位 key 落到编辑器 config（即将写盘的 payload）。
    const importedKey = await menuPage.evaluate(() => {
      const input = [...document.querySelectorAll("input")]
        .find((el) => (el.placeholder ?? "").includes("ENV_VAR_NAME"));
      return input ? input.value : null;
    });
    check(
      "no-auth import writes the placeholder key into the editor payload",
      importedKey === "unused",
      `key=${importedKey}`,
    );
    await menuPage.screenshot({ path: `${SHOTS}/54-wizard-failed-removed.png` });
  } else {
    check("wizard step 3 renders per-model pass and fail badges from the batch queue", false, wizardBadgeState);
  }
  check(
    "removing a failed row in the result step excludes it from the imported models",
    wizardImportOk,
    `importOk=${wizardImportOk}`,
  );
  await new Promise((resolve) => wizardStub.close(resolve));

  // 9) 409 三方合并（借鉴方案 v2 P3）：保留仍有效的草稿改动 + 冲突横幅 + 再保存带新 revision。
  //    用 route mock（不写真盘，tech-debt §16 惯例）：GET 先回 A，首次 PUT 回 409，
  //    之后 GET 回 B（另一 provider 被别处改过）。负控：409 分支改回整份重载 → 这条红。
  let p3PutCount = 0;
  let p3SecondPutRevision = null;
  const p3RevA = "rev-A-15au";
  const p3RevB = "rev-B-15au";
  const p3ConfigA = {
    providers: {
      alpha: { baseUrl: "http://alpha-base", api: "openai-completions", models: [{ id: "alpha-fast", name: "Alpha Fast" }] },
      beta: { baseUrl: "http://beta-base", api: "openai-completions", models: [{ id: "beta-fast" }] },
    },
    apiKeyConfigured: {}, headersConfiguredProvider: {},
  };
  const p3ConfigB = {
    providers: {
      alpha: { baseUrl: "http://alpha-base", api: "openai-completions", models: [{ id: "alpha-fast", name: "Alpha Fast" }] },
      beta: { baseUrl: "http://beta-OTHER", api: "openai-completions", models: [{ id: "beta-fast" }] },
    },
    apiKeyConfigured: {}, headersConfiguredProvider: {},
  };
  await menuPage.unroute(MODELS_CONFIG_API);
  await menuPage.route(MODELS_CONFIG_API, async (route) => {
    if (route.request().method() === "PUT") {
      p3PutCount += 1;
      if (p3PutCount === 1) return route.fulfill({ status: 409, json: { error: "配置已在别处被修改", code: "MODELS_CONFIG_CONFLICT" } });
      p3SecondPutRevision = route.request().headers()["x-models-config-revision"] ?? null;
      return route.fulfill({ json: { success: true }, headers: { "X-Models-Config-Revision": p3RevB } });
    }
    // 首次 PUT 之前的所有 GET 回 A；之后回 B（对初始多次 GET 鲁棒）。
    const json = p3PutCount === 0 ? p3ConfigA : p3ConfigB;
    const revision = p3PutCount === 0 ? p3RevA : p3RevB;
    return route.fulfill({ json, headers: { "X-Models-Config-Revision": revision } });
  });
  await menuPage.reload({ waitUntil: "load" });
  await menuPage.waitForSelector(MODEL_SEAT, { timeout: 30000 });
  await menuPage.waitForTimeout(1200);
  await menuPage.locator('button[title="Settings"]').first().click();
  await menuPage.waitForTimeout(1000);
  let p3Banner = false;
  let p3Kept = false;
  let p3Rev = false;
  const p3Tab = menuPage.getByText("Models", { exact: true });
  if ((await p3Tab.count()) > 0) {
    await p3Tab.first().click();
    await menuPage.waitForTimeout(1200);
    const p3Alpha = menuPage.getByText("alpha", { exact: true });
    if ((await p3Alpha.count()) > 0) {
      await p3Alpha.first().click();
      await menuPage.waitForTimeout(700);
      await menuPage.locator('input[placeholder="https://api.example.com/v1"]').last().fill("http://alpha-MINE");
      await menuPage.waitForTimeout(300);
      await menuPage.getByRole("button", { name: /^(Save|Saved|Saving…)$/ }).last().click();
      await menuPage.waitForTimeout(1500);
      const p3Body = await menuPage.evaluate(() => document.body.innerText);
      p3Banner = p3Body.includes("磁盘配置已更新");
      p3Kept = (await menuPage.locator('input[placeholder="https://api.example.com/v1"]').last().inputValue()) === "http://alpha-MINE";
      await menuPage.screenshot({ path: `${SHOTS}/55-conflict-merge-banner.png` });
      const p3Save2 = menuPage.getByRole("button", { name: /^(Save|Saved|Saving…)$/ }).last();
      if ((await p3Save2.count()) > 0 && (await p3Save2.isEnabled())) {
        await p3Save2.click();
        await menuPage.waitForTimeout(1500);
      }
      p3Rev = p3SecondPutRevision === p3RevB;
    }
  }
  check(
    "409 merge keeps the draft edit, shows the conflict banner, and re-saves with the new revision",
    p3Banner && p3Kept && p3Rev,
    `banner=${p3Banner} kept=${p3Kept} rev=${p3SecondPutRevision}`,
  );

  // 10) 模型可见性对话框（P4b / tech-debt §65）：从模型菜单「模型可见性…」打开；
  //     勾选/取消会 PUT 到 /api/models/visibility 并回写可见态。
  //     route mock（不写真盘 settings.json）；纯切换规则由 lib/model-visibility.test.mjs 钉住。
  {
    const VIS_API = /\/api\/models\/visibility(\?|$)/;
    let visPayload = {
      patterns: null, pins: {}, warnings: [],
      models: [
        { key: "gamma/gamma-one", provider: "gamma", id: "gamma-one", name: "Gamma One", visible: true },
        { key: "gamma/gamma-two", provider: "gamma", id: "gamma-two", name: "Gamma Two", visible: true },
      ],
    };
    let visPutBody = null;
    await menuPage.route(VIS_API, async (route) => {
      if (route.request().method() === "PUT") {
        visPutBody = JSON.parse(route.request().postData() ?? "{}");
        visPayload = {
          ...visPayload,
          patterns: ["gamma/gamma-two"],
          models: visPayload.models.map((m) => (m.key === visPutBody.key ? { ...m, visible: visPutBody.visible } : m)),
        };
        return route.fulfill({ json: { ok: true, visibility: visPayload } });
      }
      return route.fulfill({ json: { ok: true, visibility: visPayload } });
    });
    await menuPage.reload({ waitUntil: "load" });
    await menuPage.waitForSelector(MODEL_SEAT, { timeout: 30000 });
    await menuPage.waitForTimeout(1200);
    await menuPage.locator(MODEL_SEAT).first().click();
    await menuPage.waitForSelector(MENU, { timeout: 5000 });
    await menuPage.locator(MENU).first().getByRole("menuitem").filter({ hasText: "模型" }).first().click();
    await menuPage.waitForTimeout(400);
    await menuPage.locator(MENU).first().getByRole("menuitem").filter({ hasText: "模型可见性" }).first().click();
    await menuPage.waitForSelector(".model-visibility-dialog", { timeout: 5000 });
    await menuPage.waitForTimeout(500);
    const dialogText = await menuPage.locator(".model-visibility-dialog").innerText();
    check(
      "model visibility dialog opens from the model menu and lists models with toggles",
      dialogText.includes("模型可见性") && dialogText.includes("Gamma One") && dialogText.includes("Gamma Two"),
      dialogText.slice(0, 120).replace(/\n/g, " "),
    );
    await menuPage.locator(".model-visibility-dialog input[type=checkbox]").first().click();
    await menuPage.waitForTimeout(600);
    const firstCheckbox = await menuPage.locator(".model-visibility-dialog input[type=checkbox]").first().isChecked();
    check(
      "toggling a visibility checkbox PUTs key/visible and reflects the response",
      visPutBody?.key === "gamma/gamma-one" && visPutBody?.visible === false && firstCheckbox === false,
      `put=${JSON.stringify(visPutBody)} checked=${firstCheckbox}`,
    );
    await menuPage.screenshot({ path: `${SHOTS}/56-model-visibility-dialog.png` });
    await menuPage.locator(".model-visibility-dialog").getByRole("button", { name: "关闭", exact: true }).click();
    await menuPage.waitForTimeout(300);
  }

  check("no page errors in the mocked model-menu checks", menuErrors.length === 0, menuErrors.slice(0, 2).join("; "));
  await menuPage.close();

  // --- subagent run drill-down: lazy panel, two detail pages, never view=full ---
  //
  // Fixture: `scripts/ui-fixture.sh` -> `scripts/subagent-fixture.py` writes a
  // parent session whose `subagent` toolResult carries `details.runId`, the child
  // session under `<parentBase>/<runId>/run-0/`, and the artifacts meta + output.
  // The id and the file stamp are fixed there, so the URL below always lands on
  // that one session (b1a1-b1a5 are the branch / media / untitled / beyond-head /
  // trust sessions used above).
  //
  // Five rules from `hooks/useSubagentRuns.ts` are invisible to `test:api` and
  // only observable as requests, which is why they are pinned here: a closed
  // panel must cost nothing, opening it must cost one list request (no 3 s poll
  // for a finished run), `详情` must ask for one page at a time (`view=full`
  // stacks both), and a cached page must not be re-fetched on a tab switch.
  {
    const SUBAGENT_SESSION_ID = "5eed0000-0000-4000-8000-00000000b1a6";
    const SUBAGENT_LIST_PATH = `/sessions/${SUBAGENT_SESSION_ID}/subagents`;
    const subagentRequests = [];
    const recordSubagent = (request) => {
      // Only this session's run list / drill-down pages. `/api/subagents/status`
      // is the pre-existing extension probe with its own cadence, and a
      // `<runId>` URL segment is one detail page, not the list.
      if (request.url().includes(SUBAGENT_LIST_PATH)) subagentRequests.push(request.url());
    };
    page.on("request", recordSubagent);

    const listCalls = () => subagentRequests.filter(
      (url) => new RegExp(`${SUBAGENT_LIST_PATH}(\\?|$)`).test(url),
    ).length;
    const viewCalls = (view) => subagentRequests.filter((url) => url.includes(`view=${view}`)).length;
    const requestTrace = () => subagentRequests.map((url) => url.replace(BASE, "")).join(" ; ") || "(no /subagents requests)";
    const oneLine = (text) => String(text).replace(/\s+/g, " ").trim().slice(0, 160);
    const usagePattern = /\d+(?:\.\d+)?k?→\d+(?:\.\d+)?k? tok/;

    await page.goto(`${BASE}/?session=${SUBAGENT_SESSION_ID}`, { waitUntil: "load" });

    // The toggle only mounts once the transcript itself produced a subagent row
    // (`extractSubagentRuns`), so this also proves the parent session loaded.
    const toggle = page.locator('button[title="Show subagent runs"], button[title="Hide subagent runs"]').first();
    const togglePoll = await pollUntil(() => toggle.count(), (count) => count > 0, 30000, 300);
    // Still closed here: `useSubagentRuns({ enabled: open })` must have asked for
    // nothing at all, however many times the transcript re-rendered.
    check(
      "a closed subagent panel requests no run list",
      togglePoll.value > 0 && listCalls() === 0,
      `toggle=${togglePoll.value} list=${listCalls()} after ${togglePoll.elapsedMs}ms requests=${requestTrace()} pageErrors=${errors.length}`,
    );

    const drawer = page.locator('[data-testid="subagent-drawer"]');
    let drawerOpen = false;
    if (togglePoll.value > 0) {
      // A failed click is reported by the polls below, never thrown: the other
      // five assertions must still run (each one fails on its own observation).
      await toggle.click({ timeout: 5000 }).catch(() => {});
      const drawerPoll = await pollUntil(() => drawer.count(), (count) => count > 0, 15000, 250);
      drawerOpen = drawerPoll.value > 0;
    }
    const listPoll = await pollUntil(listCalls, (count) => count >= 1, 15000, 250);
    // "Exactly once" is a negative assertion, so let a duplicate request land
    // before judging it instead of reading the count the instant the first one
    // arrives and calling it a day.
    await page.waitForTimeout(800);
    check(
      "opening the panel shows the drawer and asks for the run list exactly once",
      drawerOpen && listPoll.value >= 1 && listCalls() === 1,
      `drawer=${drawerOpen} first=${listPoll.value} settled=${listCalls()} after ${listPoll.elapsedMs}ms requests=${requestTrace()}`,
    );

    const drawerTextPoll = await pollUntil(
      async () => ((await drawer.count()) > 0 ? await drawer.first().innerText().catch(() => "") : ""),
      (text) => text.includes("worker") && usagePattern.test(text),
      20000,
      300,
    );
    const drawerText = drawerTextPoll.value;
    check(
      "the run row names the agent and prints its usage line",
      drawerText.includes("worker") && usagePattern.test(drawerText),
      `agent=${drawerText.includes("worker")} usage=${oneLine((usagePattern.exec(drawerText) ?? [""])[0])} after ${drawerTextPoll.elapsedMs}ms row=${oneLine(drawerText)}`,
    );

    // `aria-label`, not the text "详情": the retry banner and the process panel
    // both own a control whose text starts with the same two characters.
    const detailButton = page.locator('button[aria-label="查看 worker 的运行详情"]').first();
    // The button exists as soon as the row does, but stays `disabled` until the
    // run list marked the row `onDisk` (no run directory => nothing to read).
    // Clicking a disabled button would burn its timeout and fail the next poll
    // for the wrong reason, so wait for "enabled", not for "present".
    const detailButtonPoll = await pollUntil(
      async () => {
        if ((await detailButton.count()) === 0) return false;
        return await detailButton.isEnabled().catch(() => false);
      },
      (enabled) => enabled === true,
      20000,
      300,
    );
    if (detailButtonPoll.value) {
      await detailButton.click({ timeout: 5000 }).catch(() => {});
    }
    // Poll the *request* (not the pane): the pane flips to `data-view="timeline"`
    // the moment `loadDetail()` sets its state, which can be a tick before the
    // fetch is issued — reading the pane would let "zero requests" pass as "one".
    const timelinePoll = await pollUntil(() => viewCalls("timeline"), (count) => count >= 1, 20000, 250);
    await page.waitForTimeout(800);
    const timelinePane = await page.locator('[data-testid="subagent-run-detail"][data-view="timeline"]').count();
    check(
      "详情 asks for view=timeline exactly once and never for view=full",
      detailButtonPoll.value === true && timelinePane > 0
        && viewCalls("timeline") === 1 && viewCalls("full") === 0,
      `button=${detailButtonPoll.value} pane=${timelinePane} timeline=${viewCalls("timeline")} full=${viewCalls("full")} after ${timelinePoll.elapsedMs}ms requests=${requestTrace()}`,
    );

    const detailPane = page.locator('[data-testid="subagent-run-detail"]');
    const timelineTextPoll = await pollUntil(
      async () => ((await detailPane.count()) > 0 ? await detailPane.first().innerText().catch(() => "") : ""),
      (text) => text.includes("CHANGELOG.md") && text.includes("0.8.185"),
      20000,
      300,
    );
    const timelineText = timelineTextPoll.value;
    check(
      "the timeline shows the child's tool target and its answer",
      timelineText.includes("CHANGELOG.md") && timelineText.includes("0.8.185"),
      `toolTarget=${timelineText.includes("CHANGELOG.md")} answer=${timelineText.includes("0.8.185")} after ${timelineTextPoll.elapsedMs}ms detail=${oneLine(timelineText)}`,
    );

    const outputTab = page.locator('[data-testid="subagent-run-detail"] button[aria-pressed]:has-text("输出")').first();
    const outputTabPoll = await pollUntil(() => outputTab.count(), (count) => count > 0, 10000, 250);
    if (outputTabPoll.value > 0) {
      await outputTab.click({ timeout: 5000 }).catch(() => {});
    }
    const outputPoll = await pollUntil(
      async () => {
        const pane = page.locator('[data-testid="subagent-run-detail"][data-view="output"]');
        return (await pane.count()) > 0 ? await pane.first().innerText().catch(() => "") : "";
      },
      (text) => text.includes("CHANGELOG read"),
      20000,
      250,
    );
    const outputRendered = outputPoll.value.includes("CHANGELOG read");

    // Switching back must not re-request: the page is cached per (runId, child)
    // in the hook. The count is taken *after* the output page rendered, so the
    // output request itself is already in it.
    const requestsBeforeSwitchBack = subagentRequests.length;
    const timelineTab = page.locator('[data-testid="subagent-run-detail"] button[aria-pressed]:has-text("时间线")').first();
    let switchedBack = false;
    if ((await timelineTab.count()) > 0) {
      switchedBack = await timelineTab.click({ timeout: 5000 }).then(() => true).catch(() => false);
    }
    const backPoll = await pollUntil(
      () => page.locator('[data-testid="subagent-run-detail"][data-view="timeline"]').count(),
      (count) => count > 0,
      10000,
      200,
    );
    // Again a negative assertion: a stray request needs a window to show up.
    await page.waitForTimeout(1200);
    check(
      "输出 asks for view=output once, renders, and switching back re-reads nothing",
      outputRendered && viewCalls("output") === 1
        && switchedBack && backPoll.value > 0
        && subagentRequests.length === requestsBeforeSwitchBack,
      `output=${viewCalls("output")} rendered=${outputRendered} back=${switchedBack}/${backPoll.value > 0} requests ${requestsBeforeSwitchBack}->${subagentRequests.length} requests=${requestTrace()}`,
    );
    await page.screenshot({ path: `${SHOTS}/51-subagent-drilldown.png` });
    page.off("request", recordSubagent);
  }

  // --- workbench status strip (docs/plans/2026-11-10-workbench-status-design-v2.md) ---
  // 折叠一行、展开三行、折叠状态持久化；折叠 + 无自动化任务时**只有探针**（§5 表）。
  // 第二条断言的是“稳定之后没有新请求”，不是“总共只有 1 个”：探针是允许的，
  // 而那 1 个发生在页面挂载时 —— 数总数会把“探针 + 后来的轮询”混成一个数。
  {
    const WORKBENCH_SESSION_ID = "5eed0000-0000-4000-8000-00000000b1a4";
    const strip = page.locator("[data-workbench-strip]").first();
    const collapsedAttr = async () => strip.getAttribute("data-workbench-collapsed");

    await page.goto(`${BASE}/?session=${WORKBENCH_SESSION_ID}`, { waitUntil: "load" });
    // 干净起点：折叠标记是持久记忆，上一次运行可能把它留成展开态。
    await page.evaluate(() => localStorage.removeItem("annovibe:workbench-strip-collapsed"));
    await page.reload({ waitUntil: "load" });
    const mountPoll = await pollUntil(() => page.locator("[data-workbench-strip]").count(), (count) => count > 0, 30000, 300);
    await page.waitForTimeout(500);
    const startedCollapsed = (await collapsedAttr()) === "true";

    // 整行可点：点一次就是展开（契约 §5：折叠行是展开入口）。
    await strip.click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(400);
    const expandedLines = await page.locator("[data-workbench-line]").count();
    const expandedRegion = await page.locator('[role="region"][aria-label="工作台状态"]').count();
    const expandedAttr = (await collapsedAttr()) === "false";

    await page.reload({ waitUntil: "load" });
    await pollUntil(() => page.locator("[data-workbench-strip]").count(), (count) => count > 0, 30000, 300);
    await page.waitForTimeout(600);
    const rememberedExpanded = (await collapsedAttr()) === "false";

    // 收回起状态，避免影响下面的“折叠无轮询”检查。
    await strip.click({ timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(400);
    const collapsedAgain = (await collapsedAttr()) === "true";

    check(
      "workbench strip renders, expands and remembers",
      mountPoll.value > 0
        && startedCollapsed
        && expandedLines >= 1
        && expandedRegion > 0
        && expandedAttr
        && rememberedExpanded
        && collapsedAgain,
      `mount=${mountPoll.value} collapsed=${startedCollapsed} lines=${expandedLines} region=${expandedRegion} expanded=${expandedAttr} remembered=${rememberedExpanded} recollapsed=${collapsedAgain}`,
    );

    // 折叠 + `automation === null`（C 阶段前的常态）：探针之后**0 轮询**。
    // 先等页面彻底稳定（挂载探针 + 可能的 reload 后的那一次）再取基线，
    // 然后整整 30 秒 —— 那是一个 30 s 折叠轮询周期，任何排错都会在这里露头。
    await page.waitForTimeout(4000);
    const baseline = workbenchRequests;
    await page.waitForTimeout(30000);
    check(
      "collapsed strip issues no polling",
      workbenchRequests - baseline === 0,
      `baseline=${baseline} after=${workbenchRequests}`,
    );
  }

  // --- workbench strip: the automation line (C5) ---
  // 放在「折叠无轮询」**之后**：那条断言的正是 `automation === null` 时零轮询，先造任务会让它失效。
  // 造一个**只有读、没有写**的任务，两条保险：
  // ① `state: "paused"` —— 冒烟环境里的 runner 是活的（`instrumentation.ts`），
  //    一个 `active` 且 `nextRunAt` 已过的任务会在 15 秒内被 tick 真跑起来，check 就不确定了；
  //    `paused` 永不被 claim（§2.1）。
  // ② 收尾无条件删掉 `automations.json` —— 否则同一个长命 server 上的下一轮冒烟会带着它。
  {
    const AUTOMATION_STORE = `${FIXTURE}/automations.json`;
    const nowMs = Date.now();
    const isoAt = (ms) => new Date(ms).toISOString();
    const oneLine = (raw) => String(raw).replace(/\s+/g, " ").trim().slice(0, 160);
    // 定位失败要变成一条 FAIL，不能变成一个未捕获异常（那会让整轮冒烟没有报告）。
    const attrOf = (locator, name) => locator.getAttribute(name).catch(() => null);
    const textOf = (locator) => locator.innerText().catch(() => "");
    let mountCount = 0;
    let collapsedTone = null;
    let collapsedText = "";
    let lineTone = null;
    let lineText = "";
    try {
      fs.writeFileSync(AUTOMATION_STORE, JSON.stringify({
        version: 1,
        tasks: [{
          id: "smoke-automation-0001",
          name: "冒烟用的任务",
          cwd: `${PROJECTS}/cwd-a`,
          prompt: "smoke",
          schedule: { type: "interval", minutes: 60 },
          tools: "read-only",
          state: "paused",
          lastStatus: "failed",
          lastErrorCode: "provider_error",
          sessionId: null,
          nextRunAt: isoAt(nowMs + 60 * 60 * 1000),
          lastRunAt: isoAt(nowMs - 5 * 60 * 1000),
          consecutiveFailures: 1,
          createdAt: isoAt(nowMs - 60 * 60 * 1000),
          updatedAt: isoAt(nowMs - 5 * 60 * 1000),
          recentRuns: [],
        }],
      }, null, 2));

      await page.reload({ waitUntil: "load" });
      const automationStrip = page.locator("[data-workbench-strip]").first();
      const stripPoll = await pollUntil(() => automationStrip.count(), (count) => count > 0, 30000, 300);
      mountCount = stripPoll.value;
      // 折叠行：默认折叠（上一段刚收回），但仍然先确认一次，避免状态记忆把它留在展开态。
      if ((await attrOf(automationStrip, "data-workbench-collapsed")) !== "true") {
        await automationStrip.click({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(400);
      }
      // 探针回来之前 automation 还是 null（首屏不产出这一行），所以这里要等。
      //
      // **tone 与 text 必须成对读、成对判。** 原来是「先 poll 到 tone === "warn"，再单独
      // 读一次 text」，两步之间存在一帧窗口：tone 已被判过，text 却被读在另一个渲染上，
      // 结果是 `warn/空闲` 这种自相矛盾的一对（CI 在 0.8.227 上真红过一次，本地两次都绿）。
      // 两个 await 之间仍可能跳帧，所以判据本身要求二者同时成立 —— 不一致就再 poll 一轮，
      // 自我纠正；超时也把最后那一对打出来，下一次失败自带诊断。
      const collapsedPoll = await pollUntil(
        async () => ({
          tone: await attrOf(automationStrip, "data-tone"),
          text: await textOf(automationStrip),
        }),
        (value) => value.tone === "warn" && value.text.includes("上次运行失败"),
        20000,
        300,
      );
      collapsedTone = collapsedPoll.value.tone;
      collapsedText = collapsedPoll.value.text;
      if (collapsedPoll.timedOut) {
        console.error(`workbench collapsed line never agreed: ${collapsedTone}/${oneLine(collapsedText)}`);
      }

      // 展开：明细行是 `data-workbench-line="automation"`，detail 文本在同一个元素里。
      await automationStrip.click({ timeout: 5000 }).catch(() => {});
      const automationLine = page.locator('[data-workbench-line="automation"]').first();
      await pollUntil(() => automationLine.count(), (count) => count > 0, 20000, 300);
      const linePoll = await pollUntil(
        async () => ({ tone: await attrOf(automationLine, "data-tone"), text: await textOf(automationLine) }),
        (value) => value.tone === "warn" && value.text.includes("上次运行失败"),
        20000,
        300,
      );
      lineTone = linePoll.value.tone;
      lineText = linePoll.value.text;
      await page.screenshot({ path: `${SHOTS}/52-workbench-automation-line.png` });
    } finally {
      // 收尾（无条件）：删掉任务 + reload，让同一个 server 上的下一轮冒烟回到“没有任务”。
      fs.rmSync(AUTOMATION_STORE, { force: true });
      await page.reload({ waitUntil: "load" }).catch(() => {});
    }

    check(
      "the strip's automation line reports a failed last run",
      collapsedTone === "warn"
        && collapsedText.includes("上次运行失败")
        && lineTone === "warn"
        && lineText.includes("上次运行失败")
        && lineText.includes("1 个任务"),
      `mount=${mountCount} collapsed=${collapsedTone}/${oneLine(collapsedText)} line=${lineTone}/${oneLine(lineText)}`,
    );
  }

  // P1/P2a：独立手动压缩期间持有发送 + 摘要重试可见。/smoke/session-stream 是全 mock
  // 的 useAgentSession 环境（fixture provider 不可达，真实压缩跑不起来），用它驱动
  // standaloneCompaction 标志与重试事件，证明 hook 接线而非纯决策。
  {
    await page.goto(`${BASE}/smoke/session-stream`, { waitUntil: "load" });
    await page.waitForFunction(() => !!window.__sessionStreamSmoke);
    await page.evaluate(() => window.__sessionStreamSmoke.startStandaloneCompaction());
    await pollUntil(
      () => page.getAttribute("[data-smoke-running]", "data-smoke-running"),
      (v) => v === "true",
    );
    await page.getByRole("button", { name: "Send held probe" }).click();
    const heldDuring = await pollUntil(
      () => page.evaluate(() => ({
        held: Number(document.querySelector("[data-smoke-held-count]")?.getAttribute("data-smoke-held-count") ?? 0),
        posts: window.__sessionStreamSmoke.promptPostCount(),
      })),
      (v) => v.held >= 1,
    );
    check(
      "P1 独立手动压缩期间发送被持有，零 prompt POST",
      heldDuring.value.held === 1 && heldDuring.value.posts === 0,
      JSON.stringify(heldDuring.value),
    );

    await page.evaluate(() => window.__sessionStreamSmoke.emitCompactionRetry());
    const retryShown = await pollUntil(
      () => page.getAttribute("[data-smoke-compact-retry]", "data-smoke-compact-retry"),
      (v) => v === "2",
    );
    check("P2a 压缩中面板显示第 2 次重试", retryShown.value === "2", String(retryShown.value));

    await page.evaluate(() => window.__sessionStreamSmoke.finishStandaloneCompaction());
    const flushed = await pollUntil(
      () => page.evaluate(() => ({
        held: Number(document.querySelector("[data-smoke-held-count]")?.getAttribute("data-smoke-held-count") ?? -1),
        posts: window.__sessionStreamSmoke.promptPostCount(),
        retry: document.querySelector("[data-smoke-compact-retry]")?.getAttribute("data-smoke-compact-retry"),
      })),
      (v) => v.held === 0 && v.posts === 1,
    );
    check(
      "P1 落定后恰好一次 flush prompt POST，持有行消失",
      flushed.value.held === 0 && flushed.value.posts === 1,
      JSON.stringify(flushed.value),
    );
    check("P2a compaction_end 清空重试横幅", flushed.value.retry === "none", String(flushed.value.retry));
  }
} finally {
  await browser.close();
}

// `expectedChecks` below is the **only** enforced number: this comment used to carry a
// per-group sum that did not add up (it drifted by 3 before work package D), so the fake
// arithmetic is gone. Adding or removing a `check(...)` call means updating it, or the run
// fails on the strict-equality guard below.
const expectedChecks = process.env.UI_SMOKE_MANY === "1" ? 118 : 115;
// Strict equality: an extra check is drift too (the count is quoted in the docs).
if (report.length !== expectedChecks) {
  console.error(`expected ${expectedChecks} checks, ran ${report.length} — update expectedChecks if this is intentional`);
}
const failed = report.filter((r) => !r.ok);
console.log(`\n${report.length - failed.length}/${report.length} checks passed`);
process.exit(failed.length || report.length !== expectedChecks ? 1 : 0);
