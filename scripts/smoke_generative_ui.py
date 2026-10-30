#!/usr/bin/env python3
# Usage: start the app with ANNOVIBE_ENABLE_SMOKE=1 (`next dev` or `next start`)
# before running this script — otherwise /smoke returns 404.

import hashlib
import hmac
import json
import os
import secrets
import sys
import time
from os.path import expanduser, join

from playwright.sync_api import sync_playwright


def build_auth_token() -> str:
    agent_dir = os.environ.get("PI_CODING_AGENT_DIR") or join(expanduser("~"), ".pi", "agent")
    auth_path = join(agent_dir, "web-auth.json")
    with open(auth_path, "r", encoding="utf-8") as handle:
        raw = json.load(handle)
    secret = raw.get("passwordHash") or "annovibe-default-secret"
    payload = f"{int(time.time() * 1000)}:{secrets.token_hex(16)}"
    sig = hmac.new(secret.encode(), payload.encode(), hashlib.sha256).hexdigest()
    return f"{payload}:{sig}"


def expect(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def wait_for_truthy(getter, timeout_s: float, message: str):
    deadline = time.time() + timeout_s
    last_value = None
    while time.time() < deadline:
        last_value = getter()
        if last_value:
            return last_value
        time.sleep(0.1)
    raise AssertionError(f"{message}. Last value: {last_value!r}")


def main() -> int:
    base_url = os.environ.get("ANNOVIBE_SMOKE_URL", "http://localhost:30141")
    screenshot_path = os.environ.get("ANNOVIBE_SMOKE_SCREENSHOT", "/tmp/annovibe-smoke-script.png")
    token = build_auth_token()

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(
            viewport={"width": 1600, "height": 2200},
            color_scheme="dark",
        )
        context.add_cookies([{
            "name": "annovibe-auth",
            "value": token,
            "domain": "localhost",
            "path": "/",
            "httpOnly": True,
            "sameSite": "Lax",
        }])

        page = context.new_page()
        response = page.goto(f"{base_url}/smoke", wait_until="networkidle", timeout=60000)
        if response is not None and response.status == 404:
            raise RuntimeError("/smoke returned 404 — start the server with ANNOVIBE_ENABLE_SMOKE=1")
        page.wait_for_timeout(2500)

        assistant_panel = page.locator('[data-smoke="assistant-markdown"]')
        cjk_panel = page.locator('[data-smoke="cjk-streamdown"]')
        long_code_panel = page.locator('[data-smoke="long-code-block"]')
        short_code_panel = page.locator('[data-smoke="short-code-block"]')
        shiki_cache_panel = page.locator('[data-smoke="shiki-cache"]')
        shiki_async_panel = page.locator('[data-smoke="shiki-async"]')
        shiki_fallback_panel = page.locator('[data-smoke="shiki-fallback"]')
        clipboard_mock_panel = page.locator('[data-smoke="clipboard-mock"]')
        local_paths_panel = page.locator('[data-smoke="local-paths"]')
        local_preview_paths_panel = page.locator('[data-smoke="local-preview-paths"]')
        svg_visual_panel = page.locator('[data-smoke="svg-visual-code"]')
        compound_panel = page.locator('[data-smoke="compound-components"]')
        process_panel = page.locator('[data-smoke="process-panel"]')
        message_view_panel = page.locator('[data-smoke="message-view"]')
        user_image_message_panel = page.locator('[data-smoke="user-image-message"]')
        custom_message_panel = page.locator('[data-smoke="custom-message-view"]')
        widget_streaming_panel = page.locator('[data-smoke="widget-streaming"]')
        widget_no_shimmer_panel = page.locator('[data-smoke="widget-no-shimmer"]')
        report_update_panel = page.locator('[data-smoke="report-update"]')
        file_viewer_panel = page.locator('[data-smoke="file-viewer"]')
        terminal_panel = page.locator('[data-smoke="terminal-output"]')
        tool_result_panel = page.locator('[data-smoke="tool-result-preview"]')
        widget_frame = page.frame_locator('iframe[title="Smoke Widget"]')

        expect(page.locator("h1").first.inner_text() == "Generative UI Smoke", "unexpected smoke page title")
        expect(assistant_panel.count() == 1, "assistant markdown panel missing")
        expect(page.locator(".mermaid-diagram svg").count() > 0, "mermaid svg missing")
        expect(page.locator('iframe[title="Smoke Widget"]').count() == 1, "widget iframe missing")
        expect(page.locator(".report-image-gallery").count() > 0, "report gallery missing")
        expect(page.locator("text=Running").count() > 0, "running badge missing")
        expect(page.locator("text=Done").count() > 0, "done badge missing")
        expect(page.locator("text=Error").count() > 0, "error badge missing")
        expect(page.locator("text=PASS").count() > 0, "ANSI PASS text missing")
        expect(page.locator(".katex").count() > 0, "math rendering missing")
        expect(page.locator("text=WASM").count() == 0, "unexpected WASM error text on page")

        console_messages = []
        page.on("console", lambda msg: console_messages.append(msg.text))

        code_highlight = assistant_panel.locator(".markdown-code-block").first.evaluate(
            """node => {
                const spans = [...node.querySelectorAll("code span[style]")];
                const colorSpans = spans.filter((span) => (span.getAttribute("style") || "").includes("color: rgb("));
                return {
                    blockCount: node.querySelectorAll("code").length,
                    spanCount: spans.length,
                    colorSpanCount: colorSpans.length,
                    hasCopyButton: !![...node.querySelectorAll("button")].find((button) => button.textContent?.trim().toLowerCase() === "copy"),
                    hasMarkdownButton: !![...node.querySelectorAll("button")].find((button) => button.textContent?.trim().toLowerCase() === "markdown"),
                };
            }"""
        )
        streamdown_streaming_code = assistant_panel.locator(".markdown-code-block").first.evaluate(
            """node => {
                const pre = node.querySelector("pre");
                return {
                    source: pre?.getAttribute("data-highlight-source"),
                    colorSpanCount: pre?.querySelectorAll('code span[style*="color: rgb("]').length ?? 0,
                };
            }"""
        )

        streaming_toggle = page.locator('[data-smoke-control="streaming-toggle"]')
        streaming_toggle.click()
        code_highlight = wait_for_truthy(
            lambda: (lambda info: info if info["colorSpanCount"] > 0 else None)(
                assistant_panel.locator(".markdown-code-block").first.evaluate(
                    """node => {
                        const spans = [...node.querySelectorAll("code span[style]")];
                        const colorSpans = spans.filter((span) => (span.getAttribute("style") || "").includes("color: rgb("));
                        return {
                            blockCount: node.querySelectorAll("code").length,
                            spanCount: spans.length,
                            colorSpanCount: colorSpans.length,
                            hasCopyButton: !![...node.querySelectorAll("button")].find((button) => button.textContent?.trim().toLowerCase() === "copy"),
                            hasMarkdownButton: !![...node.querySelectorAll("button")].find((button) => button.textContent?.trim().toLowerCase() === "markdown"),
                        };
                    }"""
                )
            ),
            4.0,
            "assistant code never completed Shiki highlighting after streaming toggle",
        )

        mermaid_info = page.evaluate(
            """() => {
                const root = document.querySelector(".mermaid-diagram");
                const labels = [...(root?.querySelectorAll(".label, foreignObject span, foreignObject div, text") ?? [])]
                    .map((node) => node.textContent?.trim())
                    .filter(Boolean);
                return {
                    nodeCount: root?.querySelectorAll(".node").length ?? 0,
                    edgePathCount: root?.querySelectorAll(".edgePath, .flowchart-link").length ?? 0,
                    labels,
                };
            }"""
        )

        widget_info = {
            "has_widget_label": widget_frame.get_by_text("show-widget", exact=True).count() > 0,
            "has_a": widget_frame.get_by_text("A", exact=True).count() > 0,
            "has_b": widget_frame.get_by_text("B", exact=True).count() > 0,
            "has_c": widget_frame.get_by_text("C", exact=True).count() > 0,
        }

        gallery_info = assistant_panel.locator(".report-image-gallery").evaluate(
            """node => ({
                itemCount: node.querySelectorAll("figure").length,
                altTexts: [...node.querySelectorAll("img")].map((img) => img.getAttribute("alt")),
                captions: [...node.querySelectorAll("figcaption")].map((caption) => caption.textContent?.trim()).filter(Boolean),
            })"""
        )

        page.wait_for_timeout(1200)
        shiki_cache_info = shiki_cache_panel.evaluate(
            """node => {
                const warm = node.querySelector('[data-smoke-cache-block="warm"] .markdown-code-block pre');
                const cached = node.querySelector('[data-smoke-cache-block="cached"] .markdown-code-block pre');
                return {
                    warmSource: warm?.getAttribute('data-highlight-source'),
                    cachedSource: cached?.getAttribute('data-highlight-source'),
                    cachedExists: !!cached,
                    cachedHasColorSpans: (cached?.querySelectorAll('code span[style*="color: rgb("]').length ?? 0) > 0,
                };
            }"""
        )
        expect(shiki_cache_info["cachedExists"], "cached shiki block missing")
        expect(shiki_cache_info["cachedSource"] == "cache", f"expected cached shiki block to use cache, got {shiki_cache_info['cachedSource']}")
        expect(shiki_cache_info["cachedHasColorSpans"], "cached shiki block lost highlighting")

        shiki_fallback_info = shiki_fallback_panel.evaluate(
            """node => {
                const pre = node.querySelector('.markdown-code-block pre');
                const spans = pre?.querySelectorAll('code span[style*="color: rgb("]') ?? [];
                return {
                    highlightSource: pre?.getAttribute('data-highlight-source'),
                    language: pre?.getAttribute('data-highlight-language'),
                    hasPlainText: node.textContent?.includes('emit "plain text fallback"') ?? false,
                    colorSpanCount: spans.length,
                };
            }"""
        )
        expect(shiki_fallback_info["hasPlainText"], "unknown language fallback text missing")
        expect(shiki_fallback_info["highlightSource"] == "raw", f"unknown language should stay raw, got {shiki_fallback_info['highlightSource']}")
        expect(shiki_fallback_info["colorSpanCount"] == 0, "unknown language should not produce highlighted color spans")

        shimmer_info = page.evaluate(
            """() => {
                const isShimmerText = (el) => {
                    const style = window.getComputedStyle(el);
                    return style.animationName === 'text-shimmer' || (style.webkitTextFillColor === 'transparent' && style.backgroundImage.includes('linear-gradient'));
                };
                const isShimmerSurface = (el) => {
                    const style = window.getComputedStyle(el);
                    return style.animationName === 'surface-shimmer' || style.animationName.includes('surface-shimmer');
                };
                const findShimmerText = (root, text) => {
                    const candidates = [...root.querySelectorAll('span')].filter((span) => (span.textContent || '').includes(text));
                    for (const span of candidates) {
                        if (isShimmerText(span)) return true;
                        const inner = [...span.querySelectorAll('span')].find((child) => isShimmerText(child));
                        if (inner) return true;
                    }
                    return false;
                };

                const messageRoot = document.querySelector('[data-smoke="message-view"]');
                const widgetRoot = document.querySelector('[data-smoke="widget-streaming"]');

                return {
                    runningTitleShimmer: !!messageRoot && findShimmerText(messageRoot, 'python smoke.py --stream'),
                    doneTitleShimmer: !!messageRoot && findShimmerText(messageRoot, 'README.md'),
                    thinkingShimmer: !!messageRoot && findShimmerText(messageRoot, 'Thinking'),
                    widgetSurfaceShimmer: !!widgetRoot && [...widgetRoot.querySelectorAll('.widget-shimmer')].some((el) => {
                        const style = window.getComputedStyle(el);
                        return style.animationName === 'widget-shimmer' || style.animationName.includes('widget-shimmer');
                    }),
                };
            }"""
        )
        expect(shimmer_info["runningTitleShimmer"], "running tool title shimmer missing")
        expect(shimmer_info["thinkingShimmer"], "thinking shimmer missing")
        expect(shimmer_info["widgetSurfaceShimmer"], "widget surface shimmer missing")
        expect(not shimmer_info["doneTitleShimmer"], "completed tool title should not keep shimmer")

        svg_visual_info = svg_visual_panel.evaluate(
            """node => ({
                hasSvgIframe: node.querySelectorAll('iframe[title="svg preview"]').length > 0,
            })"""
        )
        expect(svg_visual_info["hasSvgIframe"], "svg visual code fence did not render widget preview")

        compound_code_button = compound_panel.get_by_role("button", name="Show all 24 lines")
        expect(compound_code_button.count() == 1, "compound code block should render standalone collapse control")
        compound_code_button.click()
        page.wait_for_timeout(150)
        compound_panel.locator("button").filter(has_text="copy").first.click()
        page.wait_for_timeout(150)
        compound_info = compound_panel.evaluate(
            """node => {
                const thinkingExpanded = [...node.querySelectorAll('button[aria-expanded]')]
                    .find((button) => (button.textContent || '').includes('Thinking'));
                const toolExpanded = [...node.querySelectorAll('button[aria-expanded]')]
                    .find((button) => (button.textContent || '').includes('read_file'));
                return {
                    hasCopiedAction: node.textContent?.includes('copied') ?? false,
                    codeExpanded: node.textContent?.includes('compound line 24') ?? false,
                    hasThinkingHeader: !!thinkingExpanded,
                    hasToolHeader: !!toolExpanded,
                    hasToolBadge: [...node.querySelectorAll('span')].some((span) => span.textContent?.trim() == 'Done'),
                };
            }"""
        )
        expect(compound_info["codeExpanded"], "compound code block should expand independently")
        expect(compound_info["hasThinkingHeader"], "compound thinking trigger missing")
        expect(compound_info["hasToolHeader"], "compound tool call header missing")
        expect(compound_info["hasToolBadge"], "compound tool call status badge missing")
        compound_panel.locator("button[aria-expanded]").filter(has_text="Thinking").first.click()
        page.wait_for_timeout(150)
        compound_panel.locator("button[aria-expanded]").filter(has_text="read_file").first.click()
        page.wait_for_timeout(150)
        compound_panel.locator('[data-smoke-process-compound="true"] button[aria-expanded]').filter(has_text="Thinking").first.click()
        page.wait_for_timeout(150)
        compound_panel.locator('[data-smoke-process-compound="true"] button[aria-expanded]').filter(has_text="read_file").first.click()
        page.wait_for_timeout(150)
        compound_panel.locator('[data-smoke-process-compound="true"] button[aria-expanded]').filter(has_text="Gathered context").first.click()
        page.wait_for_timeout(150)
        compound_panel.locator('[data-smoke-process-compound="true"] button[aria-expanded]').filter(has_text="glob").first.click()
        page.wait_for_timeout(150)
        compound_panel.locator('[data-smoke-file-compound="true"] button').filter(has_text="Raw").first.click()
        page.wait_for_timeout(150)
        compound_panel.locator('[data-smoke-document-compound="true"] button').filter(has_text="Loading").first.click()
        page.wait_for_timeout(150)
        document_loading_info = compound_panel.locator('[data-smoke-document-compound="true"]').evaluate(
            """node => ({
                hasLoadingLabel: node.textContent?.includes('Loading presentation...') ?? false,
            })"""
        )
        compound_panel.locator('[data-smoke-document-compound="true"] button').filter(has_text="Error").first.click()
        page.wait_for_timeout(150)
        document_error_info = compound_panel.locator('[data-smoke-document-compound="true"]').evaluate(
            """node => ({
                hasErrorLabel: node.textContent?.includes('Document parse failed') ?? false,
            })"""
        )
        compound_panel.locator('[data-smoke-document-compound="true"] button').filter(has_text="Content").first.click()
        page.wait_for_timeout(150)
        compound_panel.locator('[data-smoke-document-compound="true"] button').filter(has_text="Metrics").first.click()
        page.wait_for_timeout(150)
        document_sheet_info = compound_panel.locator('[data-smoke-document-compound="true"]').evaluate(
            """node => ({
                hasSharedSegmentedToggle: !!node.querySelector('[data-file-viewer-surface="segmented-toggle"]'),
                switchedToMetrics: node.textContent?.includes('Metrics') ?? false,
                switchedBody: node.textContent?.includes('Metrics sheet') ?? false,
            })"""
        )
        compound_panel.locator('[data-smoke-document-compound="true"] button').filter(has_text="Slide 3").first.click()
        page.wait_for_timeout(150)
        document_outline_info = compound_panel.locator('[data-smoke-document-compound="true"]').evaluate(
            """node => {
                const activeItem = node.querySelector('[data-document-surface="outline-item"][data-document-active="true"]');
                return {
                    hasOutline: !!node.querySelector('[data-document-surface="outline"]'),
                    hasOutlineGrid: !!node.querySelector('[data-document-surface="outline-grid"]'),
                    switchedOutline: activeItem?.textContent?.includes('Slide 3') ?? false,
                    hasOutlineSummary: node.textContent?.includes('Archive') ?? false,
                };
            }"""
        )
        compound_expanded = compound_panel.evaluate(
            """node => ({
                thinkingContent: node.textContent?.includes('Compound thinking body') ?? false,
                toolOutput: node.textContent?.includes('Loaded README.md') ?? false,
                processSummary: node.textContent?.includes('2 tools · 1 thought · 2 completed') ?? false,
                processThinking: node.textContent?.includes('Compound process thinking body') ?? false,
                processTool: node.textContent?.includes('Compound process tool output') ?? false,
                processGroup: node.textContent?.includes('Gathered context (1)') ?? false,
                processGroupExpanded: node.textContent?.includes('src/app.ts') ?? false,
                filePreviewToggle: node.textContent?.includes('Preview') ?? false,
                fileRawToggle: node.textContent?.includes('Raw') ?? false,
                fileRawBody: node.textContent?.includes('Compound file raw surface') ?? false,
                documentToolbar: (node.textContent?.includes('slides/demo.pptx') ?? false) && (node.textContent?.includes('Slide 2 / 4') ?? false),
                documentContent: node.textContent?.includes('Document surface fixture') ?? false,
                documentToolbarUsesStatusBar: !!node.querySelector('[data-smoke-document-compound="true"] [data-file-viewer-surface="status-bar"]'),
                documentToolbarUsesSharedButtons: node.querySelectorAll('[data-smoke-document-compound="true"] [data-file-viewer-surface="toolbar-button"]').length >= 3,
                documentCanvasStage: !!node.querySelector('[data-smoke-document-compound="true"] [data-document-surface="canvas-stage"]'),
                documentCanvasCard: !!node.querySelector('[data-smoke-document-compound="true"] [data-document-surface="canvas-card"]'),
                documentCanvasHeader: !!node.querySelector('[data-smoke-document-compound="true"] [data-document-surface="canvas-header"]'),
                documentCanvasBody: !!node.querySelector('[data-smoke-document-compound="true"] [data-document-surface="canvas-body"]'),
                disclosureThinking: !!node.querySelector('[data-disclosure-surface="panel"][data-disclosure-kind="thinking"]'),
                disclosureToolCall: !!node.querySelector('[data-disclosure-surface="panel"][data-disclosure-kind="tool-call"]'),
                disclosureContextGroup: !!node.querySelector('[data-disclosure-surface="panel"][data-disclosure-kind="context-group"]'),
                disclosureBody: node.querySelectorAll('[data-disclosure-surface="body"]').length >= 3,
            })"""
        )
        expect(compound_expanded["thinkingContent"], "compound thinking content should expand independently")
        expect(compound_expanded["toolOutput"], "compound tool output should expand independently")
        expect(compound_expanded["processSummary"], "compound process panel summary missing")
        expect(compound_expanded["processThinking"], "compound process thinking row missing")
        expect(compound_expanded["processTool"], "compound process tool row missing")
        expect(compound_expanded["processGroup"], "compound process context group missing")
        expect(compound_expanded["processGroupExpanded"], "compound process context group should expand independently")
        expect(compound_expanded["filePreviewToggle"], "compound file viewer preview toggle missing")
        expect(compound_expanded["fileRawToggle"], "compound file viewer raw toggle missing")
        expect(compound_expanded["fileRawBody"], "compound file viewer raw surface should switch independently")
        expect(compound_expanded["documentToolbar"], "compound document surface toolbar missing")
        expect(compound_expanded["documentContent"], "compound document surface content missing")
        expect(compound_expanded["documentToolbarUsesStatusBar"], "compound document surface should render through shared status bar shell")
        expect(compound_expanded["documentToolbarUsesSharedButtons"], "compound document surface should render shared toolbar buttons")
        expect(compound_expanded["documentCanvasStage"], "compound document surface should render shared canvas stage")
        expect(compound_expanded["documentCanvasCard"], "compound document surface should render shared canvas card")
        expect(compound_expanded["documentCanvasHeader"], "compound document surface should render shared canvas header")
        expect(compound_expanded["documentCanvasBody"], "compound document surface should render shared canvas body")
        expect(compound_expanded["disclosureThinking"], "compound thinking should render shared disclosure surface")
        expect(compound_expanded["disclosureToolCall"], "compound tool call should render shared disclosure surface")
        expect(compound_expanded["disclosureContextGroup"], "compound context group should render shared disclosure surface")
        expect(compound_expanded["disclosureBody"], "compound disclosure bodies should render shared disclosure body surface")
        expect(document_loading_info["hasLoadingLabel"], "compound document surface loading state missing")
        expect(document_error_info["hasErrorLabel"], "compound document surface error state missing")
        expect(document_sheet_info["hasSharedSegmentedToggle"], "compound document surface should render shared segmented toggle")
        expect(document_sheet_info["switchedToMetrics"], "compound document segmented toggle should switch active label")
        expect(document_sheet_info["switchedBody"], "compound document segmented toggle should switch body content")
        expect(document_outline_info["hasOutline"], "compound document surface should render shared outline")
        expect(document_outline_info["hasOutlineGrid"], "compound document surface should render shared outline grid")
        expect(document_outline_info["switchedOutline"], "compound document outline should switch active item")
        expect(document_outline_info["hasOutlineSummary"], "compound document outline should render summary content")

        shiki_async_panel.locator('[data-smoke-control="mount-async-shiki"]').click()
        async_initial = shiki_async_panel.evaluate(
            """node => {
                const pre = node.querySelector('[data-smoke-async-block="mounted"] .markdown-code-block pre');
                return {
                    exists: !!pre,
                    source: pre?.getAttribute('data-highlight-source'),
                    colorSpanCount: pre?.querySelectorAll('code span[style*="color: rgb("]').length ?? 0,
                };
            }"""
        )
        expect(async_initial["exists"], "async shiki block did not mount")
        expect(async_initial["source"] == "raw", f"async shiki block should start raw, got {async_initial['source']}")
        expect(async_initial["colorSpanCount"] == 0, "async shiki block should start without highlighted color spans")

        page.wait_for_timeout(1400)
        async_after = shiki_async_panel.evaluate(
            """node => {
                const pre = node.querySelector('[data-smoke-async-block="mounted"] .markdown-code-block pre');
                return {
                    source: pre?.getAttribute('data-highlight-source'),
                    colorSpanCount: pre?.querySelectorAll('code span[style*="color: rgb("]').length ?? 0,
                };
            }"""
        )
        expect(async_after["source"] == "async", f"async shiki block should finish async-highlighted, got {async_after['source']}")
        expect(async_after["colorSpanCount"] > 0, "async shiki block never produced highlighted color spans")

        theme_toggle = page.locator('[data-smoke-control="theme-toggle"]')
        theme_toggle.click()
        theme_after = wait_for_truthy(
            lambda: (lambda info: info if info["colorSpanCount"] > 0 and info["source"] in ("async", "cache") else None)(
                assistant_panel.locator(".markdown-code-block").first.evaluate(
                    """node => {
                        const pre = node.querySelector('pre');
                        const spans = [...node.querySelectorAll('code span[style*="color: rgb("]')];
                        return {
                            source: pre?.getAttribute('data-highlight-source'),
                            colorSpanCount: spans.length,
                        };
                    }"""
                )
            ) if assistant_panel.locator(".markdown-code-block").count() > 0 else None,
            5.0,
            "theme toggle should retain highlighted code",
        )
        expect(theme_after["colorSpanCount"] > 0, "theme toggle lost shiki color spans")
        expect(theme_after["source"] in ("async", "cache"), f"theme toggle left block unhighlighted: {theme_after['source']}")

        process_summary = process_panel.locator('button[aria-expanded]').first.inner_text()

        long_toggle = long_code_panel.get_by_role("button", name="Show all 32 lines")
        expect(long_toggle.count() == 1, "long code expand button missing")
        before_expand = long_code_panel.evaluate(
            """node => {
                const button = node.querySelector('button[aria-expanded]');
                const container = button?.previousElementSibling;
                const pre = container?.querySelector("pre");
                return {
                    expanded: button?.getAttribute("aria-expanded"),
                    maxHeight: container ? getComputedStyle(container).maxHeight : null,
                    line32Visible: pre?.textContent?.includes("line 32 = 32") ?? false,
                };
            }"""
        )
        long_toggle.click()
        page.wait_for_timeout(200)
        after_expand = long_code_panel.evaluate(
            """node => {
                const button = node.querySelector('button[aria-expanded]');
                const container = button?.previousElementSibling;
                const pre = container?.querySelector("pre");
                return {
                    expanded: button?.getAttribute("aria-expanded"),
                    maxHeight: container ? getComputedStyle(container).maxHeight : null,
                    line32Visible: pre?.textContent?.includes("line 32 = 32") ?? false,
                };
            }"""
        )
        collapse_button = long_code_panel.get_by_role("button", name="Collapse")
        expect(collapse_button.count() == 1, "collapse button missing after expand")
        collapse_button.click()
        page.wait_for_timeout(200)
        after_collapse = long_code_panel.evaluate(
            """node => {
                const button = node.querySelector('button[aria-expanded]');
                const container = button?.previousElementSibling;
                return {
                    expanded: button?.getAttribute("aria-expanded"),
                    maxHeight: container ? getComputedStyle(container).maxHeight : null,
                };
            }"""
        )

        short_code_info = short_code_panel.evaluate(
            """node => ({
                hasExpandButton: !![...node.querySelectorAll('button')].find((button) => button.textContent?.includes('Show all')),
                hasCollapseButton: !![...node.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Collapse'),
                codeVisible: node.textContent?.includes('const shortValue = 7;') ?? false,
            })"""
        )
        expect(not short_code_info["hasExpandButton"], "short code block should not render expand button")
        expect(not short_code_info["hasCollapseButton"], "short code block should not render collapse button")
        expect(short_code_info["codeVisible"], "short code block content missing")

        terminal_info = terminal_panel.evaluate(
            """node => ({
                hasAnsiSpans: node.querySelectorAll("span").length > 3,
                hasExpandButton: !![...node.querySelectorAll("button")].find((button) => button.textContent?.includes("Show all 35 lines")),
                text: node.textContent,
            })"""
        )

        message_view_info = message_view_panel.evaluate(
            """node => {
                const panelText = node.textContent || '';
                const thinkingButton = [...node.querySelectorAll('button[aria-expanded]')]
                    .find((button) => (button.textContent || '').includes('Thinking'));
                const runningBadge = [...node.querySelectorAll('span')]
                    .find((span) => span.textContent?.trim() === 'Running');
                const doneBadge = [...node.querySelectorAll('span')]
                    .find((span) => span.textContent?.trim() === 'Done');
                const expandButton = [...node.querySelectorAll('button')]
                    .find((button) => button.textContent?.includes('Show all 32 lines'));
                const markdownHeader = [...node.querySelectorAll('.markdown-code-block button')]
                    .find((button) => button.textContent?.trim().toLowerCase() == 'markdown');
                const codeContainer = node.querySelector('.markdown-code-block');
                return {
                    hasThinkingHeader: !!thinkingButton || panelText.includes('Thinking'),
                    hasRunningBadge: !!runningBadge,
                    hasDoneBadge: !!doneBadge,
                    hasExpandButton: !!expandButton,
                    hasMarkdownButton: !!markdownHeader,
                    hasProcessPanel: panelText.includes('2 tools') && panelText.includes('1 thought'),
                    codeBlockCount: codeContainer ? codeContainer.querySelectorAll('code').length : 0,
                    hasVisualWidget: node.querySelectorAll('iframe[title="html preview"]').length > 0,
                };
            }"""
        )

        expect(message_view_info["hasThinkingHeader"], "message view thinking header missing")
        expect(message_view_info["hasRunningBadge"], "message view running badge missing")
        expect(message_view_info["hasDoneBadge"], "message view done badge missing")
        expect(message_view_info["hasExpandButton"], "message view long code expand button missing")
        expect(message_view_info["hasMarkdownButton"], "message view markdown copy button missing")
        expect(message_view_info["hasProcessPanel"], "message view process summary missing")
        expect(message_view_info["codeBlockCount"] > 0, "message view code block missing")
        expect(message_view_info["hasVisualWidget"], "message view visual html fence did not render widget preview")

        custom_message_info = custom_message_panel.evaluate(
            """node => {
                const cards = [...node.querySelectorAll('[data-message-surface="custom-card"]')];
                const footer = node.querySelector('[data-message-surface="footer"]');
                const timestamps = node.querySelectorAll('[data-message-surface="timestamp"]');
                return {
                    cardCount: cards.length,
                    hasSubagentAccent: cards.some((card) => card.getAttribute('data-message-accent') === 'subagent'),
                    hasIconRows: node.querySelectorAll('[data-message-surface="custom-icon-row"]').length >= 2,
                    hasFooter: !!footer,
                    hasTimestamp: timestamps.length >= 1,
                    hasBody: node.querySelectorAll('[data-message-surface="custom-body"]').length >= 2,
                    hasBackgroundTaskLabel: node.textContent?.includes('Compound coverage expansion') ?? false,
                    hasSubagentMarkdown: node.textContent?.includes('Updated shared message shell') ?? false,
                };
            }"""
        )
        expect(custom_message_info["cardCount"] >= 2, "custom message cards missing")
        expect(custom_message_info["hasSubagentAccent"], "custom subagent accent missing")
        expect(custom_message_info["hasIconRows"], "custom message icon row missing")
        expect(custom_message_info["hasFooter"], "custom message footer missing")
        expect(custom_message_info["hasTimestamp"], "custom message timestamp missing")
        expect(custom_message_info["hasBody"], "custom message markdown body missing")
        expect(custom_message_info["hasBackgroundTaskLabel"], "custom background task label missing")
        expect(custom_message_info["hasSubagentMarkdown"], "custom subagent markdown content missing")

        file_viewer_preview = file_viewer_panel.evaluate(
            """node => ({
                hasPreviewToggle: !![...node.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Preview'),
                hasRawToggle: !![...node.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Raw'),
                hasLiveBadge: node.textContent?.includes('live') ?? false,
                hasMarkdownHeading: node.textContent?.includes('Smoke File') ?? false,
                hasRenderedParagraph: node.textContent?.includes('validates the real file viewer integration') ?? false,
                hasRenderedCodeBlock: node.querySelectorAll('.markdown-code-block').length > 0,
            })"""
        )
        expect(file_viewer_preview["hasPreviewToggle"], "file viewer preview toggle missing")
        expect(file_viewer_preview["hasRawToggle"], "file viewer raw toggle missing")
        expect(file_viewer_preview["hasLiveBadge"], "file viewer live indicator missing")
        expect(file_viewer_preview["hasMarkdownHeading"], "file viewer markdown heading missing")
        expect(file_viewer_preview["hasRenderedParagraph"], "file viewer markdown preview text missing")
        expect(file_viewer_preview["hasRenderedCodeBlock"], "file viewer markdown preview code block missing")

        file_viewer_panel.get_by_role("button", name="Raw").click()
        page.wait_for_timeout(250)
        file_viewer_raw = file_viewer_panel.evaluate(
            """node => ({
                hasCopyButton: !![...node.querySelectorAll('button')].find((button) => button.textContent?.trim().toLowerCase() === 'copy'),
                hasPlaintextHeader: (node.textContent?.includes('markdown') ?? false) && (node.textContent?.includes('lines') ?? false),
                hasSourceCode: node.textContent?.includes('export const smokeValue = 42;') ?? false,
                hasLineNumberOne: node.textContent?.includes('1') ?? false,
            })"""
        )
        expect(file_viewer_raw["hasCopyButton"], "file viewer raw copy button missing")
        expect(file_viewer_raw["hasPlaintextHeader"], "file viewer raw code header missing")
        expect(file_viewer_raw["hasSourceCode"], "file viewer raw source missing")

        basic_clipboard_case = clipboard_mock_panel.locator('[data-smoke-clipboard-case="basic"]')
        edge_clipboard_case = clipboard_mock_panel.locator('[data-smoke-clipboard-case="edge"]')
        no_lang_clipboard_case = clipboard_mock_panel.locator('[data-smoke-clipboard-case="no-lang"]')

        code_buttons_before = basic_clipboard_case.locator(".markdown-code-block").first.evaluate(
            """node => {
                const labels = [...node.querySelectorAll('button')].map((button) => button.textContent?.trim().toLowerCase());
                return {
                    labels,
                    markdownLabel: labels.find((label) => label === 'markdown') || null,
                    copyLabel: labels.find((label) => label == 'copy') || null,
                };
            }"""
        )
        expect(code_buttons_before["markdownLabel"] == "markdown", "markdown button initial label missing")
        expect(code_buttons_before["copyLabel"] == "copy", "copy button initial label missing")

        clipboard_buttons = basic_clipboard_case.locator(".markdown-code-block").first.locator("button")
        clipboard_buttons.nth(0).click()
        page.wait_for_timeout(150)
        code_buttons_after_markdown = basic_clipboard_case.locator(".markdown-code-block").first.evaluate(
            """node => {
                const labels = [...node.querySelectorAll('button')].map((button) => button.textContent?.trim().toLowerCase());
                return {
                    labels,
                    markdownActive: labels.includes('md copied'),
                    copyStillIdle: labels.includes('copy'),
                };
            }"""
        )
        clipboard_markdown_value = page.evaluate(
            """() => (window.__smokeClipboardLast ?? "")"""
        )
        expect(code_buttons_after_markdown["markdownActive"], "markdown button did not enter copied state")
        expect(code_buttons_after_markdown["copyStillIdle"], "copy button should remain idle after markdown copy")
        expect(clipboard_markdown_value == "```ts\nconst clipboardProbe = true;\n```", "markdown copy should include fenced code")

        clipboard_buttons.nth(1).click()
        page.wait_for_timeout(150)
        code_buttons_after_copy = basic_clipboard_case.locator(".markdown-code-block").first.evaluate(
            """node => {
                const labels = [...node.querySelectorAll('button')].map((button) => button.textContent?.trim().toLowerCase());
                return {
                    copyActive: labels.includes('copied'),
                    markdownStillActive: labels.includes('md copied'),
                };
            }"""
        )
        clipboard_copy_value = page.evaluate(
            """() => (window.__smokeClipboardLast ?? "")"""
        )
        expect(code_buttons_after_copy["copyActive"], "copy button did not enter copied state")
        expect(code_buttons_after_copy["markdownStillActive"], "markdown button state should not be cleared by copy button")
        expect(clipboard_copy_value == "const clipboardProbe = true;", "plain copy should exclude markdown fence")

        edge_buttons = edge_clipboard_case.locator(".markdown-code-block").first.locator("button")
        edge_buttons.nth(0).click()
        page.wait_for_timeout(150)
        edge_markdown_value = page.evaluate(
            """() => (window.__smokeClipboardLast ?? "")"""
        )
        edge_buttons.nth(1).click()
        page.wait_for_timeout(150)
        edge_plain_value = page.evaluate(
            """() => (window.__smokeClipboardLast ?? "")"""
        )
        expect(edge_markdown_value == "````\nline with ``` inside\n````", "markdown copy should promote fence length when code contains triple backticks")
        expect(edge_plain_value == "line with ``` inside", "plain copy should preserve raw code for fence edge case")

        no_lang_buttons = no_lang_clipboard_case.locator(".markdown-code-block").first.locator("button")
        no_lang_buttons.nth(0).click()
        page.wait_for_timeout(150)
        no_lang_markdown_value = page.evaluate(
            """() => (window.__smokeClipboardLast ?? "")"""
        )
        no_lang_buttons.nth(1).click()
        page.wait_for_timeout(150)
        no_lang_plain_value = page.evaluate(
            """() => (window.__smokeClipboardLast ?? "")"""
        )
        expect(no_lang_markdown_value == "```\nconst unlabeledFence = true;\n```", "markdown copy without language should not include undefined or extra language text")
        expect(no_lang_plain_value == "const unlabeledFence = true;", "plain copy without language should preserve raw code")

        local_link = local_paths_panel.get_by_role("link", name="Open plan")
        local_link.click()
        page.wait_for_timeout(150)
        local_paths_info = local_paths_panel.evaluate(
            """node => {
                const opened = node.querySelector('[data-smoke-local-opened]')?.getAttribute('data-smoke-local-opened') || '';
                const gallery = node.querySelector('.report-image-gallery');
                const imageSrcs = [...(gallery?.querySelectorAll('img') ?? [])].map((img) => img.getAttribute('src'));
                const imageHrefs = [...(gallery?.querySelectorAll('a[href]') ?? [])].map((link) => link.getAttribute('href'));
                const captions = [...(gallery?.querySelectorAll('figcaption') ?? [])].map((caption) => caption.textContent?.trim()).filter(Boolean);
                return {
                    opened,
                    hasGallery: !!gallery,
                    imageCount: imageSrcs.length,
                    imageSrcs,
                    imageHrefs,
                    captions,
                };
            }"""
        )
        expect(local_paths_info["opened"].endswith("/docs/generative-ui-upgrade-plan.md"), "local markdown link should resolve and call onOpenLocalFile")
        expect(local_paths_info["hasGallery"], "local image markdown should be converted into gallery")
        expect(local_paths_info["imageCount"] == 2, "local gallery should contain two images")
        expect(all(isinstance(src, str) and src.startswith("/api/files/") for src in local_paths_info["imageSrcs"]), "local gallery images should resolve to /api/files paths")
        expect(all(isinstance(href, str) and href.startswith("/api/files/") for href in local_paths_info["imageHrefs"]), "local gallery image links should resolve to /api/files paths")
        expect("Local file asset" in local_paths_info["captions"], "local gallery first caption missing")
        expect("Local globe asset" in local_paths_info["captions"], "local gallery second caption missing")

        cjk_info = cjk_panel.evaluate(
            """node => {
                const link = node.querySelector('a[href]');
                return {
                    href: link?.getAttribute('href') ?? '',
                    text: link?.textContent ?? '',
                    fullText: node.textContent ?? '',
                };
            }"""
        )
        expect(cjk_info["href"] in ("https://example.com", "https://example.com/"), "CJK streamdown link href should remain the URL without trailing punctuation")
        expect(cjk_info["text"] == "https://example.com", "CJK streamdown link text should exclude trailing punctuation")
        expect("，后面还有中文句子。" in cjk_info["fullText"], "CJK trailing punctuation/content should remain outside the link")

        local_preview_info = local_preview_paths_panel.evaluate(
            """node => ({
                imageCount: node.querySelectorAll('img').length,
                imageAlts: [...node.querySelectorAll('img')].map((img) => img.getAttribute('alt')),
                imageSrcs: [...node.querySelectorAll('img')].map((img) => img.getAttribute('src')),
            })"""
        )
        expect(local_preview_info["imageCount"] == 2, "local preview message should render two local image previews")
        expect(all(isinstance(src, str) and src.startswith("/api/files/") for src in local_preview_info["imageSrcs"]), "local preview images should resolve to /api/files paths")

        message_view_image_info = message_view_panel.evaluate(
            """node => {
                const markdownImageLink = node.querySelector('a[href^="/api/files/"] img');
                const markdownImageAnchor = markdownImageLink?.closest('a[href]');
                return {
                    hasMarkdownImageLink: !!markdownImageAnchor,
                    markdownImageHref: markdownImageAnchor?.getAttribute('href') ?? '',
                };
            }"""
        )
        expect(message_view_image_info["hasMarkdownImageLink"], "assistant markdown image should be clickable in MessageView")
        expect(message_view_image_info["markdownImageHref"].startswith("/api/files/"), "assistant markdown image should resolve relative path via cwd")

        user_image_info = user_image_message_panel.evaluate(
            """node => {
                const imageAnchor = node.querySelector('a[href] img');
                const anchor = imageAnchor?.closest('a[href]');
                return {
                    hasUserImageLink: !!anchor,
                    userImageHref: anchor?.getAttribute('href') ?? '',
                };
            }"""
        )
        expect(user_image_info["hasUserImageLink"], "user message image should be clickable")
        expect(user_image_info["userImageHref"].startswith("data:image/"), "user message image link should open the image source directly")

        reduced_motion_toggle = page.locator('[data-smoke-control="reduced-motion-toggle"]')
        reduced_motion_toggle.click()
        reduced_motion_info = wait_for_truthy(
            lambda: (lambda info: info if info["textAnimation"] in ("none", "") and (not info["textTransparent"]) and info["surfaceAnimation"] in ("none", "") else None)(
                page.evaluate(
                    """() => {
                        const textRoot = document.querySelector('[data-smoke="text-shimmer"]');
                        const textSpan = textRoot?.querySelector('span');
                        const surfaceRoot = document.querySelector('[data-smoke="surface-shimmer"]');
                        const surfaceDiv = surfaceRoot?.querySelector('div > div') ?? surfaceRoot?.querySelector('div');
                        const textStyle = textSpan ? window.getComputedStyle(textSpan) : null;
                        const surfaceStyle = surfaceDiv ? window.getComputedStyle(surfaceDiv) : null;
                        return {
                            textAnimation: textStyle?.animationName ?? '',
                            textTransparent: textStyle?.webkitTextFillColor === 'transparent',
                            surfaceAnimation: surfaceStyle?.animationName ?? '',
                        };
                    }"""
                )
            ),
            3.0,
            "reduced motion should disable shimmer animation",
        )
        expect(reduced_motion_info["textAnimation"] in ("none", ""), "text shimmer should stop animating under reduced motion")
        expect(not reduced_motion_info["textTransparent"], "text shimmer should fall back to visible text under reduced motion")
        expect(reduced_motion_info["surfaceAnimation"] in ("none", ""), "surface shimmer should stop animating under reduced motion")

        widget_no_shimmer_info = widget_no_shimmer_panel.evaluate(
            """node => ({
                hasWidgetIframe: node.querySelectorAll('iframe[title="Local Widget"]').length > 0,
                hasWidgetShimmer: node.querySelectorAll('.widget-shimmer').length > 0,
                hasWidgetText: node.textContent?.includes('Local widget without CDN') ?? false,
            })"""
        )
        expect(widget_no_shimmer_info["hasWidgetIframe"], "non-CDN widget iframe missing")
        expect(not widget_no_shimmer_info["hasWidgetShimmer"], "non-CDN widget should not show shimmer overlay")

        report_update_info = report_update_panel.evaluate(
            """node => ({
                hasUpdatedLabel: node.textContent?.includes('Analysis report updated') ?? false,
                leakedFenceText: node.textContent?.includes('analysis-report-update') ?? false,
                leakedJsonKey: node.textContent?.includes('Smoke validation') ?? false,
            })"""
        )
        expect(report_update_info["hasUpdatedLabel"], "report update placeholder missing")
        expect(not report_update_info["leakedFenceText"], "report update fence text should be stripped")
        expect(not report_update_info["leakedJsonKey"], "report update JSON should not leak into rendered message")

        tool_result_info = tool_result_panel.evaluate(
            """node => ({
                hasAnsiSpans: node.querySelectorAll("span").length > 3,
                hasExpandButton: !![...node.querySelectorAll("button")].find((button) => button.textContent?.includes("Show all 35 lines")),
                text: node.textContent,
            })"""
        )

        expect(code_highlight["blockCount"] > 0, "assistant code block missing")
        expect(code_highlight["spanCount"] > 0, "assistant code spans missing")
        expect(code_highlight["colorSpanCount"] > 0, "assistant code was not Shiki-highlighted")
        expect(code_highlight["hasCopyButton"], "copy button missing on markdown code block")
        expect(code_highlight["hasMarkdownButton"], "markdown copy button missing on markdown code block")
        expect(streamdown_streaming_code["source"] == "raw", f"streaming streamdown code should stay raw, got {streamdown_streaming_code['source']}")
        expect(streamdown_streaming_code["colorSpanCount"] == 0, "streaming streamdown code should not be Shiki-highlighted yet")

        expect(mermaid_info["nodeCount"] >= 4, f"unexpected mermaid node count: {mermaid_info['nodeCount']}")
        expect("User" in mermaid_info["labels"], "mermaid label User missing")
        expect("Streamdown" in mermaid_info["labels"], "mermaid label Streamdown missing")
        expect("Shiki" in mermaid_info["labels"], "mermaid label Shiki missing")

        expect(widget_info["has_widget_label"], "widget inner label missing")
        expect(widget_info["has_a"] and widget_info["has_b"] and widget_info["has_c"], "widget cards A/B/C missing")

        expect(gallery_info["itemCount"] == 2, f"unexpected gallery item count: {gallery_info['itemCount']}")
        expect("Alpha card" in gallery_info["altTexts"], "gallery alt text Alpha card missing")
        expect("Beta trend" in gallery_info["altTexts"], "gallery alt text Beta trend missing")
        expect(any("Inline SVG gallery item" == caption for caption in gallery_info["captions"]), "gallery caption 1 missing")
        expect(any("Second inline gallery item" == caption for caption in gallery_info["captions"]), "gallery caption 2 missing")

        expect("7 tools" in process_summary.lower(), "process panel summary missing tool count")
        expect("1 thought" in process_summary.lower(), "process panel summary missing thought count")

        expect(before_expand["expanded"] == "false", "long code block should start collapsed")
        expect(after_expand["expanded"] == "true", "long code block did not expand")
        expect(after_expand["line32Visible"], "expanded long code block missing last line")
        expect(after_collapse["expanded"] == "false", "long code block did not collapse again")
        expect(before_expand["maxHeight"] != after_expand["maxHeight"], "long code max-height did not change on expand")

        expect(terminal_info["hasAnsiSpans"], "terminal output did not render ANSI spans")
        expect(terminal_info["hasExpandButton"], "terminal output expand button missing")
        expect("PASS" in terminal_info["text"], "terminal output missing PASS")
        expect("ERR" in terminal_info["text"], "terminal output missing ERR")

        expect(tool_result_info["hasAnsiSpans"], "tool result preview did not render ANSI spans")
        expect(tool_result_info["hasExpandButton"], "tool result preview expand button missing")
        expect("WARN" in tool_result_info["text"], "tool result preview missing WARN")
        expect(not any("WASM" in message or "[Shiki] highlight failed" in message for message in console_messages), "unexpected WASM or Shiki console error")

        checks = {
            "title": page.locator("h1").first.inner_text(),
            "has_mermaid_svg": page.locator(".mermaid-diagram svg").count() > 0,
            "has_widget_iframe": page.locator('iframe[title="Smoke Widget"]').count() > 0,
            "has_report_gallery": page.locator(".report-image-gallery").count() > 0,
            "has_running_badge": page.locator("text=Running").count() > 0,
            "has_done_badge": page.locator("text=Done").count() > 0,
            "has_error_badge": page.locator("text=Error").count() > 0,
            "has_shiki_highlighting": code_highlight["colorSpanCount"] > 0,
            "streamdown_streaming_code_raw": streamdown_streaming_code["source"] == "raw" and streamdown_streaming_code["colorSpanCount"] == 0,
            "mermaid_node_count": mermaid_info["nodeCount"],
            "widget_has_cards": widget_info["has_a"] and widget_info["has_b"] and widget_info["has_c"],
            "gallery_item_count": gallery_info["itemCount"],
            "long_code_toggle_count": page.locator("text=Show all 32 lines").count(),
            "long_code_expand_works": before_expand["expanded"] == "false" and after_expand["expanded"] == "true" and after_expand["line32Visible"],
            "ansi_pass_visible": page.locator("text=PASS").count() > 0,
            "terminal_expand_button": terminal_info["hasExpandButton"],
            "tool_result_expand_button": tool_result_info["hasExpandButton"],
            "message_view_integrated": message_view_info["hasThinkingHeader"] and message_view_info["hasRunningBadge"] and message_view_info["hasDoneBadge"],
            "message_view_visual_code_widget": message_view_info["hasVisualWidget"],
            "custom_message_compound_surface": custom_message_info["cardCount"] >= 2 and custom_message_info["hasSubagentAccent"] and custom_message_info["hasIconRows"] and custom_message_info["hasFooter"] and custom_message_info["hasTimestamp"] and custom_message_info["hasBody"],
            "svg_visual_code_widget": svg_visual_info["hasSvgIframe"],
            "compound_components_independent": compound_info["codeExpanded"] and compound_info["hasThinkingHeader"] and compound_info["hasToolHeader"] and compound_info["hasToolBadge"] and compound_expanded["thinkingContent"] and compound_expanded["toolOutput"] and compound_expanded["documentToolbar"] and compound_expanded["documentContent"] and document_loading_info["hasLoadingLabel"] and document_error_info["hasErrorLabel"],
            "file_viewer_preview_integrated": file_viewer_preview["hasRenderedParagraph"] and file_viewer_preview["hasRenderedCodeBlock"],
            "file_viewer_raw_integrated": file_viewer_raw["hasCopyButton"] and file_viewer_raw["hasSourceCode"],
            "has_math_rendering": page.locator(".katex").count() > 0,
            "report_update_placeholder": report_update_info["hasUpdatedLabel"] and not report_update_info["leakedFenceText"] and not report_update_info["leakedJsonKey"],
            "shimmer_running_title": shimmer_info["runningTitleShimmer"],
            "shimmer_thinking_title": shimmer_info["thinkingShimmer"],
            "shimmer_widget_surface": shimmer_info["widgetSurfaceShimmer"],
            "shimmer_done_title_cleared": not shimmer_info["doneTitleShimmer"],
            "reduced_motion_disables_shimmer": reduced_motion_info["textAnimation"] in ("none", "") and (not reduced_motion_info["textTransparent"]) and reduced_motion_info["surfaceAnimation"] in ("none", ""),
            "short_code_not_collapsed": (not short_code_info["hasExpandButton"]) and (not short_code_info["hasCollapseButton"]) and short_code_info["codeVisible"],
            "copy_buttons_independent": code_buttons_after_markdown["markdownActive"] and code_buttons_after_markdown["copyStillIdle"] and code_buttons_after_copy["copyActive"] and code_buttons_after_copy["markdownStillActive"],
            "markdown_copy_has_fence": clipboard_markdown_value == "```ts\nconst clipboardProbe = true;\n```",
            "plain_copy_has_no_fence": clipboard_copy_value == "const clipboardProbe = true;",
            "markdown_copy_promotes_fence": edge_markdown_value == "````\nline with ``` inside\n````",
            "plain_copy_preserves_backticks": edge_plain_value == "line with ``` inside",
            "markdown_copy_no_language": no_lang_markdown_value == "```\nconst unlabeledFence = true;\n```",
            "plain_copy_no_language": no_lang_plain_value == "const unlabeledFence = true;",
            "local_markdown_link_opens_file": local_paths_info["opened"].endswith("/docs/generative-ui-upgrade-plan.md"),
            "local_image_gallery_resolves_api_paths": local_paths_info["hasGallery"] and local_paths_info["imageCount"] == 2 and all(isinstance(src, str) and src.startswith("/api/files/") for src in local_paths_info["imageSrcs"]) and all(isinstance(href, str) and href.startswith("/api/files/") for href in local_paths_info["imageHrefs"]),
            "cjk_link_boundary_preserved": cjk_info["href"] in ("https://example.com", "https://example.com/") and cjk_info["text"] == "https://example.com" and "，后面还有中文句子。" in cjk_info["fullText"],
            "local_preview_paths_render_images": local_preview_info["imageCount"] == 2 and all(isinstance(src, str) and src.startswith("/api/files/") for src in local_preview_info["imageSrcs"]),
            "message_view_markdown_image_clickable": message_view_image_info["hasMarkdownImageLink"] and message_view_image_info["markdownImageHref"].startswith("/api/files/"),
            "user_message_image_clickable": user_image_info["hasUserImageLink"] and user_image_info["userImageHref"].startswith("data:image/"),
            "non_cdn_widget_has_no_shimmer": widget_no_shimmer_info["hasWidgetIframe"] and (not widget_no_shimmer_info["hasWidgetShimmer"]),
            "shiki_cache_hit": shiki_cache_info["cachedSource"] == "cache" and shiki_cache_info["cachedHasColorSpans"],
            "shiki_async_progressive": async_initial["source"] == "raw" and async_initial["colorSpanCount"] == 0 and async_after["source"] == "async" and async_after["colorSpanCount"] > 0,
            "shiki_unknown_language_fallback": shiki_fallback_info["highlightSource"] == "raw" and shiki_fallback_info["hasPlainText"] and shiki_fallback_info["colorSpanCount"] == 0,
            "shiki_theme_toggle_retains_highlight": theme_after["colorSpanCount"] > 0 and theme_after["source"] in ("async", "cache"),
            "no_shiki_wasm_console_error": not any("WASM" in message or "[Shiki] highlight failed" in message for message in console_messages),
        }

        page.screenshot(path=screenshot_path, full_page=True)
        browser.close()

    print(json.dumps({
        "screenshot": screenshot_path,
        "checks": checks,
    }, ensure_ascii=False, indent=2))

    return 0


if __name__ == "__main__":
    sys.exit(main())
