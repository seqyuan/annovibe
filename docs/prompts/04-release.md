# 任务：发布新版本

工作目录：`/Volumes/data/github/seqyuan/annovibe`

只有在用户明确说“发版 / release / 打 tag / 发布”时才执行。

先读：

- `AGENTS.md` 的 **Release Rules**
- `package.json`
- `CHANGELOG.md`
- `.github/workflows/npm-publish.yml`
- `.github/workflows/release-preflight.yml`

## 发布流程（本仓库约定）

### 1. 确认工作区

```bash
git status --short
git branch --show-current   # 应为 main
```

工作区必须干净，或在提交前明确哪些是本次发布内容。

### 2. 运行检查

```bash
node_modules/.bin/tsc --noEmit
npm run lint
npm test
```

全部通过后才能继续。

### 3. bump patch 版本

使用：

```bash
npm version patch --no-git-tag-version
```

这会同时更新 `package.json` 和 `package-lock.json`。不要手动只改一个。

### 4. 更新 CHANGELOG

在 `CHANGELOG.md` 顶部加：

```markdown
## vX.Y.Z — YYYY-MM-DD

- 变更 1
- 变更 2
```

要求：

- 日期用当天
- 写用户可感知的变化，不要逐文件罗列
- 修复项和新增项分开写
- 安全相关改动明确写出

### 5. 再次检查

```bash
node_modules/.bin/tsc --noEmit
npm test
git diff --check
```

### 6. 提交

```bash
git add -A
git commit -m "release: vX.Y.Z <简短主题>"
```

### 7. 打 annotated tag

```bash
git tag -a vX.Y.Z -m "vX.Y.Z

- 变更 1
- 变更 2"
```

### 8. 推送

```bash
git push origin main
git push origin vX.Y.Z
```

CI `.github/workflows/npm-publish.yml` 会在 tag 上：

1. 校验 tag 与 package.json version 一致
2. 校验 tag commit 在 main 上
3. 安装依赖
4. typecheck
5. `npm run build`
6. `npm publish --access public`

所以：

- **不要本地运行 `npm run release`**
- **不要本地 `npm publish`**
- 本地不需要 `next build`；构建由 CI 完成

## 失败处理

- tag 与版本不一致：删除本地 tag，修正后重新打；不要强推已发布的 tag
- CI 构建失败：查看 GitHub Actions 日志，修复后 bump 新 patch，重新走流程
- npm 已存在该版本：不要覆盖；bump 新版本

## 报告

- 新版本号
- CHANGELOG 摘要
- 检查结果
- tag / push 结果
- CI 运行链接（如可得）
