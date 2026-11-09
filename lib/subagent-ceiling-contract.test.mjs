import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

/**
 * The capability ceiling's **real** effect point, measured against the installed
 * `pi-subagents` — from `npm test`, with no Next build and no running server.
 *
 * Why this file exists (`docs/tech-debt.md` §23 item 4):
 *
 * Everything else we assert about the ceiling is about *our* side of the contract —
 * `buildSubagentCeiling()` sorts a list, `subagentCeilingSnapshot()` counts it,
 * `sanitizeCeilingReason()` drops paths. None of that can see the thing that
 * actually decides a child's tools: `resolvePiLaunchToolPlan()`, which intersects
 * the agent's declared `tools` with the registered ceiling. Until this file
 * existed, that assertion lived only in a one-off probe (`docs/plans/…`, audit
 * R8-F4), so a pi-subagents upgrade that renamed or ignored the field would have
 * failed **open** — children keep `bash` — with every gate in this repo green.
 *
 * Two consequences the probe established and this test pins:
 *
 * 1. `allowedTools` is an allow-list, so `["read"]` leaves `read` and removes
 *    `bash` / `grep` (`capabilityAudit.removedTools`);
 * 2. `allowedTools: []` is meaningful, **not** "unset": it removes *every* tool.
 *    Omitting the field would mean "no restriction" — the exact bug the feature
 *    exists to prevent — so the two must not be confused.
 *
 * Guarded on the package being installed: CI does not install pi-subagents into
 * the repo, and a ceiling contract is not something to fail a build over when the
 * dependency is simply absent. The loader mirrors
 * `resolveCeilingModuleSpecifier()` (`lib/subagent-ceiling-runtime.ts`): the
 * package's own `exports` map first, published `bundle/` path as the fallback.
 */

const SUBPATH = "pi-subagents/child-tool-plan";

/** Resolve `pi-subagents/child-tool-plan` to a file, or `null` when it is not installed. */
function resolveToolPlanSpecifier(packagePath) {
  if (!packagePath) return null;
  try {
    const requireFromPackage = createRequire(join(packagePath, "package.json"));
    const resolved = requireFromPackage.resolve(SUBPATH);
    if (resolved) return resolved;
  } catch {
    // Fall through to the published bundle path.
  }
  try {
    const requireFromPackage = createRequire(join(packagePath, "package.json"));
    requireFromPackage.resolve(join(packagePath, "package.json"));
  } catch {
    return null;
  }
  return join(packagePath, "bundle", "child-tool-plan.js");
}

/**
 * Load the installed package's real `resolvePiLaunchToolPlan()`, or `null` (the
 * caller skips). One loader for every assertion in this file so "installed?",
 * "bundle loads?" and "exports the function?" have a single answer.
 */
async function loadInstalledToolPlan(t) {
  const { getPiSubagentsStatus } = await import("./subagents.ts");
  const status = getPiSubagentsStatus();
  const specifier = status.installed ? resolveToolPlanSpecifier(status.packagePath) : null;
  if (!status.installed || !specifier) {
    t.skip(`pi-subagents is not installed here (${status.version ?? "absent"})`);
    return null;
  }

  let resolvePiLaunchToolPlan;
  try {
    const loaded = await import(pathToFileURL(specifier).href);
    resolvePiLaunchToolPlan = loaded.resolvePiLaunchToolPlan;
  } catch (error) {
    t.skip(`pi-subagents bundle did not load (${error instanceof Error ? error.message : String(error)})`);
    return null;
  }
  assert.equal(typeof resolvePiLaunchToolPlan, "function", `${specifier} must export resolvePiLaunchToolPlan`);
  return resolvePiLaunchToolPlan;
}

test("the installed pi-subagents really intersects the child's tools with the ceiling", async (t) => {
  const resolvePiLaunchToolPlan = await loadInstalledToolPlan(t);
  if (!resolvePiLaunchToolPlan) return;

  // The shape our box registers: `buildSubagentCeiling()` output plus the envelope
  // pi-subagents' registry adds (`version` / `sources`).
  const ceiling = { allowedTools: ["read"], denyExtensions: false, sources: ["test"], version: 1 };
  const plan = resolvePiLaunchToolPlan({ tools: ["bash", "read", "grep"], capabilityCeiling: ceiling });

  assert.ok(plan.capabilityAudit, "a ceiling must produce an audit");
  assert.deepEqual(plan.capabilityAudit.effectiveTools, ["read"], "the child may only keep what the parent allowed");
  assert.ok(plan.capabilityAudit.removedTools.includes("bash"), "bash must be removed by the ceiling");
  assert.deepEqual(plan.effectiveToolAllowlist, ["read"], "the launch plan itself carries the intersected list");
  assert.equal(plan.explicitToolAllowlist, true, "a ceiling makes the tool list explicit, not ambient");
  assert.equal(plan.capabilityAudit.ceiling.version, 1);
  assert.deepEqual(plan.capabilityAudit.ceiling.sources, ["test"]);

  // `[]` is meaningful: every tool is removed, nothing is "unrestricted".
  const emptyPlan = resolvePiLaunchToolPlan({
    tools: ["bash", "read", "grep"],
    capabilityCeiling: { allowedTools: [], denyExtensions: false, sources: ["test"], version: 1 },
  });
  assert.deepEqual(emptyPlan.capabilityAudit.effectiveTools, []);
  assert.deepEqual(emptyPlan.effectiveToolAllowlist, []);
  assert.deepEqual(
    [...emptyPlan.capabilityAudit.removedTools].sort(),
    ["bash", "grep", "read"],
    "an empty allow-list removes everything (it is not 'no restriction')",
  );

  // The negative control this file's whole argument rests on: with no ceiling the
  // same call keeps every tool. Without it, the assertions above would still pass
  // if `resolvePiLaunchToolPlan()` simply returned `tools` unchanged.
  const barePlan = resolvePiLaunchToolPlan({ tools: ["bash", "read", "grep"] });
  assert.deepEqual(barePlan.effectiveToolAllowlist, ["bash", "read", "grep"]);
  assert.equal(barePlan.capabilityAudit, undefined, "no ceiling → no audit, so 'enforced' cannot be claimed");
});

/**
 * `mcp:` selectors — **measured**, because the debt entry said the opposite.
 *
 * `docs/tech-debt.md` §23 item 6 asserted "`mcp:` selectors are not constrained by
 * `allowedTools`; only `denyExtensions` can stop them". The installed
 * `pi-subagents@0.84.0` says otherwise — `child-tool-plan.js` filters
 * `resolvedMcpSelections` through the same `allowedToolSet` that filters builtin
 * tools:
 *
 *   effectiveMcpSelections = resolvedMcpSelections.filter(selection => !allowedToolSet
 *     || allowedToolSet.has(selection.name) || isLegacyUnderscoreMcpToolAllowed(...))
 *
 * These four groups are that claim's falsification, on the real function, with the
 * builtin-MCP input shape (fully hermetic: no mcp.json, no cache, no network — the
 * package's `builtinMcpTools` path takes selections as they were already resolved
 * by pi).
 *
 * What `allowedTools` still cannot reach: an MCP server that an **ambient
 * extension** registers for the child. That is a *different* mechanism (and the
 * reason `denyExtensions` exists — see §23 item 2), not a hole in the selector
 * filter. Do not re-file the selector path as a gap on the strength of item 6.
 *
 * One upstream loose end, measured with an adapter-path fixture (an on-disk
 * `mcp-cache.json` + `.mcp.json`, so it is **not** pinned here — its config hash is
 * computed by an unexported upstream function): `isLegacyUnderscoreMcpToolAllowed`
 * admits a pre-#1685 underscore spelling. `allowedTools: ["demo_server_query"]`
 * licenses a selection named `demo-server_query`. It is not an escape hatch — that
 * underscore spelling has to be *in* the ceiling already — but it is an
 * over-admission on the adapter path. The same call filters it out as soon as a
 * real selection owns the underscore name (`resolvedMcpNames.has(...)` guard), and
 * on the builtin (`mcp__*`) path the alias cannot fire at all, because `builtinMcp`
 * leaves `legacyMcpNameCounts` empty.
 */
test("mcp: selectors are filtered by allowedTools (they are not a ceiling dead end)", async (t) => {
  const resolvePiLaunchToolPlan = await loadInstalledToolPlan(t);
  if (!resolvePiLaunchToolPlan) return;

  // The shape pi-subagents hands the plan when the parent picked `mcp:demo/query`.
  const selection = { name: "mcp__demo__query", selector: "demo/query" };
  const ceiling = (allowedTools, extra = {}) => ({
    allowedTools,
    denyExtensions: false,
    sources: ["test"],
    version: 1,
    ...extra,
  });
  const planFor = (options) =>
    resolvePiLaunchToolPlan({ tools: ["bash", "read"], builtinMcpTools: [selection], ...options });

  // 1) Not in the ceiling → the child does not get it, and the audit names it.
  const withoutIt = planFor({ capabilityCeiling: ceiling(["read"]) });
  assert.deepEqual(withoutIt.effectiveMcpTools, [], "an MCP selector the parent did not allow must not survive");
  assert.deepEqual(withoutIt.builtinMcpTools, [], "the launch plan's builtin MCP list is what the child receives");
  assert.deepEqual(withoutIt.effectiveToolAllowlist, ["read"]);
  assert.ok(
    withoutIt.capabilityAudit.removedTools.includes(selection.name),
    "the removed MCP tool has to show up in removedTools, or the audit hides the drop",
  );

  // 2) Named in the ceiling → kept (the filter is not just "drop every mcp tool").
  const withIt = planFor({ capabilityCeiling: ceiling(["mcp__demo__query", "read"]) });
  assert.deepEqual(withIt.effectiveMcpTools, [selection.name]);
  // Order is the plan's own: declared builtin tools first, then the MCP tools.
  assert.deepEqual(withIt.effectiveToolAllowlist, ["read", "mcp__demo__query"]);
  assert.deepEqual(withIt.capabilityAudit.removedTools, ["bash"]);

  // 3) Negative control: no ceiling → kept, and no audit to read.
  const bare = planFor({});
  assert.deepEqual(bare.effectiveMcpTools, [selection.name]);
  assert.deepEqual(bare.effectiveToolAllowlist, ["bash", "read", "mcp__demo__query"]);
  assert.equal(bare.capabilityAudit, undefined);

  // 4) `denyExtensions: true` does clear it — but as a *second*, independent switch,
  //    not as the only one (see 1). It also reports what it cut, plus every
  //    extension-ish input on the call.
  const denied = resolvePiLaunchToolPlan({
    tools: ["bash", "read", "/ext/tool.js"],
    builtinMcpTools: [selection],
    extensions: ["/ext/one.js"],
    subagentOnlyExtensions: ["/ext/two.js"],
    capabilityCeiling: ceiling(["read"], { denyExtensions: true }),
  });
  assert.deepEqual(denied.effectiveMcpTools, []);
  assert.deepEqual(denied.effectiveToolAllowlist, ["read"]);
  assert.equal(denied.capabilityAudit.extensionsDenied, true);
  assert.equal(denied.capabilityAudit.removedExtensionCount, 3, "1 tool-path + 1 extensions + 1 subagentOnly");
  assert.deepEqual(denied.configuredExtensions, []);
  // Runtime extensions are still wired (the child runtime itself), so the argument
  // list is not empty — "extensions denied" is about *inherited* extensions only.
  assert.ok(denied.extensionArgs.length > 0);
});
