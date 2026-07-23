# AnnoVibe 右侧 File Tree 架构升级方案

## 当前状态

AnnoVibe 的 FileExplorer 采用**简单递归状态架构**：

- 单文件自包含：`components/FileExplorer.tsx`（~500行），`TreeNode` 是内部递归组件
- 纯 React 本地状态：`useState` 管理 `roots`、`expandedPaths`、`loading` 等
- 无虚拟滚动：所有展开节点递归渲染到 DOM
- 无缓存：每次展开目录都重新请求 API
- 无文件操作：无法在树内创建/重命名/删除文件
- 无右键菜单、无键盘快捷键
- 仅支持拖拽上传、hover 显示 `@mention` 和 `@explore`（h5ad）按钮

## 目标架构（hello-halo 风格）

```
┌─ Browser (React) ──────────────────────────────────────┐
│  FileExplorer.tsx                                       │
│    手动虚拟滚动 (OVERSCAN=10, ROW_HEIGHT=26)             │
│    useTreeStore (revision 计数器 + mutable ref)          │
│    TreeNode (React.memo 行组件)                          │
│    TreeContextMenu (右键菜单)                             │
│    cache.ts                                             │
│      Map<dirPath, TreeNode[]>  (目录缓存)                 │
│      Map<path, TreeNode>       (O(1) 路径索引)            │
│      Set<loadedDirs>           (已加载目录追踪)            │
├─ Next.js API ───────────────────────────────────────────┤
│  /api/files/[...path]     ← 目录列表（已有）              │
│  /api/file-tree/write     ← 新建文件（新增）              │
│  /api/file-tree/mkdir     ← 新建目录（新增）              │
│  /api/file-tree/rename    ← 重命名（新增）               │
│  /api/file-tree/delete    ← 删除（新增）                 │
│  /api/file-tree/reveal    ← 在 Finder 中显示（新增）      │
└─────────────────────────────────────────────────────────┘
```

## 实施路线图

### 阶段一：Client-Side 缓存 + 虚拟滚动（核心引擎） ⏱ 3-4 天

**新增文件：**

| 文件 | 职责 |
|------|------|
| `components/file-tree/types.ts` | `TreeNode` / `FlatNode` / `FileEntry` 类型定义 |
| `components/file-tree/cache.ts` | 内存缓存层：`dirCache` + `pathIndex` + `loadedDirs`，支持 mergeChildren / upsert / remove / invalidate |
| `components/file-tree/useTreeStore.ts` | 集中式 store hook，`revision` 计数器驱动更新 |
| `components/file-tree/TreeNode.tsx` | `React.memo` 包裹的单行渲染组件 |
| `components/file-tree/TreeContextMenu.tsx` | 右键上下文菜单组件 |

**修改文件：**

| 文件 | 变更 |
|------|------|
| `components/FileExplorer.tsx` | 完全重写：移除内部递归 `TreeNode`，引入虚拟滚动 + useTreeStore |
| `components/FileTreePanel.tsx` | 微调 props 传递，保持搜索栏和标题栏 |

**改造要点：**

1. **类型升级** — `FileNode` → `TreeNode`（增加 `id`, `type: "file"|"folder"`, `extension`, `childrenLoaded`, `relativePath`）
2. **缓存层** — 三 Map/Set 结构，O(1) 查找，mergeChildren 保护已展开状态
3. **Store hook** — 单一状态入口，`revision` 计数器触发 React 重渲染
4. **虚拟滚动** — `ResizeObserver` 监听容器高度，`scrollTop` + `OVERSCAN` 计算可见行
5. **TreeNode 提取** — 从 FileExplorer 中分离为独立 `React.memo` 组件
6. **搜索兼容** — 搜索时 `flattenSearchResults` 展开匹配子树，保持虚拟化

---

### 阶段二：文件操作 + 右键菜单 + 键盘导航 ⏱ 2-3 天

**新增文件：**

| 文件 | 职责 |
|------|------|
| `components/file-tree/hooks/useFileOps.ts` | 创建/重命名/删除/移动 API 封装 |
| `app/api/file-tree/write/route.ts` | 创建文件 API |
| `app/api/file-tree/mkdir/route.ts` | 创建目录 API |
| `app/api/file-tree/rename/route.ts` | 重命名 API |
| `app/api/file-tree/delete/route.ts` | 删除 API |
| `app/api/file-tree/reveal/route.ts` | 在系统文件管理器中打开 API |

**功能清单：**

- **右键菜单**：Open, Rename (F2), Delete (Del), Copy Path, Copy Relative Path, @mention, Reveal in Finder
- **工具栏**：New File, New Folder, Refresh, Collapse All + item count
- **键盘导航**：↑↓ 行导航, ←→ 折叠展开, Enter 打开节点, F2 重命名, Delete 删除
- **行内重命名**：聚焦输入框，自动选中文件名（排除扩展名），Enter 确认 / Escape 取消
- **乐观更新**：操作后立即更新缓存（`onFileCreated` / `onFileRenamed` / `onFileDeleted`），API 确认后刷新

---

### 阶段三：二级目录灰显 + 文件拖拽增强 ⏱ 0.5 天

**修改文件：**

| 文件 | 变更 |
|------|------|
| `components/file-tree/cache.ts` | 添加 `isDimmed()` + `DIMMED_DIR_NAMES` 白名单 |
| `components/file-tree/TreeNode.tsx` | dimmed 样式传递（opacity + 颜色） |
| `components/FileExplorer.tsx` | 节点级 `onDrop` 处理（目录节点接收拖拽上传） |

**灰显目录列表：**
```
node_modules, vendor, venv, .venv,
dist, build, out, target, .output, bin, obj,
.next, .nuxt, .cache, .turbo, .parcel-cache,
.git, .svn, .hg,
.idea, .vscode,
coverage, .nyc_output, __pycache__, .pytest_cache, .mypy_cache, .tox,
logs, tmp, temp
```

以 `.` 开头的目录自动灰显。

---

### 阶段四（可选）：实时文件监视器 ⏱ 1-2 天

**目标：** 文件系统变更推送 SSE 事件 → 树自动更新。

hello-halo 有此能力（通过 `@parcel/watcher` worker 进程），annodex 无此能力（纯客户端缓存）。

**新增文件：**

| 文件 | 职责 |
|------|------|
| `lib/file-watcher.ts` | chokidar 封装 + SSE 事件队列（debounce 300ms → batch by dir） |
| `app/api/file-watcher/[...path]/route.ts` | SSE 端点 |

**架构：**
```
Browser                          Next.js Server
  │                                   │
  ├─ GET /api/file-watcher/[cwd] ────►│
  │  (SSE stream)                     │ chokidar.watch(cwd)
  │                                   │   add/change/unlink
  │◀── data: tree-update ────────────│   debounce 300ms
  │  { updatedDirs: [...] }           │   batch by dir
  │
  │  handleTreeUpdate(event)
  │  cache.mergeChildren(...)
  │  setRevision(r => r+1)
```

**注意事项：**
- Next.js dev 模式需防热重载泄漏 watcher
- 生产部署需考虑 serverless 约束
- 作为可选增强，默认不启用

---

## 与 hello-halo / annodex 的对比

| 维度 | AnnoVibe (当前) | AnnoDex | hello-halo |
|------|----------------|---------|------------|
| 文件组织 | 1 个 FileExplorer.tsx | `file-tree/` 6 文件 | `ArtifactTree.tsx` + 完整后端 |
| 状态管理 | React useState | useTreeStore + revision | mutable ref + revision |
| 缓存 | 无 | dirCache + pathIndex + loadedDirs | dirCache + pathIndex + loadedDirs + LRU |
| 虚拟滚动 | 无 | 手动实现 | react-arborist |
| 右键菜单 | 无 | 有 | 有（更丰富） |
| 键盘快捷键 | 无 | ↑↓←→ F2 Delete | ↑↓←→ F2 Delete + 自动聚焦 |
| 文件操作 | 仅拖拽上传 | 创建/重命名/删除 | 创建/重命名/删除/移动 |
| 灰显目录 | 无 | 有 | 有 |
| 实时监视器 | 无 | 无 | 有 (@parcel/watcher) |
| Reconciliation | 无 | 无 | 有（窗口聚焦时） |
| i18n | 无 | 无 | 有 |
| 设计来源 | 独立开发 | 从 hello-halo cache 模式移植 | 原始实现 |

## 总结

推荐优先完成 **阶段一 + 阶段二**（5-7 天），达到 annodex 级别的 file tree 能力：

- ✅ 大目录不卡顿（虚拟滚动）
- ✅ 不重复请求已展开目录（缓存）
- ✅ 树内文件 CRUD
- ✅ 右键菜单 + 键盘快捷键
- ✅ 保持现有 h5ad `@explore` 和 `@mention` 功能

阶段三、四按需推进。
