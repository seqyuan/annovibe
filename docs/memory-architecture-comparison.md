# Mnemopi vs OpenAnno Memory — 对比分析与综合方案

> 为 annovibe 设计记忆系统时，oh-my-pi 的 Mnemopi 和 openanno 的 Memory 系统各有突出优势。
> 本文分析两者架构差异，并提出一个融合两者长处的综合方案。

## 一、两套系统概览

### Mnemopi（oh-my-pi）

```
Mnemopi 实例
├── Working Memory (SQLite 行)
│   ├── content + metadata + importance + veracity
│   ├── vector embedding (ONNX 本地 / OpenAI 远程)
│   └── FTS5 全文索引
│
├── Episodic Memory (压缩后)
│   ├── sleep() 触发 LLM 摘要压缩
│   ├── 分层 tier（0=原始, 1=压缩, 2=深度压缩）
│   └── temporal decay (Weibull 分布)
│
└── 检索
    ├── recall(): 混合检索（向量 + FTS + 重要性 + 时间衰减 + MMR 多样性）
    ├── polyphonic recall: 多信号融合
    ├── recallEnhanced(): LLM 增强回答
    └── reflect(): 基于记忆的 LLM 综合回答
```

**核心理念**：一个智能的、会自动遗忘和压缩的语义记忆库。「像人的记忆一样工作」。

### OpenAnno Memory

```
记忆层级梯（从低到高）
├── Session History      — 原始对话（app DB）
├── Memory Case          — 可复用的 Q&A（app DB + FTS）
├── Checkpoint           — 待办义务（app DB）
├── Spark                — 提炼的洞察（app DB）
├── Project Memory       — 项目持久记录（.openanno/MEMORY.md 文件）
├── Project Context      — 项目稳定画像（.openanno/CONTEXT.md 文件）
├── Topic Record         — 策划好的项目文档（docs/openanno/*.md，MEMORY.md 索引）
└── PACT Proposal        — 跨项目协作规则（app DB → ~/.openanno/PACT.md）

治理层
├── MemoryGovernanceService   — 写入决策（哪个层、是否允许）
├── MemoryPromotionService    — 显式晋升（case → spark → project memory → PACT）
├── MemoryOpportunityService  — 机会发现（哪些内容值得晋升）
└── 结构化 Provenance         — source session/agent/model/published path
```

**核心理念**：一个类型化的、可审计的、有人类可读文件的知识管理体系。「像团队的知识库一样工作」。

---

## 二、逐维度对比

| 维度 | Mnemopi | OpenAnno Memory | 评价 |
|------|---------|-----------------|------|
| **语义检索** | 向量 + FTS 混合检索 + MMR 多样性 | 仅 FTS 关键词搜索 | Mnemopi 远强 |
| **自动压缩** | sleep() LLM 摘要 + episodic tier 降级 | 无自动压缩 | Mnemopi 独有 |
| **时间建模** | Weibull 衰减、recency score | 按 created_at 排序 | Mnemopi 更精细 |
| **记忆分层** | 仅 Working/Episodic 两层 | 8 层类型化记忆梯 | OpenAnno 更丰富 |
| **写入治理** | 无（直接 remember） | MemoryGovernanceService 策略驱动 | OpenAnno 独有 |
| **Provenance** | 仅有 source/timestamp | 完整链：session→agent→model→published path | OpenAnno 更完整 |
| **人类可读** | 无文件输出 | MEMORY.md / CONTEXT.md / Topic Records | OpenAnno 独有 |
| **跨项目规则** | 无 | PACT 提案系统 | OpenAnno 独有 |
| **Checkpoint/TODO** | 无 | 有（待办义务跟踪） | OpenAnno 独有 |
| **集成复杂度** | 独立包，构造函数接入 | 深度绑定 OpenAnno app DB + 文件系统 | Mnemopi 更轻 |
| **LLM 依赖** | sleep/recallEnhanced/reflect 需 LLM | 晋升判断需 LLM | 相当 |
| **独立可移植性** | ✅ 完全独立 npm 包 | ❌ 紧耦合 OpenAnno 架构 | Mnemopi 更强 |

---

## 三、各自最适合的场景

### Mnemopi 最适合

- Agent 在 **单次长对话** 中需要跨 turn 记住上下文
- **大量碎片化事实** 需要语义检索（几百条 working memory）
- 需要 **自动遗忘** 不重要的旧信息（temporal decay）
- 需要「Agent 像人一样记忆」的体验

### OpenAnno Memory 最适合

- **多项目 / 多 session** 之间的知识传承
- 需要 **人类可审计** 的持久记录（MEMORY.md）
- 团队协作中需要 **显式晋升审批** 的知识管理
- 需要区分「临时想法」「待办」「洞察」「持久知识」等不同类型

---

## 四、综合方案：双层记忆架构

### 设计理念

> Mnemopi 作为 **短期 / 语义记忆引擎**，OpenAnno 的层级模型作为 **长期 / 结构化知识管理层**。

```
                            ┌──────────────────────────────┐
                            │     Agent (pi extension)      │
                            │   retain / recall / reflect   │
                            │   remember_case / checkpoint  │
                            │   promote / spark / pact      │
                            └──────────────┬───────────────┘
                                           │
                    ┌──────────────────────┴──────────────────────┐
                    │          Memory Coordination Layer           │
                    │  (annovibe MemoryGovernanceService)          │
                    │  - 根据内容类型路由到正确存储                  │
                    │  - 附加 provenance                           │
                    │  - 管理晋升逻辑                               │
                    └──┬───────────────────────┬──────────────────┘
                       │                       │
        ┌──────────────▼──────────┐  ┌─────────▼──────────────────────┐
        │   Mnemopi Engine        │  │   File-Based Project Memory    │
        │   (SQLite, per-project) │  │                                 │
        │                         │  │   <project>/.annovibe/          │
        │  • 向量 + FTS 混合检索   │  │   ├── MEMORY.md   (持久记录)    │
        │  • 自动压缩 (sleep)      │  │   ├── CONTEXT.md  (项目画像)    │
        │  • 时间衰减              │  │   └── checkpoints.json (待办)  │
        │  • 语义 recall          │  │                                 │
        │  • LLM reflect          │  │   ~/.pi/agent/                 │
        │                         │  │   ├── soul.md     (全局 persona)│
        └─────────────────────────┘  │   └── harness.md  (行为约束)   │
                                     └────────────────────────────────┘
```

### 分层职责

| 层 | 存储 | 用途 | 示例 |
|----|------|------|------|
| **Working** | Mnemopi | Agent 当前 turn 上下文、工具调用结果 | 「QC 报告显示样本 X 的 RIN=8.2」 |
| **Episodic** | Mnemopi (compressed) | 跨 turn 的压缩记忆 | 「项目 P20240156 的 3 个样本已完成 QC」 |
| **Case** | Mnemopi (typed) | 可复用的 Q&A | 「如何查找项目样本的 fastq 路径」 |
| **Checkpoint** | File JSON | 待办义务 | 「样本 Y 需要在分析前重新下机」 |
| **Spark** | Mnemopi (high importance) | 提炼的洞察 | 「这个项目的样本倾向于高 RIN 值但低 mapping rate」 |
| **Project Memory** | MEMORY.md | 持久项目决策 | 「2026-06-06 决定使用 Seurat v5 替代 v4」 |
| **Project Context** | CONTEXT.md | 项目稳定画像 | 「本项目使用 GRCh38 参考基因组」 |
| **Global** | soul.md / harness.md | 全局 persona 和行为约束 | annovibe 已有的 context files |

### Agent Tool 矩阵

```
retain(content, importance, metadata)
  → Mnemopi.remember()
  → 自动进入 Working Memory
  → importance >= 0.7 自动标记为候选 Spark

recall(query, limit)
  → Mnemopi.recall()  混合检索（向量+FTS+时间+MMR）
  → 返回语义最相关的结果

reflect(question)
  → Mnemopi.reflect()  LLM 基于记忆综合回答

remember_case(question, answer)
  → Mnemopi.remember() + memory_type: "case"
  → 附加 provenance

create_checkpoint(task, due_context)
  → 写入 checkpoints.json
  → 下次 session_start 时提示

promote_to_memory(memory_id)
  → 从 Mnemopi 提取内容
  → 格式化追加到 MEMORY.md
  → 记录 provenance

promote_to_context(rule)
  → 更新 CONTEXT.md
  → 通知 agent system prompt 变更

propose_pact(rule, rationale)
  → 写入 PACT 提案
  → 等待用户审批
```

---

## 五、annovibe 实施路径

### Phase A：Mnemopi 核心接入（2-3 天）

```
1. 安装/捆绑 Mnemopi 核心
   - 提取 @oh-my-pi/pi-mnemopi 的 core 部分
   - 移除 oh-my-pi 特有依赖（pi-ai, pi-utils → 替换为 annovibe 等效物）
   - DB 路径：~/.pi/agent/mnemopi/<encoded-cwd>.db

2. 注册 pi tools
   - retain → Mnemopi.remember()
   - recall → Mnemopi.recall()
   - reflect → Mnemopi.reflect()（需 LLM backend）

3. 生命周期管理
   - session_start → 初始化/连接项目 bank
   - session_shutdown → 可选触发 sleep() 压缩
```

### Phase B：治理层（2-3 天）

```
4. 实现 MemoryCoordinationService
   - 基于 OpenAnno 的 MemoryGovernanceService 简化版
   - 路由逻辑：高 importance → Spark 候选，含 Q&A 模式 → Case
   - 自动附加 provenance（session_id, model, timestamp）

5. 文件记忆集成
   - 复用 annovibe 已有的 context-files.ts 管线
   - MEMORY.md / CONTEXT.md 读写
   - promote_to_memory / promote_to_context tools

6. Checkpoint 系统
   - checkpoints.json（项目级）
   - session_start 时注入待办提醒到 system prompt
```

### Phase C：UI & 体验（2-3 天）

```
7. 记忆面板（Sidebar tab）
   - 展示最近 recall 结果
   - 待办 checkpoints 列表
   - MEMORY.md 快速预览

8. 记忆操作快捷入口
   - Chat 中右键消息 → "保存为记忆"
   - "创建待办"按钮
```

### 总预估工期：6-9 天

---

## 六、为什么不是纯 Mnemopi 也不是纯 OpenAnno

| 纯 Mnemopi | 综合方案 | 纯 OpenAnno |
|------------|----------|-------------|
| ❌ 无结构化分层 | ✅ 有类型化层级 | ✅ 有类型化层级 |
| ✅ 向量语义检索 | ✅ 向量语义检索 | ❌ 仅 FTS |
| ❌ 无文件持久记录 | ✅ MEMORY.md 人类可读 | ✅ MEMORY.md 人类可读 |
| ✅ 自动压缩 | ✅ 自动压缩 | ❌ 无压缩 |
| ❌ 无 provenance 链 | ✅ 完整 provenance | ✅ 完整 provenance |
| ❌ 无晋升审批 | ✅ 半自动晋升 | ✅ 显式晋升 |
| ✅ 极简 API | ✅ 渐进复杂度 | ❌ 概念多、接入重 |

### 一句话总结

**Mnemopi 是「记忆引擎」，OpenAnno 是「知识管理体系」。annovibe 需要的是：用 Mnemopi 做存储和检索的发动机，用 OpenAnno 的分层模型做知识的上层建筑。**

就像数据库领域：Mnemopi = PostgreSQL（存储引擎），OpenAnno Memory 的分层模型 = 数据仓库的 medallion architecture（bronze → silver → gold）。两者不矛盾，各司其职。
