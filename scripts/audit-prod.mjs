#!/usr/bin/env node
/**
 * Production dependency audit with a narrow, documented allowlist.
 *
 * `npm audit --omit=dev --audit-level=low` fails on ANY advisory in the shipped
 * dependency tree. That is the right default, but a transitivity-only advisory
 * with **no fix available** turns every push red until the upstream package
 * ships a bump — even though nothing in this repo can resolve it.
 *
 * Rather than lowering the severity threshold (which would silently accept
 * every future moderate finding), this script keeps the gate at "any advisory
 * fails" and exempts individual advisory IDs here. Every entry needs a reason
 * and a review date; delete it once the dependency is upgraded.
 *
 * Usage: node scripts/audit-prod.mjs
 */

import { execFileSync } from "node:child_process";

/**
 * Advisories accepted for now — one dated entry (cross-spawn, see below).
 *
 * The minimatch entry (GHSA-G3HV-75WG-M249) was deleted when the pi SDK 1.7.0
 * upgrade landed; `lib/sdk-pin.test.mjs` fails if THAT one comes back. Add an
 * entry only when the dependency is transitive and no acceptable fix exists
 * (a "fix" that downgrades the exact-pinned SDK is not a fix), with a reason
 * and a re-review trigger; lower this list by upgrading, never by relaxing
 * the gate.
 */
const ALLOWED_ADVISORIES = new Map([
  [
    "GHSA-GHV9-86VM-4V8M",
    "cross-spawn < 7.1.0 Windows batch-file command injection, pinned at exactly 7.0.6 by "
    + "@earendil-works/pi-coding-agent 1.7.0 and pi-mcp (transitive; the SDK's exact pin forbids a "
    + "normal bump). npm's only computed fix is a BREAKING downgrade to pi-coding-agent 0.75.3, "
    + "which violates the three-package exact-pin invariant (lib/sdk-pin.test.mjs). Attack surface "
    + "is Windows .bat/.cmd spawning; deployments here are Linux, where the path is unreachable. "
    + "RE-REVIEW TRIGGER: delete this entry when the pi SDK pins cross-spawn >= 7.1.0 (or a "
    + "top-level override to 7.1.x is measured against the SDK's spawn paths). Added 2026-12-01, "
    + "docs/tech-debt.md §51.",
  ],
]);

const SEVERITY_ORDER = ["info", "low", "moderate", "high", "critical"];

function runAudit() {
  try {
    // npm exits non-zero when it finds anything; we want the JSON either way.
    return execFileSync("npm", ["audit", "--omit=dev", "--json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (error) {
    // execFileSync puts stdout on the error object for a non-zero exit.
    const stdout = typeof error?.stdout === "string" ? error.stdout : "";
    if (stdout.trim()) return stdout;
    throw error;
  }
}

/** Collect advisories (the `via` entries that are objects, not package names). */
function collectAdvisories(report) {
  const advisories = new Map();
  for (const [packageName, vulnerability] of Object.entries(report.vulnerabilities ?? {})) {
    for (const via of vulnerability.via ?? []) {
      if (!via || typeof via !== "object") continue;
      const id = advisoryId(via.url);
      if (!id) continue;
      const entry = advisories.get(id) ?? {
        id,
        title: via.title ?? "",
        severity: via.severity ?? "unknown",
        url: via.url ?? "",
        packages: new Set(),
        fixes: new Map(),
      };
      entry.packages.add(packageName);
      // npm's own verdict on how this package could be fixed. Kept per package
      // because an advisory can reach several of them with different answers.
      entry.fixes.set(packageName, describeFix(vulnerability.fixAvailable));
      advisories.set(id, entry);
    }
  }
  return advisories;
}

/**
 * npm's `fixAvailable` as one readable line.
 *
 * The allow-list matches on the advisory **id alone** and does not re-check this
 * field, so an entry whose re-review trigger has already fired keeps passing
 * silently. Printing the current answer next to the reason is what makes that
 * visible: once the SDK ships a real bump, the line stops saying "downgrade" and
 * the exemption is obviously stale. Deliberately NOT a hard gate — deciding
 * whether a computed fix is *acceptable* is a human judgement (a breaking SDK
 * downgrade is not a fix), and encoding that here would just re-create the
 * "no fix available" wording this entry had to contradict.
 */
function describeFix(fixAvailable) {
  if (fixAvailable === true) return "fix available";
  if (!fixAvailable) return "no fix available";
  if (typeof fixAvailable !== "object") return String(fixAvailable);
  const name = fixAvailable.name ?? "?";
  const version = fixAvailable.version ?? "?";
  const breaking = fixAvailable.isSemVerMajor ? " (BREAKING)" : "";
  return `npm suggests ${name}@${version}${breaking}`;
}

/** "https://github.com/advisories/GHSA-…" → "GHSA-…" */
function advisoryId(url) {
  if (typeof url !== "string") return undefined;
  const match = /GHSA-[a-z0-9-]+/i.exec(url);
  return match ? match[0].toUpperCase() : undefined;
}

function main() {
  const report = JSON.parse(runAudit());
  const advisories = collectAdvisories(report);
  const blocking = [];
  const allowed = [];

  for (const advisory of advisories.values()) {
    const packages = [...advisory.packages].sort().join(", ");
    if (ALLOWED_ADVISORIES.has(advisory.id)) {
      allowed.push({ ...advisory, packages });
      continue;
    }
    blocking.push({ ...advisory, packages });
  }

  for (const advisory of allowed) {
    const fixes = [...advisory.fixes.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([pkg, fix]) => `${pkg}: ${fix}`)
      .join("; ");
    console.log(
      `ALLOWED ${advisory.id} [${advisory.severity}] ${advisory.title} — ${advisory.packages}\n`
      + `        ${ALLOWED_ADVISORIES.get(advisory.id)}\n`
      + `        fixAvailable now → ${fixes}`,
    );
  }

  if (blocking.length === 0) {
    console.log(
      `prod audit: no un-allowlisted advisories (${allowed.length} allowlisted)`,
    );
    return;
  }

  blocking.sort(
    (a, b) => SEVERITY_ORDER.indexOf(b.severity) - SEVERITY_ORDER.indexOf(a.severity),
  );
  for (const advisory of blocking) {
    console.error(
      `FAIL ${advisory.id} [${advisory.severity}] ${advisory.title} — ${advisory.packages}\n`
      + `     ${advisory.url}`,
    );
  }
  console.error(
    `\n${blocking.length} un-allowlisted production advisor${blocking.length === 1 ? "y" : "ies"}.`
    + "\nIf there is genuinely no fix available, add it to scripts/audit-prod.mjs with a reason and a review date.",
  );
  process.exitCode = 1;
}

main();
