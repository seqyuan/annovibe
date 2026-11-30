import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Node 版本只有**一个**来源：`.nvmrc`。`engines` 是发布产物对用户的声明，
 * CI 读同一个文件。三处漂移过一次就够：本机 shell 的默认 node 是 18，
 * `npm test` 的 `--experimental-strip-types` 在它上面根本起不来，而门禁看起来
 * 只是"命令失败"，不像"版本不对"。
 */

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

/** 只认 `>=X.Y.Z` 这一种写法 —— 本仓库不需要范围代数。 */
function parseFloor(range) {
  const match = /^>=\s*(\d+)\.(\d+)\.(\d+)$/.exec(String(range ?? "").trim());
  if (!match) return null;
  return match.slice(1).map(Number);
}

function compare(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

test("package.json 声明了 engines.node，且是 `>=X.Y.Z` 的确定下界", () => {
  const floor = parseFloor(pkg.engines?.node);
  assert.ok(floor, `engines.node 缺失或不是 ">=X.Y.Z"：${JSON.stringify(pkg.engines)}`);
  assert.ok(floor[0] >= 22, "npm test 用 --experimental-strip-types，Node 22 是硬下界");
});

test("engines 的下界不低于 pi SDK 自己声明的下界", () => {
  const sdkPath = join(root, "node_modules", "@earendil-works", "pi-coding-agent", "package.json");
  if (!existsSync(sdkPath)) return; // 未安装依赖时跳过，而不是假绿
  const sdkFloor = parseFloor(JSON.parse(readFileSync(sdkPath, "utf8")).engines?.node);
  assert.ok(sdkFloor, "pi SDK 的 engines 形状变了，更新本守卫");
  const ours = parseFloor(pkg.engines.node);
  assert.ok(
    compare(ours, sdkFloor) >= 0,
    `我们声明 ${pkg.engines.node}，SDK 要求 >=${sdkFloor.join(".")}：用户会在运行期才炸`,
  );
});

test(".nvmrc 存在，且它选出的 Node 满足 engines", () => {
  const raw = readFileSync(join(root, ".nvmrc"), "utf8").trim();
  assert.match(raw, /^\d+(\.\d+\.\d+)?$/, `.nvmrc 必须是裸版本号，实际是 ${JSON.stringify(raw)}`);
  const parts = raw.split(".").map(Number);
  const floor = parseFloor(pkg.engines.node);
  const major = parts[0];
  assert.ok(major >= floor[0], `.nvmrc=${raw} 低于 engines 下界 ${pkg.engines.node}`);
  if (parts.length === 3) assert.ok(compare(parts, floor) >= 0, `.nvmrc=${raw} 低于 engines 下界`);
});

test("每个 setup-node 步骤都读 .nvmrc，不再各自写死 node-version", () => {
  const dir = join(root, ".github", "workflows");
  const files = readdirSync(dir).filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"));
  assert.ok(files.length > 0, "找不到 workflow 文件");
  let steps = 0;
  for (const name of files) {
    const source = readFileSync(join(dir, name), "utf8");
    const lines = source.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (!/uses:\s*actions\/setup-node@/.test(lines[i])) continue;
      steps += 1;
      // 只看这一步的 `with:` 块（到下一个同级键为止）。
      const block = [];
      for (let j = i + 1; j < lines.length; j += 1) {
        if (/^\s*-?\s*(uses|run|name|id|env|if):/.test(lines[j])) break;
        block.push(lines[j]);
      }
      const text = block.join("\n");
      assert.match(
        text,
        /node-version-file:\s*["']?\.nvmrc["']?/,
        `${name} 第 ${i + 1} 行的 setup-node 没读 .nvmrc`,
      );
      assert.doesNotMatch(
        text,
        /^\s*node-version:/m,
        `${name} 第 ${i + 1} 行仍写死 node-version：两个来源会漂移`,
      );
    }
  }
  assert.ok(steps >= 4, `只找到 ${steps} 个 setup-node 步骤，守卫的扫描范围可能失效了`);
});

test(".npmrc 打开 engine-strict（版本不对要装不上，而不是只警告）", () => {
  const raw = readFileSync(join(root, ".npmrc"), "utf8");
  assert.match(raw, /^\s*engine-strict\s*=\s*true\s*$/m, "engine-strict 没开：engines 只是一行警告");
});