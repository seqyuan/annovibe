#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { REQUIRED_BUILD_FILES } from "../bin/install-integrity.cjs";

const MAX_PACKED_BYTES = 15 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 40 * 1024 * 1024;
const FORBIDDEN_PATTERNS = [
  /^\.next\/_events_.*\.json$/,
  /^\.next\/cache(?:\/|$)/,
  /^\.next\/dev(?:\/|$)/,
  /^\.next\/.*\.nft\.json$/,
  /^\.next\/types(?:\/|$)/,
  /^\.next\/trace(?:$|-build$)/,
  /^\.next\/.*\.map$/,
  /^node_modules(?:\/|$)/,
  /^\.git(?:\/|$)/,
  /^coverage(?:\/|$)/,
  /^out(?:\/|$)/,
  /^build(?:\/|$)/,
  /(?:^|\/)tsconfig\.tsbuildinfo$/,
  /^app(?:\/|$)/,
  /^components(?:\/|$)/,
  /^hooks(?:\/|$)/,
  /^scripts(?:\/|$)/,
  /^docs(?:\/|$)/,
];
const REQUIRED_FILES = [
  // 运行时要读的文件只有一个来源：启动前的完整性预检（bin/install-integrity.cjs）。
  // 形状检查和运行时检查判的不是两件事 —— 两边各抄一份就会漂。
  ...REQUIRED_BUILD_FILES,
  "bin/pi-web.js",
  "lib/default-soul.md",
  "lib/visualization-harness.md",
  "next.config.mjs",
  "package.json",
];
const ALLOWED_RUNTIME_DEPENDENCIES = new Set([
  "@earendil-works/pi-ai",
  "@earendil-works/pi-agent-core",
  "@earendil-works/pi-coding-agent",
  "@seqyuan/kernel-lite-core",
  "@seqyuan/pi-kernel-plot",
  "bcryptjs",
  "next",
  "otplib",
  "qrcode",
  "react",
  "react-dom",
  // pi-ai 1.5 stopped re-exporting TypeBox; the three tool extensions build their
  // parameter schemas with it directly. Pinned to the version pi-coding-agent
  // itself depends on so there is one copy in the tree.
  "typebox",
  "ws",
]);

const packageJson = JSON.parse(readFileSync("package.json", "utf8"));
const runtimeDependencies = Object.keys(packageJson.dependencies ?? {});
const unexpectedRuntimeDependencies = runtimeDependencies
  .filter((dependency) => !ALLOWED_RUNTIME_DEPENDENCIES.has(dependency))
  .sort();

if (unexpectedRuntimeDependencies.length > 0) {
  process.stderr.write("package.json contains unexpected runtime dependencies:\n");
  for (const dependency of unexpectedRuntimeDependencies) {
    process.stderr.write(`  - ${dependency}\n`);
  }
  process.stderr.write("Move build-only frontend packages to devDependencies before publishing.\n");
  process.exit(1);
}

const result = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
  encoding: "utf8",
});

if (result.status !== 0) {
  process.stderr.write(result.stderr || result.stdout);
  process.exit(result.status ?? 1);
}

let pack;
try {
  [pack] = JSON.parse(result.stdout);
} catch (error) {
  process.stderr.write(`Failed to parse npm pack output: ${error instanceof Error ? error.message : String(error)}\n`);
  process.stderr.write(result.stdout);
  process.exit(1);
}

const files = pack.files.map((file) => file.path);
const forbiddenFiles = files.filter((file) => FORBIDDEN_PATTERNS.some((pattern) => pattern.test(file)));
const missingFiles = REQUIRED_FILES.filter((file) => !files.includes(file));

if (missingFiles.length > 0) {
  process.stderr.write("npm package is missing required production files:\n");
  for (const file of missingFiles) {
    process.stderr.write(`  - ${file}\n`);
  }
  process.exit(1);
}

if (forbiddenFiles.length > 0) {
  process.stderr.write("npm package contains forbidden publish paths:\n");
  for (const file of forbiddenFiles.slice(0, 40)) {
    process.stderr.write(`  - ${file}\n`);
  }
  if (forbiddenFiles.length > 40) {
    process.stderr.write(`  ...and ${forbiddenFiles.length - 40} more\n`);
  }
  process.exit(1);
}

if (pack.size > MAX_PACKED_BYTES) {
  process.stderr.write(
    `npm package is unexpectedly large: ${(pack.size / 1024 / 1024).toFixed(2)} MiB packed\n`,
  );
  process.exit(1);
}

if (pack.unpackedSize > MAX_UNPACKED_BYTES) {
  process.stderr.write(
    `npm package is unexpectedly large: ${(pack.unpackedSize / 1024 / 1024).toFixed(2)} MiB unpacked\n`,
  );
  process.exit(1);
}

console.log(
  `npm package OK: ${files.length} files, ${(pack.size / 1024).toFixed(1)} KiB packed, ${(pack.unpackedSize / 1024).toFixed(1)} KiB unpacked`,
);
