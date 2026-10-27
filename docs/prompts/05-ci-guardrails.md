# 任务 A：CI 守卫（lint + 构建 + 浏览器冒烟）

> 状态：**已完成**（0.8.145）。仅作回溯参考，不要再执行。
> 文中的 Python 冒烟命令是当时写法；脚本已移植为 `scripts/ui-smoke.mjs`（`npm run smoke:ui`）。

工作目录：`/Volumes/data/github/seqyuan/annovibe`

## 先读

1. `AGENTS.md`（尤其「Release Rules」「Browser smoke test」「API error responses」）
2. `docs/roadmap-0.9.md` §2.A
3. `.github/workflows/release-preflight.yml`、`npm-publish.yml`
4. `scripts/ui-fixture.sh`、`scripts/ui-smoke.py`

## 基线

- 版本 `0.8.144`；pi SDK `1.4.0`；next `16.4.3`
- 门禁：`tsc` / lint（0 warning）/ `npm test` 189 / `npm audit` 0 / UI smoke 28/28
- CI 现状：`release-preflight.yml` 只有 `tsc` 与 `npm test`；`npm-publish.yml` 在 tag 上跑 build + publish

## 目标

1. `release-preflight.yml` 增加 **lint** job。
2. 增加 **build-and-smoke** job：构建 → 起 `next start`（专用端口 + 临时 agent dir）→ `scripts/ui-fixture.sh` → 浏览器冒烟。
3. 两个 job 在 `pull_request` 与 `push: main` 上跑，单 job ≤ 20 分钟；**不改** `npm-publish.yml`。
4. 可选但推荐：把 `scripts/ui-smoke.py` 移植成 `scripts/ui-smoke.mjs`（Node + `playwright` 包），
   让 CI 只需要一个运行时。移植时保留全部 28 项检查与截图输出。

## 非目标

- 不做缓存优化以外的并行化花活；不改产品代码；不引入新的测试框架。

## 步骤

1. `.github/workflows/release-preflight.yml`：
   ```yaml
   jobs:
     typecheck-and-test:   # 现有
     lint:
       runs-on: ubuntu-latest
       steps: [checkout, setup-node(22, cache npm), npm ci, npm run lint]
     build-and-smoke:
       runs-on: ubuntu-latest
       timeout-minutes: 20
       steps:
         - checkout / setup-node(22, cache npm) / npm ci
         - 安装浏览器（选 Node 版冒烟则 `npx playwright install --with-deps chromium`；用 python 版则 `pip install playwright && python -m playwright install --with-deps chromium`）
         - `npm run build`
         - 后台起服务：`PI_CODING_AGENT_DIR=/tmp/ui-test npx next start -p 31234 &`，循环 curl `/api/auth/status` 直到 200（最多 60s）
         - `scripts/ui-fixture.sh`
         - 跑冒烟；失败时上传截图（`actions/upload-artifact`，`if: failure()`）
         - 结束时 `kill %1`（或用 `trap`）
   ```
2. 若移植成 Node 版：`package.json` 加 `"smoke:ui": "node scripts/ui-smoke.mjs"`，README 补一行；
   保留 python 版直到 Node 版在本地通过 28 项（避免 CI 与本地两套脚本同时维护）。
3. 在 `AGENTS.md` 的「Browser smoke test」段补一句：CI 会跑 lint + 构建 + 冒烟。
4. 验证门禁确实会失败：在一个临时分支上把 `components/ChatInput.tsx` 里模型座位按钮的
   `title="选择模型与推理强度"` 改坏 → 推一个 PR（或 `workflow_dispatch`）→ 确认 build-and-smoke 变红 →
   还原（不要合并那次改动）。

## 验证

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm test
# 本地复现 CI 的冒烟（生产构建）：
npm run build
PI_CODING_AGENT_DIR=/tmp/ui-test node_modules/.bin/next start -p 31234 &
scripts/ui-fixture.sh
python3 scripts/ui-smoke.py        # 28/28
```

## 提交与发布

- 提交信息：`ci: run lint and the browser smoke on PRs`（外加移植提交，若做了）。
- 版本：本次不改产品行为，可只提交不发布；若发布则遵循 `AGENTS.md`（0.8.145 + CHANGELOG + tag）。
- **`git push` 前把三个 job 的结论与门禁输出贴给用户确认。**

## 不要做

- 不要在 CI 里用真实 `~/.pi/agent`；不要给 `npm-publish.yml` 添加额外步骤。
- 不要用 `npm run dev` 跑冒烟（headless Chromium 下 dev 模式不水合）。
- 不要为了省时间删减冒烟检查项。
