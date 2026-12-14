# Qoder 模型设置 UI 规格书（Models / 模型选择器与模型参数界面）

> 目标：供其他 AI agent 据此复刻 Qoder 桌面端「模型设置（Models）」相关界面，包括设置页个人模型管理、添加/编辑/校验流程、任务内模型选择器与模型参数（思考/思考强度/上下文窗口/显示状态）配置。
> 本文以**本机真实应用资源**为主要证据，辅以官方文档与应用内设置接口 schema / 实测调用；所有条目区分「事实」与「推断」。
> 格式与颗粒度对齐《Qoder 智能体创建 UI 规格书》（`qoder-agent-creation-ui-spec.md`，下称「前份规格书」）。

---

## 0. 文档元信息与证据基线

| 项 | 值 | 来源 |
| --- | --- | --- |
| 本机应用 | `/Applications/Qoder CN.app`（Qoder CN，国内版） | 事实·本机（本任务复核 app.asar 存在） |
| 应用版本 | `0.6.2`（stable），build `97042013`，commit `8f86161f553848381244565b31db4ea6983fa8ca`，构建时间 `2026-12-02T18:40:20Z` | 事实·前份规格书（`Info.plist`、`build-manifest.json`） |
| 技术栈 | Electron `43.8.4`（darwin x64）；渲染层为 Vite 打包的 React（minified） | 事实·前份规格书 |
| 资源包 | `Resources/app.asar`（约 193 MB）+ `app.asar.unpacked/node_modules` | 事实·本机 |
| 渲染主 bundle | `out/renderer/assets/D1wVF1_s.js`（约 19 MB，组件与逻辑；提取件 `renderer-main.js`） | 事实·asar 清单（复用上一任务提取） |
| i18n bundle | `out/renderer/assets/BgWmn0oo.js`（约 3.2 MB，含 `zh` / `en` / `zh-HK` / `ko-KR` 四套文案；提取件 `renderer-i18n.js`） | 事实·asar 提取（复用） |
| 共享常量 chunk | `out/renderer/assets/C2-Plp0e.js`（提取件 `shared-chunk.js`） | 事实·asar 提取（复用） |
| 模型常量 chunk | `out/renderer/assets/BlmOuXkD.js`（188,231 B；effort 常量、模型谓词、偏好保存错误编码；**本任务新提取**） | 事实·本任务 asar 提取 |
| 官方文档 | `https://docs.qoder.com/zh/qoder/custom-models`、`https://docs.qoder.com/zh/qoder/model-selector`（已成功抓取全文） | 事实·文档 |
| 应用内接口 | MCP `qoder-settings.manage_app_setting`：注册目录 list、`chat.sessions.getModels`（**实测只读调用**，返回本机真实目录）、`chat.sessions.setModelPreference` schema、`workbench.shortcut.chatSession.action.switchModel` get 实测、`account.usage` describe | 事实·接口 |
| 提取方式 | 只读解析 asar 头 + 按偏移读取文件；复用上一任务 `evidence/` 大文件，新增切片与脚本存于本工作区 `evidence/`；**未修改任何应用文件** | 事实·方法 |

**标注约定**（与前份规格书一致）

- `[事实·代码]`：来自渲染层组件/常量代码（已提取切片核对）。
- `[事实·i18n]`：来自应用内语言文件（英文原文与简体 zh 均逐字核对；`zh-HK`/`ko-KR` 仅核对存在性，未逐字引用）。
- `[事实·接口]`：来自 `manage_app_setting` schema 或实际调用结果。
- `[事实·文档]`：来自官方文档（简体中文文档，对应客户端版本未知，可能与 CN 0.6.2 存在差异，见 §8）。
- `[推断]`：由证据合理推导，未直接核实（含未读取的组件切片、未提取的常量）。
- 界面标签一律给出 **英文原文 + 中文译名**；中文译名若为本文翻译而非应用内文案，标 `〔译〕`。

**重要版本提示**：本机为 **Qoder CN 0.6.2**。模型目录（档位、具体模型、倍率、活动）随账号与服务端动态变化；本文的目录快照来自本会话 `getModels` 实测（当前账号系统模型均因 Credits 不足处于 `unavailableReason:"account"` 态），**不代表所有账号的恒定列表**。文档与 build 的标签/规则差异集中列于 §8。

**范围界定**：本文覆盖「设置 → Models」页及其全部弹窗、任务内模型选择器与「模型设置」弹窗、模型状态/错误提示，以及与之直接联动的 Agent 编辑器模型字段、Plan/团队阶段模型选择。账号用量页（Account menu → My Usage）与中国移动联名授权（Settings → Profile 内）仅作关联说明（S11），不展开完整规格。

---

## 1. 信息架构与页面流

### 1.1 入口

1. **设置 → Models**：用户菜单 → Settings（macOS `⌘+,`）→ `Personal`〔译：个人〕分组 → `Models`/`模型`（导航 label 直接取 `settings.byok.title`；搜索关键词含 byok.description / personalModels / apiKey）。**仅桌面宿主（hostKind==="desktop"）显示该导航项**；非桌面宿主回退 `general`。`[事实·代码+i18n]`
   - 设置页内路由：`kind:"settings", section:"models"`；可带 `modelsEditor:"add"` 直接打开添加对话框。`[事实·代码]`
2. **任务输入框 → 模型选择器 → 模型管理**：新任务/已有任务输入框底部工具栏点击当前模型名 → 菜单底部 `Manage models`/`模型管理` → 打开「模型设置」弹窗（S8）。`[事实·代码+i18n]`
3. **模型设置弹窗 → 添加模型**：S8 弹窗 `Custom`/`自定义` 分类右上（或空态按钮）`Add Models`/`添加模型` → 跳转 `settings/models?modelsEditor=add`，Models 页挂载后自动打开添加对话框（S2）。有未保存修改时先弹确认（S12-D3）。`[事实·代码]`
4. **Agent 编辑器 → Model 字段**：设置 → Agents → 创建/编辑表单的 `Model`/`模型` 下拉（field 变体），打开同一模型菜单；菜单底部同样可进 S8。详见前份规格书 S6 与本文 S11。`[事实·代码]`
5. **快捷键**：`Switch model`/`切换模型` = `⌘/`（`workbench.shortcut.chatSession.action.switchModel`，value `{key:"/",primary:true}`，可改可重置）→ 打开当前任务模型菜单。`[事实·接口+代码]`
6. **Plan 确认卡 / 团队阶段确认卡**：Plan 执行模型选择（`planExecutionModel`）与团队阶段逐阶段模型选择（`teamStage.model`）复用同一选择器组件（分别为无装饰变体与 inline 变体）。`[事实·代码]`
7. **模型状态横幅 → 切换模型**：任务输入框上方状态横幅内 `切换模型` 链接直接打开模型菜单。`[事实·代码+i18n]`

### 1.2 路由参数（设置 Models 页）`[事实·代码]`

| 参数 | 取值 | 含义 |
| --- | --- | --- |
| `section` | `models` | 设置页分区；渲染 `FSt → qSt`（个人模型管理页） |
| `modelsEditor` | `add`（唯一已见取值） | 挂载后自动打开「添加模型」对话框（`initialEditor:"add"` → `i1({kind:"add"})`） |
| `query` | 搜索词（跳转时置 `""`） | 设置搜索 |

### 1.3 页面流总览

```
设置 → Models（个人模型列表 S1）
 ├─ Add model ─► 添加模型对话框（S2 连接步骤）
 │                 ├─ 预置供应商(catalog)：Provider→Type→Models→API Key
 │                 │      └─ Validate and add model ─► 校验中(S5) ─► 成功/失败/不可用
 │                 └─ 自定义接口(custom-endpoint)：Provider→API type→Base URL→API Key→Model IDs
 │                        └─ Next ─► 配置模型能力(S4) ─► Validate and add ─► 校验中(S5)
 ├─ 行 ⋯ → Edit（个人版）─► 编辑对话框（连接步骤可改连接/能力；身份字段锁定）
 ├─ 行 ⋯ → Update API key（企业版/或编辑入口）─► 仅更新 Key（S6）
 ├─ 行 ⋯ → Delete ─► 删除确认（S12-D2）
 ├─ 行「View update」─► 团队模型更新对照弹窗（S7）
 └─ 行显示开关 ─► 立即保存偏好（失败 toast）

任务输入框 ─ 模型选择器(S9) ─┬─ 选择模型 ─► 应用于后续消息
                            ├─ 行 ArrowRight/hover ─► 详情浮层（思考强度即时保存）
                            └─ Manage models ─► 模型设置弹窗(S8)
                                                 ├─ Default/China Mobile/Custom 分类表格
                                                 ├─ Save settings ─► 批量保存偏好
                                                 └─ Add Models ─► (脏确认) ─► 设置 Models 页 + 自动打开添加
模型状态横幅(S10) ─ 切换模型链接 ─► 模型选择器
Agent 编辑器 Model 字段 / Plan 确认卡 / 团队阶段卡 ─► 同一选择器（S11）
```

---

## 2. 通用组件与视觉模式 `[事实·代码，除注明外]`

| 组件 | 形态 | 说明 |
| --- | --- | --- |
| 页面头 `Ps` | `h1` 20px medium + 12px 描述 + 右侧动作区 | Models 页标题 + Add model |
| 设置行 `Ce` | 左：标题(+描述)；右：控件；可带头像 | 个人模型行、Profile 行 |
| 行列表 `O0` | 行容器（细分隔线） | 个人模型列表 |
| 空态 `N0` | 图标 + 标题 + 描述（可带按钮）；`min-h-[260px] content-center` | 列表/弹窗空态 |
| 开关 `C2` | size sm Switch，带 aria-label | 显示状态、思考开关、联名开关 |
| 按钮 `J` | variant：primary / tertiary / ghost / outline / text / textPrimary / link / destructive | 各处 |
| 徽章 `F0` | size sm；color success/error/warning/info/slate/mint/yellow/sage；appearance subtle/outline/plain/filled | 校验状态、free/new、连接方式、套餐状态 |
| 对话框 `gi` | 大弹窗壳：`variant:"compact"`，`maxWidth` 数值，标题/描述/footer/关闭按钮；`closeOnEscape` 可控 | 添加/编辑流程（560）、模型设置（860）、团队更新（默认宽） |
| 确认对话框 `k2/M2` | size sm；标题+描述+footer（Cancel 左、主动作右，破坏性 destructive） | 删除/放弃确认 |
| 下拉选择 `dt/ut/ht/w0` | field 样式触发器 + 弹出菜单（`vv` 分组、`Ey` 组标题、`Oy` 分隔线） | Provider/Type/API type/默认上下文/输出上限 |
| 多选弹层 `aLe` | outline 整宽按钮（摘要文案）+ popover 复选列表（全选行 + 选项行 + 底部动作） | Models、支持的上下文窗口 |
| 文本输入 `K0` | 单行输入；`error`/`aria-invalid`/`aria-describedby` | Base URL、API Key、Model ID、显示名称 |
| 字段错误 `Y2` / 提示 `r9` | 红色错误文案 / 次要提示文案 | 校验失败、留空说明、身份锁定说明 |
| 警告条 `mt` | variant error/warning，size sm | HTTP 明文警告、校验失败 alert |
| 下拉菜单 `V0/M0/R0/W1` | 触发器 + 菜单项（`W1` 支持 selected/disabled/destructive） | 行 ⋯ 更多操作、思考强度菜单、模型菜单 |
| 浮层卡片 `z4/j4/B3` | hovercard（openDelay/closeDelay 可控） | 模型详情（S9） |
| 分段 Tabs `Sk/kk/kp` | fill/dot 变体 | 模型菜单分类 tabs、详情内强度 dot tabs |
| 线形 Tabs `S4/D4/Jt` | line 变体（下划线） | 模型设置弹窗标题区分类 |
| 折叠行 `uw` | 标题 + 展开/收起（aria expand/collapse） | 能力步骤逐模型折叠 |
| 状态横幅 `$6` | type update；图标+标题+描述+关闭 | 模型状态/错误横幅（S10） |
| 提示 tooltip `q1` | hover/focus 触发 | 倍率说明、积分提示、留空说明 |
| 加载 `ji` / 骨架 `$e` | spinner / 骨架块 | 校验中、对话框未就绪 |
| 模型图标 `Dee` | 按 icon 名/modelKey/displayName/providerKey 关键字匹配品牌图标；personal 固定 `CW`；fallback `Bv`/`Pk` | 选择器行、设置表格行 |
| 供应商选项 `bA` | 品牌 SVG（`xSt` 关键字表）/ custom-* 用 `Ar` 图标 / fallback `CW` + 名称 + 连接方式徽章 | Provider 下拉选项 |
| 能力切换按钮 `Nn1` | ghost md、`aria-pressed`；按下=主色浅底+主色边框 | Vision/Thinking/effort 多选 |

弹窗尺寸：添加/编辑流程 `maxWidth:560`、内容 `max-h-[68vh] space-y-4 overscroll-contain`；模型设置 `maxWidth:860`、内容 `px-5 py-4`、表格区 `h-[364px]` 滚动。`[事实·代码]`

---

## 3. 逐屏规格

### S1. 设置 → Models 页（个人模型列表）

**布局分区** `[事实·代码]`
1. 页头 `Ps`：标题 `Models`/`模型` + 描述 `Manage custom models with your own API keys.`/`使用自有 API Key 管理自定义模型。` + 右侧主按钮 `Add model`/`添加模型`（prefixIcon 加号 `$2` size 14）。
2. 列表区 `section`（`aria-label="Personal models"/"个人模型"`，`mt-6`，**无可见分区标题**）：行列表 `O0`，每行一个 `Ce`。
3. 列表下方状态条（条件显示）：12px 文案 + 可选 `Retry`/`重试`〔译〕（tertiary sm）。

**行结构** `[事实·代码]`
- 左：方形头像容器 `Zi` + 通用模型图标 `CW`（14px）。
- 标题：`modelDisplayName`（`Ls` 截断）。
- 描述行：目录模型 `{{provider}} · {{type}}{{status}}`（`profileDescription`，type 与 provider 同名或为空时改用 `{{provider}}{{status}}`）；自定义接口模型 `{{provider}}{{status}}`（`customProfileDescription`，provider 显示为 `OpenAI Compatible`/`Anthropic Compatible`）。status 后缀（仅非 ready 且非加载时）：` · Provider unavailable`/` · Provider 已不可用`、` · API key cannot be read`/` · API Key 无法读取`。
- 描述行内嵌团队更新提示（有 `catalogUpdate` 时）：`Team model configuration updated`/`团队模型配置已更新` + 文字按钮 `View update`/`查看更新`（textPrimary，aria `View team model update for {{model}}`）→ S7。
- 右侧控件组：
  | 控件 | 标签 EN/zh | 行为 |
  | --- | --- | --- |
  | 更多操作 `⋯` | aria `More actions for {{model}}`/`{{model}}的更多操作` | 下拉菜单（align end）：个人版显示 `Edit`/`编辑`（`Ar` 图标 13px）→ 编辑流程；企业版显示 `Update API key`/`更新 API Key` → S6 旋转流程；两者互斥（由账号计划决定）。菜单末项 `Delete`/`删除`（destructive，`Sn` 图标）→ S12-D2。Edit/Rotate 在供应商加载中/失败/未就绪时禁用；Delete 在无删除适配器时禁用 |
  | 显示开关 | aria `Show {{model}} in model selectors`/`在模型选择器中显示 {{model}}` | **立即保存**（`saveModelPreferences` patch `visible`），无确认；失败 toast `Could not update the visibility of {{model}}. Try again.`/`未能更新 {{model}} 的显示状态，请重试。`；偏好未加载/模型不在当前目录/有保存进行中时禁用；默认开（`visible ?? true`） |

**Add model 可用条件** `[事实·代码]`：账号计划已加载（非 loading）且配置列表非加载中、无加载错误、供应商非加载中、无供应商错误、供应商状态 `ready`。任一不满足则禁用。

**状态** `[事实·代码+i18n]`
- 加载（无已存模型）：列表区 `min-h-[260px]` 居中 `Preparing personal models…`/`正在准备个人模型…`（role status）。
- 加载（已有模型）：保留列表 + 状态条 `Preparing Providers and models you can add. You can keep using the personal models list.`/`正在准备可添加的 Provider 和模型；个人模型列表可以继续使用。`
- 配置读取失败（无已存模型）：空态 `N0`（图标 `Bv` 22px）标题 `Personal models are unavailable`/`暂时无法管理个人模型` + 描述（迁移类错误 `Legacy personal models have not finished migrating. Their local configuration and keys are still preserved. Retry before adding a new model.`/`旧版个人模型尚未迁移完成。原配置和密钥仍保留在本机；请重试，迁移成功前不能添加新模型。`；其他 `Saved personal models could not be loaded. Restart Qoder and try again.`/`已保存的个人模型暂时无法读取。重新启动 Qoder 后重试。`）+ `Retry`（tertiary）。
- 空态（ready 且无模型）：`N0` 标题 `No custom models yet. Select Add model to get started.`/`暂无自定义模型，点击添加模型开始使用`；**无描述、无按钮**（添加入口在页头）。
- 供应商错误/未就绪：`N0` 标题 `Personal models are unavailable` + 状态文案（`status.error`/`signed-out`/`unsupported`/`secure-storage-unavailable`，见下表）+ Retry（仅 error 类）。
- 无可用供应商（ready 但目录为空）：状态条/空态描述 `No providers or models are available. Try reloading the list.`/`暂无可用供应商或模型，可尝试重新加载。`；企业版另文案 `Custom models must be enabled by your team administrator in the admin console. Ask your administrator to enable them, then try again.`/`自定义模型需由团队管理员在管理后台开启。请联系管理员开启后重试。`

**供应商/账号状态文案（`settings.byok.status.*`）** `[事实·i18n]`
| 状态 | EN | zh |
| --- | --- | --- |
| loading | Preparing Providers and models you can add. You can keep using the personal models list. | 正在准备可添加的 Provider 和模型；个人模型列表可以继续使用。 |
| ready | Personal models are available. | 个人模型可用。 |
| signed-out | Sign in to Qoder to view and manage personal models for this account. | 登录 Qoder 后才能查看和管理这个账号的个人模型。 |
| unsupported | The built-in Qoder runtime does not support personal models. Update Qoder and retry. | 当前内置 Qoder Runtime 暂不支持个人模型。请升级 Qoder 后重试。 |
| secure-storage-unavailable | The system cannot store API keys securely. Restore secure storage before adding a model. | 当前系统无法安全保存 API Key。恢复系统安全存储后再添加模型。 |
| error | Providers and models available to add could not be loaded. Check the network or restart Qoder, then try again. Existing settings were not changed. | 可添加的 Provider 和模型暂时无法读取。检查网络或重新启动 Qoder 后重试；已有配置不会被覆盖。 |

**数据刷新** `[事实·代码]`：挂载即并行 `listByokProviders` + `listByokConfigs`；两者都成功后再拉一次 configs；订阅 `onByokConfigsChanged` 自动刷新；另加载模型目录与偏好（供显示开关）。账号计划 `getAccountPlan` → `isPersonalVersion` 决定 Edit/Rotate 入口（个人版=Edit，企业版=Update API key）。

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Models                                                    [ + Add model ]│
│ Manage custom models with your own API keys.                             │
│                                                                          │
│ ┌──────────────────────────────────────────────────────────────────────┐ │
│ │ (▣) Qwen-3.8-Max                                          [⋯] [开关●]│ │
│ │     Alibaba Cloud Model Studio · Token Plan                          │ │
│ ├──────────────────────────────────────────────────────────────────────┤ │
│ │ (▣) deepseek-v4-flash                                     [⋯] [开关●]│ │
│ │     OpenAI Compatible                                                │ │
│ │     Team model configuration updated  View update                    │ │
│ ├──────────────────────────────────────────────────────────────────────┤ │
│ │ (▣) GLM-5.3            · Provider unavailable             [⋯] [开关○]│ │
│ └──────────────────────────────────────────────────────────────────────┘ │
│  Preparing Providers and models you can add. …                [ Retry ]  │
└──────────────────────────────────────────────────────────────────────────┘
空态：            (Bv 图标)
        No custom models yet. Select Add model to get started.
```
（线框为示意；行描述中的 `Token Plan` 为类型显示名示例〔推断〕，实际以目录返回为准。）

### S2. 添加模型对话框 — 连接步骤（预置供应商 catalog）

**对话框壳** `[事实·代码]`
- `gi` compact，`maxWidth:560`，内容 `max-h-[68vh] space-y-4`；关闭按钮 aria `Close model dialog`/`关闭模型窗口`；校验中禁止 Esc 关闭。
- 标题：连接步骤 `Add model`/`添加模型`（编辑为 `Edit model`/`编辑模型`）。
- 桌面宿主标题栏右侧另有反馈图标按钮（aria `Problem feedback`/`问题反馈`，点击派发 `qoder:open-feedback`）。`[事实·代码+i18n]`
- Footer：左 `Cancel`/`取消`〔译〕（ghost）；右主按钮——catalog 模式直接 `Validate and add model`/`校验并添加模型`（编辑 `Validate and save`/`校验并保存`），custom 模式为 `Next`/`下一步`〔译〕。主按钮禁用条件见 §6。
- 未就绪（添加目标但数据未 ready）：骨架屏（provider/type/model/credential 四行 `$e`）或错误描述 + `Retry`；footer 为 Cancel + Retry（或禁用的 Validate and add）。`[事实·代码]`

**字段顺序与控件** `[事实·代码+i18n]`
| # | 字段 | 控件 | 标签 EN/zh | 默认 | 校验/规则 |
| --- | --- | --- | --- | --- | --- |
| 1 | Provider | 下拉 `dt`（整宽） | `Provider`/`供应商`；placeholder `Select a Provider`/`选择 Provider` | 目录第一个供应商 | **编辑时禁用**；分组：个人版 `Recommended`/`推荐`（key+名称含 alibaba/bailian/qwen/modelscope 关键字）→ `More`/`更多` → `Custom`/`自定义`（`OpenAI Compatible`、`Anthropic Compatible` 两项，自定义端点目录未就绪或不支持对应协议时禁用）；企业版（catalogOnly）`Built-in Providers`/`内置提供商`（source 非 custom）→ `Enterprise Providers`/`企业提供商`（source custom），**无 Custom 分组**。选项=品牌图标+名称+连接方式徽章（`client_direct`→`Direct connection`/`本地直连`；`server_proxy`→代码引用 `settings.byok.cloudConnection`，**该 key 在 i18n 中缺失**，见 §9）。空目录：警告条 `No providers available`/`暂无可用供应商`（企业版为 noOrganizationProviders 文案）。编辑时当前供应商不在目录则追加只读选项 |
| 2 | Type | 下拉（整宽） | `Type`/`类型` | 供应商第一个 type | 仅供应商有 types 时显示（企业版 custom source 隐藏）；**编辑时禁用**；切换 type 清空已选 models。供应商 key 含 bailian/alibaba 时行尾显示文字按钮 `Purchase Token Plan`/`购买 Token Plan`（外链图标 `W6`）→ CN 跳 `https://bailian.console.aliyun.com/cn-beijing/?tab=plan#/efm/subscription/overview`，国际跳 `https://modelstudio.console.aliyun.com/` |
| 3 | Models | 多选弹层 `aLe`（outline 整宽按钮 + 复选 popover） | `Models`/`模型`；placeholder `Select models`/`选择模型`；摘要 `Selected {{count}} models`/`已选择 {{count}} 个模型`（编辑态为已选名称逗号连接） | `[]` | 选项=目录模型（含已添加标注 `Added`/`已添加`）；弹层顶部全选行 `Select all`/`全选`（indeterminate 支持）；空 `No models available.`/`没有可选择的模型。`；底部动作 `Select only models not added ({{count}})`/`仅选择未添加的模型（{{count}}）`（ghost，一键选中未添加项）；已添加模型报错 `These models have already been added: {{models}}. Uncheck them in the Models dropdown above to continue.`/`以下模型已添加：{{models}}。请在上方「模型」下拉中取消勾选后再继续。`（名称分隔符 EN `, ` / zh `、`）；触碰后空选报错 `Select at least one model.`/`至少选择一个模型。`；编辑态禁用并显示提示 `Provider, type, and model cannot be changed after adding. Add a new model to switch.`/`Provider、类型和模型在添加后不可更改；如需切换，请添加新模型。` |
| 4 | API key | 密码输入 `K0` + 眼睛切换 | `API key`/`API Key`；placeholder `Enter your API Key`/`请输入 API Key` | `""` | 眼睛按钮 aria `Show API key`/`显示 API Key`、`Hide API key`/`隐藏 API Key`；`autoComplete:"new-password"`、`spellCheck:false`；有 `apiKeyUrl`（type 级优先，其次 provider 级）时行尾文字按钮 `Get API key`/`获取 API Key`（外链）；catalog 添加**必填**（空则主按钮禁用） |

**交互** `[事实·代码]`
- 切换供应商：type 重置为首项、models 清空；企业版同时清空 apiKey。
- 选择模型：从目录映射草稿（modelKey/displayName/typeKey/typeDisplayName/isVision/isReasoning/availableContextWindows=[maxInputTokens>0?maxInputTokens:空]/defaultContextWindow=maxInputTokens/efforts 过滤合法值）。
- catalog 模式**跳过能力步骤**（能力来自目录），主按钮直接提交校验（S5）。
- 关闭时若有改动（草稿 JSON ≠ 初始快照）→ 放弃确认（S12-D1）；放弃/提交后 apiKey 一律从草稿清空。

```
┌ Add model ─────────────────────────────────────────────── ✕ ┐
│ Provider                                                     │
│ [ Alibaba Cloud Model Studio                            ▾ ]  │
│ Type                                          Purchase Token Plan│
│ [ Token Plan                                            ▾ ]  │
│ Models                                                       │
│ [ Selected 2 models                                     ▾ ]  │
│   ┌ ☑ Select all ────────────────────────────────────────┐   │
│   │ ☑ qwen3.8-max-tp                                     │   │
│   │ ☐ qwen4.0-max-tp                          Added      │   │
│   │ ──────────────────────────────────────────────────── │   │
│   │ Select only models not added (3)                     │   │
│   └──────────────────────────────────────────────────────┘   │
│ API key                                        Get API key   │
│ [ Enter your API Key                                    ◉ ]  │
│                              [ Cancel ]  [ Validate and add model ]│
└──────────────────────────────────────────────────────────────┘
```

### S3. 添加/编辑模型对话框 — 连接步骤（自定义接口 custom-endpoint）

与 S2 同一对话框壳，差异如下 `[事实·代码+i18n]`：

| # | 字段 | 控件 | 标签 EN/zh | 默认 | 校验/规则 |
| --- | --- | --- | --- | --- | --- |
| 1 | Provider | 下拉 | 同 S2 | `custom-openai` 或 `custom-anthropic` | 选 `OpenAI Compatible` → protocol `openai`（若已是 `openai-responses` 则保留）；选 `Anthropic Compatible` → protocol `anthropic`；models 重置为一条空白草稿（默认上下文 200K、maxOutputTokens 8192） |
| 2 | API type | 下拉（整宽） | `API type`/`API 类型` | `openai` | 仅 OpenAI Compatible 显示；选项 `Chat Completions API`（值 `openai`）/ `Responses API`（值 `openai-responses`）；**编辑时禁用** |
| 3 | Base URL | 单行输入 | `Base URL`/`接口地址（Base URL）`；placeholder `https://api.example.com/v1` | `""` | 失焦校验：`required`→`Enter an API URL.`/`输入 API URL。`；`invalid`→`Enter a complete HTTP or HTTPS URL.`/`输入完整的 HTTP 或 HTTPS 地址。`；含用户名密码→`Remove the username or password from the API URL.`/`API URL 不能包含用户名或密码，请移除后重试。`；含查询参数→`Remove the question mark and query parameters from the API URL.`/`API URL 不能包含查询参数，请移除问号及其后内容。`；含片段→`Remove the # and fragment from the API URL.`/`API URL 不能包含片段标识，请移除 # 及其后内容。`；`http:` 地址显示警告条 `HTTP addresses can be used, but data is transmitted without encryption, putting API keys and conversation content at risk of exposure. HTTPS is recommended for secure data transmission.`/`可使用 HTTP 地址，但数据以明文传输，存在 API Key 和对话内容泄露风险。建议使用 HTTPS 以保障数据安全。`；仅更新 Key 流程中只读 |
| 4 | API key | 密码输入 | 同 S2 | `""` | 编辑且连接未变：placeholder `Leave blank to keep the current API key`/`留空以沿用当前 API Key`，标签旁帮助 tooltip（aria `Leaving the API key blank`/`API Key 留空说明`，内容 `Leave blank to keep the current API key when the connection is unchanged. After changing the API URL or protocol, enter an API key again or select no authentication.`/`连接信息不变时，留空会沿用当前 API Key；修改 API URL 或协议后，须重新输入 API Key 或选择无需鉴权。`）；**编辑且连接已变**（协议或规范化 URL 不同）：显示复选框 `No authentication (do not send an API key)`/`无需鉴权（不发送 API Key）`（勾选则清空并禁用 Key 输入）；未填 Key 且未选免鉴权 → 错误 `The connection has changed. Enter an API key again or explicitly select no authentication.`/`连接信息已变化。重新输入 API Key，或明确选择无需鉴权。`；校验失败后重试未填 Key → `The API key input has been cleared. Enter it again to retry.`/`API Key 输入已清空，请重新输入后重试。` |
| 5 | Model IDs | 动态行列表（输入 + 删除按钮） | `Model IDs`/`Model ID`；行 placeholder `For example, qwen3.8-max`/`例如 qwen3.8-max`；行尾 `Add Model ID`/`添加 Model ID`（text 按钮 + 加号） | 一条空行 | 每行右侧 ghost 删除按钮（aria `Remove Model ID`/`移除 Model ID`，仅剩 1 行时禁用）；失焦空值 → `Model ID cannot be empty.`/`Model ID 不能为空。`；行间重复 → `Model IDs must be unique. Enter a different ID.`/`Model ID 重复，请使用不同的 ID。`；与已有配置（同协议+同规范化 URL）重复 → `These Model IDs already exist for the same API type and Base URL: {{models}}. Change a Model ID, the API type, or the Base URL to continue.`/`相同的 API 类型和接口地址下，以下 Model ID 已存在：{{models}}。修改 Model ID、API 类型或接口地址后再继续。`；**编辑时行禁用** + 身份锁定提示（同 S2） |
| 6 | Maximum output tokens | 下拉（整宽） | `Maximum output tokens`/`最大输出 Token 数` | `Use default`/`使用默认值`（值 null） | **仅编辑且原配置含 outputTokenPreference 时显示**；选项 `Use default` + `8K/16K/32K/64K/128K`（值 8192/16384/32768/65536/131072）；修改了输出上限且同时改了连接或填了新 Key → 提示 `Save the output limit separately, or revert this change before saving connection settings.`/`请先单独保存输出上限，或恢复本次改动后再保存连接设置。` |

- 自定义接口添加**必经能力步骤**（S4）：连接步骤主按钮为 `Next`。
- 编辑自定义模型：连接步骤可改 Base URL/协议（触发重新鉴权规则），身份字段（Provider/API type/Model ID）锁定。

```
┌ Add model ─────────────────────────────────────────────── ✕ ┐
│ Provider                                                     │
│ [ OpenAI Compatible                                     ▾ ]  │
│ API type                                                     │
│ [ Chat Completions API                                  ▾ ]  │
│ Base URL                                                     │
│ [ https://api.example.com/v1___________________________ ]    │
│ ⚠ HTTP addresses can be used, but data is transmitted …      │
│ API key                                                      │
│ [ Enter your API Key                                    ◉ ]  │
│ Model IDs                                      + Add Model ID│
│ [ deepseek-v4-flash________________________________ ] [✕]   │
│ [ For example, qwen3.8-max_________________________ ] [✕]   │
│ Model ID cannot be empty.                                    │
│                                    [ Cancel ]  [ Next ]      │
└──────────────────────────────────────────────────────────────┘
```

### S4. 配置模型能力步骤（capabilities，仅自定义接口添加 / 编辑自定义模型）

**布局** `[事实·代码]`
- 标题 `Configure model capabilities`/`配置模型能力`；内容 = 圆角边框容器（squircle-xl）内逐模型折叠行 `uw`（标题=显示名称或 Model ID；aria `Expand capabilities for {{model}}`/`展开 {{model}} 的能力配置`、`Collapse …`/`收起 …`；**首个模型默认展开**）。
- Footer：左 `Back`/`返回`（tertiary）；右 `Validate and add model`/`校验并添加模型`（编辑 `Validate and save`/`校验并保存`）。

**每个模型的字段** `[事实·代码+i18n]`
| 字段 | 控件 | 标签 EN/zh | 默认 | 校验/规则 |
| --- | --- | --- | --- | --- |
| 能力摘要 | 说明行（12px tertiary） | `Session capabilities: vision {{vision}}, thinking {{thinking}}, default context {{context}}. Disabled capabilities are not used in sessions.`/`会话能力：视觉{{vision}}，思考模式{{thinking}}，默认上下文 {{context}}。未启用的能力不会在会话中使用。` | vision/thinking=`enabled`/`disabled`（`已启用`/`未启用`）；context=K/M 格式化 | — |
| Display name | 单行输入 | `Display name`/`显示名称` | 目录模型=目录显示名；自定义=Model ID | 必填（trim 空 → `Enter a display name.`/`请输入显示名称。`） |
| Model ID | 只读输入 | `Model ID`/`Model ID` | 连接步骤所填 | **仅添加态显示**，readOnly |
| Supported context windows | 多选弹层 `aLe` | `Supported context windows`/`支持的上下文窗口`；placeholder `Select context windows`/`选择上下文窗口`；摘要 `{{count}} selected`/`已选择 {{count}} 个`；全选 `Select all context windows`/`全选上下文窗口`；空 `No context windows available.`/`没有可选择的上下文窗口。` | 目录=[maxInputTokens]；自定义=[200000] | 选项固定 **200K / 400K / 1M**（200000/400000/1000000）；不允许清空（清空操作被忽略）；空选错误 `Select at least one context window.`/`至少选择一个上下文窗口。`；移除当前默认值时默认值自动取剩余首项 |
| Default context window | 下拉 | `Default context window`/`默认上下文窗口` | 已选窗口首项 | 选项=已选窗口（K/M 标签） |
| Capabilities | 两个切换按钮 `Nn1`（grid-cols-2） | `Capabilities`/`能力`；按钮 `Vision`/`视觉`（眼睛图标）、`Thinking`/`思考模式`（思考图标） | 目录=目录能力；自定义=均关 | aria-pressed；按下=主色浅底；开启 Thinking 时 efforts 初始化为该协议合法档位，关闭时清空 |
| Reasoning effort | 切换按钮组（grid-cols-5） | `Reasoning effort`/`思考强度`（Anthropic 协议标签为 `Thinking effort`/`思考强度`） | `[]` | 仅 Thinking 开启时显示；选项=协议合法档位（OpenAI：minimal/low/medium/high/xhigh/max；Anthropic：low/medium/high/xhigh/max），按钮文案取 `composer.model.settings.efforts.*`（Minimal/低…）；空选错误 `Select at least one effort for a Think model.`/`Think 模型至少选择一个 effort。` |
| 身份锁定提示 | 说明行 | `Provider, type, and model cannot be changed after adding. Add a new model to switch.`/`Provider、类型和模型在添加后不可更改；如需切换，请添加新模型。` | — | 仅编辑态 |

- 目录模型（catalog）的能力/上下文/efforts 来自目录，**不经过本步骤**；i18n 中另有一套「CLI 校验后返回能力、手动填上下文/输出上限」文案（`capabilitiesManagedByCli`、`reportedCapabilities`、`contextWindowValueRequired`、`maxOutputTokensRequired` 等），**当前组件未使用**（见 §9）。`[事实·代码+i18n]`

```
┌ Configure model capabilities ──────────────────────────── ✕ ┐
│ ┌──────────────────────────────────────────────────────────┐ │
│ │ deepseek-v4-flash                                    (⌃) │ │
│ │ Session capabilities: vision disabled, thinking disabled,│ │
│ │ default context 200K. Disabled capabilities are not …    │ │
│ │ Display name                                             │ │
│ │ [ deepseek-v4-flash________________________________ ]    │ │
│ │ Model ID                                                 │ │
│ │ [ deepseek-v4-flash ]（只读）                             │ │
│ │ Supported context windows                                │ │
│ │ [ 1 selected                                        ▾ ]  │ │
│ │ Default context window                                   │ │
│ │ [ 200K                                              ▾ ]  │ │
│ │ Capabilities                                             │ │
│ │ [ Vision ]  [ Thinking ]                            │ │
│ │ Reasoning effort（Thinking 开启时）                       │ │
│ │ [Minimal][Low][Medium][High][Extra high]                 │ │
│ │ [Maximum]                                                │ │
│ └──────────────────────────────────────────────────────────┘ │
│                          [ Back ]  [ Validate and add model ]│
└──────────────────────────────────────────────────────────────┘
```

### S5. 校验中与结果步骤（validating / validationFailed / validationUnavailable / success）

**提交动作** `[事实·代码]`
- 添加：`createByokConfig({connection: catalog?{kind:"catalog",providerKey,typeKey}:{kind:"custom-endpoint",protocol,endpointUrl}, apiKey, models})`。
- 编辑：`updateByokConfig({profileId, endpointUrl?, protocol?, modelDisplayName, isVision, isReasoning, availableContextWindows, defaultContextWindow, efforts, maxOutputTokens, outputTokenPreference?, apiKey: key||null, noAuthentication?})`（endpointUrl/protocol 仅自定义接口；outputTokenPreference 仅改动时携带，null=恢复默认）。
- 提交前记录「是否填了 Key」并进入 validating；**无论成败，结束后草稿中的 apiKey 清空**（失败后重试须重新输入）。
- 结果三分支：`saved` → success；`validation-failed` → validationFailed（携带逐模型 failures + 可选 configurationFailure）；其他/异常 → validationUnavailable（携带 `BYOK_*` 错误码）。

**四个子态** `[事实·代码+i18n]`
| 子态 | 标题 | 内容 | Footer |
| --- | --- | --- | --- |
| validating | `Configure model capabilities` | role status；说明 `Checking the model configuration. Your entered values are preserved while the check is in progress.`/`正在检查模型配置。检查期间会保留你输入的内容。`；逐模型行：名称 + 徽章 `Validating`/`校验中`（info）+ spinner，描述 `Checking the Model ID and model capability configuration.`/`正在检查 Model ID 与模型能力配置。` | `Back to edit`/`返回编辑`（禁用）+ 主按钮 `Validating models`/`正在校验模型`（spinner，禁用） |
| validationFailed | 同上 | role alert；说明 `Model validation failed. Your entered values are preserved.`/`模型校验失败。你输入的内容已保留。`（配置级失败为 `Provider configuration validation failed. …`/`Provider 配置校验失败。…`）；配置级失败红色 alert；已不在草稿中的失败模型逐条 alert `modelKey · 原因`；逐模型行徽章：`Validation failed`/`校验失败`（error）、`Validated`/`校验通过`（success，catalog 且无失败）、`Pending revalidation`/`待重新校验`（slate）；失败行描述=错误文案，**添加态**失败行右侧删除按钮（aria `Remove {{model}}`/`移除 {{model}}`，移除最后一个失败模型回到连接步骤）；通过行 `Validation passed. Resolve the other models to save them together.`/`校验已通过，修正其他模型后一起保存。`；待校验行 `Fix the error, then validate this model again.`/`修正错误后重新校验此模型。` | `Back to edit` + `Revalidate`/`重新校验`（刷新图标） |
| validationUnavailable | 同上 | role alert；说明按错误码：`BYOK_PARTIAL_SAVE`→`Some models were saved by the CLI, but rollback did not fully complete. Return to the list and review the current configuration before retrying.`/`部分模型已由 CLI 保存，但回滚未全部完成。返回列表核对当前配置后再重试。`；`BYOK_API_KEY_REQUIRED`→`The connection changed. Enter the API key again before validation. Your other values were preserved.`/`连接信息已变化，请重新输入 API Key 后再校验。你输入的其他内容已保留。`；`BYOK_CONNECTION_AUTH_REQUIRED`→connectionAuthRequired 文案；其他→`Model validation is temporarily unavailable. Your entered values are preserved.`/`模型校验暂时不可用。你输入的内容已保留。`；逐模型行徽章 `Unavailable`/`不可用`（warning）+ `The configuration validation service is temporarily unavailable. Try again in a moment.`/`配置校验服务暂时不可用，请稍后重试。` | `Back to edit` + `Retry validation`/`重试校验` |
| success | `Models saved`/`模型已保存` | role status；说明 `The model configuration check passed. {{count}} model(s) were added to your personal models.`/`模型配置检查通过。已将 {{count}} 个模型添加到个人模型。`；逐模型行徽章 `Added`/`已添加`（success）+ 对勾图标（aria `{{model}} added`/`{{model}} 已添加`）+ `The model configuration was saved.`/`模型配置已保存。` | `Done`/`完成`〔译〕 |

**校验失败原因映射（`validationFailure.*`）** `[事实·代码+i18n]`
| 错误码 | EN | zh |
| --- | --- | --- |
| authentication_failed | The API key is invalid or expired. Check the key and try again. | API Key 无效或已过期，请检查后重试。 |
| model_not_found | The model was not found. Make sure the Model ID matches the model name in your API endpoint. | 服务端未找到该模型，请确认 Model ID 与 API 地址中的模型名一致。 |
| no_access | This account has no access to the model. Check your account permissions or model access. | 当前账号无权使用该模型，请检查账号权限或该模型的访问范围。 |
| endpoint_unreachable | Cannot reach the model endpoint. Check the API URL, network proxy, and certificates, then retry. | 无法连接模型服务端点，请检查 API 地址、网络代理与证书后重试。 |
| protocol_mismatch | The endpoint does not match the selected protocol. Check the API URL and protocol. | API 地址返回的接口与所选协议不匹配，请确认地址与协议类型。 |
| rate_limited | Too many requests. Try again later. | 请求过于频繁，请稍后重试。 |
| provider_unavailable | The model provider is temporarily unavailable. Try again later. | 模型提供商暂时不可用，请稍后重试。 |
| （无具体原因） | Validation failed without a specific reason. Validate again or return to editing. | 校验失败，未获取到具体原因。可以重新校验或返回编辑。 |

- 服务端原始 errorMsg 作为次要灰字附在映射文案后；`"BYOK model check failed"` 与 HTML 响应体被过滤不显示。`[事实·代码]`

```
┌ Configure model capabilities ──────────────────────────── ✕ ┐
│ Model validation failed. Your entered values are preserved.  │
│ ⚠ deepseek-v4-pro · The model was not found. Make sure …     │
│ ┌──────────────────────────────────────────────────────────┐ │
│ │ deepseek-v4-flash   [Validated]                          │ │
│ │ Validation passed. Resolve the other models to save …    │ │
│ │ deepseek-v4-pro     [Validation failed]             [✕] │ │
│ │ The model was not found. Make sure the Model ID …        │ │
│ └──────────────────────────────────────────────────────────┘ │
│                        [ Back to edit ]  [ ⟳ Revalidate ]    │
└──────────────────────────────────────────────────────────────┘
```

### S6. 更新 API Key（rotate）与删除模型

**更新 API Key** `[事实·代码+i18n]`
- 入口：S1 行 ⋯ → `Update API key`/`更新 API Key`（企业版唯一编辑入口；个人版该入口被 Edit 取代）。
- 实现：rotate 目标转换为 `edit + credentialOnly`，对话框标题仍为 `Edit model`/`编辑模型`（i18n 中 `rotateTitle`/`rotateDescription` 存在但**未被当前组件使用**，见 §9）。
- 连接步骤中 Provider/Type/Models/身份字段全部锁定，Base URL 只读；仅 API Key 可编辑，下方提示 `Only the API key is updated. Provider and model settings stay unchanged.`/`仅更新此模型的 API Key，供应商和模型配置保持不变。`；placeholder `Enter your API Key`。
- 主按钮 `Validate and save`/`校验并保存`（跳过能力步骤）；校验/结果同 S5；**Key 必填**。

**删除模型** `[事实·代码+i18n]`
- 入口：S1 行 ⋯ → `Delete`/`删除` → 确认弹窗（S12-D2）。
- 调用 `deleteByokConfig({reference: configReference, modelKey})`；成功从列表移除；失败弹窗内联错误 `The personal model was not deleted. Try again; the list will keep the current CLI configuration.`/`个人模型还没有删除。请重试；列表会保持 CLI 当前配置。`

```
┌ Delete “deepseek-v4-flash”? ───────────────────────────┐
│ This model will be removed from all model pickers.     │
│ Tasks, agents, automations, and anything else using it │
│ will need a new model selected before they can run.    │
│                          [ Cancel ]  [ Delete model ]⚠ │
└────────────────────────────────────────────────────────┘
```

### S7. 团队模型更新对照弹窗（catalogUpdate）

**触发**：S1 行内 `Team model configuration updated` + `View update`（模型带 `catalogUpdate` 时）。`[事实·代码]`

**弹窗** `[事实·代码+i18n]`
- 标题 `Team model configuration updated`/`团队模型配置已更新`；描述 `Compare your current configuration with the latest team configuration before choosing what to do.`/`查看当前配置与团队最新配置的差异，再选择如何处理。`；关闭 aria `Close model dialog`；保存/刷新中禁止关闭。
- 主体：两列对照（grid-cols-2）——`Current configuration`/`当前配置` ｜ `Latest configuration`/`最新配置`；每列 `Model name`/`模型名称` + `Context window`/`上下文窗口`（`{{value}} tokens`，Intl.NumberFormat 千分位；0 显示 `—`）。
- 说明 `Changes apply only after you choose. Running tasks keep their current configuration; subsequent tasks use the new configuration.`/`仅在你选择后应用，运行中的任务保持当前配置，后续任务使用新配置。`
- 条件文案：`canKeep=false` → 警告色 `Your current setting exceeds the administrator's latest context limit and cannot be kept.`/`当前设置已超出管理员最新上下文上限，无法保留当前配置。`；`canApply=false` → `The current CLI cannot update context capabilities in place. Close this dialog, wait for running tasks to finish, then delete and re-add this model from the team catalog and select it again in existing conversations.`/`当前 CLI 暂不支持原地更新上下文能力。请关闭弹窗，等待任务结束后删除此模型，再从团队目录重新添加，并在原会话中重新选择。`；无 resolve 适配器 → 红色 `This version does not support resolving team model updates. Update Qoder and try again.`/`当前版本暂不支持处理团队模型更新。请更新 Qoder 后重试。`
- Footer：过期（stale）时左侧 `Refresh model list`/`刷新模型列表`（tertiary）；右 `Keep current`/`保留当前设置`（tertiary，canKeep=false 禁用）+ `Use latest (recommended)`/`使用最新配置（推荐）`（primary，canApply=false 禁用）。
- 提交 `resolveByokCatalogUpdate({profileId, expectedRevision, choice:"keep"|"apply"})`；结果 `saved` → 更新列表并关闭；冲突 → 进入 stale 态（禁用两按钮，提示 `The model configuration has changed, so this confirmation is no longer valid. Refresh the model list and review the update again.`/`模型配置已变化，此次确认已失效。刷新模型列表后重新查看更新。`）；其他错误 → `Your choice could not be confirmed. The comparison is preserved. …`/`未能确认此选择，对照内容仍保留。…`（另有 partialSave/refreshFailed 专门文案）；进行中显示 `Saving your choice…`/`正在保存选择…`、`Refreshing the model list…`/`正在刷新模型列表…`。

```
┌ Team model configuration updated ────────────────────── ✕ ┐
│ Compare your current configuration with the latest team …  │
│ ┌ Current configuration ─────┬ Latest configuration ─────┐ │
│ │ Model name                 │ Model name                │ │
│ │ GLM-5.3                    │ GLM-5.4                   │ │
│ │ Context window             │ Context window            │ │
│ │ 200,000 tokens             │ 400,000 tokens            │ │
│ └────────────────────────────┴───────────────────────────┘ │
│ Changes apply only after you choose. Running tasks keep …  │
│ [ Refresh model list ]   [ Keep current ] [ Use latest (recommended) ]│
└────────────────────────────────────────────────────────────┘
```

### S8. 模型设置弹窗（Model settings，任务内「模型管理」）

**入口**：模型菜单底部 `Manage models`/`模型管理`（S9）；Agent 编辑器模型菜单同。代码另有独立齿轮触发器（`showTrigger`），当前未见挂载使用〔推断〕。无可配置模型时整个入口不渲染。`[事实·代码]`

**弹窗壳** `[事实·代码]`
- `gi` compact，`maxWidth:860`，内容 `px-5 py-4`；关闭 aria `Close`/`关闭`〔译〕。
- **标题区 = 线形分类 Tabs**（aria `Model categories`/`模型分类`）：`Default`/`默认` ｜ `China Mobile`/`中国移动`（仅存在 cmcc 模型时）｜ `Custom`/`自定义`。
- 标题右侧动作（仅本机 + Custom 分类 + 有自定义模型）：`Add Models`/`添加模型`（ghost + 加号）+ 竖分隔线。
- Footer：左侧信息图标 + 11px 说明 `Applies to all tasks. Responses in progress keep their settings; changes apply from the next turn.`/`这些偏好对所有任务生效。运行中的回复保持当前设置，下一轮开始使用新设置。`（远程设备时替换为 deviceScope/deviceUnavailable/deviceUnsupported 文案，警告色）；右侧 `Cancel`/`取消`〔译〕（tertiary）+ `Save settings`/`保存设置`（primary，保存中 `Saving…`/`正在保存…`）。

**表格** `[事实·代码]`
- role table，aria `Model parameter and visibility settings`/`模型参数与显示设置`；容器 `h-[364px]` 纵向滚动；≥768px 显示粘性表头，列宽 `minmax(96px,1fr) 96px 112px 80px minmax(0,1fr)`；<768px 退化为单列堆叠（每控件带字段名标签）。
- 列：`Model`/`模型名称` ｜ `Thinking`/`思考` ｜ `Thinking effort`/`思考强度`（列头带积分提示 tooltip）｜ `Visibility`/`显示状态` ｜ `Context window`/`上下文窗口`（列头带积分提示 tooltip）。
- 行（min-h-14）：
  | 列 | 控件 | 规则 |
  | --- | --- | --- |
  | Model | 品牌图标（squircle size-7 边框容器）+ 名称（截断） | 名称取目录 label（系统档位用 i18n catalog 文案） |
  | Thinking | 开关 `C2` | 模型支持关闭思考（efforts 含 none）→ 可切换（aria `Enable thinking for {{model}}`/`启用 {{model}} 的思考`；关=none，开=恢复上次值/默认/首档）；不支持关闭 → **禁用常开**（tooltip `Always on`/`始终开启`）；无思考能力 → `—`（sr-only `Not supported`/`不支持`）；模型不可用时禁用 |
  | Thinking effort | ghost 下拉（当前档位 + chevron） | 选项=该模型合法档位（去 none，按 none<minimal<low<medium<high<xhigh<max 排序）；aria `Set thinking effort for {{model}}`/`设置 {{model}} 的思考强度`；最后一项附 tooltip `Higher thinking effort may use credits faster.`/`思考强度越高，积分消耗可能更快`；思考关闭 → 纯文本 `Thinking off`/`关闭思考`；仅 1 档或禁用 → 纯文本；无能力 → `—` |
  | Visibility | 开关 `C2` | aria `Show {{model}} in the model selector`/`在模型选择器中显示 {{model}}`；默认开 |
  | Context window | **自定义滑块**（role slider，h-14 max-w-252px） | 刻度=全部模型可用窗口的并集（升序，**排除 128000**）；该模型不支持的刻度禁用；33 根刻度线（每 8 根加高）；9px 数值标签（K/M）；支持点击/拖拽（pointer capture）/键盘左右箭头；aria `Set context window for {{model}}`/`设置 {{model}} 的上下文窗口` + valuemin/max/now/valuetext；选中=模型默认值时存 null（跟随默认）；非个人模型选 1M 时附提示 `Longer context windows may use more credits.`/`长上下文可能会消耗更多积分。`；模型不可用时禁用（opacity-60） |

**保存与校验** `[事实·代码]`
- 保存按钮可用条件：偏好已加载 + 有改动 + 至少一个「可见且可用」模型 + 非保存中 + 无设备故障。
- 不满足可见性约束 → 表格下红色 alert `Keep at least one visible and available model.`/`至少保留一个可见且可用的模型。`
- 保存 =  diff 出 `{modelKey, patch:{visible|contextWindow|reasoningEffort}}` 变更集 → 本机 `saveModelPreferences` / 远程 `applyDeviceModelPreferences`；成功后若当前任务模型已不可用 → 自动切换到首个可用的非外部供应商默认模型并关闭弹窗。
- 失败 → 红色 alert 块（标题 `Could not save model settings`/`无法保存模型设置` + 明细）；明细按错误码映射（§5）；保存失败后自动刷新目录：目录已变 → `The model list was updated. Valid changes were kept; review them and save again.`/`模型列表已更新。已保留仍然有效的修改，请确认后再次保存。` 或 `The model list was updated and unsupported changes were reset to model defaults. No save is needed; you can close this dialog.`/`模型列表已更新，不再支持的修改已恢复为模型默认；无需再次保存，可直接关闭。`
- `Add Models` 点击：有未保存改动 → 确认弹窗（S12-D3）→ 跳转设置 Models 页并自动打开添加对话框。

**状态** `[事实·代码+i18n]`
- 偏好加载中：`Loading model settings…`/`正在读取模型设置…`（居中）。
- 偏好加载失败：红色 alert 块 `Could not load model settings`/`无法读取模型设置` + `Model settings are temporarily unavailable. Try again before editing.`/`模型设置暂时不可用，请重试后再编辑。` + `Retry`/`重试`〔译〕。
- 分类空态：Custom（本机）→ `No custom models yet. Select Add model to get started.` + `After you add a model, it appears in the model selectors for tasks, Agents, and automations.`/`添加模型后，它会出现在任务、Agent 和自动化的模型选择器中。` + `Add Models` 按钮；其他分类 → `No models to configure`/`暂无可配置的模型`。
- 远程设备：说明替换为 `These model settings come from {{device}}. Changes become its default settings and affect its later tasks.`/`模型设置来自 {{device}}，修改会成为该设备的默认设置并影响其后续任务。`；设备故障 → `The model list on {{device}} is temporarily unavailable. Showing the last values read; changes are paused.`/`{{device}} 的模型列表暂时不可用，当前显示最后一次读取的结果，暂时无法修改。` / `The Qoder version on {{device}} cannot be changed remotely. Update the settings on that device.`/`{{device}} 的 Qoder 版本不支持远程修改模型设置，请在该设备上修改。`（此时保存禁用）。

```
┌ [ Default | China Mobile | Custom ]            [ + Add Models ] ✕ ┐
│ ┌ Model ─────────┬ Thinking ┬ Thinking effort ┬ Visibility ┬ Context window ┐
│ │ (▣) Auto       │   —      │      —          │   [●]      │  ──●──── 200K  │ │
│ │ (▣) Qwen3.8-Max│   [●]    │ [ Medium     ▾] │   [●]      │  ───●─── 400K  │ │
│ │ (▣) GLM-5.3    │   [●]*  │ [ High       ▾] │   [○]      │  ─●───── 200K  │ │
│ └────────────────┴──────────┴─────────────────┴────────────┴────────────────┘ │
│ ⓘ Applies to all tasks. Responses in progress keep …   [ Cancel ] [ Save settings ]│
└──────────────────────────────────────────────────────────────────────────────┘
（*=始终开启禁用态；滑块为示意，实际为带刻度与数值标签的自定义滑块）
```

### S9. 任务内模型选择器（composer 工具栏）

**触发器** `[事实·代码]`
- 位置：输入框底部工具栏模型槽（`data-chat-composer-model-slot`，min-w-80px）；compact 变体：ghost、`h-7 px-2 text-xs`、max-w-180px（窄容器 max-w-30/40）。
- 内容：模型图标（size-3.5）+ 名称（截断；窄容器 Claude 名紧凑化 Opus/Sonnet/Haiku 前置）+ `Hidden`/`已隐藏` 后缀（选中模型被隐藏时）+ 当前思考强度后缀（灰字，非 none 时）+ chevron（size-3）。
- 更新提醒：右上角 success 色小圆点（size-1.5），aria 附 `Model updates available. Open to view.`/`模型有更新，打开查看`；打开菜单即标记已查看（清除）。
- tooltip：选中模型名 + 提示 + 快捷键 `Switch model`/`切换模型` + `⌘/` kbd；失效/加载失败/禁用/设备故障时替换为对应说明。
- 变体：`field`（Agent 编辑器，outline 整宽 h-7 squircle-2xl 13px，chevron 展开旋转 180°）；`inline`（团队阶段卡，p-0 text-xs 无背景）。
- 加载中：触发器禁用 + `Loading...`/`加载中…`〔译〕；加载失败：触发器显示 `Load failed`/`加载失败`；选中模型失效：`Model not found`/`模型已失效`；无选中：`Auto select`/`自动选择`。

**菜单** `[事实·代码]`
- 下拉菜单（side top / align end，collisionPadding 12）：宽 `min(320px, 100vw-24px)`，标签溢出时扩至 360px；高度按行数计算（行 36px + 分隔/分组头/tabs 40/footer 42/提示/活动 28），上限 `min(100vh-96px, 可用高度)`；高度变化 220ms 过渡。
- 结构自上而下：
  1. **活动横幅**（有错峰活动时）：渐变描边 + 渐变背景；`Off-peak discount active`/`错峰折扣进行中`（success 色 + 动态图标）或 `Off-peak discount starts in {{time}}`/`{{time}}后进入错峰折扣`（倒计时 `HH:MM:SS` 等宽字体，每秒刷新；按活动时区计算）。
  2. **设备/故障提示**（条件）：信息图标 + deviceScope/deviceUnavailable/deviceUnsupported 文案。
  3. **分类 Tabs**（>1 个供应商分组时）：`Default`/`默认`（始终第一）｜ `China Mobile`/`中国移动` ｜ `Enterprise`/`企业专属` ｜ `Custom`/`自定义`（按选项 providerKey 动态生成；aria `Model categories`/`模型分类`；切换带横向滑动动画）。
  4. **组织提供横幅**（当前分组全部为组织提供时）：`Provided by your organization`/`由企业提供`（warning 色；完整文案 `The current model is provided by your organization`/`当前模型由您的组织提供`）。
  5. **模型行**（h-9，可滚动，overlay 滚动条）：图标（w-4）+ 名称（13px 截断）+ 选择提示 + 徽章（mint：`Free Unlimited`/`免费畅用`、`free`、`new`）+ 活动图标 + **负载点**（拥挤=2/3 黄点、繁忙=3/3 红点，tooltip `Crowded · Queuing may be required`/`拥挤 · 可能需要排队`、`Busy · Longer wait; consider another model`/`繁忙 · 排队等待较长，建议切换模型`）+ **倍率后缀**（min-w-10 右对齐 tabular-nums 灰字，如 `0.3×`；tooltip `Credits consumption multiplier`/`Credits 消耗系数`；活动期间显示折后价，原价在详情划线）。禁用行（不可用模型）不可选。空分组：`No models available`/`暂无可用模型`。
  6. **cmcc 分组头**（中国移动分类）：`China Mobile` + 黄色徽章 `Billed by your China Mobile Token plan`/`消耗移动算力套餐额度`。
  7. **底部栏**（分隔线）：左 `Manage models`/`模型管理`（齿轮图标 + 文字，菜单项）→ S8；右（cmcc 分类）两个图标按钮：`View China Mobile Token usage`/`查看移动算力套餐用量`、`Buy China Mobile Token plan`/`购买移动算力套餐`（tooltip；失败 `Unable to open the link. Try again.`/`无法打开链接，请重试。`）。

**模型详情浮层**（行 hover 240ms 或 ArrowRight 打开，离开 800ms 关闭；宽 300px，>4 个强度档时 340px）`[事实·代码]`
- 名称（13px medium）+ 徽章 + 活动徽章；描述（12px，可含链接；打开失败显示 `Could not open the link. Please try again.`/`无法打开链接，请重试。`）；标签行（11px，` · ` 分隔）；倍率行（`Credits consumption multiplier` + 划线原价 + 现价）；活动描述；限制说明（如 Workspace 安全策略）；`Upgrade or Get more`/`升级或购买更多额度`（文字按钮 + 箭头，仅账号额度不足不可用时）；负载状态文字（拥挤=warning、繁忙=error）。
- **思考强度区**（模型支持多档或可关闭时，虚线分隔）：标签 `Thinking effort`/`思考强度` + 积分提示 tooltip；dot 变体横向 tabs（Minimal/Low/Medium/High/Extra high/Maximum）；**选择即保存**（`saveModelReasoningEffort`，失败显示 `Could not save thinking settings. Please try again.`/`未能保存思考设置，请重试。`）；思考关闭时显示 `Thinking is off. Enable it in model settings.`/`思考已关闭，可在模型设置中开启。`
- 键盘：ArrowRight 进入详情、ArrowLeft/Esc 返回行、Enter 选中该模型、Tab 在详情控件间循环。

**选择行为** `[事实·代码]`：点击行 → `selectModel`（新任务同时标记手动选择）→ 关闭菜单；选择应用于后续消息（文档一致）。语音会话中禁用切换（tooltip `Model switching is not supported during a voice session.`/`语音会话过程中，暂不支持模型切换`）。

```
┌ 输入框底部工具栏 ────────────────────────────────────────────┐
│ [ + ] [ 权限 ▾ ] [ (▣) Qwen3.8-Max  Medium ▾ ]●  …  [mic] [ ➤ ]│
└──────────────────────────────────────────────────────────────┘
菜单：
┌──────────────────────────────────────────────┐
│ * Off-peak discount active                   │ ← 活动横幅（条件）
│ [ Default | China Mobile | Custom ]          │ ← 分类 tabs（条件）
│ (▣) Auto            0.3×                     │
│ (▣) Qwen3.8-Max  [new] ●●○  0.2×  ──────────┼─► 详情浮层
│ (▣) DeepSeek-V4-Pro       0.5×               │   ┌────────────────────────┐
│ (▣) GLM-5.3             0.8×                 │   │ Qwen3.8-Max  [new]     │
│ ──────────────────────────────────────────── │   │ Qwen 基座模型…          │
│ › Manage models                              │   │ Credits 消耗系数 0.5× 0.2×│
└──────────────────────────────────────────────┘   │ Thinking effort        │
                                                   │ ·Low ·Medium ·●Extra high│
                                                   └────────────────────────┘
```

### S10. 模型状态横幅与错误恢复（任务内）

**横幅组件** `[事实·代码+i18n]`
- 位置：输入框上方（`data-chat-composer-status-banner`）；`$6` type update；警告图标（size-4）；标题 = 错误标题或 `Model status`/`模型状态`；关闭 aria `Dismiss model status`/`关闭模型状态提示`；role status。
- 带恢复动作时描述为富文本：`The model used by this task is currently unavailable. <switchModel>Switch model</switchModel> to continue.`/`此任务使用的模型当前不可用，<switchModel>切换模型</switchModel>后继续。`（switchModel 为 link 按钮，点击打开模型菜单）；Workspace 限制版 `This workspace does not support the model used by this task. <switchModel>Switch model</switchModel> to continue.`/`当前工作区不支持此任务使用的模型，<switchModel>切换模型</switchModel>后继续。`

**错误/状态文案表** `[事实·i18n+代码]`
| 场景 | 文案 EN/zh | 触发 |
| --- | --- | --- |
| 会话模型不可用 | The model used by this task is currently unavailable. Switch model to continue./此任务使用的模型当前不可用，切换模型后继续。 | 选中模型 enabled=false 或自定义模型执行环境不支持 |
| 账号额度不足（全部系统模型不可用） | No models are available. Check your account usage. If you have insufficient Credits, top up or adjust your subscription plan and try again./当前没有可用模型。请查看账户用量，如可用 Credits 不足，可补充额度或调整订阅计划后重试。 | 目录就绪但全部系统模型 `unavailableReason:"account"`（新任务页提示） |
| 模型被隐藏 | The current model is hidden. Show it again in model settings or select another model before sending./当前模型已隐藏，无法发送消息。请在模型设置中重新显示，或选择其他模型。 | 选中模型 visible=false |
| 列表加载失败 | Could not load the model list. Reopen the model menu to retry, or select an available model./模型列表加载失败，请重新打开模型菜单重试，或选择可用模型。 | 目录 error |
| Workspace 限制 | This Workspace cannot use the model for this task. Switch models first./当前 Workspace 不支持这个任务的模型，请先切换模型。 | unavailableReason=workspacePolicy |
| 自定义模型环境不支持 | Custom models are only supported in Qoder on this computer, not in remote environments such as SSH. Choose another model./自定义模型仅支持在本机使用 Qoder，不支持 SSH 等远程环境。请选择其他模型。 | 自定义模型 + 远程执行/非内置 runtime |
| 个人模型不可用 | This personal {{provider}} model is unavailable. Review it in Model settings before continuing./这个 {{provider}} 个人模型当前不可用，请先在模型设置中处理。 | 个人模型 status 非 ready |
| 模型失效（选择器） | Model not found. Please select another one (it may have been retired or isn't available in this account)./当前模型已失效，请重新选择（模型可能已下线或不在当前账号中） | 选中 key 不在目录 |

- 发送 gating：模型不可用/被隐藏/加载中/加载失败（无选中）时禁止发送；设备故障时允许发送但提示。`[事实·代码]`
- 额度类错误另有全局错误码文案（如 112 `Credits exhausted`/`配额已用尽`：`This account has insufficient available Credits. Check usage, add credits, or adjust your subscription plan before retrying.`/`当前账户的可用 Credits 不足。请查看用量，补充额度或调整订阅计划后重试。`，动作 `Upgrade plan`/`升级订阅计划`；117 动作 `View usage`/`查看用量详情`）。`[事实·i18n]`

### S11. 关联界面（与模型设置联动）

1. **Agent 编辑器 Model 字段**（设置 → Agents → 创建/编辑）`[事实·代码+i18n；详见前份规格书 S6]`
   - 行标签 `Model`/`模型`；描述 `The default model for new tasks and collaboration runs with this Agent. A task selection applies only to that task.`/`作为此智能体新任务和协作执行的默认模型；任务中选择其他模型只影响该任务。`
   - field 变体触发器（w-40，side bottom）；placeholder `Select a model`/`选择模型`；本机创建默认 `Follow definition`/`跟随定义`；加载 `Loading available models…`/`正在读取可用模型…`；失败 `The model list could not be loaded. The existing model was not changed.`/`模型列表暂时无法读取。已有模型不会被自动替换。`；失效 `{{model}} (unavailable)`/`{{model}}（不可用）` 且阻止保存。
   - 个人模型选项：`{{model}} · {{provider}} (personal)`/`{{model}} · {{provider}}（个人）`，描述 `Uses your {{provider}} API key and is billed by the provider. It can run only on this device.`/`使用你的 {{provider}} API Key，费用由该 Provider 收取；仅可在这台设备上执行。`
   - 菜单底部 `Manage models` 同样打开 S8（settingsEnabled 时）。
2. **Plan 执行模型选择（Plan 确认卡）**`[事实·代码+i18n]`：`Execution model`/〔译：执行模型〕；选择器 aria `Select execution model, currently {{model}}`；无图标/详情/活动/管理动作（showTriggerIcon/showModelDetails/showPromotions/showManagementActions=false），但保留模型设置入口；空 `No available models. The plan cannot be implemented.`；失效 `Model unavailable`；另有 planning/inherited/confirmed/switching/failed/unconfirmed/forbidden/expired/retry 等确认态文案（`Uses the planning model by default.`、`Confirming the model switch. Implementation is blocked until confirmed.` 等）。
3. **团队阶段确认卡**`[事实·代码+i18n]`：逐阶段 inline 选择器，aria `Model for {{stage}}`；placeholder `Choose a model`；`Follow the lead planner`/`跟随主规划` 选项；卡片标题 `Which stages would you like to proceed with?`，描述 `Qoder uses the model you choose for each selected stage when it delegates that stage.`；不显示管理动作。
4. **Settings → Profile 中国移动联名区**（关联，非 Models 页）`[事实·代码+i18n]`：`中国移动联名版` 行（状态徽章 `已订阅`/`未订阅`/`检测中`/`检测失败`，sage/slate/error）；已订阅显示开关 `使用中国移动联名版`（aria）；未订阅显示 `重新检测`/`订阅`（外链）按钮；授权弹窗（手机号 + 授权说明 + `授权` 按钮）。这是 S9「中国移动」分类与算力套餐徽章的账号侧开关。
5. **账号用量入口**：Account menu → `My Usage`/`我的用量`（`account.usage` 资源，只读 get；网页用量页，本文不展开）。`[事实·接口]`

### S12. 确认对话框集合 `[事实·代码+i18n]`

| # | 触发 | 标题 EN/zh | 正文要点 | 按钮 |
| --- | --- | --- | --- | --- |
| D1 放弃模型配置 | 添加/编辑流程关闭（有改动且非 success） | `Discard unsaved model configuration?`/`放弃未保存的模型配置？` | `Closing clears the endpoint, model capabilities, and API key entered in this flow.`/`关闭后，本次输入的 Endpoint、模型能力和 API Key 都会被清空。` | `Keep editing`/`继续编辑` ｜ `Discard changes`/`放弃更改`（destructive；放弃时清空 apiKey） |
| D2 删除模型 | S1 行 ⋯ → Delete | `Delete “{{model}}”?`/`删除“{{model}}”？` | `This model will be removed from all model pickers. Tasks, agents, automations, and anything else using it will need a new model selected before they can run.`/`该模型将从所有模型选择器中移除。正在使用它的任务、Agent 和自动化任务等需重新指定模型后才能运行。` | `Cancel` ｜ `Delete model`/`删除模型`（destructive，自动聚焦；删除中 `Deleting…`/`正在删除…`，取消禁用；失败内联 `deleteFailed`） |
| D3 放弃模型设置去添加 | S8 `Add Models`（有未保存改动） | `Discard model settings and add a model?`/`放弃当前模型设置并添加模型？` | `Unsaved model settings will be lost. You will then go to Models to add a custom model.`/`尚未保存的模型设置会丢失。之后将前往模型列表添加自定义模型。` | `Cancel` ｜ `Discard and add model`/`放弃并添加模型`（destructive） |
| D4 团队模型更新 | S1 行 View update | 见 S7（非 k2 确认框，为 gi 对照弹窗） | 见 S7 | `Keep current` ｜ `Use latest (recommended)` |

---

## 4. 配置数据模型

### 4.1 个人模型配置（BYOK profile，`listByokConfigs` 返回 / `createByokConfig`、`updateByokConfig` 载荷）`[事实·代码+接口]`

| 字段 | 类型 | 说明 | 证据 |
| --- | --- | --- | --- |
| `id` / `profileId` | string(uuid) | 配置 id；目录中 modelKey=`byok:<profileId>`（自定义接口为 `byok:qoder-custom-<uuid>/<modelId>`） | 代码+实测目录 |
| `modelKey` | string | 供应商侧模型标识（如 `qwen3.8-max-tp`、`deepseek-v4-flash`）；添加后不可改 | 代码+实测 |
| `modelDisplayName` | string | 显示名称（能力步骤可改，必填） | 代码 |
| `providerKey` / `providerDisplayName` | string | 供应商标识/显示名（如 `bailian`/`Alibaba Cloud Model Studio`；自定义为 `qoder-custom-<uuid>`/`OpenAI Compatible`）；添加后不可改 | 代码+实测 |
| `typeKey` / `typeDisplayName` | string\|null | 类型（目录供应商的套餐/类型，如 Token Plan）；添加后不可改 | 代码 |
| `configurationKind` | enum `catalog`\|`custom-endpoint` | 配置方式 | 代码 |
| `protocolStyle` | enum `openai`\|`openai-responses`\|`anthropic` | 协议（自定义接口；默认 openai） | 代码 |
| `endpointUrl` | string\|null | Base URL（自定义接口；比较时去尾斜杠规范化） | 代码 |
| `isVision` / `isReasoning` | boolean | 视觉/思考能力（目录来自目录；自定义在能力步骤切换） | 代码+实测 |
| `availableContextWindows` | number[] | 支持的上下文窗口（自定义可选 200000/400000/1000000） | 代码+实测 |
| `defaultContextWindow` | number | 默认上下文窗口（须在 available 中） | 代码+实测 |
| `maxInputTokens` | number | 目录模型上下文上限（映射为窗口） | 实测 |
| `efforts` | string[] | 支持的思考强度（合法值见 §5） | 代码+实测 |
| `maxOutputTokens` | number\|undefined | 最大输出 Token（自定义默认 8192；>0 安全整数） | 代码+实测 |
| `outputTokenPreference` | number\|null\|undefined | 输出上限偏好（null=跟随默认；仅部分配置存在，编辑时可改） | 代码 |
| `status` | enum `ready`\|`provider-unavailable`\|`credential-unavailable` | 行状态（后两者显示描述后缀） | 代码+i18n |
| `configReference` | string | 删除凭据（deleteByokConfig 入参） | 代码 |
| `catalogUpdate` | `{revision, modelDisplayName, maxInputTokens, canKeep, canApply}`\|null | 团队目录更新（S7；expectedRevision 乐观并发） | 代码 |
| `executionScope` | string | 实测值 `local-builtin-qoder`（仅本机内置 Qoder runtime 可执行） | 实测 |
| API Key | — | **不回显**；编辑留空沿用；校验/提交后草稿即清空；系统安全存储保管 | 代码+i18n |

### 4.2 模型目录条目（`chat.sessions.getModels` 实测字段）`[事实·接口]`

`modelKey, displayName, description, icon?, source(system|user|organization), serverScene(app|byok_teams|organization…), enabled, isDefault, isNew, isFree?, queueStatus(idle|normal|crowded|busy), priceFactor(number|null), originalPriceFactor?, tags[](new/free/Limited-Time-Free), maxInputTokens, maxOutputTokens, availableContextWindows[], defaultContextWindow, efforts[], defaultEffort, supportsDisabled, unavailableReason?(account|workspacePolicy|…), preferenceConfigurable, promotion?{active, ruleId, discountFactor, beforePromotionPriceFactor, badge{en,zh}, description{en,zh}, windowStart, windowEnd, timezone}, byok?{profileId, modelKey, providerKey, providerDisplayName, executionScope, status, isVision, isReasoning}`；外层 `{state:"ready", fetchedAt, models[]}`。

- 实测快照（本账号）：系统模型 15 条（auto 0.3×、fast 0.6×、Qwen4-Max 0.4×、Qwen3.8-Max 0.2×（错峰 4 折，原 0.5×）、Qwen3.8-Flash 0.04×、MiniMax-M4 0.16×、Step-5 0.18×、DeepSeek-V4-Pro 0.5×、DeepSeek-Flash 0.1×、GLM-5.4/5.3 0.8×、GLM-5.3-Flash 0.1×、Kimi-K3.1-Pro 1×、MiniMax-M3.1-Flash 0.1×、MiMo-V2.6-Pro 0.1×），均 `enabled:false, unavailableReason:"account"`；个人模型 10 条 enabled:true。完整 JSON 见 `evidence/mcp-getModels-result.json`。

### 4.3 模型偏好（`saveModelPreferences` / `setModelPreference`）`[事实·代码+接口]`

- 单条：`{modelKey, visible:boolean, contextWindow:number|null, reasoningEffort:string|null}`；null=跟随模型默认；visible 缺省 true。
- 保存载荷：`{changes:[{modelKey, patch:{visible|contextWindow|reasoningEffort}}]}`（单字段 patch，接口 schema 三选一）；远程设备走 `applyDeviceModelPreferences(device, changes)`。
- 约束：至少保留一个可见且可用模型；档位/窗口必须来自该设备目录；失败保留草稿。
- 思考强度在选择器详情中**即时保存**（`saveModelReasoningEffort`）；S8 表格与 S1 显示开关为显式/即时保存。

### 4.4 供应商目录（`listByokProviders`）`[事实·代码；条目未实测]`

`{status: loading|ready|signed-out|unsupported|secure-storage-unavailable|error, providers:[{key, displayName, displayNameI18n{zh,en}, source(custom|其他), connectionMode?(client_direct|server_proxy), apiKeyUrl?, supported, types:[{key, displayName, displayNameI18n, apiKeyUrl?, models[]}], models:[{key, displayName, typeKey, typeDisplayName, isVision, isReasoning, maxInputTokens, efforts[]}]}], customEndpoint:{status, protocols[]}}`。
- 推荐分组关键字：`alibaba/bailian/qwen/modelscope`；Token Plan 购买入口关键字：`bailian/alibaba`。
- 供应商图标关键字表：`bailian/alibaba/阿里云/百炼`、`modelscope/qwen`、`z-ai/zhipu`、`kimi`、`minimax`、`deepseek`、`xiaomi/mimo`、`openrouter`、`openai`、`google/gemini`（内联 SVG）。

### 4.5 添加/编辑流程草稿（内存态）`[事实·代码]`

`{mode:"catalog"|"custom-endpoint", providerKey, typeKey, protocol, endpointUrl, apiKey, noAuthentication?, models:[{modelKey, modelDisplayName, typeKey, typeDisplayName, isVision, isReasoning, availableContextWindows, defaultContextWindow, efforts, maxOutputTokens}], outputTokenPreference?}`
- 初始：添加=catalog + 首个供应商/类型 + 空 models；编辑=从 profile 映射（apiKey 恒空）。
- 脏判定：草稿 JSON ≠ 初始快照；关闭/放弃/提交后 apiKey 清空。

---

## 5. 常量（代码事实）

- **思考强度档位**：全量合法值 `["minimal","low","medium","high","xhigh","max"]`；OpenAI 协议默认 `medium`；Anthropic 协议合法值 `["low","medium","high","xhigh","max"]`、默认 `high`；`none`（关闭思考）仅在模型 `supportsDisabled` 时合法；排序 `none<minimal<low<medium<high<xhigh<max`。i18n：`Thinking off/关闭思考、Minimal/最小、Low/低、Medium/中、High/高、Extra high/极高、Maximum/最大`。（chunk-BlmOuXkD.js）
- **上下文窗口**：自定义模型可选 `[200000, 400000, 1000000]`（200K/400K/1M）；S8 滑块刻度并集**排除 128000**；格式化 `≥1e6→"1M"`（滑块标签 1 位小数）、`≥1e3→"200K"`。
- **最大输出 Token 选项**：`8K/16K/32K/64K/128K`（8192/16384/32768/65536/131072）+ `Use default`（null）；输出上限偏好输入校验：正整数且 ≤ `262144`（`eSt`/`zje`，仅用于 outputTokenPreference）。
- **自定义模型空白草稿默认**：上下文 `[200000]`、默认 200000、maxOutputTokens `8192`、typeDisplayName `"Custom"`、能力均关。
- **倍率格式化**：`Intl.NumberFormat("en-US",{min1/max2 小数})` + `×`；四舍五入为 0.0 的正数显示 `<0.01×`。
- **模型图标关键字**：auto/ultimate/performance/efficient/lite → QoderModel*Line；qwen/kimi/deepseek/minimax/glm|zhipu/claude/gemini/gpt|openai → 品牌图标；`fast` → Performance 图标；cmcc → QoderChinaMobileLine；个人模型固定通用图标。
- **系统档位 i18n key 集合**：`auto/ultimate/performance/efficient/lite`（`composer.model.catalog.*`）；实测目录中的 `fast` 不在该集合，直接用 displayName `Fast`。
- **错峰活动**：ruleId `idle_time_model_credit_discount`；实测窗口 `22:00–08:00 Asia/Shanghai`；倒计时 `HH:MM:SS`。
- **Token Plan 购买链接**：CN `https://bailian.console.aliyun.com/cn-beijing/?tab=plan#/efm/subscription/overview`；国际 `https://modelstudio.console.aliyun.com/`。
- **快捷键**：切换模型 `⌘/`（可配置，resettable）。
- **存储 key**：模型更新已读标记 `qoder.chatModelUpdates.v1:<account>`（localStorage，≤512KB）；模型选择持久化 localStorage（按 runtime/账号/设备分键）。
- **错误编码前缀**：`QODER_CHAT_MODEL_DEVICE_FAILURE:`（unavailable/unsupported）、`QODER_CHAT_MODEL_PREFERENCES_SAVE_VALIDATION:`（JSON 载荷）。
- **BYOK 错误码**：`BYOK_SAVE_FAILED`、`BYOK_PARTIAL_SAVE`、`BYOK_API_KEY_REQUIRED`、`BYOK_CONNECTION_AUTH_REQUIRED`、`BYOK_CREDENTIAL_VALIDATION_FAILED`、`BYOK_CREDENTIAL_UNAVAILABLE`、`BYOK_SECURE_STORAGE_UNAVAILABLE`、`BYOK_STORAGE_FAILED`、`BYOK_CONFIG_LOAD_FAILED`、`BYOK_CATALOG_UPDATE_CONFLICT`。
- **偏好保存校验码**：`no-configurable-models`、`model-unavailable`、`context-window-unsupported`、`reasoning-effort-unsupported`、`model-missing`、`model-set-invalid`、`visible-model-required`。
- **默认 runtime**：`runtime:qoder`（自定义模型仅该 runtime 本机执行）。

---

## 6. 校验规则汇总

**连接步骤（主按钮可用条件 Z）** `[事实·代码]`
1. 输出上限偏好合法（未设或正整数 ≤262144）；编辑时输出上限改动需连接未变或未填新 Key（否则提示分开保存）。
2. 添加 catalog：apiKey 非空；编辑连接已变：apiKey 非空或明确 noAuthentication；校验失败后重试：apiKey 非空（已清空须重填）。
3. models 非空；每条 modelKey 非空；modelKey 不重复。
4. catalog：providerKey 必选；不与已有配置（同 providerKey+typeKey+modelKey）重复。
5. custom：协议受 customEndpoint 支持且 status ready；Base URL 通过 P81（非空、完整 http/https、无凭据/查询/片段）；不与已有配置（同协议+规范化 URL+modelKey）重复。
6. 仅更新 Key：apiKey 非空。

**能力步骤（主按钮可用条件 q）** `[事实·代码]`
1. 每条显示名称非空（trim）。
2. 上下文窗口非空、均为正安全整数、包含默认值（catalog 添加允许目录未给窗口的占位 0 态）。
3. 自定义接口：Thinking 开启时 efforts 非空。
4. maxOutputTokens 未设或为正安全整数。

**模型设置弹窗（S8）** `[事实·代码+接口]`
1. 至少一个可见且可用模型（否则 alert + 保存禁用）。
2. 保存时服务端校验：模型仍在目录、窗口/强度受支持、模型集无重复/多余（错误码见 §5，失败保留草稿并提示刷新）。
3. 远程设备故障时保存禁用。

**其他**
- 提交被拒不弹错误（仅日志）：targetMissing/adapterUnavailable/savingInProgress/capabilitiesInvalid/connectionInvalid（主按钮已禁用兜底）。`[事实·代码]`
- 删除/显示开关失败：toast 或弹窗内联错误，列表保持 CLI 当前配置。`[事实·代码+i18n]`

---

## 7. 复刻实现清单（给其他 AI agent）

1. 设置页框架：Personal 分组导航项 `Models`（仅桌面宿主）；页头 `Ps`（标题+描述+Add model 主按钮）+ 无标题行列表 + 条件状态条。
2. 个人模型行：图标/显示名/供应商·类型·状态描述/团队更新提示/⋯ 菜单（Edit 或 Update API key + Delete）/显示开关（即时保存）。
3. 添加/编辑对话框：compact 560 宽、max-h-68vh；步骤机 connection→(capabilities)→validating→success/validationFailed/validationUnavailable；footer 按步骤切换（Cancel/Next/Validate…/Back/Revalidate/Done）；脏关闭确认；apiKey 用后即清。
4. 连接步骤：Provider 分组下拉（推荐/更多/自定义；企业版内置/企业）+ Type 下拉（+购买 Token Plan 外链）+ Models 多选弹层（全选/已添加标注/仅选未添加）+ API Key（眼睛切换/获取 Key 外链/留空沿用/免鉴权复选）+ 自定义接口的 API type/Base URL（失焦校验+HTTP 警告）/Model IDs 动态行/输出上限下拉。
5. 能力步骤：逐模型折叠（首个展开）；摘要行；显示名称必填；Model ID 只读；上下文窗口多选（200K/400K/1M，不可清空）+ 默认窗口下拉；Vision/Thinking 切换按钮；effort 多选按钮组（grid-cols-5）。
6. 校验结果：逐模型徽章（校验中/通过/失败/待重新校验/不可用/已添加）+ 错误码映射文案 + 失败模型移除 + 部分保存/需重填 Key 专门态。
7. 团队更新对照弹窗：两列名称+上下文对照、keep/apply、过期刷新、冲突/部分保存文案。
8. 模型设置弹窗：860 宽；标题区线形分类 tabs（Default/China Mobile/Custom）；364px 滚动表格（5 列：模型/思考开关/强度下拉/显示开关/上下文滑块）；自定义滑块（刻度并集、禁用档、键盘/拖拽、选默认存 null）；保存 diff 批量提交；可见性约束；目录变更合并提示；Add Models 跳转（脏确认）。
9. 模型选择器：compact 触发器（图标+名称+强度后缀+更新点）；320/360 宽菜单（分类 tabs/组织横幅/活动横幅/负载点/倍率后缀）；详情浮层（描述/倍率划线/升级入口/强度 dot tabs 即时保存）；底部 Manage models + cmcc 用量/购买按钮。
10. 状态横幅与错误恢复：模型不可用/隐藏/额度不足/加载失败/Workspace 限制/环境不支持文案 + 切换模型链接；发送 gating。
11. 联动：Agent 编辑器 Model 字段（field 变体、Follow definition、personal 选项标注）、Plan 确认卡（无装饰变体）、团队阶段卡（inline 变体）、快捷键 ⌘/。
12. 对话框/Toast/空态/错误态按 §3 文案表实现；文案接入 i18n（zh/en/zh-HK/ko-KR）；注意 §9 的缺失 key 与遗留 key。

---

## 8. 本机 build 与官方文档差异对照

| 主题 | 官方文档（zh） | 本机 Qoder CN 0.6.2 | 处理 |
| --- | --- | --- | --- |
| 档位名称 | Auto（智能路由）/极致（Ultimate）/快速（Fast）/经济（Efficient），另述 Lite 套餐 | i18n catalog：`Auto`/`旗舰`(ultimate)/`性能`(performance)/`高效`(efficient)/`轻量`(lite)；实测目录出现 `fast`（displayName `Fast`，不在 i18n 档位集合，直接显示英文名） | 以账号实际目录为准；档位中文名与文档不一致（旗舰≠极致、性能≠快速、高效≠经济） |
| 编辑个人模型 | 「编辑 = 更新模型使用的 API Key」 | **个人版** Edit 可改连接与能力（身份字段锁定）；**企业版**仅 Update API key | build 更细，以 build 为准 |
| 预置供应商 | 列出 9 家（阿里云百炼、DeepSeek、智谱、Kimi、MiniMax、小米 MIMO、OpenAI、Google、OpenRouter） | 目录由 `listByokProviders` 动态返回；推荐分组按关键字（alibaba/bailian/qwen/modelscope）；实际条目未实测 | 文档为示例性列表，以目录为准 |
| 连接方式徽章 | 「本地直连 / 云端连接」 | `Direct connection`/`本地直连` 存在；`server_proxy` 引用的 `settings.byok.cloudConnection` **i18n 缺失** | build 缺陷/待核实（§9-1） |
| 自定义模型与 SSH | 「Qoder 会在受管 SSH 任务执行前同步所需的自定义模型配置」 | i18n 明确「自定义模型仅支持在本机使用 Qoder，不支持 SSH 等远程环境」；代码 `byokExecutionSupported = 无设备 || runtime===runtime:qoder` | **冲突**，以 build 为准（文档可能描述更新版本），待运行时核实（§9-5） |
| 模型管理入口 | 选择器底部「模型管理」 | `Manage models`/`模型管理`（菜单底部项） | 一致 |
| 模型参数配置 | 思考开关、思考强度下拉、上下文窗口滑块、显示状态开关、保存设置/取消 | 完全一致（S8）；另明确「关闭思考」不是强度档位、始终开启模型禁用开关 | 一致 |
| 选择器分类 | 「默认 / 企业专属」两类 | 选择器最多 4 类（Default/China Mobile/Enterprise/Custom，动态）；S8 弹窗 3 类（Default/China Mobile/Custom，企业模型并入 Default） | build 更细（CN 移动联名分类） |
| 免费/新模型标识 | `New` / `Free` | 徽章 `new`/`free`/`Free Unlimited`/`免费畅用`（Limited-Time-Free 标签，可被服务端发布文案覆盖） | 基本一致，build 文案更细 |
| 模型更新提醒 | 入口提醒，打开查看后清除 | 触发器 success 圆点 + `Model updates available. Open to view.`；打开即 markViewed | 一致 |
| 错峰/峰谷计价 | DeepSeek 峰谷计价（链接官方定价） | 实测 Qwen3.8-Max/Flash 挂 `idle_time_model_credit_discount`（22:00–08:00 UTC+8，4 折），菜单顶部活动横幅+倒计时 | build 活动随账号变化 |
| 查看文档链接 | — | i18n `View documentation`/`查看文档` 存在但**组件未引用**（页面不渲染） | 遗留 key（§9-2） |
| 添加流程步骤 | 选供应商→填 Key→配置能力→校验并添加 | 一致；另明确 catalog 跳过能力步骤、自定义多 Model ID 逐个校验、失败可移除单个模型 | 一致，build 更细 |
| 用量/套餐 | Credits 不足提示、升级/增购 | 选择器倍率+升级按钮、accountModelsDisabled 横幅、错误码 112/117（升级订阅/查看用量）、cmcc 算力套餐徽章与用量/购买入口 | 一致 |

---

## 9. 不确定项与待核实清单

1. **`settings.byok.cloudConnection` i18n 缺失**：代码（供应商连接方式徽章 server_proxy）引用该 key，但四套语言文件均无；实际渲染为 key 原文还是空待运行时核实。文档称「云端连接」。
2. **遗留/未引用 i18n key**（组件未使用，推断为旧版或备用 UI）：
   - byok 顶层 27 个：`viewDocumentation, addDescription, rotateTitle, rotateDescription, provider, selectProvider, providersLoading, reloadProviders, providerModelCount_one/other, type, selectType, model, selectModel, selectModels, searchModels, noModels, removeSelectedModel, apiKeyPlaceholder, getApiKey, validationFailed, saveFailed, partialSave, duplicateModel, validating, addAction, rotateAction`（当前流程用 `flow.*`；rotate 流程标题实为 `Edit model`）。
   - flow 内 18 个：`protocol, contextWindow, contextWindowDescription, contextWindowValueRequired, maxOutputTokens, maxOutputTokensDescription, maxOutputTokensRequired, capabilitiesManagedByCli, reportedCapabilities, noReportedCapabilities, reportedReasoningEfforts, selectReasoningEfforts, selectedReasoningEfforts, selectAllReasoningEfforts, noReasoningEfforts, validatingTitle, validationFailedTitle, validationUnavailableTitle`（推断为「CLI 返回能力 + 手动填窗口/输出上限」的备用能力 UI）。
   - composer.model.settings 内：`defaultBadge, available, unavailable, followsDefault, followDefault, resetDefault, contextValueDefault`（当前表格/滑块未渲染这些标签）。
   - composer.model 内：`selectionUnavailable, noAccessDescription, workspaceRestricted, tags.limitedTimeFree` 未在渲染主 bundle 直接引用（可能用于懒加载 chunk 或服务端文案）。
3. **供应商目录实际条目**：`listByokProviders` 未实测（无对应只读 MCP 资源）；9 家预置供应商、类型（Token Plan 等）、apiKeyUrl、connectionMode 的实际取值未核实。
4. **企业版（catalogOnly）流程**：Built-in/Enterprise 分组、仅 Update API key、noOrganizationProviders 等为代码事实，未在企业账号运行时核实。
5. **自定义模型远程执行**：build 文案与代码均限本机内置 runtime，文档称受管 SSH 会同步配置；需在 SSH 任务中实测（§8）。
6. **outputTokenPreference 的适用范围**：哪些供应商/配置带该字段未核实（实测个人模型均未返回）；「分开保存」约束的运行时行为未核实。
7. **S8 独立齿轮触发器**（showTrigger）当前挂载点未见使用；入口以菜单底部项为准〔推断〕。
8. **模型选择持久化键值细节**（localStorage 前缀 `sy` 的具体串、迁移逻辑 QO0）未逐字提取；新任务「自动选择免费模型」逻辑（createNewChatModelSelection/reconcile）未展开。
9. **账号用量页（My Usage）内容**未提取（网页侧）；错误码 111–118 全文仅核对部分条目。
10. **Profile 中国移动联名区**仅提取部分组件（授权弹窗/套餐行），完整流程（授权失败、换绑等）未展开。
11. **对话框高度/宽度动画**为代码计算值（行 36px、tabs 40、footer 42 等），实际像素未运行时测量。
12. **zh-HK / ko-KR 文案**仅核对存在性与键对齐，未逐字引用；本文 zh 均为简体核实值。
13. **官方文档对应客户端版本未知**；§8 差异可能随版本变化。
14. **设置搜索锚点**：Models 页行未见 `data-settings-search-id`，搜索依赖导航关键词（byok.description/personalModels/apiKey）〔推断〕。

---

## 10. 证据索引（可复核）

- 应用包：`/Applications/Qoder CN.app/Contents/Resources/app.asar`（只读）；版本信息见前份规格书（`Info.plist`、`build-manifest.json`）。
- asar 内关键文件：`out/renderer/assets/D1wVF1_s.js`（组件）、`BgWmn0oo.js`（i18n）、`C2-Plp0e.js`（共享常量）、`BlmOuXkD.js`（模型常量，本任务新提取）。
- 上一任务提取产物（复用，路径 `…/4f47cea155728d33c7aa8972/evidence/`）：`asar-tool.js`（只读提取脚本）、`asar-manifest.txt`、`renderer-main.js`、`renderer-i18n.js`、`shared-chunk.js`。
- 本工作区提取产物（`evidence/`）：
  - 脚本：`extract-byok.js`、`extract-block.js`、`slice.js`、`diff-byok-keys.js`、`diff-byok-flow.js`。
  - i18n 切片：`i18n-byok-zh/en/zh-HK/ko-KR.txt`（`settings.byok` 全量，含偏移）、`i18n-composer-model-zh/en/zh-HK/ko-KR.txt`（`composer.model` 全量）、`i18n-planexec-*.txt`、`i18n-models-1..4.txt`、`i18n-settings-nav-zh.txt`。
  - 组件切片（renderer-main.js 偏移）：`comp-models-page-a.txt`（@18320000，Models 页 qSt + 流程对话框 NSt + 校验子态 OSt/RSt/HSt/PSt + 团队更新 ZSt + 删除 USt）、`comp-byok-connection.txt`（@18302566，连接步骤 LSt/SSt/ySt/zSt/jSt）、`comp-byok-capabilities.txt`（@18264400，能力步骤 nSt/sSt + API Key cSt + 输出上限 aSt + 多选 aLe + 校验 H81/P81/ng）、`comp-byok-hook.txt`（@18318295，ESt 步骤机）、`comp-provider-option.txt`（@18301492，bA + Token Plan URL）、`comp-model-settings-dialog.txt`（@4760000，eV0 弹窗 + 行控件 VE0/RE0/HE0）、`comp-model-menu.txt`（@4659787，GE0 菜单 + 偏好 helper）、`comp-model-menu-widgets.txt`（@4652013，活动/负载点/图标/cmcc）、`comp-model-menu-b.txt`（@4693440）、`comp-byok-flow.txt`（@4820000，AR 选择逻辑 + Ud1 选项构建）、`comp-model-status.txt`（@5286500，m_0 横幅）、`comp-model-error-banner.txt`（@6287000）、`comp-composer-toolbar.txt`/`comp-composer-toolbar-full.txt`（@4783000/@6338000，工具栏模型槽）、`comp-settings-models-reg.txt`/`-reg2.txt`（@18883000/@18928000，导航与路由）、`comp-carrier-settings.txt`（@18702500，Profile 联名区）。
  - 常量：`chunk-BlmOuXkD.js`（@0–300：c0=262144、ss/rs/cs efforts、a0 协议默认、u0/qn/_0 谓词、d0/h0 错误编码）、`consts-model-prefs.txt`（shared-chunk @3724800）。
  - 接口：`mcp-schemas.md`（注册目录/describe/get 实测）、`mcp-getModels-result.json`（本机真实目录快照）。
  - key 使用审计：`byok-used-keys.txt`（渲染主 bundle 引用的 166 个 byok key）。
- 关键代码位置（renderer-main.js 偏移）：Models 页 ≈18.34M、添加流程 hook ≈18.318M、连接步骤 ≈18.303M、能力步骤 ≈18.269M、模型设置弹窗 ≈4.766M、模型菜单 ≈4.674M、选择逻辑 AR ≈4.828M、选项构建 Ud1 ≈4.834M、状态横幅 ≈5.287M、导航注册 ≈18.887M、路由渲染 ≈18.905M。
- 官方文档：`https://docs.qoder.com/zh/qoder/custom-models`、`https://docs.qoder.com/zh/qoder/model-selector`（全文已抓取，快照存于会话 tool-outputs）。