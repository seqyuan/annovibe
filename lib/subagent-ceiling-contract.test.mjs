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

test("the installed pi-subagents really intersects the child's tools with the ceiling", async (t) => {
  const { getPiSubagentsStatus } = await import("./subagents.ts");
  const status = getPiSubagentsStatus();
  const specifier = status.installed ? resolveToolPlanSpecifier(status.packagePath) : null;
  if (!status.installed || !specifier) {
    t.skip(`pi-subagents is not installed here (${status.version ?? "absent"})`);
    return;
  }

  let resolvePiLaunchToolPlan;
  try {
    const loaded = await import(pathToFileURL(specifier).href);
    resolvePiLaunchToolPlan = loaded.resolvePiLaunchToolPlan;
  } catch (error) {
    t.skip(`pi-subagents bundle did not load (${error instanceof Error ? error.message : String(error)})`);
    return;
  }
  assert.equal(typeof resolvePiLaunchToolPlan, "function", `${specifier} must export resolvePiLaunchToolPlan`);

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
