# Qoder 智能体创建 UI 规格书（Agent / Custom Agent 创建与管理界面）

> 目标：供其他 AI agent 据此复刻 Qoder 桌面端「智能体（Agent）创建与管理」界面。
> 本文以**本机真实应用资源**为主要证据，辅以官方文档与应用内设置接口 schema；所有条目区分「事实」与「推断」。

---

## 0. 文档元信息与证据基线

| 项 | 值 | 来源 |
| --- | --- | --- |
| 本机应用 | `/Applications/Qoder CN.app`（Qoder CN，国内版） | 事实·本机 |
| 应用版本 | `0.6.2`（stable），build `97042013`，commit `8f86161f553848381244565b31db4ea6983fa8ca`，构建时间 `2026-12-02T18:40:20Z` | 事实·`Contents/Info.plist`、`Resources/build-manifest.json` |
| 技术栈 | Electron `43.8.4`（darwin x64）；渲染层为 Vite 打包的 React（minified） | 事实·`Info.plist`（ElectronAsarIntegrity / Electron Framework.framework）、`build-manifest.json` |
| 资源包 | `Resources/app.asar`（约 193 MB）+ `app.asar.unpacked/node_modules`（原生模块） | 事实·本机 |
| 渲染主 bundle | `out/renderer/assets/D1wVF1_s.js`（约 19 MB，组件与逻辑） | 事实·asar 清单 |
| i18n bundle | `out/renderer/assets/BgWmn0oo.js`（约 3.2 MB，含 `zh` / `en` / `zh-HK` / `ko-KR` 四套文案） | 事实·asar 提取 |
| 共享常量 chunk | `out/renderer/assets/C2-Plp0e.js`（`AGENT_CONFIGURATION_DEFAULTS` 等） | 事实·asar 提取 |
| 官方文档 | `https://docs.qoder.com/qoder/custom-agents.md`、`https://docs.qoder.com/qoder/custom-agent-teams.md`（已成功抓取全文） | 事实·文档 |
| 应用内接口 | MCP `qoder-settings.manage_app_agent` 的 JSON Schema（list/get/create/update/set_enabled/archive/restore） | 事实·接口 |
| 辅助快照 | Qoder Helper skill `settings-map.md`（设置分组快照，非版本绑定） | 事实·快照（可能过时） |
| 提取方式 | 只读解析 asar 头 + 按偏移读取文件，产物存于工作区 `evidence/`；**未修改任何应用文件** | 事实·方法 |

**标注约定**

- `[事实·代码]`：来自渲染层组件/常量代码（已提取切片核对）。
- `[事实·i18n]`：来自应用内语言文件（英文原文逐字核对；中文若仅核对繁体 `zh-HK`，标 `※`，简体为推断）。
- `[事实·接口]`：来自 `manage_app_agent` schema 或实际调用结果。
- `[事实·文档]`：来自官方文档（全球版英文文档，可能与 CN 0.6.2 存在版本差异，见 §8）。
- `[推断]`：由证据合理推导，未直接核实（含未读取的组件切片、未提取的常量）。
- 界面标签一律给出 **英文原文 + 中文译名**；中文译名若为本文翻译而非应用内文案，标 `〔译〕`。

**重要版本提示**：本机为 **Qoder CN 0.6.2**。官方文档描述的若干标签/规则与本 build 不一致（如执行者选择器分区名、团队成员上限、名称可否修改），本文**以本机 build 为准**，差异集中列于 §8。

---

## 1. 信息架构与页面流

### 1.1 入口

1. **设置 → Agents**：用户菜单 → Settings（macOS `⌘+,`）→ Integrations 分组 → `Agents`（中文 `智能体`）。`[事实·i18n：settings.agentProfiles="Agents"/"智能体"；settings-map 快照分组]`
   - 设置页内路由：`kind:"settings", section:"agents"`。`[事实·代码]`
   - 文档另提及「可从扩展管理进入」`[事实·文档]`；CN build 中编辑器内「Search in Extensions」会跳转扩展页并保留草稿 `[事实·代码]`。
2. **执行者选择器 → Customize Agents**：新任务页顶部点击 `Qoder` 名称或箭头 → 菜单底部 `Customize Agents`（中文 `前往自定义`）→ 打开设置 Agents 页。`[事实·i18n + 文档]`
3. **对话式创建**：本机任务中让 Qoder 生成智能体草稿 → 草稿卡片 `Continue configuration` → 配置表单。`[事实·文档 + 接口 + 代码]`
4. **编辑器内 Task 按钮**：已有智能体编辑页头部 `Task`（`任务`）→ 以该智能体开新任务。`[事实·i18n + 代码]`

### 1.2 路由参数（设置 Agents 页）`[事实·代码]`

| 参数 | 取值 | 含义 |
| --- | --- | --- |
| `agentLocation` | `local`（默认）/ `cloud` / `other` | 列表位置过滤；创建表单的默认执行位置入口 |
| `agentCreateMode` | `choose` / `blank` / `templates` / `ai` | 创建流程阶段 |
| `agentTemplateId` | 模板 slug（如 `codeReviewer`、`delivery-<key>`） | 选中的模板 |
| `agentDraftId` | 内存草稿 id（`agent-draft-<ts>-<seq>`） | 草稿种子（来自 Builder/模板/扩展跳转保留） |
| `agentBuilderSessionId` | 会话 id | AI Builder 会话 |
| `agentId` | 智能体 id | 编辑已有智能体 |

### 1.3 页面流总览

```
设置 → Agents 列表
 ├─ (无任何智能体时) 直接显示「创建起点选择」Hero 页 [事实·代码]
 ├─ Create Agent ──► 创建起点选择 (choose)
 │                    ├─ Let Qoder generate for you ─► AI Builder 会话 (ai)
 │                    │        └─ 草稿卡片 Continue configuration ─► 配置表单 (blank + draftId)
 │                    ├─ Create from blank ─► 配置表单 (blank)
 │                    └─ Create from template ─► 模板列表 (templates)
 │                             └─ 点击模板 ─► 配置表单 (templates + templateId，预填)
 │                                   └─ Save Agent ─► 返回列表 + toast「Agent created」
 ├─ 行内 Edit ─► 编辑表单 (agentId) ─ Save Agent ─► toast「Agent saved」
 ├─ 行内开关 ─► (有未完成任务时) 停用确认弹窗
 ├─ Archive ─► 归档确认弹窗 ─► 移入 Archived
 ├─ Archived 过滤 ─► Restore / Delete(永久删除确认)
 └─ Other devices ─► 只读目录
新任务页 ─ 执行者选择器 ─ Agents 分区选择智能体 / Agent Teams 分区选择团队
```

---

## 2. 通用组件与视觉模式 `[事实·代码，除注明外]`

| 组件 | 形态 | 说明 |
| --- | --- | --- |
| 页面头 `Ps` | `h1` 20px medium + 可选 12px 描述 + 右侧动作区 | 列表页/模板页标题 |
| 面包屑 `e7` | 13px，`Agents › Create Agent › 步骤名`，可点击回退 | 创建/编辑页 |
| 分区卡片 `y2` | 带标题的 section（圆角容器），内部为行列表 `O0` | 如 Basic information |
| 设置行 `Ce` | 左：标题(+描述)；右：控件；`layout:"stacked"` 时控件在下方整宽 | 表单基本单元 |
| 分段控件 `D4/Jt` | 水平 segmented（位置过滤、Current/Archived） | 列表过滤 |
| Tabs `dt/ut/ht/w0` | 小分段式 tab（执行位置 Local/Cloud、权限模式、Allowed/Disallowed） | 表单内选择 |
| 下拉选择 `KW` | 触发器为 field 样式按钮，弹出菜单；支持 loading/failed 态 | 模型选择 |
| 多选 combobox `XV` |  chips + 搜索 + 移除；`searchable:false` 时为纯多选 | 生效范围、云端工具规则 |
| 开关 `C2` | size sm Switch，带 aria-label/tooltip | 启用/停用 |
| 按钮 `J` | variant：primary / tertiary / ghost / outline / destructive | 各处 |
| 徽章 `F0` | size sm；color success/error/warning/slate；appearance subtle/outline | 状态、类别、工具规则 |
| 对话框 `k2/M2` | size sm/lg；标题+描述+footer（Cancel 左、主动作右，破坏性动作为 destructive） | 确认类 |
| Toast `C1` | success / error / info | 保存/归档/失败反馈 |
| 空态 `N0` | 图标/插图 + 标题 + 描述（可带按钮） | 列表/目录空态 |
| 头像 `T4` | 圆形/方形，md/sm；内置 Qoder 特殊标识；随机色+图案种子 | 列表/表单 |

表单容器：`form` 内 `fieldset`，`max-w-[820px]` 居中，页面 `px-5 py-8 sm:px-8`，可滚动。`[事实·代码]`

---

## 3. 逐屏规格

### S1. 智能体列表页（Settings → Agents，Current device）

**布局分区** `[事实·代码]`
1. 页头：标题 `Agents`/`智能体` + 描述 `Manage reusable local and cloud agents.`〔译：管理可复用的本机与云端智能体〕（`cloudConfiguration.unifiedAgentsDescription`，EN 事实；zh 未核实）+ 右侧：刷新图标按钮（tooltip `Refresh list`/`刷新列表`）+ 主按钮 `Create Agent`/`创建智能体`。
2. 过滤行：左 = 位置分段 `Current device` / `Cloud devices`（仅云端可用时显示）/ `Other devices`（aria：`Filter agents by execution location`）；右 = 列表分段 `Current`/`当前` ｜ `Archived`/`已归档`（aria：`Agent list`/`智能体列表`）。
3. 行列表（每行一个 SettingRow）。

**行结构** `[事实·代码]`
- 左：圆形头像（md）。
- 标题行：名称 + 执行位置小图标（云/本机，tooltip 为 `Cloud`/`Local`；位置过滤激活时本机图标隐藏）+ 状态徽章组。
- 描述：智能体描述；内置 Qoder 显示 `The Qoder you know and use :)`/`就是你一直在用的 Qoder :)`；插件/工作区定义显示来源行 `Plugin: {{name}}`/`插件：{{name}}`、`Workspace: {{name}}`/`工作区：{{name}}`（`Built-in`/`内置`、`My agent`/`我的 Agent`）；Markdown 迁移失败显示红色 alert。
- 状态徽章：本机运行状态 `Available`/`Unavailable`/`Checking`；协作状态 `Collaboration · {{status}}`/`协作 · {{status}}` 或 `Agent Team · {{status}}`；徽章 title 附生效范围（`Main agent · Subagent` 等，` · ` 分隔）。
- 右侧控件：启用 Switch（aria `Enable or disable {{name}}`）→ Edit 图标按钮（aria `Edit {{name}}`，tooltip `Edit`/`编辑`）→ `Archive`/`归档`（tertiary）。

**控件与规则**
| 控件 | 标签 EN/zh | 行为 |
| --- | --- | --- |
| 启用开关 | `Available for assignment` / `Disabled`（状态文案） | 关闭时若有未完成任务（queued/starting/running/waiting-user）弹停用确认；内置 Qoder 开关禁用，tooltip `The default Qoder is always available and cannot be disabled.`；Forge 管理的智能体不可单独停用（info toast `This agent is managed by Forge and cannot be disabled individually.`/`此 Agent 由 Forge 管理，无法单独停用。`）`[事实·代码+i18n]` |
| Edit | `Edit`/`编辑` | 进入编辑表单；归档行不显示 |
| Archive | `Archive`/`归档` | 归档确认弹窗（S13-D1）；内置与 Forge 管理项不显示 |
| 刷新 | `Refresh list`/`刷新列表` | 刷新 agent+runtime（本机）或云端目录；loading 时图标旋转、禁用 |

**状态**
- 空态（本机无智能体且云端无智能体）：整页替换为 S4 创建起点 Hero。`[事实·代码]`
- 列表空（过滤后）：`No local agents` / `No archived Agents`/`暂无已归档的智能体`。`[事实·i18n]`
- 加载：`Loading…`（`common.loading`，zh 未核实）；云端 `Loading cloud configuration…`。`[事实·i18n]`
- 错误：本机加载失败插图空态（标题 `subagents.loadErrorTitle`，文案未提取）；云端 `Cloud agents could not be loaded` + 具体错误码文案。`[事实·i18n+代码]`

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Agents                                          [⟳]  [ Create Agent ]    │
│ Manage reusable local and cloud agents.                                  │
│                                                                          │
│ [ Current device | Cloud devices | Other devices ]     [ Current |Archived]│
│ ┌──────────────────────────────────────────────────────────────────────┐ │
│ │ (◉) Qoder            [Available] [Collaboration · Online]   [开关●] [✎]│ │
│ │     The Qoder you know and use :)                                    │ │
│ ├──────────────────────────────────────────────────────────────────────┤ │
│ │ (◉) Code review assistant  ☁  [Available]        [开关●] [✎] [Archive]│ │
│ │     Reviews code changes…        Main agent · Subagent               │ │
│ ├──────────────────────────────────────────────────────────────────────┤ │
│ │ (◉) My cloud agent         ☁  [Available]        [开关●] [✎] [Archive]│ │
│ │     …                                                                │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────────┘
```
（线框为示意；图标 ☁/本机图标、徽章颜色：online=success，registration-failed=error，offline/reconnecting/capacity-waiting=warning，其余 slate `[事实·代码]`）

### S2. 列表页 — Cloud devices / Other devices 变体

- **Cloud devices**：行来自云端目录；状态徽章 `Available`/`Disabled`（由 `invocationPolicy!=="disabled"` 决定）；生效范围固定显示 `Projects, discussions, and Agent Teams`；内置云端 Qoder 描述 `Your Qoder Cloud Agent :)`/`你的Qoder 云端智能体:)`，开关禁用；停用走云端确认弹窗（S13-D3，文案 `Disabling blocks new tasks and requests that running cloud tasks stop…`）；归档/恢复/删除可用，Edit 可用。默认项排在最前（排序代码事实）。空态 `No cloud Agents`。`[事实·代码+i18n]`
- **Other devices**：只读。云端目录中的其他设备智能体可归档/恢复/删除但无 Edit/开关；另附对等设备目录区（`Other devices`/`其他设备`）：行 = 头像+名称+`Online`/`Offline`/`Status unknown` 徽章+描述，无控件。提示 `Public profiles are read-only. Execution settings are stored on the device running each Agent.`/`仅可查看公开资料，执行配置保存在其运行设备。`；未登录 `Sign in to view Agents on other devices.`/`登录后查看其他设备的智能体。`；加载 `Loading Agents on other devices…`/`正在加载其他设备的智能体…`；失败 `Agents on other devices could not be loaded` + `Refresh failed. Profiles and statuses are from the previous load…`；空 `No Agents on other devices`/`暂无其他设备的智能体`；环境不支持 `Agents on other devices are unavailable in this environment.`。`[事实·代码+i18n]`

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Agents                                          [⟳]  [ Create Agent ]    │
│ [ Current device | Cloud devices | Other devices ]     [ Current |Archived]│
│  Other devices（只读目录区）                                              │
│  仅可查看公开资料，执行配置保存在其运行设备。                               │
│ ┌──────────────────────────────────────────────────────────────────────┐ │
│ │ (◉) Research assistant   [Online]                                    │ │
│ │     Collects evidence…                                               │ │
│ │ (◉) Planner              [Offline]                                   │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────────┘
```

### S3. 列表页 — Archived 过滤与永久删除

- 切换到 `Archived`/`已归档`：行隐藏启用开关与 Edit；显示 `Restore`/`恢复`（tertiary）与 `Delete`（tertiary，仅非内置且定义状态允许时）。`[事实·代码]`
- 空态：`No archived Agents`/`暂无已归档的智能体`；团队 `No archived teams.`。`[事实·i18n]`
- Delete → 永久删除确认（S13-D4）。删除本机智能体调用 `delete(id, profileRevision)`；云端调用 `delete(id, expectedUpdatedAt)`；若为团队 Leader 受保护则报错 `agent_team_leader_protected`（可列出受影响团队名）。`[事实·代码]`
- 归档/恢复失败 toast：`Could not archive this Agent. Try again.`/`归档失败，请重试。`、`Could not restore this Agent. Try again.`/`恢复失败，请重试。`；定义文件类错误（目标已存在/无权限/已变化/需重启恢复/文件缺失）均有专门文案。`[事实·i18n]`

```
┌──────────────────────────────────────────────────────────────────────────┐
│ [ Current device | Cloud devices | Other devices ]    [ Current |Archived]│
│ ┌──────────────────────────────────────────────────────────────────────┐ │
│ │ (◉) Old reviewer                                        [Restore][Delete]│
│ │     …                                                                │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
│  Delete 弹窗：                                                           │
│  ┌────────────────────────────────────────────┐                          │
│  │ Permanently delete “Old reviewer”?         │                          │
│  │ This cannot be undone. The shared archived │                          │
│  │ Markdown file on this device will be …     │                          │
│  │                 [ Cancel ]  [ Delete ]⚠    │                          │
│  └────────────────────────────────────────────┘                          │
└──────────────────────────────────────────────────────────────────────────┘
```

### S4. 创建起点选择（Create Agent → choose；亦为列表全局空态）

**布局** `[事实·代码]`
- 居中容器 `max-w-[1184px]`，`px-4 py-6`，文本居中。
- Hero 插图：`agent-creation-figure-*.webp`，宽 220px、比例 55/62，径向渐变遮罩；允许动效时 hover 触发弹性网格动画（尊重 prefers-reduced-motion）。团队版插图宽 288px、3/2。
- 标题 `Create your Agents`/`创建你的智能体`（24px semibold）；描述（13px，max-w 592px）：`Create a custom Agent tailored to your workflow. Define its role, instructions, and capabilities so it can handle tasks exactly the way you need.`/`创建贴合你工作流的自定义智能体。定义它的角色、工作指令和可用能力，让它按照你需要的方式处理任务。`
- 模式卡片：`max-w-[560px]`，圆角边框容器，**三行列表按钮**（h-12，左文字 14px，右圆形 chevron 图标，hover 变主色），行间细分隔线。**顺序固定**：
  1. `Let Qoder generate for you`/`让 Qoder 为你生成` → `ai`
  2. `Create from blank`/`从空白创建` → `blank`
  3. `Create from template`/`从模板创建` → `templates`
- 说明文案（i18n 存在，渲染位置未核实〔推断：Hero 下方或卡片上方〕）：`Choose a starting point: configure from scratch, adapt a template, or begin with a short description of what you need.`/`选择一个起点。你可以从空白配置、现成模板或一段需求描述开始。`；`Every path lets you review the model, instructions, and capabilities before creating the Agent.`/`无论选择哪种方式，创建前都可以继续调整模型、工作指令和可用能力。`
- 面包屑：`Agents › Create Agent`（choose 阶段不显示第三级）。`[事实·代码]`

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Agents › Create Agent                                                    │
│                        ┌─────────────┐                                   │
│                        │  (插图 220px)│                                   │
│                        └─────────────┘                                   │
│                     Create your Agents                                   │
│        Create a custom Agent tailored to your workflow. …                │
│        ┌────────────────────────────────────────────────┐                │
│        │ Let Qoder generate for you                  (→) │                │
│        │────────────────────────────────────────────────│                │
│        │ Create from blank                           (→) │                │
│        │────────────────────────────────────────────────│                │
│        │ Create from template                        (→) │                │
│        └────────────────────────────────────────────────┘                │
└──────────────────────────────────────────────────────────────────────────┘
```

### S5. 模板列表（templates）

**布局** `[事实·代码]`
- 页头：`Create from template`/`从模板创建` + 描述 `Click a template to configure it, or use its arrow to preview skills and instructions.`/`点击模板进入配置，或通过右侧箭头展开技能与工作指令。`
- 分区 `Choose a template`/`选择模板`；内容 `max-w-[820px]`。
- 每模板一行（SettingRow）：圆形头像 + 名称 + 类别徽章（subtle slate）+ 描述 + 右侧展开箭头（disclosure）；**整行主操作 = 使用该模板**（aria `Use {{name}} template`/`使用 {{name}} 模板`）。
- 展开内容：`Skills`（徽章列表，如 `code-review`、`testing`）+ `Instructions`/`工作指令`（pre-wrap 全文）。展开/收起 aria：`Expand {{name}} template details` / `Collapse {{name}} template details`。
- 内置示例模板（i18n 全量核实）：
  | slug | 类别 EN/zh | 名称 EN/zh | Skills |
  | --- | --- | --- | --- |
  | `codeReviewer` | Engineering/工程 | `[Example] Code reviewer`/`【示例】代码审查员` | code-review, testing |
  | `implementationPlanner` | Planning/规划 | `[Example] Implementation planner`/`【示例】实现规划师` | planning, architecture |
  | `researchAssistant` | Research/研究 | `[Example] Research assistant`/`【示例】研究助手` | research |
  - 另有扩展模板集（代码中 `WD` spread）与「软件交付」类模板（`Software delivery`/`软件交付`，slug `delivery-<key>`，来自团队模板预设成员，头像预设 bird）。具体条目未提取 → §9 待核实。`[事实·代码（存在性）；条目推断]`
- 选择模板 → 进入配置表单并预填，顶部提示条（主色浅底圆角）：`Configuration was started from “{{name}}”. You can adjust it before saving.`/`已从“{{name}}”带入配置，可继续调整后保存。` `[事实·代码+i18n]`
- 其他文案（存在，渲染位置未核实）：`Search templates`/`搜索模板`、`Browse templates`/`浏览模板`、`No templates match your search`/`没有匹配的模板`、`Select a template to inspect it`/`选择一个模板查看详情`、`Use this template`/`使用此模板`。模板不可用：`Template unavailable`/`模板不可用` + `This client could not find the template. Use “Create agent” above to go back and choose another template.`/`当前客户端找不到此模板。通过上方“创建智能体”返回并重新选择模板。` `[事实·i18n]`
- 文档提示：模板引用的 Skill 不代表本机已安装；不可用时可取消引用或去市场搜索。`[事实·文档]`

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Agents › Create Agent › Start from a template                            │
│ Create from template                                                     │
│ Click a template to configure it, or use its arrow to preview …          │
│ ┌ Choose a template ───────────────────────────────────────────────────┐ │
│ │ (◉) [Example] Code reviewer        [Engineering]                  (⌄) │ │
│ │     Reviews code changes, calls out risks…                           │ │
│ │   ┌ 展开 ──────────────────────────────────────────────────────────┐ │ │
│ │   │ Skills: [code-review] [testing]                                │ │ │
│ │   │ Instructions: You are a strict but constructive code review …  │ │ │
│ │   └────────────────────────────────────────────────────────────────┘ │ │
│ │ (◉) [Example] Implementation planner [Planning]                   (⌄) │ │
│ │ (◉) [Example] Research assistant     [Research]                   (⌄) │ │
│ │ (◉) …delivery presets…               [Software delivery]          (⌄) │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────────┘
```

### S6. 配置表单 — Local（创建 / 编辑）

**页头** `[事实·代码]`
- 面包屑：`Agents › Create Agent › Configure Agent`（编辑：`Agents › Edit Agent`；编辑态面包屑仅两级）。
- 右侧动作（编辑态）：刷新图标（tooltip `Refresh this Agent`）→ `Task`/`任务`（tertiary，智能体停用时禁用）→ `Archive`/`归档`（destructive，内置/Forge/已归档不显示）→ 主按钮 `Save Agent`（submit）。
- 创建态右侧仅 `Save Agent`（无 Task/Archive/刷新）。
- 表单标题文案（i18n）：创建 `Choose a model and define instructions so the Agent can be used in Issues or tasks.`/`设置模型和工作指令，创建后即可在 Issue 或任务中使用。`；编辑 `Adjust this Agent's model, instructions, and available capabilities.`/`调整此智能体的模型、工作指令和可用能力。`（渲染位置未核实〔推断：页头描述〕）。

**分区与字段顺序** `[事实·代码]`

1. **（模板提示条，若来自模板）**
2. **Basic information / 基本信息**（描述 `Set the Agent's name, description, and avatar.`/`设置智能体的名称、说明和头像。`）
   | 字段 | 控件 | 标签 EN/zh | 默认 | 校验/规则 |
   | --- | --- | --- | --- | --- |
   | Avatar | 头像预览 + `Randomize avatar`/`随机换一个`（tertiary 按钮） | `Avatar`/`头像`；描述 `Random background-color and pattern combinations. Custom avatars are not available yet.`/`随机组合背景色与花纹，暂不支持自定义。` | 随机生成（种子=名称/id） | 另有 `Choose avatar`/`选择头像`、`Official presets`/`官方预设`（Duck/Dog/Gorilla/Crocodile/Bird = 小鸭/小狗/小猩猩/小鳄鱼/小鸟）、`Upload`/`上传`、`Clear avatar`/`清除头像`；上传限制：静态 PNG/JPEG/WebP/GIF（含动画），≤256 KiB 且 ≤2048×2048；错误文案 `Choose a static PNG, JPG, or WebP image.`、`Avatar images must be 256KB or smaller.`、`Could not read the avatar…`；上传中 `Uploading avatar…`/`正在上传头像…`，保存需等上传完成。预设/上传选择器的具体弹出形态未核实〔推断〕 |
   | Name | 单行文本输入（创建时 autoFocus） | `Name`/`名称`；placeholder `Example: Code review assistant`/`例如：代码审查助手` | `""` | **本机上限 80 字符**（trim 后计数）；错误 `The name must be {{max}} characters or fewer. Shorten it before saving.`/`名称不能超过 {{max}} 个字符，请缩短后再保存。`；空名称阻止保存（`The Agent name cannot be empty. Keep editing and enter a name.`）；**创建后名称只读条件**：`nameReadOnly` 或「已有智能体且无 Markdown 定义引用」时 readOnly 并显示 `The name can't be changed after creation yet.`/`创建后暂不支持修改名称。`（有定义引用的本机智能体在 UI 上可改名，与文档冲突 → §8/§9） |
   | Description | 多行文本 textarea，rows=2 | `Description`/`说明`；placeholder `A one-line summary of what it is good at`/`一句话说明它擅长什么` | `""` | maxLength：本机 **500**，云端 **4000**（代码事实）；非必填 |
3. **Execution configuration / 执行配置**（描述 `The Agent runs on this device. Model and permission policy determine its execution behavior.`/`智能体在这台设备上执行；模型和权限策略决定具体执行方式。`）
   | 字段 | 控件 | 标签 EN/zh | 默认 | 规则 |
   | --- | --- | --- | --- | --- |
   | Execution location | 分段 Tabs（宽 160px）：`Local` / `Cloud` | `Execution location`/`执行位置` | 创建：入口位置（从 Cloud 列表进入且云端可用时为 cloud，否则 local）；**编辑：锁定** | 创建描述 `Choose whether this device or the cloud runs this agent. This cannot be changed after creation.`；编辑描述/tooltip `Execution location cannot be changed after the agent is created.`；编辑/已创建云端未完成/内置/云端不可用时禁用。（settings 命名空间另有旧文案 `Runs on this device. Switching devices is not supported yet.`/`当前由这台设备执行，创建后暂不支持切换。`，编辑器实际使用 cloudConfiguration 文案） |
   | Model | 下拉选择（field 触发器，宽 160px） | `Model`/`模型`；描述 `The default model for new tasks and collaboration runs with this Agent. A task selection applies only to that task.`/`作为此智能体新任务和协作执行的默认模型；任务中选择其他模型只影响该任务。` | 本机创建 = `Follow definition`/`跟随定义`（值 `""`/null） | placeholder `Select a model`/`选择模型`；选项含 `{{model}} (default)`/`{{model}}（默认）`、个人 API Key 模型 `{{model}} · {{provider}} (personal)`（描述：使用你的 Key、Provider 计费、仅本机）；加载 `Loading available models…`/`正在读取可用模型…`；失败 `The model list could not be loaded. The existing model was not changed.`/`模型列表暂时无法读取。已有模型不会被自动替换。`；失效模型 `{{model}} (unavailable)` 且阻止保存 `This model is unavailable. Choose another model for this Agent before saving.`/`当前模型不可用。请为这个智能体选择另一个模型后再保存。` |
   | Default permissions | 分段 Tabs（宽 160px） | `Default permissions`/`默认权限`；描述 `The default permissions for new tasks and collaboration runs with this Agent. A task selection applies only to that task.`/`作为此智能体新任务和协作执行的默认权限；任务中选择其他权限只影响该任务。` | **`auto`（Auto approve/自动审批）** | 选项：`Ask every time`/`每次询问`（acceptEdits）、`Auto approve`/`自动审批`（auto）、`Full access`/`完全访问`（bypassPermissions）；选项描述（zh 事实）：每次询问=「执行命令、修改 Workspace 外文件或访问网络前，始终询问」；自动审批=「仅在检测到潜在风险时询问」；完全访问=「不再询问，可自由访问你的文件、终端和网络」；企业策略可禁用 auto/Full access（禁用项不可选，提示「管理员已禁用自动审批/完全访问…」）；策略未确认时提示并回退；Markdown 定义自带模式时显示 `Markdown setting: {{mode}}`※；云端固定 Full access 且禁用 |
   | Usage scopes | 多选 combobox（stacked 整宽，不可搜索） | `Usage scopes`/`生效范围`※；描述 `Removing a usage scope lets the current turn finish and prevents subsequent selections and calls in that scope.`※ | **`["main","subagent"]`** | 选项：`Main agent`/`主 Agent`※、`Subagent`/`子 Agent`※、`Projects/Discussions`/`项目/讨论`※（团队功能开启时协作项文案可为 `Projects, discussions, and Agent Teams`※）；空提示 `No usage scopes selected`※；内置智能体隐藏 subagent 项；仅启用时显示该行〔推断：开关行位于本区域，标签 `Available for assignment`，描述 `Turning this off interrupts all unfinished tasks and stops new tasks. Historical records remain.`〕 |
   | 协作状态（条件显示） | 状态徽章 + 动作按钮 | `Collaboration`/`协作`；`Use in Issues and discussions`/`允许在 Issue 和讨论中使用`（开关，描述见下）；`Allow use in Agent Team`/`允许在 Agent Team 中使用` | 关 | 开启协作且（设置变更或状态非 online）时显示：状态徽章（`Online`/`Connecting`/`Reconnecting`/`Device offline`/`Preparing`/`Registration failed`/`Collaboration off`/`Online capacity reached`/`Status unknown` 及对应 zh）+ 说明 + 按钮 `Register and connect`/`登记并连接`、`Retry registration`/`重试登记`、`Reconnect`/`重新连接`、`Connecting…`/`正在连接…`；未保存提示 `Save this setting to update registration and connection.`/`保存这项设置后，系统会更新协作登记和连接。`；失败 `Could not connect to the collaboration service. Local tasks are unaffected; try reconnecting.`/`未能连接协作服务。普通本机任务不受影响，可重试连接。` |
   | Invocation policy（云端/协作） | 下拉 | 选项 `Owner only`、`Discussion members`（其余 `Disabled`/`Project members`/`Discussion and project members` 视策略禁用） | 未核实〔推断 owner_only〕 | 企业策略限制可选访问模式 |
4. **（本机 Runtime 未就绪横幅）**：浅底圆角条 `The local execution environment is unavailable. Make sure Qoder CLI is available on this device, then detect it again.` + `Detect again`（outline 按钮）。此时 Save 不显示/不可用。`[事实·代码+i18n]`
5. **Instructions / 工作指令**（内置 Qoder 不显示本区）
   - 行标签 `Instruction content`/`指令内容`；描述 `Define the Agent's responsibilities, boundaries, output style, and behaviors it should avoid.`/`明确智能体的职责、边界、输出方式和需要避免的行为。`
   - textarea：rows=8，min-h-40，可垂直拉伸；placeholder `Describe the Agent's job, boundaries, tone, and execution preferences.`/`描述这个智能体的职责、边界、语气和执行偏好。`
   - **本机自定义智能体必填**：`Enter instructions for this Agent before saving.`（zh 未核实）；maxLength 常量未提取（接口 schema 为 60000 → §9）。
6. **Response style / 回答风格**（仅本机内置 Qoder，见 S8）
7. **Optional capabilities / 可选能力**〔zh 未核实〕（描述 `Configure Skills, MCP, and tool policies.`）
   - 本机自定义：Skills / MCP 选择器（`Skills`、`MCP server references`；提示 `Select the Skills this Agent can use.`、`Select configured MCP servers for this Agent.`；另有 `Plugins` 文案 `Select the Plugins this Agent can use. No Plugin is loaded when none is selected.`）+ Tool permissions（S9）。
   - 内置 Qoder：单行 `Device capabilities` + 描述 `Built-in Qoder automatically uses enabled and available Skills, MCP servers, and Plugins on the execution device. Tool permissions follow the built-in Runtime and current session permission mode.`（无控件）。
   - 能力选择器状态文案：`{{count}} selected`、`Search {{name}}`、`Add`、`No matches`、`Loading capabilities…`、`Could not load capabilities. Your selections are preserved.` + `Retry`、空态 `No Skills installed. Install Skills in Extensions first.` / `No enabled MCP servers. Configure and enable servers in Extensions first.` / `No Plugins available. Install and enable Plugins in Extensions first.`、缺失引用 `Unavailable in the current catalog. The existing reference is preserved and can be deselected.` + `Search in Extensions`（跳转扩展市场并保留草稿）、无目录运行时 `This runtime does not provide a catalog yet. Add existing capability references one at a time.` + 引用名输入、`Not configured`、`Not supported by the current execution environment`。`[事实·i18n；选择器内部布局推断]`
8. **页脚动作**（同页头右侧；对话框宿主时 portal 到对话框 footer）。

**保存行为** `[事实·代码]`
- 提交校验优先级（blockedReason）：云端不可用 → 云端工具规则非法 → 定义状态错误（missing/conflict/invalid）→ 名称超长 → 名称为空 → 本机 Runtime 未就绪 → 模型加载中 → 模型加载失败 → 所选模型不可用；另加指令必填校验。
- 保存中：按钮文案 `Saving…`，表单 pending；成功 toast `Agent created`（新建）/`Agent saved`（编辑），新建后返回列表（云端智能体回 Cloud 过滤）。
- 失败：弹窗标题 `Could not save the Agent.` + 具体原因 + `Close`；云端同步类错误文案：`Cannot rename: a local file or Agent already uses this name…`、`The cloud name is confirmed, but a local file or Agent already uses this name…`、`Agent details were saved to the cloud, but the local file could not be synced. Retry syncing…` + `Retry sync`、`Agent details were updated on another device. Reopen the editor…`、`The Agent name or description did not pass content review…`、`The Agent save result is not confirmed yet…`、`Could not read or save cloud Agent details…`。
- 离开守卫（脏表单）：弹窗 `Save changes to this Agent?` / `You changed this Agent's configuration. Save before leaving?` → `Keep editing` / `Discard changes` / `Save and leave`；保存失败 `Could not save. Your changes are retained. Retry or keep editing.`；跳转扩展市场时自动保留草稿。
- 刷新（编辑态）：`Discard changes and refresh?` / `Unsaved changes will be replaced with this Agent's saved configuration.` → `Cancel` / `Discard and refresh`；失败 `Refresh failed. Your current content has been kept. Please try again.`
- 停用（编辑态关闭启用开关后保存）：统计未完成任务数 → 确认弹窗（S13-D2）→ 以 `interruptActiveTurns:true` 保存。

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Agents › Create Agent › Configure Agent                 [ Save Agent ]   │
│ ┌ 模板提示（若来自模板）：Configuration was started from “…” … ┐          │
│ ┌ Basic information ───────────────────────────────────────────────────┐ │
│ │ Avatar        (◉)  [ Randomize avatar ]                              │ │
│ │ Name          [ Example: Code review assistant____________ ]         │ │
│ │ Description   [ A one-line summary of what it is good at__ ]         │ │
│ │               [____________________________________________]         │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
│ ┌ Execution configuration ─────────────────────────────────────────────┐ │
│ │ Execution location   [ Local | Cloud ]（编辑时锁定）                  │ │
│ │ Model                [ Follow definition        ▾ ]                  │ │
│ │ Default permissions  [ Ask every time | Auto approve | Full access ] │ │
│ │ Usage scopes         [ Main agent × ][ Subagent × ][ + ▾ ]           │ │
│ │   （协作开启时）协作 · [Online]  [Register and connect]               │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
│ ┌ Instructions ────────────────────────────────────────────────────────┐ │
│ │ Instruction content                                                  │ │
│ │ [ Describe the Agent's job, boundaries, tone, …            ]         │ │
│ │ [ … rows=8, resize-y …                                     ]         │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
│ ┌ Optional capabilities ───────────────────────────────────────────────┐ │
│ │ Skills             [ 选择/搜索 chips …                    ]          │ │
│ │ MCP server references [ …                               ]          │ │
│ │ About tool permissions  Tool permissions control how …               │ │
│ │ Tool permissions   Applies to this Agent only…        [ Edit ]       │ │
│ │   ┌ Access ┬ Type ┬ Rule ┬ Purpose ┐（已配置规则预览表）               │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────────┘
```

### S7. 配置表单 — Cloud 变体

与 S6 同一组件，差异如下 `[事实·代码+i18n]`：

| 项 | Local | Cloud |
| --- | --- | --- |
| Execution location | 创建可选 Local/Cloud | 同左；**创建后均锁定** |
| Name 上限 | 80 字符（trim 长度） | **200 字符**（Unicode 码点计数）；错误 `The name cannot exceed {{max}} characters.` |
| Description 上限 | 500 | **4000** |
| Model | 本机模型目录 + `Follow definition` | 云端模型目录（无 Follow definition）；旧云端表单文案 `Model ID (leave blank for the service default)`（存在，未核实是否仍渲染） |
| Default permissions | 三模式可选 | **固定 `Full access`（bypassPermissions），控件禁用** |
| Usage scopes | main/subagent/collaboration 多选 | **固定 `Projects / Discussions`（collaboration），禁用**；描述 `Currently available only in projects and discussions.` |
| Skills/MCP/Plugins | 本机目录选择 | 改为**云端资源选择**（共享 Skills/MCP；`Cloud Agents do not support plugins.`）；文案 `Shared skills / MCP`、`No shared resources. Empty selections are allowed.`、`Create the Agent before selecting shared skills and MCP servers.`、`The resource catalog or existing bindings could not be loaded. Capability changes are disabled.`、`An existing binding is currently unavailable and will be preserved.` |
| Tool permissions | 自由文本规则（每行一个，支持模式） | **仅可从云端内置工具清单整工具选择**（Allowed/Disallowed 两个多选）；提示 `Select from the cloud's built-in tools. Allowed and denied selections are saved with the agent and applied in the cloud. Only whole tools are supported in this release.`；默认 Allowed = 11 个云端工具（见 §5） |
| 指令必填 | 必填 | 由云端保存校验（UI 必填校验表达式不覆盖 cloud → 推断云端亦要求非空） |
| 保存载荷 | skillRefs/mcpServerNames/projectIds/allowedTools/disallowedTools/permissionMode/usageScopes | `executionLocation:"cloud"`、`cloudResourceIds`、云端 toolPolicy、`usageScopes:["collaboration"]`、`permissionMode:"bypassPermissions"`、`expectedCloudUpdatedAt` |
| 创建未完成态 | — | `createdCloudAgent` 横幅：`The agent was created, but its resources are not configured yet. Save again to finish configuration.`；此时名称只读 |
| 旧版云端表单文案 | — | i18n 中仍存在 `Create cloud Agent`/`Edit cloud Agent`/`Save configuration`/`Save capabilities` 及 `Cloud Agents are saved separately. Renaming, description changes, and location changes are not supported by the current service…`（与统一编辑器行为冲突，推断为遗留文案 → §9） |

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Agents › Create Agent › Configure Agent                 [ Save Agent ]   │
│ ┌ Basic information ───────────────────────────────────────────────────┐ │
│ │ Avatar / Name(≤200) / Description(≤4000)                             │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
│ ┌ Execution configuration ─────────────────────────────────────────────┐ │
│ │ Execution location   [ Local | Cloud● ]                              │ │
│ │ Model                [ 云端模型目录               ▾ ]                 │ │
│ │ Default permissions  [ Full access ]（禁用）                          │ │
│ │ Usage scopes         [ Projects / Discussions ]（禁用）               │ │
│ │   Currently available only in projects and discussions.              │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
│ ┌ Instructions ────────────────────────────────────────────────────────┐ │
│ ┌ Optional capabilities ───────────────────────────────────────────────┐ │
│ │ Shared skills / MCP   [ 云端资源选择 … ]                              │ │
│ │ Tool permissions（云端整工具多选）                      [ Edit ]      │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────────┘
```

### S8. 内置 Qoder 智能体编辑（Response style）

- 入口：列表内置 `Qoder` 行 Edit。名称/描述/指令区**不显示**（内置无名称编辑；描述固定文案）。`[事实·代码]`
- 显示 `Response style`/`回答风格` 分区：
  | 行 | 控件 | 选项 EN/zh | 默认 |
  | --- | --- | --- | --- |
  | `Default style for new chats`/`新建会话的默认风格`（说明行，无控件） | — | 描述：`Click Save agent to apply changes to future built-in Qoder chats. Existing chats keep their style. Explicit requests in a chat take precedence.`/`点击“保存智能体”后，用于之后创建的内置 Qoder 会话。已有会话保持原风格，对话中的明确要求优先。` | — |
  | `Detail level`/`详细程度` | 下拉 | `Concise`/`简洁`、`Standard`/`标准`、`Detailed`/`详细` | **Standard** |
  | `Expression`/`表达方式` | 下拉 | `Adaptive`/`按内容适配`、`Plain language`/`通俗易懂`、`Professional and direct`/`专业直接` | **Adaptive** |
- `Device capabilities` 说明行（见 S6）。
- 保存：`Save Agent`；仅影响**新建**内置 Qoder 会话；启用开关禁用（`The default Qoder is always available and cannot be disabled.`）。
- 另有内置 `Qoder General`（`Qoder 通用`，描述 `For research, writing, analysis and everyday work.`/`用于调研、写作、分析和日常工作。`，id `agent:general`）；其编辑形态未核实〔推断：与 Qoder 类似，无 Response style 或有独立配置〕。`[事实·i18n+代码（id）]`

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Agents › Edit Agent                          [⟳] [ Task ] [ Save Agent ] │
│ ┌ Basic information ───────────────────────────────────────────────────┐ │
│ │ Avatar (◉) [ Randomize avatar ]   （内置不显示 Name/Description）     │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
│ ┌ Response style ──────────────────────────────────────────────────────┐ │
│ │ Default style for new chats                                          │ │
│ │ Click Save agent to apply changes to future built-in Qoder chats…    │ │
│ │ Detail level     [ Standard        ▾ ]                               │ │
│ │ Expression       [ Adaptive        ▾ ]                               │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
│ ┌ Optional capabilities ───────────────────────────────────────────────┐ │
│ │ Device capabilities                                                  │ │
│ │ Built-in Qoder automatically uses enabled and available Skills, …    │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────────┘
```

### S9. 工具权限编辑器（Tool permissions → Edit 弹窗）

**触发**：表单内 `Tool permissions` 行右侧 `Edit`（tertiary）。行描述 `Applies to this Agent only. Changes are saved with the Agent configuration.`；上方说明行 `About tool permissions`：`Tool permissions control how this Agent uses tools. Allowed tools run without approval; unlisted tools follow the default permission policy. Blocked tools cannot be used.` + `Start with reading and searching. Review the plan before allowing file changes and command execution.`（云端用另一套文案，见 S7）。`[事实·i18n]`

**弹窗（size lg）** `[事实·代码]`
- 标题 `Edit tool permissions`；描述 `Choose common tools or enter custom rules. Apply to the draft, then save the Agent.`；右上关闭（aria `Close tool permission editor`）。
- 顶部 Tabs（宽 160px）：`Allowed tools` ｜ `Disallowed tools`。
- 每个 tab 的说明：
  - Allow：`Listed tools can run without approval. Unlisted tools still follow the default permission policy; they are not automatically blocked. Start with reading and searching, then allow edits or commands as needed.`
  - Deny：`Block specified tools from use. Blocking a tool does not undo earlier changes. Set boundaries based on this Agent's responsibilities.`
- 输入区：
  - **本机**：textarea rows=4，placeholder `One tool name or rule per line`；解析按 `,`/`，`/换行 分割、trim、去重。
  - **云端**：多选 combobox，选项 = 云端内置工具（过滤含括号/逗号/空白及 `mcp__` 前缀者）；已有自定义项以禁用 chip 保留；未知规则 alert。
- 冲突校验：同一规则同时出现在两表 → 红色 alert `A tool rule cannot be both allowed and blocked. Remove it from one list.`，**Apply 禁用**。
- 常用工具参考表 `Common tool reference`（提示 `Review each tool's purpose before adding it. Names and rule support depend on the Runtime; this is not a complete list of enabled tools.`）：搜索框（autoFocus，placeholder `Search tools or purposes`）+ 表格列 `Tool` / `Purpose` / `Action`；每行 `Add`（ghost；已在本表显示 `Added`，在对方表显示 `Already allowed`/`Already blocked` 且禁用）；空 `No matching tools. You can add a custom rule manually.`
  - 本机参考工具（6）：`Read`/`Glob`/`Grep`/`Edit`/`Write`/`Bash`；云端参考（11）：`Bash`/`Read`/`Write`/`Edit`/`Glob`/`Grep`/`WebFetch`/`WebSearch`/`ImageSearch`/`ImageGen`/`DeliverArtifacts`。Purpose 文案（EN 事实）：Read=Read file contents without modifying files. / Glob=Find files by name or path pattern. / Grep=Search text within files. / Edit=Modify the contents of existing files. / Write=Create files or overwrite their contents. / Bash=Run terminal commands that may change files or access the network. / WebFetch=Fetch web page contents from a URL. / WebSearch=Search the web and return result summaries. / ImageSearch=Search the web for matching images. / ImageGen=Generate images from a description. / DeliverArtifacts=Deliver artifact files to the user.；未列工具显示 `Custom tool rule`。
- Footer：`Cancel`（ghost）/ `Apply`（primary）。**Apply 只写入表单草稿，需再 Save Agent 才生效**。
- 表单内预览表：列 `Access`（徽章 `Allowed` success / `Blocked` error）、`Type`（`MCP`（mcp__ 前缀）/ `Tool`）、`Rule`（code 样式）、`Purpose`；规则 >6 条时出现搜索框；空态 `No additional rules. Runtime defaults apply.`；计数文案 `{{count}} rules configured`。

```
┌ Edit tool permissions ────────────────────────────────────────────── ✕ ┐
│ Choose common tools or enter custom rules. Apply to the draft, …       │
│ [ Allowed tools | Disallowed tools ]                                   │
│ Listed tools can run without approval. Unlisted tools still follow …   │
│ ┌────────────────────────────────────────────────────────────────────┐ │
│ │ Read, Grep, Glob                                        (rows=4)   │ │
│ └────────────────────────────────────────────────────────────────────┘ │
│ ⚠ A tool rule cannot be both allowed and blocked. Remove it from one…  │
│ Common tool reference                                                  │
│ [ Search tools or purposes________________ ]                           │
│ ┌ Tool ────────┬ Purpose ──────────────────────────────┬ Action ─────┐ │
│ │ Read         │ Read file contents without modifying… │ [ Add ]     │ │
│ │ Bash         │ Run terminal commands that may change…│ [ Added ]   │ │
│ └──────────────┴───────────────────────────────────────┴─────────────┘ │
│                                        [ Cancel ]  [ Apply ]           │
└────────────────────────────────────────────────────────────────────────┘
```

### S10. AI Builder 会话（Generate with AI）

**路由**：`agentCreateMode:"ai"` + `agentBuilderSessionId`；面包屑 `Agents › Create Agent › Generate with AI`。`[事实·代码]`

**初始态**：整页居中 empty-state（标题 `What Agent would you like to create?`/`你想创建什么智能体？`，描述 `Let Qoder help you create an Agent template.`/`让 Qoder 帮你创建智能体模板`）+ 底部输入框（home 风格，autoFocus）。`[事实·代码]`
- 输入 placeholder：`Example: I need an Agent that reviews React UI changes with focus on state, responsive behavior, and copy.`/`例如：我需要一个帮我审查 React UI 变更的智能体，重点关注状态、响应式和文案。`
- 提交提示：`Enter to generate, Shift+Enter for a new line`/`Enter 生成，Shift+Enter 换行`。
- 会话内部默认：权限 `bypassPermissions`、模型偏好 `fast`、回退 `auto`（代码事实，非 UI 可见设置）。
- 起始提示词（点击模式行时注入）：`Help me create a new agent.`/`帮我新建一个智能体。`

**生成中/后**：切换为聊天视图（含任务监控浮层）；助手名 `Builder`，用户名 `You`/`你`；欢迎语 `Tell me what this Agent should own, where it will be used, and which boundaries it should respect. I will turn that into a draft configuration first.`/`告诉我这个智能体要负责什么、在哪类任务里使用、要遵守哪些边界。我会先整理成草稿配置。`；草稿就绪 `I drafted “{{name}}”. You can describe another direction and I will update the draft, or use the draft on the right to continue into full configuration.`/`已生成“{{name}}”的草稿。你可以继续描述新的方向，我会更新草稿；也可以使用右侧草稿进入完整配置。`；状态文案 `Generating Agent draft…`/`正在生成智能体草稿…`、`Your Agent draft is ready. Edit it directly or add more requirements here.`/`智能体草稿已整理好。你可以直接编辑，或继续补充要求。`、`Added your requirements to the current instructions and kept your manual edits.`/`已将补充要求追加到当前草稿的指令中，保留了你手动编辑的内容。`
- 错误：`AI generation is unavailable here. Go back to configure the Agent manually.`/`当前环境暂不支持 AI 生成，请返回并手动配置智能体。`；`Generation failed. Check the model or attachments and retry. Your input and draft are preserved.`/`生成失败，请检查模型或附件后重试。你的输入和草稿已保留。`
- 离开确认：`Leave this conversation?`/`离开这次对话？` + `Leaving will discard this conversation and stop any work still in progress.`/`离开后，这次对话将被丢弃，仍在进行的工作将停止。` → `Stay in conversation`/`留在对话` ｜ `Leave and discard`/`离开并丢弃`（destructive）。
- i18n 中另有一套「双栏 Builder」文案（`AI Builder`、`Describe the Agent you want`/`描述你想要的智能体`、`Live draft`/`实时草稿`、`Use draft`/`使用草稿`、`Configure manually`/`手动配置`、`Open Builder`/`打开 Builder`、草稿检查项 `Role is clear`/`职责清晰` 等）；当前路由使用整页会话形态，双栏形态推断为旧版/备用。`[事实·i18n；形态推断]`
- 限制（文档）：对话式创建仅支持本机任务，不支持 Remote SSH / WSL。`[事实·文档]`
- 草稿指令模板（代码事实）：`You are an Agent created for this goal:\n{{goal}}\n\nWorking style:\n1. Confirm the goal, boundaries, inputs, and deliverable first.\n2. Proactively identify risks, gaps, and decisions that need user judgment.\n3. Provide executable next steps and explain verification evidence when done.\n4. Keep output concise, concrete, and reviewable.`（zh 对应「你是围绕以下目标创建的智能体：…工作方式：…」四条）。

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Agents › Create Agent › Generate with AI                                 │
│                                                                          │
│                 What Agent would you like to create?                     │
│              Let Qoder help you create an Agent template.                │
│                                                                          │
│  ┌────────────────────────────────────────────────────────────────────┐  │
│  │ Example: I need an Agent that reviews React UI changes …      [➤] │  │
│  └────────────────────────────────────────────────────────────────────┘  │
│  Enter to generate, Shift+Enter for a new line                           │
└──────────────────────────────────────────────────────────────────────────┘
生成后：聊天流 + 右侧/流内「Agent draft」卡片（S11）+ 任务监控浮层
```

### S11. 智能体草稿卡片（Agent draft，对话内 artifact）

`[事实·代码，全部]`
- 容器：圆角 xl、主色浅底（`bg-primary-bg`） article。
- 头行：左 = 草稿名称（14px medium）；右 = 类型标签 `Agent draft`/`智能体草稿`（12px tertiary）。
- 主体（白底圆角卡片）：
  - **展示态**：描述段落（pre-wrap）；随后按虚线分隔的块：`Instructions`/`工作指令` 标题 + 正文；若指令中含独立行 `Working style:`/`工作方式：`，拆出第二块 `Working style`/`工作方式`。
  - **编辑态**（点 Edit 切换）：`Name`/`名称` 输入（maxLength 80）；`Description`/`说明` textarea rows=2（maxLength 500）；`Instructions`/`工作指令` textarea rows=8（**maxLength 12000**）。
- 底行：左提示 `Configure model and capabilities next`/`模型与能力将在下一步配置`；右按钮 `Edit`/`编辑`（tertiary，编辑态为 `Done`/`完成编辑`）+ `Continue configuration`/`继续配置`（primary；**生成中、名称为空或指令为空时禁用**）。
- 其他文案：`Close draft`/`关闭草稿`；`Edits stay in this draft. Continue to confirm the model and capabilities before creating the Agent.`/`修改暂存在当前草稿中。继续配置后确认模型与能力，再创建智能体。`
- 行为：Continue configuration → 将草稿写入内存草稿服务（**最多保留 8 份，超出淘汰最旧**）→ 跳转 `settings/agents?agentCreateMode=blank&agentDraftId=…&agentLocation=…`（位置取会话默认执行位置）→ 表单以草稿为种子预填。**草稿不是已保存智能体；只有在表单 Save Agent 后才创建**（接口描述与文档一致）。
- 云端会话草稿：allowedTools/disallowedTools 转换为 cloudToolRules（默认允许 = 云端 11 工具减去 deny）。

```
┌──────────────────────────────────────────────────────────────┐
│ Code review assistant                        Agent draft     │  ← 主色浅底
│ ┌──────────────────────────────────────────────────────────┐ │
│ │ Reviews React UI changes for state and copy risks.       │ │  ← 白底卡片
│ │ ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄ │ │
│ │ Instructions                                             │ │
│ │ You are an Agent created for this goal: …                │ │
│ │ ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄ │ │
│ │ Working style                                            │ │
│ │ 1. Confirm the goal, boundaries, inputs, …               │ │
│ └──────────────────────────────────────────────────────────┘ │
│ Configure model and capabilities next   [ Edit ] [ Continue configuration ] │
└──────────────────────────────────────────────────────────────┘
编辑态主体：Name[____] Description[rows2] Instructions[rows8]
```

### S12. 执行者选择器（新任务页）

`[事实·i18n + 文档；内部布局推断（组件切片未读取）]`
- 入口：Home → `New task` → 新任务页顶部点击 `Qoder` 名称或旁边箭头。
- 菜单分区（自上而下〔推断顺序〕）：
  1. 默认 `Qoder`（executorDefault）与 `Qoder General`/`Qoder 通用`（描述 `For research, writing, analysis and everyday work.`/`用于调研、写作、分析和日常工作。`）。
  2. **`Agents`/`智能体` 分区**（本 build 文案；**文档称 `Custom Agents`** → §8）：列出已保存且启用的自定义智能体；选择后顶部名称替换为所选智能体。
  3. **`Agent Teams`/`Agent Team` 分区**：已配置团队（含 Forge 内置专家团入口，文档）。
  4. 底部：`Customize Agents`/`前往自定义` → 设置 Agents 页。
- 不可用项提示（i18n 事实）：`Not configured on the target device`、`SSH is not supported yet`、`Team Leaders on remote devices are not supported here yet. Use this team in Discussion.`、`This Agent Team is unavailable. Refresh and try again.` 等；冲突时提供 `改用默认 Agent`/`改选本机工作区`（zh 事实）。
- 输入区占位随执行者变化：`What can <executor/> help you build?`/`用 <executor/> 创造了不起的事物`（工作区内另有前缀「在 <workspace/> 用…」）。
- 团队输入限制：`Agent Team supports text, images, and files. Remove remote workspaces, folders, skills, plugins, or other unsupported inputs and try again.`（EN 事实）。

```
┌ 新任务页顶部 ─────────────────────────────┐
│  [ (◉) Qoder  ▾ ]   ← 点击打开选择器       │
│  ┌──────────────────────────────────────┐ │
│  │ (◉) Qoder                            │ │
│  │ (◉) Qoder General                    │ │
│  │ ── Agents ────────────────────────── │ │
│  │ (◉) Code review assistant            │ │
│  │ (◉) Research assistant               │ │
│  │ ── Agent Teams ───────────────────── │ │
│  │ (👥) Delivery Team                   │ │
│  │ ──────────────────────────────────── │ │
│  │ Customize Agents                  →  │ │
│  └──────────────────────────────────────┘ │
│  [ What can Code review assistant help… ] │
└───────────────────────────────────────────┘
```

### S13. 确认对话框集合 `[事实·代码+i18n]`

| # | 触发 | 标题 EN/zh | 正文要点 | 按钮 |
| --- | --- | --- | --- | --- |
| D1 归档 | 行/编辑器 Archive | `Archive “{{name}}”?`/`归档「{{name}}」？` | 从日常列表与新选择中隐藏、停止接收新任务；无其他账号使用时可写 Markdown 定义移入归档目录；配置与历史保留；可随时恢复；**恢复后自动启用并保留原有生效范围**（EN+zh 全文核实）。云端版正文另含「请求运行中的云端任务停止，已做变更不回滚」。团队版：`After archiving, “{{name}}” moves to Archived and stops receiving new tasks` + 历史保留可随时恢复 | `Cancel` ｜ `Archive`（destructive）；失败内联 alert |
| D2 停用（本机，有未完成任务） | 关闭启用开关 | `Turn off {{name}}?` | `Turning off this Agent will interrupt {{count}} unfinished task(s), and the task(s) cannot continue.`（单复数两条） | `Cancel` ｜ `Interrupt tasks and turn off`（destructive） |
| D3 停用（云端） | 云端行开关 | `Turn off {{name}}?` | `Disabling blocks new tasks and requests that running cloud tasks stop. Stopping may take a moment. Changes already made will not be undone.` | `Cancel` ｜ `Disable agent`（destructive；lifecycle 阻塞时禁用） |
| D4 永久删除 | Archived 行 Delete | `Permanently delete {{name}}?` | 本机：`This cannot be undone. The shared archived Markdown file on this device will be deleted, affecting all accounts on this device. History is retained.`；云端：`…History is retained. Existing cloud tasks will continue, but returning tool results may be affected.`；其他设备：`…Markdown files on the other device will remain; remove the source files on that device separately.`；团队：`This cannot be undone. Team history is retained and member Agents will not be deleted.` | `Cancel` ｜ `Delete`（destructive） |
| D5 离开脏表单 | 导航离开 | `Save changes to this Agent?` | `You changed this Agent's configuration. Save before leaving?` | `Keep editing` ｜ `Discard changes` ｜ `Save and leave` |
| D6 刷新 | 编辑器刷新图标（脏时） | `Discard changes and refresh?` | `Unsaved changes will be replaced with this Agent's saved configuration.` | `Cancel` ｜ `Discard and refresh` |
| D7 保存失败 | Save 出错 | `Could not save the Agent.` | 具体错误消息 | `Close` |
| D8 Builder 离开 | 离开 AI 会话 | `Leave this conversation?`/`离开这次对话？` | 丢弃对话并停止进行中工作 | `Stay in conversation`/`留在对话` ｜ `Leave and discard`/`离开并丢弃` |
| D9 团队丢弃 | 团队表单离开 | `Discard unsaved changes?` | `Leaving will discard the Agent Team information you entered.` | `Keep editing` ｜ `Discard changes` |

```
┌ Archive “My agent”? ───────────────────────────────┐
│ The Agent will be hidden from everyday lists and   │
│ new selections and stop receiving new tasks. …     │
│ You can restore it from Archived at any time.      │
│                          [ Cancel ]  [ Archive ]⚠  │
└────────────────────────────────────────────────────┘
```

### S14. Agent Team 创建与管理（概要）

> 团队与单智能体共用设置框架；本节给出与创建流相关的关键事实，完整团队规格可另立文档。

- 入口：`Settings → Agent Team`（i18n `squads:"Agent Team"`；settings-map 快照作 `Agent teams`）→ `Create Agent Team`。`[事实·i18n+文档]`
- 创建起点：`Blank setup` ｜ `Create from template`（Hero 文案 `Group multiple Agents into a collaborative team where the Team Leader receives work, delegates members, and summarizes progress.`；步骤面包屑 `Configure` / `Choose template`）。`[事实·i18n]`
- 空白创建表单字段：`Team information`（`Name` placeholder `For example: Delivery Team`；`Description` placeholder `Describe the work this Team should handle`）；`Instruction`（placeholder `Describe how this Agent Team should collaborate, its requirements, and guidelines`）；`Execution mode`（描述 `Controls how the Team Leader delegates work and how results are collected.`；**选项值未提取**）；`Team Leader`（单选，提示 `The Team Leader receives tasks and coordinates Team members.`）；`Additional members`（**本 build 1–10 人**：`Choose one to ten members. The selected Team Leader is removed from members automatically.`；文档为 1–4 → §8）。`[事实·i18n]`
- 校验：`Enter a Team name to continue.` / `A team with this name already exists…` / `Select a Team Leader to continue.` / `Select at least one additional member.` / `Select no more than ten additional members.` / `Ten-member limit reached`；成员不可用原因显示在选择器，`Manage Agents` 跳转。`[事实·i18n]`
- 成员选择器（teamSelector，zh-HK 核实※）：按来源分组搜索（`搜尋 {{source}} 的 Agent`）、`可直接選擇`/`需要啟用`、`已選成員`/`已選負責人`、`可從不同類別中選擇成員`、`授權並啟用 {{name}}`、`選擇`、`正在登記`；分组 `My Agents`/`Workspace Agents`/`Available Agents`、`Local Agents`/`Cloud Agents`（EN 事实）。云端智能体**只能当成员不能当 Leader**：`Cloud Agents currently support the Worker role only, not Leader. Choose a local Agent as the team leader.`（EN 事实）。
- 保存：`Save Agent Team`（`Saving Team…`）；若所选成员未开协作，按钮变为 `Enable and save Agent Team`，提示 `Saving enables the selected Agents for Agent Team, completes cloud registration, and starts their Runtimes. Keep this device online.`；成功 `Team created successfully`/`Team saved`。`[事实·i18n]`
- 模板创建：预览 `Template preview` + `Collaboration instructions` + `Agents to create`（`Creates 1 Agent Team and {{count}} Agents`；`Saving this team will create {{count}} agents and enable the “Projects, discussions, and Agent Teams” usage scope for them.`）→ `Use this template` → 调整名称/描述/指令/成员 → 保存；名称冲突需按提示调整；失败保留已创建成员（`The team has not been saved. {{count}} created agents are preserved…` 等一系列恢复文案）。内置团队预设：`[Example] Professional writing`/`【示例】专业写作`（fiction）与 `[Example] Development delivery team`/`【示例】研发交付组`（development）；文档另述「软件开发专家团」模板（项目经理+研究员/全栈/测试/审查）。`[事实·i18n+代码+文档]`
- 列表/启用：`Available for assignment`（团队开关；启用团队会同时启用 Leader 与成员的指派，停用团队不停用成员）；`Run`/`Members` 分区；归档/删除同 S3（团队删除不删成员）。`[事实·i18n]`
- 使用：执行者选择器 `Agent Teams` 分区；讨论中 `@` → `Agent` tab；Issue 指派；Leader 会话内处理成员权限请求（文档）。`[事实·文档]`

```
┌ Agents › Create Agent Team ──────────────────────────────────────────────┐
│ Create Agent Team                                                        │
│ Group multiple Agents into a collaborative team …                        │
│ ┌ Team information ────────────────────────────────────────────────────┐ │
│ │ Name        [ For example: Delivery Team____ ]                       │ │
│ │ Description [ Describe the work this Team should handle ]            │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
│ ┌ Instruction ─────────────────────────────────────────────────────────┐ │
│ │ [ Describe how this Agent Team should collaborate … ]                │ │
│ └──────────────────────────────────────────────────────────────────────┘ │
│ Execution mode [ … ▾ ]                                                   │
│ Team Leader    [ Select a Team Leader ▾ ]                                │
│ Additional members [ Select additional members ]（1–10，自动排除 Leader）│
│ Run: [ Available for assignment ● ]                                      │
│                                        [ Save Agent Team ]               │
└──────────────────────────────────────────────────────────────────────────┘
```

### S15. 异常与边缘态汇总

| 场景 | 表现 | 证据 |
| --- | --- | --- |
| 智能体不存在 | 居中图标 + `Agent not found`/`智能体不存在` + `This Agent may have been deleted, or this workspace has not synced it yet.`/`这个智能体可能已经被删除，或当前工作区还没有同步到它。` + `Back to Agents`/`返回智能体列表`（primary） | 事实·代码+i18n |
| 定义缺失/冲突/不可读 | 编辑器顶部红色 alert：`The definition file {{fileName}} was deleted outside Qoder…`/`定义文件 {{fileName}} 已在外部删除…`、`Definition missing`/`定义缺失`、`Conflicting definitions`/`定义重名冲突`、`Definition unreadable`/`定义无法读取`；列表行同步显示 | 事实·代码+i18n |
| 插件提供的定义 | 只读提示 `This definition is provided by a plugin. Its execution configuration is managed by that plugin.`/`此定义由插件提供，执行配置由所属插件管理。`；模型可改但插件继续管理指令等（文档） | 事实·i18n+文档 |
| 演示模式 | `Demo`/`演示` 徽章 + 顶部提示「功能预览…不会创建真实智能体」；保存按钮 `Save demo`/`保存演示`（开发预览功能，生产可见性未核实） | 事实·i18n+代码 |
| 云端创建未完成 | 横幅 `The agent was created, but its resources are not configured yet. Save again to finish configuration.` | 事实·i18n |
| 账号变化（头像上传中） | `Your account changed. Reopen the editor.`/`账号已变化，请重新打开编辑页。` | 事实·i18n |

---

## 4. 智能体配置数据模型

### 4.1 核心字段（合并 `manage_app_agent` schema + `AGENT_CONFIGURATION_DEFAULTS` + 编辑器载荷）

| 字段 | 类型 | 必填 | 默认值 | 创建后可改 | 证据 |
| --- | --- | --- | --- | --- | --- |
| `name` | string | 是（create） | `""` | **接口不可改**；UI：无定义引用的智能体只读，有 Markdown 定义引用者可编辑（与文档冲突，§8） | 接口（1–80）+代码（本机 80/云端 200 码点） |
| `description` | string | 接口 create 必填；UI 可空 | `""` | 是 | 接口（create ≤500 / update ≤4000）+代码（textarea maxLength 500/4000） |
| `instructions` | string | 是（本机 UI 必填；接口 minLength 1） | `""` | 是 | 接口 ≤60000；表单 maxLength 常量未提取；草稿卡片编辑 ≤12000 |
| `model` | string\|null | 否 | `null` → UI `Follow definition`（本机）；云端为服务默认 | 是 | 接口（1–120）+代码 |
| `permissionMode` | enum `acceptEdits`\|`auto`\|`bypassPermissions` | 否 | **`auto`** | 是（云端固定 bypassPermissions） | 接口+常量+代码；`yolo` 别名映射为 bypassPermissions |
| `executionLocation` | enum `local`\|`cloud` | 否 | `local`（接口）；UI 取入口位置 | **否（创建后锁定）** | 接口+代码+文档 |
| `runtimeEngineId` | string | 否 | `runtime:qoder`（内置本机 CLI） | 是（接口）；UI 未暴露选择〔推断〕 | 接口（1–512）+代码 |
| `usageScopes` | array enum `main`\|`subagent`\|`collaboration`（≤3） | 否 | **`["main","subagent"]`** | 是（云端固定 `["collaboration"]`） | 接口+常量+代码 |
| `skillRefs` | string[]（每项 1–512，≤128） | 否 | `[]` | 是（仅本机） | 接口+常量 |
| `mcpServerNames` | string[]（同上） | 否 | `[]` | 是（仅本机） | 接口+常量 |
| `allowedTools` | string[]（同上） | 否 | 本机 `[]`；**云端创建默认 = 11 个云端工具** | 是 | 接口+常量+代码 |
| `disallowedTools` | string[]（同上） | 否 | `[]` | 是 | 接口+常量 |
| `projectIds` | string[]（同上） | 否 | `[]` | 是（接口；UI 未暴露〔推断〕） | 接口+常量 |
| `enabled` | boolean | 否 | **`true`** | 是（内置恒 true） | 常量+代码 |
| `avatarUrl` | string\|null | 否 | `null`（UI 随机生成） | 是 | 常量+代码 |
| `responseStyle` | `{detailLevel: concise\|standard\|detailed, expressionStyle: adaptive\|plain\|professional}` | 否 | **`{standard, adaptive}`** | 是（仅内置 Qoder） | 代码常量 h41 |
| `cloudResourceIds` | 云端资源绑定（skills/connectors/memory） | 否 | null | 是（仅云端） | 代码 |
| `toolPolicy.allowed_tools / disallowed_tools` | string[]（整工具名） | 否 | 云端默认见上 | 是（仅云端） | 代码 |
| `invocationPolicy` | enum `disabled`\|`owner_only`\|`discussion_members`\|`project_members`\|`all` | 否 | 未核实〔推断 owner_only〕 | 是（云端/协作） | 代码+i18n |
| 修订号 | `profileRevision`(int)、`definitionRevision`(string)、`cloudUpdatedAt`(string)、`avatarVersion` | 写操作需携带 | — | — | 接口+代码（乐观并发） |
| 定义元数据 | `definition.ref`、`sourceKind: builtin\|user\|project\|plugin`、`status: ready\|missing\|conflict\|invalid`、`readOnly`、`catalogOnly`、`missingFileName` | — | — | 只读 | 代码+i18n |
| 内置 id | `agent:default`（Qoder）、`agent:general`（Qoder General）、`agent:preset:*`（预设） | — | — | 不可删除/停用（接口不编辑内置） | 代码+接口 |

### 4.2 草稿模型（Builder / 对话式创建）`[事实·代码+接口]`

`{ name, description, instructions, executionLocation?, model?, permissionMode?, usageScopes?, skillRefs?, mcpServerNames?, allowedTools?, disallowedTools?, cloudToolRules?, avatarUrl? }`
- 内存态（≤8 份），**未保存**；`Continue configuration` 后作为表单种子；只有表单 `Save Agent` 才真正创建。
- 接口 `create` 的结果是「可编辑草稿卡片」，不是已创建智能体；变更类操作需宿主确认（Full access 会话除外）。

### 4.3 Local / Cloud 能力差异（文档 + 代码）

| 维度 | Local | Cloud |
| --- | --- | --- |
| 运行位置 | 当前设备（文件/工具/本机模型） | 云端（项目/讨论/Agent Teams） |
| 可配置 | 本机模型、权限、Skills/MCP/Plugins、工具规则 | 云端模型、云端 Skills/Connectors、整工具规则；**不支持 Plugins** |
| 名称 | UI 80；创建后改名受限（见 §8） | UI 200；文档称云端支持改名 |
| 权限模式 | 三模式 | 固定 Full access |
| 生效范围 | main/subagent/collaboration | 固定 collaboration |
| 协作 | 开 `Use in Issues and discussions` 且设备在线（业务版功能） | 天然用于项目/讨论 |

---

## 5. 工具与权限常量（代码事实）

- 本机常用工具参考：`Read, Glob, Grep, Edit, Write, Bash`。
- 云端内置工具（创建时默认 Allowed）：`Bash, Read, Write, Edit, Glob, Grep, WebFetch, WebSearch, ImageSearch, ImageGen, DeliverArtifacts`。
- 权限模式选项：`acceptEdits → Ask every time/每次询问`；`auto → Auto approve/自动审批`；`bypassPermissions → Full access/完全访问`。
- 工具规则解析：按 `,`/`，`/换行分割 → trim → 去重；工具名大小写规范化（`resolveAgentToolReferenceName`）；`mcp__` 前缀归类为 MCP 类型。
- 未完成任务状态集（停用确认计数）：`queued, starting, running, waiting-user`。

---

## 6. 校验规则汇总（保存前）

1. 名称非空（trim）；本机 ≤80、云端 ≤200（码点）。
2. 本机自定义智能体指令非空。
3. 本机 Runtime 就绪（`runtime:qoder` enabled 且 status ready），否则不可保存并显示 Detect again 横幅。
4. 模型：加载中/加载失败/所选不可用 → 阻止保存（云端按云端目录校验）。
5. 工具规则：同一规则不得同时在 Allowed 与 Disallowed（Apply 禁用）；云端仅允许整工具名（不含括号/逗号/空白、不以 `mcp__` 开头，且须在云端目录或既有绑定中）。
6. 企业权限策略：auto/Full access 被禁用时强制回退 acceptEdits。
7. 云端冲突：`expectedCloudUpdatedAt`/`expectedProfileRevision`/`expectedDefinitionRevision` 不匹配 → 版本冲突文案，保留输入。
8. 内容审核：名称/描述未过审 → `contentRejected` 文案。
9. 团队：名称必填且唯一、Leader 必选、成员 1–10（本 build）且自动排除 Leader。

---

## 7. 复刻实现清单（给其他 AI agent）

1. 设置页框架：左侧分组导航（Integrations → Agents / Agent Team），右侧内容区；Agents 页 = 页头 + 双分段过滤 + 行列表。
2. 行列表组件：头像/名称/位置图标/状态徽章/描述/开关/Edit/Archive；Archived 视图切换为 Restore/Delete。
3. 创建工作室：面包屑 + Hero（插图/标题/描述）+ 三行模式卡片（AI/空白/模板，顺序固定）。
4. 模板页：行 + 类别徽章 + disclosure（Skills 徽章 + Instructions 全文）。
5. 配置表单：分区卡片（基本信息/执行配置/指令/可选能力），max-w 820；控件宽 160 的分段/下拉；textarea rows 2/8；保存/刷新/Task/Archive 头部动作；离开守卫。
6. 工具权限弹窗：Allowed/Disallowed tabs + 文本域（本机）或多选（云端）+ 常用工具表 + 冲突校验 + Apply/Cancel。
7. 内置 Qoder：Response style 两个下拉（默认 Standard/Adaptive）+ Device capabilities 说明。
8. Builder：整页会话 + 草稿卡片（展示/编辑双态，Continue configuration  disabled 条件）+ 离开确认。
9. 执行者选择器：默认项 + Agents 分区 + Agent Teams 分区 + 底部 Customize Agents。
10. 对话框/Toast/空态/错误态按 §3 文案表实现；所有文案建议接入 i18n（zh/en/zh-HK/ko-KR）。

---

## 8. 本机 build 与官方文档差异对照

| 主题 | 官方文档（全球版） | 本机 Qoder CN 0.6.2 | 处理 |
| --- | --- | --- | --- |
| 设置入口名 | `Settings > Agent` | i18n 为 `Agents`/`智能体`（settings-map 快照同） | 以 build 为准 |
| 执行者选择器分区 | `Custom Agents` | i18n `executorAgents="Agents"`/`智能体`；全库无 "Custom Agents" 字符串（底部入口仍为 `Customize Agents`） | 以 build 为准 |
| 团队成员上限 | 1–4 名 Additional members | i18n 明确 1–10（`Choose one to ten members`、`Ten-member limit reached`） | 以 build 为准 |
| 名称创建后可改 | 「cannot currently be changed after creation」（本机）；云端支持改名 | UI 对「有 Markdown 定义引用」的本机智能体允许编辑名称；接口 update 不含 name；存在 `Cannot rename…` 错误文案 | 冲突，待运行时核实（§9-2） |
| 空白表单默认执行位置 | 「即使从云端设备列表打开也默认 local」 | 代码：云端可用时取入口位置（从 Cloud 过滤进入创建会带 `agentLocation=cloud`） | 冲突，待核实（§9-3） |
| 云端改名 | 支持 | 统一编辑器允许编辑云端名称；但遗留文案 `agentHint` 称当前服务不支持改名/改描述/改位置 | 遗留文案与新行为并存，待核实 |
| 创建方式 | 空白/模板两种 + 对话式创建 | 工作室三行：AI 生成/空白/模板（AI 为第一行） | build 更细 |
| 归档 | 「归档列表 + 恢复/删除 + 影响提示」 | 一致；另明确恢复后自动启用、Markdown 移入归档目录 | 一致 |
| 内置回复风格 | Detail level / Expression 三选项 | 完全一致（默认 Standard/Adaptive 为代码补充） | 一致 |

---

## 9. 不确定项与待核实清单

1. **指令 maxLength 常量（Pje）**：表单实际上限未提取；接口 schema 为 60000，草稿卡片编辑为 12000。需运行时验证表单是否 60000。
2. **本机名称可否修改**：UI 条件只读与文档「不可改」冲突；需在真实智能体上验证改名行为与 Markdown 文件重命名联动。
3. **空白表单默认执行位置**：从 Cloud 过滤进入创建时默认 Local 还是 Cloud（代码倾向 Cloud，文档称 Local）。
4. **扩展模板集 `WD` 与交付预设 `Me` 的具体条目**：仅核实存在与 slug 规则（`delivery-<key>`、`agent:preset:*`、头像 bird），名称/指令/成员未提取；文档「软件开发专家团」成员构成未与 build 对齐。
5. **部分中文标签仅核实繁体（zh-HK）**：`agentUsageControl`（生效范围/主 Agent/子 Agent/项目/讨论）、`agentDefinition`、teamSelector；简体文案为推断。`cloudConfiguration` 列表类键（Current device/Cloud devices/Local/Cloud 等）的 zh 值未读取。
6. **未读取的组件切片**：执行者选择器内部结构（S12 布局为推断）、团队创建/编辑页组件（S14 依 i18n+文档）、Skills/MCP/Plugins 选择器 `wI0` 与云端资源选择器 `bI0` 内部布局、头像选择/上传弹出形态。
7. **云端默认模型值**：推断为服务默认（可能 `auto`），未核实。
8. **Invocation policy 默认值**与完整选项可用性规则（企业策略）未核实。
9. **权限模式 EN 描述文案**（composer.permission.*.description 的 en 值）未逐字读取（zh 已核实）。
10. **启用开关在编辑器中的精确位置**（Availability 分区标题存在，渲染位置推断在生效范围附近）。
11. **团队 Execution mode 的选项值**未提取。
12. **Qoder General 的编辑形态**、其在列表中的出现条件未核实。
13. **演示模式（agentPreview）**在生产渠道是否可见未核实。
14. **归档目录的具体路径**、Markdown 定义文件命名规则未核实。
15. **列表排序**：云端默认项置顶为代码事实；本机行排序规则未核实。
16. 设置导航分组以 settings-map 快照为据（非版本绑定），CN 0.6.2 实际分组顺序未运行时核实。
17. 官方文档抓取成功，但文档对应的客户端版本未知；§8 差异可能随版本变化。

---

## 10. 证据索引（可复核）

- 应用包：`/Applications/Qoder CN.app/Contents/Info.plist`、`Resources/build-manifest.json`、`Resources/product.json`。
- asar 内关键文件：`out/renderer/assets/D1wVF1_s.js`（组件）、`out/renderer/assets/BgWmn0oo.js`（i18n）、`out/renderer/assets/C2-Plp0e.js`（常量）、`out/renderer/assets/agent-creation-figure-CzZjoW6a.webp`、`agent-team-creation-figure-B9UBMO85.webp`。
- 工作区提取产物（`evidence/`）：`asar-tool.js`（只读提取脚本）、`asar-manifest.txt`、`renderer-i18n.js`、`renderer-main.js`、`shared-chunk.js`，以及切片 `en-agent-region-lines.txt`、`zh-agent-region-lines.txt`、`response-style-region-lines.txt`、`comp-editor.txt`、`comp-editor-rest.txt`、`comp-exec-location.txt`、`comp-creation-studio.txt`、`comp-agent-list-a/b.txt`、`comp-draft-card.txt`、`agent-defaults.txt`、`cloud-config-en.txt`、`cloud-config-en-2.txt`、`usage-control-en.txt`、`policies-en.txt`、`executor-en-region.txt` 等（含字节偏移，可回溯原文）。
- 关键代码位置（renderer-main.js 偏移）：编辑器 hook ≈4.90M、编辑器组件 ≈4.918M、创建工作室 ≈12.555M、草稿卡片 ≈11.275M、列表页 ≈17.95M、Response style ≈3.654M、团队创建 ≈18.61M。
- 常量（shared-chunk.js ≈3.909M–3.911M）：`AGENT_CONFIGURATION_DEFAULTS`、`AGENT_PERMISSION_MODE_OPTIONS`、`AGENT_TOOL_REFERENCE_NAMES`、`CLOUD_AGENT_DEFAULT_TOOL_NAMES`。
- 接口：MCP `qoder-settings.manage_app_agent` inputSchema（本会话实时获取）；`action:list` 实测返回 `{ok:true,agents:[],nextCursor:null}`（当前账号无自定义智能体）。
- 官方文档：`https://docs.qoder.com/qoder/custom-agents.md`、`https://docs.qoder.com/qoder/custom-agent-teams.md`（全文已抓取，快照存于会话 tool-outputs）。

> 本文所有「事实」均可由上述证据复核；「推断」项在复刻实现前建议按 §9 清单做运行时验证。