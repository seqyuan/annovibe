# oh-my-pi → annovibe 扩展分析 & Roadmap

> 分析 oh-my-pi（[can1357/oh-my-pi](https://github.com/can1357/oh-my-pi)）中适合拆出作为 annovibe pi 扩展的强点功能。

## 背景

- annovibe 基于 `@earendil-works/pi-coding-agent`（原始 Pi）
- oh-my-pi 是 Pi 的 massive fork，共享相同的 `ExtensionAPI`（`pi.registerTool`、`pi.registerCommand`、`pi.on(...)` 等）
- 任何通过 `ExtensionAPI` 实现的功能，理论上都能以 **pi 扩展** 形式接入 annovibe
- annovibe 已有一个扩展模板：`lib/plot-kernel-extension.ts`（`registerAnnoVibePlotKernelExtension`），接入点在 `lib/rpc-manager.ts` 的 `extensionFactories`

annovibe 现有能力：kernel_plot（R/Python 绘图）、subagent（`pi-subagents`）、widget 渲染、外部 app 管理（stexp/h5adexp）、文件浏览/编辑。

---

## 推荐扩展（按优先级）

### 🥇 Mnemopi — 项目级持久记忆引擎

> 📄 详细对比分析见 [memory-architecture-comparison.md](./memory-architecture-comparison.md)
> — 本文对比了 Mnemopi 与 OpenAnno Memory 的架构差异，
> 并提出了「Mnemopi 做引擎 + OpenAnno 分层模型做上层建筑」的综合方案。

| 维度 | 详情 |
|------|------|
| oh-my-pi 位置 | `packages/mnemopi/` — 独立 npm 包 `@oh-my-pi/pi-mnemopi` |
| 核心能力 | SQLite + 向量 embedding（本地 ONNX / 远程 OpenAI）+ FTS5 混合检索，带自动压缩和时间衰减 |
| 拆出难度 | ⭐ 极低 — 已是独立包，构造函数 API 清晰 |
| 对 annovibe 价值 | ⭐⭐⭐⭐⭐ |
| 预估工期 | 6-9 天（含治理层 + UI） |

**为什么是杀手级扩展：**

生物信息学的上下文极重——项目结构、数据路径、分析偏好、QC 决策……annovibe 目前每次新 session 都是「失忆」的。

```
# Session 1
用户: "分析项目 P20240156 的样本"
agent: 找到数据、跑了 QC、标记异常样本
      → retain("项目 P20240156 样本 X 在 QC 中失败，使用备选样本 Y")

# Session 2（几天后）
用户: "继续项目 P20240156 的分析"
agent: recall("项目 P20240156") → 自动知道数据路径、QC 结果、哪些样本已处理
```

**综合方案（融合 OpenAnno 的分层模型）：**

不只用 Mnemopi 做"记忆库"，同时引入 OpenAnno 的类型化记忆梯：

```
Mnemopi 引擎层（存储 & 检索）        OpenAnno 分层模型（组织 & 治理）
├── Working Memory (向量+FTS)  ←──  临时事实、工具输出
├── Episodic Memory (自动压缩)  ←──  跨 session 的压缩记忆
├── Typed Memory (memory_type)  ←──  Memory Case（可复用 Q&A）
├── High-importance entries     ←──  Spark（提炼的洞察）
├── File-based                  ←──  MEMORY.md（持久记录）+ CONTEXT.md（项目画像）
└── JSON checkpoints            ←──  Checkpoint（待办义务）
```

**接入方式（三阶段）：**

- **Phase A**：嵌入 Mnemopi 核心，注册 `retain` / `recall` / `reflect` 三个 tool
- **Phase B**：实现 MemoryCoordinationService + 文件记忆（MEMORY.md/CONTEXT.md）+ Checkpoint 系统
- **Phase C**：记忆面板 UI + 快捷操作入口

**关键设计决策：**

- 存储引擎：Mnemopi SQLite（向量 + FTS 混合检索）
- Bank 作用域：per-project，通过 `cwd` 隔离
- DB 路径：`~/.pi/agent/mnemopi/<encoded-cwd>.db`
- 文件记忆：复用 annovibe 已有的 `context-files.ts` 管线
- Embedding：默认关闭，用户可在 settings 中启用

---

### 🥈 Swarm Extension — 多 Agent 流水线编排

| 维度 | 详情 |
|------|------|
| oh-my-pi 位置 | `packages/swarm-extension/` — 独立扩展包 |
| 核心能力 | YAML 定义 DAG，pipeline / parallel / sequential 三种模式，拓扑排序 wave 执行 |
| 拆出难度 | ⭐⭐ 中等 — 架构清晰，需要 port 但耦合低 |
| 对 annovibe 价值 | ⭐⭐⭐⭐⭐ |
| 预估工期 | 1-2 周 |

**生物信息学天然是多步骤流水线：**

```yaml
# bioinfo-pipeline.yaml
swarm:
  name: scrna-analysis
  workspace: ./
  agents:
    data_finder:
      role: 数据定位
      task: 在集群上找到项目样本的 fastq 路径
      reports_to: [qc_runner]
    qc_runner:
      role: QC
      task: 运行 fastqc + multiqc
      reports_to: [analyst, viz]
    analyst:
      role: 分析
      task: 用 Seurat/Scanpy 做标准分析
    viz:
      role: 可视化
      task: 生成 UMAP/火山图/热图
```

**关键模块（从 oh-my-pi port）：**

| 模块 | 功能 |
|------|------|
| `schema.ts` | YAML 解析 + 校验 |
| `dag.ts` | 依赖图构建、环检测、拓扑排序 |
| `executor.ts` | 通过 pi SDK 启动 subagent session |
| `pipeline.ts` | pipeline 模式迭代循环 + wave 控制器 |
| `state.ts` | 文件系统状态持久化（`.swarm_<name>/`） |
| `render.ts` | 进度展示格式化 |

**annovibe 集成点：**

- annovibe 已有 subagent 状态面板（`lib/subagents.ts`），可扩展显示 Swarm pipeline 进度
- Swarm 的 pipeline 状态 JSON 可通过 API 暴露给前端 UI

---

### 🥉 Browser Tool — 浏览器自动化

| 维度 | 详情 |
|------|------|
| oh-my-pi 位置 | `tools/browser.ts` + `tools/browser/` |
| 核心能力 | Puppeteer headless Chromium，支持 tab 管理、CDP 连接 |
| 拆出难度 | ⭐⭐⭐ 中等偏高 — 依赖 Puppeteer，需管理 browser/tab 生命周期 |
| 对 annovibe 价值 | ⭐⭐⭐⭐ |
| 预估工期 | 3-5 天 |

**生物信息学场景：**

- 爬取 NCBI / Ensembl / UCSC Genome Browser 的网页数据
- 访问内部 LIMS 系统查询样本信息
- 从 GEO / SRA 数据库自动提取元数据
- 渲染交互式基因组浏览器截图

**annovibe 独特优势：**

作为 web 应用，annovibe 可以在服务端运行 headless browser，然后通过 widget 或 iframe 把截图/HTML 渲染给前端用户。这是 TUI 模式做不到的。

**关键设计：**

- Browser 实例通过 `globalThis` 注册表管理（参考 `rpc-manager.ts` 的 wrapper 模式）
- Idle timeout 自动销毁（参考 kernel_plot 的 `coreIdleTimeoutMs`）
- 结果中的截图通过 base64 image content 返回

---

### 4. Eval 增强 — 带工具回调的持久化执行

| 维度 | 详情 |
|------|------|
| oh-my-pi 位置 | `tools/eval.ts` + `eval/` |
| 核心能力 | Python + JavaScript 持久化 kernel，kernel 内可回调 agent tools（read/search/task） |
| 拆出难度 | ⭐⭐⭐⭐ 高 — 需要 kernel 与 agent tool loop 的双向桥接 |
| 对 annovibe 价值 | ⭐⭐⭐（annovibe 已有 kernel_plot） |

annovibe 已有 `kernel_plot`（基于 `@seqyuan/kernel-lite-core`），覆盖了 R/Python 执行。oh-my-pi eval 的独特强点是 **tool loopback**：Python 代码里可以调 `tool.read()` / `tool.search()`。这在「先跑统计再读文件」的场景中很实用，但对 annovibe 现阶段 ROI 有限。

**建议**：等 Mnemopi + Swarm 稳定后再评估，也可考虑为 `kernel-lite-core` 添加 loopback 能力而不是 port 整个 eval 系统。

---

### 5. GitHub / PR / Issue URL 方案

| 维度 | 详情 |
|------|------|
| oh-my-pi 位置 | `internal-urls/` — `pr://`、`issue://`、`agent://`、`conflict://` |
| 核心能力 | 内部 URL 协议，与 read/search 无缝集成 |
| 拆出难度 | ⭐⭐ 中等 |
| 对 annovibe 价值 | ⭐⭐⭐ |

需要上游 pi SDK 支持 `read` tool 的 URL scheme 扩展。如果 SDK 支持，annovibe 可注册自定义 URL resolver。价值在于团队协作时直接 `read pr://xxx` 审查分析 PR。

---

## 不适合拆的功能

| 功能 | 原因 |
|------|------|
| **pi-natives (Rust core)** | ~27k 行 Rust，编译为 N-API 原生模块。通过上游 pi SDK 间接使用，不能也不需要单独拆 |
| **Hashline 编辑格式** | 绑定在 pi 的 edit tool 协议层内部，无法以扩展形式注入 |
| **LSP / DAP** | 生信脚本（R/Python）用不上 IDE 级别的 language server / debugger |
| **Time-traveling stream rules** | 绑定在 agent loop 内核中，无法以扩展形式注入 |
| **TUI / ACP** | annovibe 是 web UI，不存在终端 UI 需求 |
| **Web Search 多 provider** | pi 已有 skills 中的 search（brave/tavily），annovibe 可通过 skill 机制获得 |

---

## 行动计划

```
Phase 1 ─ 高价值 / 低成本 ─────────────────────────────
│
├── Mnemopi 扩展（Phase A：核心接入）
│   - Port Mnemopi core 为 annovibe 扩展
│   - 注册 retain / recall / reflect 三个 tool
│   - 在 session_start 初始化 per-project bank
│   - 通过 annovibe settings 配置 embedding 后端
│   - 预估：2-3 天
│
├── Mnemopi 扩展（Phase B：治理层）
│   - MemoryCoordinationService（基于 OpenAnno 简化）
│   - 文件记忆：MEMORY.md / CONTEXT.md 读写
│   - Checkpoint 系统
│   - 预估：2-3 天
│
├── Mnemopi 扩展（Phase C：UI & 体验）
│   - 记忆面板（Sidebar tab）
│   - Chat 右键快捷操作
│   - 预估：2-3 天
│
Phase 2 ─ 高价值 / 中等成本 ───────────────────────────
│
├── Swarm 扩展
│   - Port packages/swarm-extension 核心模块
│   - 注册 /swarm 命令
│   - YAML schema + DAG engine + executor
│   - annovibe UI：pipeline 状态面板 + YAML 编辑器
│   - 预估：1-2 周
│
Phase 3 ─ 锦上添花 ─────────────────────────────────────
│
├── Browser 扩展
│   - 基于 Puppeteer 的 headless browser tool
│   - Browser 生命周期管理（globalThis registry + idle timeout）
│   - annovibe UI：iframe 渲染截图/HTML
│   - 预估：3-5 天
│
├── Eval 增强
│   - 评估 kernel-lite-core 添加 tool loopback 的可行性
│   - 如可行，增强 kernel_plot；如不可行，考虑 port eval
│   - 预估：待评估
│
└── GitHub URL 方案
    - 调研上游 pi SDK 的 URL scheme 扩展能力
    - 实现 pr:// / issue:// resolver
    - 预估：待评估
```

---

## 技术参考

### annovibe 扩展接入模板

```ts
// lib/my-extension.ts
import { defineTool, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "@earendil-works/pi-ai";

export function registerMyExtension(pi: ExtensionAPI): void {
  pi.registerTool(defineTool({
    name: "my_tool",
    label: "My Tool",
    description: "描述给 LLM 看的工具说明",
    parameters: Type.Object({
      query: Type.String({ description: "查询参数" }),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx: ExtensionContext) {
      // ... 执行逻辑
      return {
        content: [{ type: "text", text: `结果: ${params.query}` }],
        details: { /* 结构化详情 */ },
      };
    },
  }));

  pi.on("session_shutdown", async (_event, ctx) => {
    // 清理资源
  });
}
```

```ts
// lib/rpc-manager.ts 中的接入点
import { registerMyExtension } from "./my-extension";

// 在 createAgentSession 调用时
extensionFactories: [
  registerAnnoVibePlotKernelExtension,
  registerMyExtension,           // ← 添加这里
],
```

### annovibe settings 扩展

```ts
// lib/annovibe-settings.ts — 为 Mnemopi 添加配置项
interface AnnoVibeSettings {
  // ... existing
  mnemopi?: {
    enabled: boolean;
    dbPath?: string;
    embeddingModel?: string;
    embeddingApiUrl?: string;
    embeddingApiKey?: string;
  };
}
```
