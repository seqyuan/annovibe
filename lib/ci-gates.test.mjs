import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 门禁**自身**的护栏。这里每条断言对应的都是一种「门禁看起来绿、其实什么都没测」：
 *
 *  - `api-smoke.mjs` 原来只看失败数：一条 `check()` 因为提前 return / fixture 没种上
 *    而根本没跑，失败数照样是 0（`ui-smoke.mjs` 早就有等值闸门，这边没有）；
 *  - `lib/subagent-ceiling-contract.test.mjs` 在没装 pi-subagents 时 **skip**，而 CI
 *    从来不装 —— 唯一能发现上游改名的断言，在 CI 里一次都没跑过；
 *  - 所有门禁都从仓库树跑，`check-npm-pack.mjs` 只验 tarball 的形状，装完能不能起来
 *    没有任何一条断言看得见。
 */

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const read = (...parts) => readFileSync(join(root, ...parts), "utf8");
const pkg = JSON.parse(read("package.json"));
const preflight = read(".github", "workflows", "release-preflight.yml");
const agents = read("AGENTS.md");

test("api-smoke 用严格等值闸门，不是只看失败数", () => {
  const source = read("scripts", "api-smoke.mjs");
  const declared = /const expectedChecks = (\d+);/.exec(source);
  assert.ok(declared, "api-smoke.mjs 没有 expectedChecks");
  assert.match(
    source,
    /process\.exit\(failed\.length \|\| report\.length !== expectedChecks \? 1 : 0\);/,
    "退出码没把条数漂移算进去：少跑一条 check 仍然是绿的",
  );
  // 文档里引用的数字必须与脚本一致，否则「122」会像注释里的算式一样慢慢漂掉。
  const quoted = /`npm run test:api` \*\*(\d+)\*\*/.exec(agents);
  assert.ok(quoted, "AGENTS.md 没写 test:api 的断言数");
  assert.equal(Number(declared[1]), Number(quoted[1]), "脚本与 AGENTS.md 的 test:api 断言数不一致");
});

test("CI 把 pi-subagents 装进临时 agent dir，并让 npm test 用它", () => {
  assert.match(
    preflight,
    /npm install --prefix "\$CONTRACT_DIR\/npm"[^\n]*pi-subagents@\d+\.\d+\.\d+/,
    "CI 不再安装 pi-subagents：ceiling 契约测试会静默 skip",
  );
  assert.match(preflight, /PI_CODING_AGENT_DIR="\$CONTRACT_AGENT_DIR" npm test/, "npm test 没指向那个 agent dir");
  assert.match(preflight, /echo "CONTRACT_AGENT_DIR=\$CONTRACT_DIR" >> "\$GITHUB_ENV"/, "两步之间没传目录");
  // `ready = installed && configured`：少了 settings.json，运行时加载器那条照样 skip。
  assert.match(
    preflight,
    /packages.*npm:pi-subagents.*> "\$CONTRACT_DIR\/settings\.json"/,
    "临时 agent dir 没写 settings.json：pi-subagents 只是 installed，不是 ready",
  );
});

test("pi-subagents 不是本仓依赖（装了它的应用也要能跑）", () => {
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
    assert.ok(
      !Object.hasOwn(pkg[field] ?? {}, "pi-subagents"),
      `pi-subagents 进了 ${field}：契约测试就再也不会 skip，缺包路径反而没人测`,
    );
  }
});

test("打包后安装启动冒烟在 CI 里，且脚本真的存在", () => {
  assert.match(preflight, /run: npm run smoke:pack/, "preflight 没有打包安装冒烟这一步");
  assert.equal(pkg.scripts?.["smoke:pack"], "node scripts/pack-install-smoke.mjs");
  assert.ok(existsSync(join(root, "scripts", "pack-install-smoke.mjs")));
});
/* ------------------------------------------------------------------------- *
 * 发版必须消费门禁（R9）
 * ------------------------------------------------------------------------- */

const publish = read(".github", "workflows", "npm-publish.yml");

test("publish 有权读 actions，并按 head_sha 查 release-preflight 的结论", () => {
  assert.match(publish, /^\s+actions: read$/m, "publish 没有 actions: read，查不到 preflight 结论");
  assert.match(
    publish,
    /actions\/workflows\/release-preflight\.yml\/runs\?head_sha=\$SHA/,
    "publish 不按本次 commit 的 SHA 查 preflight（查最新一次会放行别的 commit）",
  );
  assert.match(publish, /select\(\.conclusion == "success"\)/, "门禁没要求 success");
});

test("这道闸在 Publish To npm 之前，而不是之后", () => {
  const gate = publish.indexOf("- name: Require Green Preflight For This Commit");
  const step = publish.indexOf("- name: Publish To npm");
  assert.ok(gate >= 0, "publish 里没有 preflight 闸门这一步");
  assert.ok(step > gate, "闸门排在发布之后：红了也已经发出去了");
});

test("闸门会等 preflight 跑完（tag 常紧跟 main push），但不会无限等", () => {
  assert.match(publish, /select\(\.status != "completed"\)/, "没区分『还在跑』与『跑完了没绿』");
  assert.match(publish, /deadline=\$\(\( \$\(date \+%s\) \+ \d+ \)\)/, "没有超时上界");
});

test("所有 workflow 钉同一个 runner 镜像", () => {
  const runners = [...`${preflight}\n${publish}`.matchAll(/^\s*runs-on:\s*(\S+)\s*$/gm)].map((m) => m[1]);
  assert.ok(runners.length >= 4, `只找到 ${runners.length} 个 runs-on`);
  assert.ok(!runners.includes("ubuntu-latest"), "ubuntu-latest 会静默滚镜像（2026-11-11 事故）");
  assert.equal(new Set(runners).size, 1, `跑门禁与发版的机器不是同一台：${runners.join(", ")}`);
});
