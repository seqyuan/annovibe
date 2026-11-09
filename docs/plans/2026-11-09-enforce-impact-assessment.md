# 如果现在把子 agent capability ceiling 切到 `enforce`，会拿走什么？

> 2026-11-09 · 基线 `v0.8.200` · **结论：不要现在切。** 有一个具体的、实测的阻塞项。
>
> **2026-11-09 更新（`v0.8.201`）：阻塞项已修，复测 0/31。** 修法不是改预设，而是改 ceiling 的构造：
> 一个**能委派**（`subagent` 在父的 loadout 里）的父，其 `allowedTools` 额外包含子 agent 自己的
> 五个协作工具（`contact_supervisor` / `intercom` / `bg_wait` / `structured_output` / `watchdog_diff`）。
> 理由是语义的：ceiling 是**许可清单**，不是**供给清单** —— 父没有必要持有子 agent 的上行通道，
> 把"父没有"当成"子不许"就是把管道当成能力。`[]` 仍然表示"父没有工具 → 子也没有"，没有破。
> 复测：`children that would lose at least one tool: 0/31`。原分析与测量局限保留在下面。

## 一句话

按本机真实数据，**31 个子会话里有 5 个（16%）会失去它们实际用过的工具**——
`contact_supervisor`（2 个会话用过）与 `watchdog_diff`（3 个）。这两个都不在 Annovibe 的
`PRESET_AGENT` 里，而 ceiling 正是从"父会话的 active tools"构造的。

## 怎么测的

三份数据，都是本机实物：

1. **子会话用它自己的 JSONL**：扫 `~/.pi/agent/sessions/**/<parentBase>/**/*.jsonl`，
   取首行带 `parentSession` 的文件（31 个），统计每条 assistant 消息里 `type:"toolCall"` 的 `name`。
   —— 这是"子 agent **实际用过**什么"，不是"它声明了什么"。
2. **父会话的 active tools**：Annovibe 记录的 `~/.pi/agent/session-meta/<id>.json`
   与旧版 `annovibe-session-meta.json`（共 5 条），以及 `lib/tool-presets.ts` 的 `PRESET_AGENT`
   —— 后者是 Annovibe 里**唯一**带 `subagent` 的预设，也就是 ceiling 在 Annovibe 下的实际内容：
   `bash · read · edit · write · grep · find · ls · subagent`。
3. **上游的真函数**：用已安装 `pi-subagents@0.84.0` 的 `resolvePiLaunchToolPlan()` 直接算
   `effectiveTools` / `removedTools`，而不是靠读代码猜。

## 结果

31 个子会话用过的工具（括号里是用了它的会话数）：

| 工具 | 会话数 | 在 `PRESET_AGENT` 里？ |
|---|---|---|
| `read` | 27 | ✅ |
| `bash` | 16 | ✅ |
| `edit` | 15 | ✅ |
| `grep` | 12 | ✅ |
| `ls` | 10 | ✅ |
| `find` | 10 | ✅ |
| `write` | 9 | ✅ |
| **`watchdog_diff`** | **3** | ❌ **会被移除** |
| **`contact_supervisor`** | **2** | ❌ **会被移除** |

用 `resolvePiLaunchToolPlan()` 复算同一组输入（ceiling = 上面 7 个 builtin）：

```
requested      : bash, read, edit, write, grep, find, ls, contact_supervisor, watchdog_diff
effectiveTools : bash, read, edit, write, grep, find, ls
removedTools   : contact_supervisor, watchdog_diff
```

**5 / 31 个子会话会失去至少一个它们真的用过的工具。**

## 为什么会这样（不是 bug，但也不是没问题）

ceiling 的语义是"父关掉的，子不能开回来"——所以它按父的 **active** 工具集构造。
Annovibe 的预设是**硬编码的名字列表**（`lib/tool-presets.ts`）：

```ts
PRESET_FULL  = ["bash","read","edit","write","grep","find","ls"]
PRESET_AGENT = [...PRESET_FULL, "subagent"]
```

`contact_supervisor` / `watchdog_diff` 是 pi-subagents 注册的**扩展工具**，没有出现在任何预设里。
于是 Annovibe 下"父的 active tools"里没有它们 → 子 agent 也不该有。
**但子 agent 实际上在用**（在本机它是从 `pi` CLI 父会话启动的，那里的父确实有这些工具）。

也就是说，切到 enforce 之后，同一套 agent 定义在两种父环境下会有两种行为：

- 从 `pi` CLI 启动（父有扩展工具）→ ceiling 含它们 → 不受影响；
- 从 Annovibe 启动（父按预设收窄）→ ceiling 不含 → 子 agent 静默失去与 supervisor 通话的能力。

R6 已经抓过同一个类别的失败形态：**"父保留 `subagent` 但关掉 `read`，子 agent 直接启动失败"**。
这里是它的兄弟：**不失败，但静默少一个能力**——更难被发现。

## 建议（按顺序）

1. **先补预设**：给 `PRESET_AGENT` 加上"子 agent 合法需要的协作工具"
   （至少 `contact_supervisor`；`watchdog_diff` 要看它是不是只对 watchdog 类 agent 有意义）。
   这件事无论切不切 enforce 都该做——今天从 Annovibe 起的子 agent 本来就可能缺这些工具。
2. **用审计行做门槛，而不是用时间**：`~/.pi/agent/subagent-audit.jsonl` 已经在记每次 launch 的
   `policy` 与 `allowedTools`。切 enforce 之前应当能看到一批真实数据里
   **`allowedTools` 覆盖了子会话实际用到的全部工具**。（目前这份文件在本机还没有真实使用数据——
   Annovibe 侧是从 0.8.196 才写，而已发布的 npm 版本还没到这一版。）
3. **切的时候分两步**：先 `enforce` + 面板提示全开（`not-synced` 已经有 warn），观察一周；
   再讨论默认值。
4. **不要**为了"让数字好看"把 `denyExtensions` 或 `allowedTools` 调松——那是把治理变成装饰。

## 已知的测量局限（写在结论旁边，不藏）

- "子会话用过什么"是**下界**：被 ceiling 拦掉的工具不会出现在 JSONL 里（它根本没注册）。
  所以真实影响只会 ≥ 上面的数字。
- 父会话的历史 active tools 大多**没有记录**（本机 630 个父会话里只有 5 个有
  `session-meta`），所以"父用什么"这一侧主要靠 `PRESET_AGENT` 这个**当前**预设推断，
  不是逐会话还原。
- `PRESET_WORKBENCH`（带 kernel 工具）已不在 UI 里提供，但老会话仍在用；
  那些会话如果起子 agent，`kernel_plot_*` 同样会被移除（本机样本里没有出现）。
