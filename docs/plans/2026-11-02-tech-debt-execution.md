# 技术债落地执行方案（2026-11-02，基线 0.8.167）

> **用途**：把 2026-11-02 的三条独立评审轨（`/tmp/debt-review/track-a.md` §13+§10、`track-b.md` §11+§12、
> `track-c.md` §14+§1+§3+§4）合成**一份可被后续 session 直接照做的定版方案**：顺序、批次、提交边界、
> 验收门禁、文档同步与回退。本文已完成裁决，**没有留给用户的开放项**。
>
> **边界**：本文只负责排期与施工细节。债务的「现状 / 触发条件 / 验收」仍以 `docs/tech-debt.md` 为唯一来源
> （本文不改它；改它的是每批的 release commit，规则见 §7）。做完一批就删掉对应小节，不要在本文追加「已完成」。
>
> **不新开 roadmap**：任何本文没做的事都写回 `docs/tech-debt.md`，不另开文件。

---

## 0. 一页速览

| 批次 | 版本 | 内容（债务条目） | 提交数 | 门禁变化 |
|---|---|---|---|---|
| 1 | `0.8.168` | §13 形状护栏（`providers` 必存在且为对象） | 1 + 发版 | `test:api` 70 → **72** |
| 2 | `0.8.169` | §10 数值闸门 + 身份闸门 + `cost` 四 rate 完整性 + `input` 模态收敛 | 3 + 发版 | `npm test` 633 → **657**，`test:api` 72 → **77** |
| 3 | `0.8.170` | §14 七条（除「index 当身份」）+ §3 deferred-media 的 api 层契约 + §1 第一块搬迁 | 5 + 发版 | `npm test` → **663**，`test:api` 77 → **81**，`smoke:ui` 47 → **48**（`--many` 50 → **51**） |
| 4 | `0.8.171` | §11 `modelIdFrom` + §12 `apiKeyRemoved` + §14-7 根治（保存后采用回读基线） | 3 + 发版 | `npm test` → **686**，`test:api` 81 → **82**，`smoke:ui` 48 → **49**（`--many` 51 → **52**） |
| 5（**延后**） | `0.8.172`（预留） | §13 进阶：revision / 409 | 见 §4 批次 5 | 触发条件见 §4 批次 5 |

一句话顺序：**A 的形状护栏 → A 的数值/身份闸门 → C 的 §14 杂质 → B 的 §11/§12 → A 的 revision（延后）**。

---

## 1. 基线快照（2026-11-02 实测）

| 项 | 值 |
|---|---|
| 版本 / 分支 | `0.8.167`，`main` == `origin/main` == `7f8c95a`，工作区干净 |
| 类型 / 静态 | `tsc --noEmit` / `npm run lint` 均 0 |
| 单测 | `npm test` **633**（`node --experimental-strip-types --test "lib/**/*.test.mjs"`） |
| API | `npm run test:api` **70**（脚本自起 31299，需新鲜 `npm run build`） |
| 浏览器 | `npm run smoke:ui` **47**（`--many 300` 时 **50**；`expectedChecks` 严格相等，`scripts/ui-smoke.mjs:987`） |
| 审计 | `node scripts/audit-prod.mjs` 通过（1 条 minimatch 白名单）；全量 `--include=dev` = 28 项 = 0C/2H/18M/8L |
| pi SDK / next | `@earendil-works/pi-coding-agent` `1.4.0` / `next` `16.4.3` |

巨型模块行数（`wc -l` 实测，**只作量级参考，不当断言**）：

| 文件 | 行数 | 说明 |
|---|---|---|
| `components/ModelsConfig.tsx` | **2645** | 0.8.164 抽树后 2380，N1b（0.8.165）的 `modelOverrides` 编辑 +265 |
| `hooks/useAgentSession.ts` | **2283** | 本次不动 |
| `components/ChatInput.tsx` | **2253** | 本次不动 |
| `components/SessionSidebar.tsx` | **1450** | 本次不动 |
| `components/ModelsConfigTree.tsx` | **260** | 已抽出的左栏树 |

`ModelsConfig.tsx` 的区域边界（实测行号，本方案所有改动都落在这些区段）：

| 区段 | 行 | 内容 |
|---|---|---|
| 1–178 | 头 | imports、`OAuthProvider`/`ApiKeyProvider` 类型、`withoutEmptySecrets`:129、`credentialDot`:154 |
| **179–531** | **表单基础件** | `API_OPTIONS`:179、`Field`:183、`inputStyle`:192、`TextInput`:204、`SecretTextInput`:209、`NumInput`:286、`Select`:290、`Check`:300、`SectionTitle`:310、`headersSignature`:324、`AdvancedSection`:334、`HeaderRowsEditor`:387 |
| 532–551 | 共用小工具 | `flattenConfirmLabel`:532、`stableJson`:542 |
| **552–1302** | **provider/model 编辑** | `ProviderDetail`:552（挂载副作用 **574–577**、API Key 字段 ~610–628）、`overrideSummary`:676、`ModelOverridesSection`:715、`ThinkingLevelMapEditor`:920、`ModelDetail`:1048（`setCost`:1069） |
| **1303–1702** | 连通性/凭据测试 | `OAuthDetail`:1303、`ApiKeyDetail`:1562（自带 `handleSave`:1576） |
| 1703–2086 | 新增 / 发现 | `AddProviderPicker`:1703、`DiscoverModelsDialog`:1848（`discover` 成功分支 `:1867`、`importSelected`:1894、归一化 `:1896`/`:1902`、footer `:2051`） |
| **2087–2645** | **壳** | 状态 2097–2150、`addCustomProvider`:2178、`renameProvider`:2191、`deleteProvider`:2240、`addModel`:2259、`updateModel`:2272、`removeModel`:2281、`readBackSavedConfig`:2318、`handleSave`:2333、`handleCancel`:2422、`detailContent`:2467、渲染 2521+（footer / Save ~2593–2620） |

---

## 2. 三份方案的差异与裁决

### 2.1 三轨一致、直接采纳的部分

1. **§13 形状护栏必须先做且零 UI 风险**：`GET` 恒返回 `providers` 对象
   （`lib/models-config-secrets.ts:106` 的 `redactModelsConfigSecrets` 对非对象按 `{}` 归位），
   客户端 `fetchModelsConfig`（`ModelsConfig.tsx:100-122`）再兜一层 `providers: data.providers ?? {}`
   → 编辑器保存路径无法触发这条 400。
2. **`{}` → `{providers:{}}` 链路成立**：`secrets.ts:463-466`（`next.providers` 非 plain object 时
   `return stripUiOnlyKeys(next)`）→ `sanitize.ts:71`（`{ ...data, providers: {} }`）→ 凭据一起没。
3. **数值/身份闸门放 route 校验层、`sanitize` 只保留「收敛」职责**，且校验跑在 merge 之前。
4. **`sanitizeModelCost()` 必须在写盘层补齐 `input`/`output`/`cacheRead`/`cacheWrite` 四个 rate**（见 §2.4 抽查）。
5. **§11 用与 `apiKeyFrom` 同构的嵌套 map `{[provider]:{新id:旧id}}`，畸形条目一律忽略、绝不 400**；
   并**必须同时进 `blankSecretsForBaseline()`**（否则改名后编辑器整行消失 + 保存后立刻 dirty）。
6. **§12 用顶层 `apiKeyRemoved: string[]`，合并之后按键删除（落盘无 `apiKey` 键，不是 `""`）**，
   `stripUiOnlyKeys` 登记，UI 的 Clear 按钮放在「已保存的 key 不会回显」提示行里 + `window.confirm`。
7. **两轨都反对把「per-field 就地红字高亮」塞进这两轮**：先用「footer 首条 issue + Save 禁用」（批次 2）
   与客户端预检（批次 3），等 §1 搬迁完成后再考虑。
8. **不要直接 import SDK 的 `ModelsConfigSchema` 做整份校验**（`dist/core/model-config` 未从包根导出，
   只能深路径 import；且会把 typebox 依赖与 SDK 版本行为拉进 route）→ 手写窄闸门。

### 2.2 冲突与裁决

| # | 议题 | Track A | Track B | Track C | **裁决** |
|---|---|---|---|---|---|
| 1 | 版本分配 | 168 形状 / 169 数值 / 170 revision | 168 一版装 §11+§12 | 168–169 给 A、170 给 B、171–174 给自己 | **168 形状 → 169 数值 → 170 §14 → 171 §11+§12 → 172 revision（延后）**（§2.3-1） |
| 2 | C 与 B 谁先 | 建议 C 先（revision 让位） | **C 先、B 后** | **B 先、C2 后** | **C 先、B 后**（§2.3-2） |
| 3 | §14-1 挂载副作用 | 未表态 | 未表态 | 直接删 effect，**不要**搬进 sanitize | **删 effect**（§2.3-3） |
| 4 | 校验 vs merge vs sanitize 顺序 | 校验 → merge → sanitize | 未表态（不动 route） | 未表态 | **shape → fields 校验 → merge → sanitize → 写盘**（§2.3-4） |
| 5 | `test:api` 是否为 §11 加断言 | 未涉及 | **不加**（现有无 PUT 往返） | 不涉及 | **加 1 条**（`24a`，端到端往返） |
| 6 | §3 deferred media | 不涉及 | 不涉及 | api 层 3 条 + 浏览器可选 1 条，**现在做** | **api 层 3 条现在做；浏览器两条继续等触发**（§2.3-6） |
| 7 | §4 季度审计 | 不涉及 | 不涉及 | 现在做「白名单结构 + 到期 WARN + 门禁测试」 | **只记录**（`docs/tech-debt.md` 写死下一次到期日）＋把 playbook 指针收回 tech-debt（§2.3-7） |
| 8 | §1 是否触发 | 未表态 | 未表态 | 触发，`ModelsConfigFields.tsx` 为第一块，排 0.8.173 | **触发；第一块在批次 3 内以「纯搬运提交」落地**（§2.3-5） |
| 9 | `input` 模态（`pdf`/`audio`） | **明确不做**（"那是另一个 bug，应在 api/models 层解决"） | 未涉及 | 未涉及 | **做**：`sanitize` 过滤 + UI 常量收窄到 SDK enum（§2.3-8、§2.4-更正 4） |
| 10 | revision 传递方式 | HTTP 头 `X-Models-Config-Revision`（否决 body 字段） | 不涉及 | 债务原文写 `expectedRevision` body | 采用**头方案**（写入 §4 批次 5 的设计，延后执行） |
| 11 | §14-7「保存后立刻 dirty」 | 未涉及 | 未纳入 | 交给 B（`setConfig(readback)`） | 归入批次 4 提交 4c（**必做**，不是可选） |

### 2.3 显式裁决（逐条给理由与「被否决的备选」）

**1. 提交顺序与版本**
`0.8.168` A§13 → `0.8.169` A§10 → `0.8.170` C§14+§1+§3 → `0.8.171` B§11+§12 → `0.8.172` A revision（延后）。
- 理由：A 的两批是**服务端闸门**，先落地让后面所有客户端改动都有「非法配置写不进磁盘」的兜底；
  §14 与 §11/§12 都改 `ModelsConfig.tsx` 的壳层，C 先做（它是纯清理 + 局部 bug 修，diff 面积小且自有 reviewer
  确认 `updateModel`（B 的落点）就夹在 C 重写的 `addModel`/`removeModel` 之间）；revision 最后，因为它第三次重写
  `handleSave` 的保存路径，且成本收益取决于前四批之后的真实冲突频率（§4 批次 5 已给触发条件）。
- 备选（被否决）：B 的一版装 §11+§12（会与 A 的 0.8.168 撞版本位）；C 的 171–174 五版连发（其中 §4 与 §3
  浏览器断言本轮不做，剩下的拆成四版只是让每版 diff 更小、tag 与 npm 发布次数翻倍）。

**2. C 先还是 B 先 → C 先**
- 理由：把 §14-7（保存后采用回读基线）**明确划给 B** 之后，`handleSave` 的成功分支只被 B 改一次；
  C 的批次只碰 `ProviderDetail` 的挂载 effect、`deleteProvider`/`addModel`/`removeModel`、Discover、以及
  `handleSave` 的**第一行预检**——这些 B 全不碰。于是 B 只需在两个不相邻的位置 rebase（见 §3）。
- 备选（被否决）：B 先。那时 C 必须在 B 刚改过的 `handleSave` 成功分支与 `ProviderDetail` 凭据字段旁重新落位，
  且 C 的 `removeModel` 清理要与 B 的别名表同时存在于同一个 hunk 区。

**3. §14-1「挂载副作用补 `api`」：删掉 effect，不搬进 `sanitizeModelsConfig()`**
- 理由：`ProviderDetail:632` 已经用 `value={provider.api ?? "openai-completions"}` 提供显示默认值，effect 对显示
  零贡献、只写配置；若改成「保存时由 sanitize 补 `api`」，服务端落盘会带 `api`，而客户端保存后
  `setConfig(blanked)` 用的是自己发的 payload（不带 `api`），基线却是回读的 `stableJson`（带 `api`）→ 保存成功
  即 dirty。合成器有 fallback（`dist/core/provider-composer.js:135` `definition.api ?? config.api ?? defaults?.api`），
  新建 provider 已显式带 `api`（`ModelsConfig.tsx:2182`），没有功能缺口。
- 备选（被否决）：搬进 sanitize（债务原文的建议）。它需要一个「客户端 state 与回读同源」的前置（批次 4 的 4c）
  才成立，等于把同一个 bug 的两半拆到两批，中间一段时间反而更糟。

**4. 写盘管线顺序（`sanitize` / route 校验 / `lib/models-config-validate.ts`）**
```
① body = await req.json()                         // 畸形 JSON → 500（现有 catch）
② validateModelsConfigShape(body)                 // 400 MODELS_CONFIG_SHAPE（批次 1）
③ disk = readModelsJson()；parseError → 500       // 现有行为不变
④ validateModelsConfigFields(body.providers)      // 400 MODELS_CONFIG_INVALID（批次 2，含 provider 完整性 批次 3）
⑤ merged = mergeModelsConfigSecrets(body, disk.data)   // 凭据按名恢复 + 墓碑（现有）
⑥ writePrivateFileAtomicSync(path, JSON.stringify(sanitizeModelsConfig(merged), null, 2))
⑦ invalidateModelsCache()
```
- 理由：`sanitizeModelsConfig` 会**静默丢弃空 id 的 model 行**（`sanitize.ts:61-63`），校验放在它之后就只能报
  「你刚才那行不见了」。`merge` 只会按名补回磁盘上的**非空**凭据（`secrets.ts:426-461`），不会引入新的非法值，
  所以「校验 body」与「校验落盘结果」等价，但 body 的报错路径对用户可读。`sanitize` 从此只有一条职责：
  **收敛**（补齐必填项、删掉必然非法的值），不得再产出 SDK 会拒绝的形状。
- 备选（被否决）：全部塞进 `sanitize` 并在里面抛错。那样 `npm test` 覆盖的就不再是「能写盘的东西」，
  且 route 拿不到可读字段路径。

**5. §1 被 §14「触发」了吗 → 是；第一块在批次 3 内以独立「纯搬运」提交落地**
- 判据：`docs/tech-debt.md` §1 的触发条件是「下次对其中任一文件做**功能性**改动（新增/改变交互、修行为 bug）」。
  §14-1 与 §14-2 都是用户可见的行为 bug（打开即 dirty / Cancel 不收敛 / updater 非纯），触发成立。
- **第一个搬的单元**：新建 `components/ModelsConfigFields.tsx` = `ModelsConfig.tsx:179-531`（`Field` / `TextInput` /
  `SecretTextInput` / `NumInput` / `Select` / `Check` / `SectionTitle` / `AdvancedSection` / `HeaderRowsEditor`）
  **\+ `flattenConfirmLabel`(532) + `stableJson`(542)**。
  - props 边界**逐字不变**（9 个组件签名原样复制）；`inputStyle`(192) 与 `headersSignature`(324) 变成新文件私有；
    `API_OPTIONS`(179) **留在 `ModelsConfig.tsx`**（只被 form 区用，随下一块搬）。
  - 方向必须是「叶子先搬」：`ProviderDetail`/`ModelDetail`/`OAuthDetail`/`ApiKeyDetail`/`DiscoverModelsDialog`
    **全都**依赖这 9 个基础件，先搬 `ModelsConfigTest` 会造成 `ModelsConfig ↔ ModelsConfigTest` 循环依赖。
  - 这是 `docs/component-split-plan.md` §4 里 `ModelsConfigForm` 边界的第一步（该边界分两次落地），
    不是新边界。
  - **必须单独成提交**（`component-split-plan.md`「不在同一步里既搬代码又改行为」），排在批次 3 的行为提交**之后**。
- 下一块（不在本轮）：`components/ModelsConfigTest.tsx` = 1303–1702（`OAuthDetail` + `ApiKeyDetail` + `OAuthLoginState`），
  props 仍 `{provider, onRefresh}`；再下一块 `ModelsConfigForm.tsx` = 552–1302，props 逐字不变。
- 备选（被否决）：C 的 0.8.173 单独一版。多一次 tag/npm 发布（~30 MB 包 + staged 等待），换不到任何额外价值。

**6. §3 两条 smoke 断言：一分为二**
- **deferred media → api 层 3 条：现在做**（批次 3 提交 3d）。理由：`AGENTS.md` 把「块索引不变、绝不 filter 掉
  deferred 块」写成不变量，而 `scripts/api-smoke.mjs` 对 `/media` 与 `deferMedia` **零断言**（`lib/context-deferral.test.mjs`
  只覆盖纯函数）。这条不靠组件触发，且成本 3 条断言。
- **project-trust 横幅 + deferred media 的浏览器版：继续等触发**（动 `ProjectTrustBanner` / `SessionMediaContext`
  时各一条）。理由：真 fixture 会把信任状态写进 `$ROOT/trust.json`（`lib/project-trust.ts:44`），第二轮连跑横幅就不
  出现（违反 §9 刚修好的可重跑前提）；而 `.agents/skills` 放在 fixture 根还会通过祖先遍历把 `cwd-a`/`cwd-b` 一起
  变成 untrusted，直接踩红现有 models 断言。横幅本身是纯渲染，没有不变量在背后。
- 备选（被否决）：C 的「mock 版横幅现在做」。mock 版幂等、确实安全，但它只钉一条 UI 文案；本轮已有 5 个版本、
  约 14 个提交，把它挤进来会让批次 3 的门禁清单继续膨胀（该批已经改 `smoke:ui` 计数两次）。

**7. §4「现在是否只记录」→ 只记录**
- 本轮只做两件事：`docs/tech-debt.md` §4 写死「**下一次到期：2027-01-31**」并把 `docs/plans/2026-10-31-next-steps.md`
  §9 的 playbook 改成指向 tech-debt 的指针；同时记录 `scripts/audit-prod.mjs:20`/`:124` 要求「reason + review date」
  而数据结构（`:30-32`）只有 reason 的自相矛盾。
- 理由：这条债今天**没有可执行升级动作**（28 项里两条 high 的 `fixAvailable` 是降级），改白名单结构 + 加门禁测试
  属于「让将来的检查更容易」，与 models.json 三个批次无关；混进任一批都会让该批的 diff 目的不单一。
- 触发条件（写回 tech-debt）：2027-01-31 到期后仍未复核，或第一次出现「不知道什么时候该跑」而漏跑 → 那时再做
  `reviewBy` 字段 + `WARN overdue` + `lib/audit-allowlist.test.mjs` + 可选的 `schedule` 工作流。
- 备选（被否决）：C 的「现在加门禁测试」。它读源码做断言（改注释即误报），是脆测试，收益不足以在本轮插队。

**8. `input` 模态（`pdf`/`audio`）→ 本轮做**
- 事实：SDK 的 `MODEL_INPUT_MODALITIES = ["text","image"]`（`pi-ai/dist/providers/model-schema.js:5-7`，
  `docs/models-configuration.md:38`），而 `lib/models-config-model.ts:22` 的 `INPUT_CAPABILITIES` 是
  `["text","image","pdf","audio"]`，UI 在 `ModelsConfig.tsx:1233-1240` 可勾选 → 落盘 `input:["text","pdf"]`
  → **整份 models.json 作废**（与 cost 半填同一个 failure mode）。
- 裁决：纳入批次 2（`sanitize` 过滤到 SDK enum + UI 常量收窄 + 2 条断言）。
- 理由：批次 2 的承诺就是「编辑器不能再产出 pi 拒绝的文件」；留着 `pdf` 复选框等于给这个承诺留一个反例。
  track-a 把它归到「另一个 bug，应在 `/api/models` 层解决」——`/api/models` 只是读侧投影，写侧才是产出生效点。
- **若用户否决**：只保留 `sanitize` 的模态过滤（3 行 + 1 条测试），UI 常量收窄挪到批次 3 的 `Input capabilities`
  区段（那一段在批次 3 反正要被 `ProviderDetail` 的改动碰到）。

**9. §14「index 当身份」→ 延后**
- 理由：改成 id 当身份的前提是 `models[]` 的 id 已**非空且唯一**，那正是批次 2 的身份闸门在补的东西；
  而且今天不可达（`removeModel` 结束就 `setSelection({type:"provider"})`，漂移的选中项被丢弃）。
- 触发条件（写回 tech-debt）：出现「树行内的删除 / 重命名入口」，或「保存后要跟随某一行」，或第一次因下标漂移
  而选错行。前提条件已由 `0.8.169` 提供。

### 2.4 抽查与更正（对三份输入的修订）

**抽查 1（任务要求，SDK schema 必填项）**：读
`node_modules/@earendil-works/pi-ai/dist/providers/model-schema.js:18-33` 与
`node_modules/@earendil-works/pi-coding-agent/dist/core/model-config.js:30-95`、`:145-155`：

- `ModelCostRatesProperties` 的四个 rate（`input`/`output`/`cacheRead`/`cacheWrite`）都是 `Type.Number(...)`，
  **没有 Optional**；`ModelCostSchema = Type.Object({...四个 rate, tiers?: ...})`；`ModelCostTierSchema` 额外必填
  `inputTokensAbove`。→ **track-a 的 P1 成立**（`sanitizeModelCost` 只补 `input`/`output` = 只填一个价格框就整份文件失效）。
- `ModelOverrideSchema.cost` 是 `Type.Partial(ModelCostSchema)`（`model-config.js:57`）→ override 允许半填，
  闸门不得对 override 的 cost 要求四键。
- `ModelConfig.load()` 校验失败时 `return new ModelConfig(new Map(), "Invalid models.json schema: …")`
  （`model-config.js:145-155`）→ **整份文件作废**，不是「该 provider 的模型消失」（`docs/tech-debt.md:348` 的表述要改）。
- `ProviderConfigSchema`/`ModelDefinitionSchema` 除 `models[].id`（`minLength: 1`）外**全是 Optional**，
  但 `name`/`api`/`baseUrl`/`apiKey` 一旦出现就 `minLength: 1`（空串非法）→ 支持「删空串键」这条收敛。
- `ModelsConfigSchema.providers = Type.Record(Type.String(), ProviderConfigSchema)`（**必填、必须是对象**）→ 形状护栏的 schema 依据。
- 结论：**抽查通过，无需更正 track-a 的 SDK 结论**。

**抽查 2（本方案主动加的）**：`getModelsPath()` 在 `dist/`（除打包后的 `bundle/`）内**只有定义、没有调用**
（`dist/config.js:503`）→ **pi CLI 1.4 不写 `models.json`**。track-a 的「假冲突源不存在」成立，这是把 revision
延后（§4 批次 5）的主要成本依据：真实冲突源只剩第二个标签页、手改编辑器、同 `agentDir` 的第二个进程。

**更正 3（行数口径）**：track-c 用 read 工具量出的 `2646 / 2284 / 2254 / 1451 / 261` 都比 `wc -l` **多 1**
（每个文件末尾都有换行）。真实值见 §1：**2645 / 2283 / 2253 / 1450 / 260**，与 `docs/tech-debt.md` §1 一致。
→ track-c 的「+1 漂移、没有实质漂移」结论里，**「+1」是量具口径差，不是漂移**。本文一律用 `wc -l`。
顺带：`docs/prompts/00-context-primer.md:54` 的 `ModelsConfig 2569` 已过期 76 行（0.8.165 N1b 之后没人改），
在批次 3 的 release commit 里修正。

**更正 4（新发现，三轨都没纳入执行）**：`input` 模态的白名单问题（见 §2.3-8）。点名更正 track-a
「不建议现在做」第 2 条：**不采纳**其「交给 `/api/models` 层、不夹带进写盘闸门」的结论。

**更正 5（provider 完整性规则少了一条）**：track-c 的 §14-4 规则只写了 `provider-composer.js:157-166` 那条。
同一函数前面还有 `oauth && !baseUrl` → 抛 `Provider <id>: "baseUrl" is required when "oauth" is set.`
（`provider-composer.js:152-154`）→ 批次 3 的 `providerDraftErrors()` 必须**两条都做**。

**更正 6（行号漂移，跑之前先看这里）**：
`docs/tech-debt.md:380` 引的 `lib/models-config-secrets.ts:497` 实为 **:517**（`storedModelSecrets`）；
`mergeModelSecrets` 在 **:221**，`mergeModelEntries` 在 **:372**；
`docs/tech-debt.md` §14 写的 `ModelsConfig.tsx:573-576` 实为 **:574-577**。
→ 各批的 release commit 顺手改文档；**不要把这些行号写进代码注释**（它们几周内就会再漂，写函数名）。

**更正 7（track-c 的 smoke 分组注释）**：`scripts/ui-smoke.mjs:986` 的「35 base + 8 + 2 + 2 + 1」尾数对不上
（base 实为 34）。批次 3 改注释时**只改注释**，`expectedChecks` 的增删按 §4 的批次增量走。

---

## 3. 文件级先后手与 rebase 规则

**硬约束**：`components/ModelsConfig.tsx` 是热区（0.8.156–0.8.167 的连续改动都在这），**一次只允许一批持有它**；
上一批发版（tag 打完）后下一批才开分支。任何两批并行改它 → 手工解冲突，不接受。

| 文件 | 先手（批次/提交） | 后续改动者 | 后开的人要 rebase 哪一段 |
|---|---|---|---|
| `lib/models-config-validate.ts`（新） | b1/提交1 建形状校验 | b2/提交1 追加字段校验；b3/提交2 追加 provider 完整性 | 只追加函数与规则表，**不重写** `validateModelsConfigShape` |
| `app/api/models-config/route.ts` | b1/提交1 接形状闸门 | b2/提交1 插入字段校验；b5 插入 revision 比较 | 每次只在 `PUT` 的函数体里插一个块（步骤 ②/④/③ 之后），保持 ①–⑦ 的注释编号 |
| `lib/models-config-sanitize.ts` | b2/提交2（cost 四键、tiers、空串、`input`） | b3/提交1 只加测试 | 不改实现 |
| `lib/models-config-model.ts` | b2/提交2（`INPUT_CAPABILITIES` 收窄）、b2/提交3（`parseNumericField`） | b3/提交3（`preselectDiscoveredModels`） | 纯追加导出，不动既有函数 |
| `lib/models-config-secrets.ts` | b4/提交1（`modelIdFrom`） | b4/提交2（`apiKeyRemoved`） | 提交2 只追加 `parseApiKeyRemovals`/`applyApiKeyRemovals` 与 `UI_ONLY_KEYS` 一项；`mergeModelsConfigSecrets` 尾部两行是唯一共享 hunk |
| `lib/models-config-header-draft.ts` | b4/提交1（第 5 个可选参数） | — | — |
| `lib/models-config-credential-draft.ts`（新） | b4/提交1 | b4/提交2 追加 `apiKeyRemovalPayload` | — |
| `components/ModelsConfig.tsx` | **b2/提交3**（`NumInput` + 6 个数值调用点 + `setCost` + footer 首条 + Save 禁用） → **b3/提交1**（`ProviderDetail:574-577`、`deleteProvider`/`addModel`/`removeModel`） → **b3/提交2**（`handleSave` 第一行预检、`renameProvider` 字符集、`ProviderDetail` 提示） → **b3/提交3**（`DiscoverModelsDialog`） → **b3/提交5（179–531 搬出，本批最后）** → **b4/提交1**（state / `updateModel` / `renameProvider` 重映射 / `handleSave` 载荷 / `blankSecretsForBaseline` 实参） → **b4/提交2**（Clear 按钮 + `apiKeyRemoved` 状态） → **b4/提交3**（`handleSave` 成功分支） | 同左（严格串行） | b4/提交1 的 `updateModel` hunk 必须落在 **b3/提交1 重写后**的版本上（`addModel` 与 `removeModel` 之间）；b3/提交5 搬走 179–531 后，b4 的所有 hunk 只需接受 import 段变化，函数体不用重排 |
| `scripts/api-smoke.mjs` | b1/提交1（`22a`–`22b`） | b2/提交1（`22c`–`22e`）、b2/提交2（`22f`–`22g`）、b3/提交2（`22h`）、b3/提交4（`23a`–`23c`）、b4/提交1（`24a`）、b5（`25a`–`25b`） | 每批只在自己编号段的末尾追加，段头写 `// --- 22x: … ---` 注释；不要改动别人段的断言 |
| `scripts/ui-smoke.mjs` | b3/提交1（检查 A + `expectedChecks`） | b4/提交3（检查 B + `expectedChecks`） | `expectedChecks` 是唯一冲突点：取「上一批发版后的值 + 自己的增量」，不要照本文的预估数字硬覆盖 |
| `docs/tech-debt.md` / `AGENTS.md` / `docs/prompts/00-context-primer.md` / `docs/NEXT-SESSION-HANDOFF.md` | 每批的 **release commit 独占** | 同左 | 不允许在实现提交里顺手改（除 §7 允许的「指向本文」的指针） |

**关于「不要两次重写 `handleSave`」**：本方案下 `handleSave` 被改三次，落点互斥——
① b3/提交2 的**第一行**预检（`setSaving(true)` 之前）；② b4/提交1 的**载荷组装**段（`pendingRemovals` 之后）；
③ b4/提交3 的**成功分支**（`setConfig(blanked)` 一行）。b5（revision）只再动 ②上方一行（读头）与 ③的回读，
若执行 b5 时发现 ③ 已被 b4/提交3 改写，按新流程重排，逻辑不变。

---

## 4. 分批执行清单

**通用规则**（每批都适用）：

1. 每个实现提交必须能**单独回滚**；发版提交只做版本/CHANGELOG/文档，不含行为改动。
2. 断言数一变，**同一提交**改 `AGENTS.md`（基线段）、`docs/prompts/00-context-primer.md`、`docs/NEXT-SESSION-HANDOFF.md`。
3. `next build` **只能在 `/tmp` 副本里跑**（`AGENTS.md`）；开发工作区禁止。
4. `npm test` 的数字以实跑为准；下表是**预期增量**（用来判断「是不是多跑了/少跑了」，不是用来硬写文档）。
5. 发版流程按 `AGENTS.md`〈Release Rules〉+ `docs/prompts/04-release.md`：bump `package.json` +
   `package-lock.json`、`CHANGELOG.md` 顶部条目、`tsc`、annotated tag、单 tag 推送、`npm-publish.yml`。

---

### 批次 1 · `0.8.168` —— §13 形状护栏

**目标**：`PUT /api/models-config` 在 **merge 之前**拒绝「`providers` 缺失或不是对象」的 body，磁盘字节不变；
对现有 UI 路径**零影响**。

| # | 提交消息 | 触碰文件 |
|---|---|---|
| 1 | `fix(models-config): reject a PUT body without a providers object` | `lib/models-config-validate.ts`（新）、`lib/models-config-validate.test.mjs`（新）、`app/api/models-config/route.ts`、`scripts/api-smoke.mjs` |
| 2 | `release: v0.8.168 guard the models-config shape` | `package.json`、`package-lock.json`、`CHANGELOG.md`、`docs/tech-debt.md`、`AGENTS.md`、`docs/prompts/00-context-primer.md`、`docs/NEXT-SESSION-HANDOFF.md` |

**实现要点**

- `lib/models-config-validate.ts`：纯函数、**零 import**（能被 route 与客户端同时 import，先例是
  `lib/models-config-secrets.ts` 被 `ModelsConfig.tsx:35` import）。导出
  `ModelsConfigIssue = { path: string; message: string }`、
  `ModelsConfigValidation = { ok: true } | { ok: false; code; summary; issues }`、
  `validateModelsConfigShape(body: unknown)`。
- 提交 1 里**只有一条规则**：`body` 是 plain object（非数组）+ `body.providers` 是 plain object。
  错误码 `MODELS_CONFIG_SHAPE`，`summary: "models.json 必须包含 providers 对象"`。
- `route.ts`：把 `:88-90` 的内联判断换成校验调用，并用 `apiErrorResponse(error, { context, status: 400,
  code, expose: true, extra: { fields: issues } })`（`lib/api-error.ts` 已支持 `code`/`expose`/`extra`）。
  位置在 `req.json()` 之后、`readModelsJson()` 之前。`expose: true` 只放我们自己拼的固定文案 + 字段路径。
- 代码注释必须写清「为什么对现有 UI 零影响」：GET 恒返回 `providers` 对象（`secrets.ts:106`），
  客户端 `fetchModelsConfig` 再兜一层 `providers: data.providers ?? {}`（`ModelsConfig.tsx:113`）。
- `scripts/api-smoke.mjs`（在 `21a/21b` 之后新开一段；`agentDir` 与 `models.json` 已在该作用域）：
  - `22a` `PUT {}` → 400 + `body.code === "MODELS_CONFIG_SHAPE"` + **磁盘字节与请求前完全一致**；
  - `22b` `PUT {providers:null}` → 同上 400 + 字节不变（数组 / 字符串形态各取一条即可，不要穷举）。
- `docs/tech-debt.md`：§13 改写为「形状护栏 ✅ 0.8.168；revision/409 未做（见 §4 批次 5 的触发条件）」。

**门禁**

| 提交 | tsc + lint | `npm test` | `test:api` | `smoke:ui` | `/tmp` 副本 build |
|---|---|---|---|---|---|
| 1 | 0 新增 | 633 → **641**（+8） | 70 → **72** | 不要求（未触碰客户端） | **是**（test:api 需要） |
| 2（release） | 0 新增 | 641 | 72 | 47（release 回归，推荐跑） | 是 |

---

### 批次 2 · `0.8.169` —— §10 数值/身份闸门 + `cost`/`input` 完整性

**目标**：编辑器与脚本都无法再写出「pi 加载不了」的 `models.json`；提交顺序是**服务端先、客户端后**。

| # | 提交消息 | 触碰文件 |
|---|---|---|
| 1 | `fix(models-config): validate numeric fields and model identity before writing` | `lib/models-config-validate.ts`、`lib/models-config-validate.test.mjs`、`app/api/models-config/route.ts`、`scripts/api-smoke.mjs` |
| 2 | `fix(models-config): write a cost group pi can load` | `lib/models-config-sanitize.ts`、`lib/models-config-sanitize.test.mjs`、`lib/models-config-model.ts`、`components/ModelsConfig.tsx`（只改 `input` 常量引用处）、`scripts/api-smoke.mjs` |
| 3 | `fix(models-config): constrain numeric inputs and block invalid saves` | `components/ModelsConfig.tsx`、`lib/models-config-model.ts`、`lib/models-config-model.test.mjs` |
| 4 | `release: v0.8.169 stop writing models.json pi cannot load` | 版本/CHANGELOG/文档 |

**提交 1：`validateModelsConfigFields(providers)`**（规则表以 SDK schema 为准，逐条写进代码注释）

| path | 规则 | 依据 |
|---|---|---|
| `providers.<p>.models[i].id` | 必填、`trim()` 非空、**同 provider 内唯一** | `model-config.js:35`；与 `ModelOverridesSection:760` 的重复校验同构 |
| `...models[i].contextWindow` / `maxTokens` | 存在时必须是有限数且 `> 0`（整数） | `:44/:45` `exclusiveMinimum: 0` |
| `providers.<p>.modelOverrides.<id>.contextWindow` / `maxTokens` | 同上 | `:59/:60` |
| `...models[i].cost.{input,output,cacheRead,cacheWrite}` | `cost` 存在时缺的键**由 sanitize 补 0（不报错）**；存在的必须有限且 `>= 0` | `model-schema.js:19-22` |
| `...cost.tiers[j].{inputTokensAbove,input,output,cacheRead,cacheWrite}` | 同上（存在则有限非负） | `model-schema.js:25-30` |
| `...promptCache.{short,long}` | 存在则 `> 0` | `model-schema.js:15` |
| `...inputLimits.maxRequestBytes`、`images.{maxPerMessage,maxPerRequest}`、`images.resize.{maxWidth,maxHeight,maxBytes}` | 存在则整数 `>= 1` | `model-schema.js:39-57` |
| `...inputLimits.images.resize.jpegQuality` | 整数 1..100 | `:45` |
| **不做**：`modelOverrides.*.cost` 的四键要求 | override 是 `Type.Partial(ModelCostSchema)` | `model-config.js:57` |
| **不做**：`input[]` 的 enum 拒绝 | 改由 sanitize 收敛（提交 2），否则磁盘上手写的 `pdf` 会让保存**永久**失败且 UI 无出口 | §2.3-8 |

`issues[]` 上限 20 条，`summary` 固定模板（"models.json 有 N 处字段不合法，未写盘"）；响应体
`{ error: summary, code: "MODELS_CONFIG_INVALID", fields: [{path,message}] }`。现有 UI 只读 `d.error`
（`ModelsConfig.tsx:2358-2359`）→ banner 自动可用，`fields` 是增量。

`api-smoke`（接在 `22b` 后面）：`22c` `contextWindow: 0` → 400 + `code` + `fields[].path` 含 `contextWindow` + 字节不变；
`22d` 同一 provider 两行同 id → 400 + `fields` 指向 `id` + 字节不变；
`22e` 正常往返（新增一个 model + `apiKey: ""`）→ 200、回读 `apiKeyConfigured` 语义不变、磁盘上该 provider 的
`apiKey` 仍是原值、新 model 在 `models[]` 里（**钉住「留空 = 沿用」**）。

**提交 2：`sanitizeModelsConfig()` 的四处收紧（让输出必然能过 SDK schema）**

1. `cost` 补齐**四个** rate（缺失或非法 → `0`），其他未知键保留；
2. `tiers` 是有效数组时视为「这一组有内容」，不因「没有 rate」整组删除；组内非数字/负数 tick 丢弃；
3. 可选串字段（provider 与 model 的 `name`/`api`/`baseUrl`）为空串/纯空白时**删键**（等价「继承/未设」，
   且避免 `minLength: 1` 崩溃）——它在 merge **之后**执行，碰不到「留空 = 沿用」；
4. `models[i].input` 过滤到 `text|image`；过滤后为空则删键（回落到 schema 默认 `["text"]`）。
   同时把 `lib/models-config-model.ts:22` 的 `INPUT_CAPABILITIES` 收窄为 `["text","image"]`（SDK enum 的唯一真源），
   `toggleInputCapability` 的「保留未知值」逻辑不动（它现在只对**手写**文件里的旧值生效，保存时被 sanitize 收敛）。

`lib/models-config-sanitize.test.mjs`：改 2 条（`cost` 四键的 `deepEqual`）、增 4 条
（tiers-only 保留、空串键删除、`input` 模态过滤、`sanitize` 结果 `ok: true` 的跨模块护栏）。

`api-smoke`：`22f` 只填 `cost.input` 的往返 → 200 且磁盘 `cost` 四键齐全；`22g` `input:["text","pdf"]` →
200 且磁盘上没有 `pdf`。

**提交 3：客户端数值收敛**

- `lib/models-config-model.ts` 新增纯函数 `parseNumericField(raw, { min?, integer? })`：
  空/空白 → `undefined`（= 继承）、`NaN`/`Infinity` → `undefined`、`integer` 时 `Math.trunc`、
  `< min` → **clamp 到 min**（不静默丢弃）；配 3 条单测。
- `NumInput`（`:286`）增 `min`/`integer`/`step` props（默认 `min: 0, integer: true`），落到
  `<input type="number" min=... step=...>`；**提交值仍由 `parseNumericField` 决定**（受控值、空串、粘贴非法值同一处）。
- 6 个调用点（`:852`/`:856`/`:1278`/`:1282`/`:1292` 的 cost 四框、`:1069` 的 `setCost`）改用新函数：
  `contextWindow`/`maxTokens` 用 `min: 1`，cost 用 `min: 0, integer: false`。
- footer（`:2593` 区域）在 Save 旁渲染 `validateModelsConfigFields(config.providers)` 的**首条** `path + message`
  并把 Save 置 `disabled`（`useMemo` 依赖 `config`）。已知副作用：磁盘上本来就非法的手写配置会暂时无法保存，
  直到用户改对——写进 CHANGELOG。

**门禁**

| 提交 | tsc + lint | `npm test` | `test:api` | `smoke:ui` | `/tmp` 副本 build |
|---|---|---|---|---|---|
| 1 | 0 新增 | 641 → **650**（+9） | 72 → **75** | 47（未触碰客户端，可不跑） | **是** |
| 2 | 0 新增 | 650 → **654**（+4） | 75 → **77** | 47 | **是** |
| 3 | 0 新增 | 654 → **657**（+3） | 77 | **47 必跑**（碰了 `ModelsConfig.tsx`） | 是 |
| 4（release） | 0 新增 | 657 | 77 | 47 / `--many` **50** | 是 |

---

### 批次 3 · `0.8.170` —— §14 七条（除 index 身份）+ §3 api 层契约 + §1 第一块

**目标**：编辑器不再「打开即 dirty / Cancel 不收敛 / 保存后立刻 dirty（形状侧）」；新建 provider 在保存前就被拦住；
deferred media 的块索引契约钉在 api 层；`ModelsConfig` 的第一块基础件搬出去。

| # | 提交消息 | 触碰文件 |
|---|---|---|
| 1 | `fix(models-config): keep the editor baseline stable` | `components/ModelsConfig.tsx`、`lib/models-config-sanitize.test.mjs`、`scripts/ui-smoke.mjs` |
| 2 | `fix(models-config): reject a provider pi cannot compose` | `lib/models-config-validate.ts`、`lib/models-config-validate.test.mjs`、`components/ModelsConfig.tsx`、`scripts/api-smoke.mjs` |
| 3 | `fix(models-config): make the discover import target visible` | `lib/models-config-model.ts`、`lib/models-config-model.test.mjs`、`components/ModelsConfig.tsx` |
| 4 | `test:api: pin the deferred media contract` | `scripts/api-smoke.mjs`、`AGENTS.md`（改写已过期的 coverage 句） |
| 5 | `refactor(models-config): extract the form primitives`（**纯搬运**） | `components/ModelsConfigFields.tsx`（新）、`components/ModelsConfig.tsx` |
| 6 | `release: v0.8.170 clean up the models editor and pin deferred media` | 版本/CHANGELOG/文档 |

**提交 1（§14-1 + §14-2 + §14-6 + §14-7 的形状侧）**

- 删掉 `ProviderDetail` 的挂载 effect（`574-577`，含 `eslint-disable` 注释），留一段注释说明「只在用户显式选择时写
  `api`；默认值由 `:632` 的 `provider.api ?? "openai-completions"` 显示；pi 的 `ProviderConfigSchema` 全 Optional；
  写回会让 `stableJson(config)` 打开即偏离基线，且 `handleCancel` 的 embedded 回滚会让确认框永不收敛」。
- `deleteProvider`（`2240-2257`）/`addModel`（`2259-2270`）：用闭包里的 `config.providers` 算出 `remaining` / `index`，
  删掉「第二个 `setConfig(prev => { setSelection(...); return prev })`」，依赖数组改 `[config.providers]`。
- `removeModel`（`2281-2291`）：同一处删掉同名 `modelOverrides` 条目（确认文案提示「同名覆盖条目会一并删除」），
  并**保留 `models: []`**（不再写 `undefined`），与 `sanitizeModelsConfig` 的权威形状一致。
- `lib/models-config-sanitize.test.mjs` +1：`models` 全部被过滤时保留 `[]` 而不是删键。
- `scripts/ui-smoke.mjs` +1（检查 A）：复用 `menuPage` 的 `MODELS_CONFIG_API` mock，把 `alpha` 的 `api` 删掉，
  记录 `dialog` 事件次数，打开 Settings → Models → 点 `alpha` → 点两次 Cancel，断言 `confirmFired === 0`。
  `expectedChecks` 47 → **48**，同时把 `:986` 的分组注释改成「34 base + 8 + 2 + 2 + 1（47）+ 1 baseline（48）」。
  反向验证：把 effect 加回去 → 弹两次确认 → 该检查变红。

**提交 2（§14-4：provider 完整性 + 命名字符集）**

- `lib/models-config-validate.ts` 追加 `providerDraftErrors(providers)`，**两条**判据照抄 composer：
  `oauth` 存在但无 `baseUrl`；以及 `!models.length && !baseUrl && !headers && !compat && !modelOverrides?.length &&
  !apiKey && !oauth && authHeader === undefined`（`provider-composer.js:152-166`），文案与 pi 运行时同义。
- `handleSave` 的**第一行**（`setSaving(true)` 之前）调它，非空则 `setSaveError(errors[0].message)` + `return`。
- `renameProvider`（`2191`）加字符集闸门 `/^[A-Za-z0-9._-]+$/`（provider 名是 `models.json` 的键，也会进
  `/api/models` 的 `provider:model` 键，见 `app/api/models/route.ts:204`）。
- `ProviderDetail` 在 `!baseUrl && !models?.length` 时给一行提示「还没有 baseUrl 或模型，保存会被拒绝」。
- `api-smoke` `22h`：`PUT` 一个只有 `api` 的 provider → 400 + `code` + 字节不变。
- **不做**：内置 provider id 撞名拦截（`composeModelProvider` 是覆盖式合成，风险真实但修法需要内置 id 清单 →
  新债条目，触发条件「第一次收到『建了个和内置同名的 provider，内置模型全乱了』」）。

**提交 3（§14-5 残余）**

- `lib/models-config-model.ts` 新增 `preselectDiscoveredModels(discoveredIds, existingIds)`（只默认勾选目标 provider
  里还没有的 id），配 2 条单测。
- `DiscoverModelsDialog`：`discover()` 成功后用它替换 `setSelected(new Set(...))`（`:1867`）；
  复用 `lib/model-discovery.ts:65` 的 `normalizeBaseUrl` 替换 `:1896`/`:1902` 的手写 `replace`；
  footer（`:2051`）与成功提示（`:1920`）统一成「N new / M selected」，命中既有 provider 时显示「将写入已有 provider「<name>」」。

**提交 4（§3：deferred media 的 api 层契约）**

在 `scripts/api-smoke.mjs` 里用现成的 `writeSessionFixture(id, isoStamp, entries)`（`:186`，写进同一 throwaway session 目录）造一个
「assistant `toolCall`（id `call-media`）+ `toolResult`（`content: [text, image]`，image 带内联 base64）」的会话，断言三条：
- `23a`：`GET /api/sessions/<id>?includeState&limit=50&deferMedia=1` → `toolResult.content.length === 2`、
  `content[1] = { type:"image", mimeType:"image/png", deferred:true }` 且 `'data' in content[1] === false`；
- `23b`：`GET …/media?kind=image&toolCallId=call-media&blockIndex=1` → 200 且 `data === BASE64`；
- `23c`：**反向**：不带 `deferMedia` 时 `content[1].data === BASE64`（证明「剥」是 defer 干的）。
同一提交改写 `AGENTS.md` 里已过期的「the browser version plus project-trust / deferred-media coverage are tracked in
tech-debt」（浏览器版 fork/branch 已于 2026-11-01 落地）。

**提交 5（§1 第一块，纯搬运）**

- 新建 `components/ModelsConfigFields.tsx`：搬 `179-531` 的 9 个组件 + `flattenConfirmLabel`(532) + `stableJson`(542)；
  `inputStyle`、`headersSignature` 变成新文件私有；`API_OPTIONS` 留在 `ModelsConfig.tsx`。
- `ModelsConfig.tsx` 只保留 import 行变化（`import { Field, TextInput, … } from "./ModelsConfigFields"`）。
- 验收（缺一不可）：`tsc` + `lint` 0 新增；`npm test` **条数不变**；`smoke:ui` 全绿且点名 5 条 models config 检查
  （#12 Models tab / #13 alpha / #14 beta / #15 provider detail / #46 headers 占位符）；`git diff -M --stat` 显示删除块
  与新文件添加块一一对应（除 import）；三条硬行为（留空=沿用、`headersRemoved`、`apiKeyFrom`）的单测仍绿；
  `components/SettingsDialog.tsx` 的 `import { ModelsConfig }` 零改动。

**门禁**

| 提交 | tsc + lint | `npm test` | `test:api` | `smoke:ui` | `/tmp` 副本 build |
|---|---|---|---|---|---|
| 1 | 0 新增 | 657 → **658**（+1） | 77 | **48**（+1，`--many` 51） | 是 |
| 2 | 0 新增 | 658 → **661**（+3） | 77 → **78** | 48 | 是 |
| 3 | 0 新增 | 661 → **663**（+2） | 78 | 48 | 是 |
| 4 | 0 新增 | 663 | 78 → **81** | 48 | **是**（test:api 必须） |
| 5 | 0 新增 | 663（**不变**） | 81 | 48 / `--many` 51 | 是 |
| 6（release） | 0 新增 | 663 | 81 | 48 / `--many` **51** | 是 |

---

### 批次 4 · `0.8.171` —— §11 `modelIdFrom` + §12 `apiKeyRemoved` + §14-7 根治

**目标**：改名不再丢掉 model 级 headers；内联 `apiKey` 有显式删除通道；保存成功后编辑器状态与磁盘基线同源。

| # | 提交消息 | 触碰文件 |
|---|---|---|
| 1 | `fix(models-config): migrate model-level headers when a model id is renamed` | `lib/models-config-secrets.ts`、`lib/models-config-header-draft.ts`、`lib/models-config-credential-draft.ts`（新）、`lib/models-config-credential-draft.test.mjs`（新）、`lib/models-config-secrets.test.mjs`、`lib/models-config-header-draft.test.mjs`、`components/ModelsConfig.tsx`、`scripts/api-smoke.mjs` |
| 2 | `fix(models-config): let a user remove a saved provider apiKey` | `lib/models-config-secrets.ts`、`lib/models-config-credential-draft.ts`、`lib/models-config-credential-draft.test.mjs`、`lib/models-config-secrets.test.mjs`、`components/ModelsConfig.tsx` |
| 3 | `fix(models-config): adopt the saved config as the editor baseline` | `components/ModelsConfig.tsx`、`scripts/ui-smoke.mjs` |
| 4 | `release: v0.8.171 keep model credentials across renames and allow removal` | 版本/CHANGELOG/文档 |

**提交 1（§11）**：形状 `{ [provider]: { 新id: 旧id } }`（嵌套 map，**不是**数组：map 让「同一新 id 两个来源」
不可表达，与 `apiKeyFrom` 同构）。服务端解析成 `Map<provider, Map<newId, oldId>>`，畸形条目一律忽略、永不抛、
绝不 400；`mergeModelEntries()` 直连 id 未命中时才查别名（单跳，不跟随链）；别名只在本 provider 的
`stored.models` 内生效（绝不跨 provider 搬凭据）。`UI_ONLY_KEYS` 追加 `modelIdFrom`。
客户端：`modelIdFrom` state 与 `apiKeyFrom` 同生命周期（保存成功清空、失败保留、挂载/刷新清空）；
`updateModel` 用 ref 读基线记别名（**保持 `[]` 依赖**，`a→b→c` 压平成 `{c:"a"}`）；
`renameProvider` 里把 `modelIdFrom` 的 provider 键与 `headerRemovals` 的 `modelId` 一起重映射；
`handleSave` 提交前过滤掉已不存在的 provider/id，`blankSecretsForBaseline` 传第 5 个实参；依赖数组加 `modelIdFrom`。

**提交 2（§12）**：顶层 `apiKeyRemoved: string[]`（provider 名，大小写敏感），`parseApiKeyRemovals` →
`applyApiKeyRemovals`（合并**之后**按键删除，落盘无键而不是 `""`；不复活已删 provider）；`UI_ONLY_KEYS` 登记。
UI：Clear 按钮放在「已保存的 key 不会回显；留空不会删除已有 key」提示行内，条件 `apiKeyConfigured === true`，
`window.confirm` 二次确认（文案照 `deleteProvider` 的口径：**auth.json 的登录凭据不受影响**）；
「待删」状态可见（占位符改成「保存后删除该 key」）；`apiKeyConfigured` 用**派生布尔**
（`apiKeyConfigured[name] === true && apiKeyRemoved[name] !== true`）而不是改写状态（`handleCancel` 只回滚 `config`）；
`handleCancel` 的 `dirty` 加 `|| Object.keys(apiKeyRemoved).length > 0`；`apiKeyRemovalPayload` 把「Clear 之后又打了新
key」的条目剔掉；`renameProvider` 重映射 provider 名；保存成功/挂载时清空。

**提交 3（§14-7 根治）**：`readBackSavedConfig()` 额外返回 `config`；`handleSave` 成功后
`setConfig(readBack.config)`（回读失败时退回现在的 `blanked`），并保持 `savedSnapshotRef` 用同一个回读快照。
理由：`sanitize` 会补齐 `cost` 四键、删除空 `input` 模态、滤掉空 id 行 → 客户端 payload 与磁盘必然形状不同，
「state 跟随回读」是唯一能让 `dirty === false` 恒成立的做法。同一提交加 `smoke:ui` 检查 B：mock `GET` 返回带一行空 id
的配置 + mock `PUT` → `{success:true}`，保存后点 Cancel 断言不弹确认。`expectedChecks` 48 → **49**（`--many` 52）。

**门禁**

| 提交 | tsc + lint | `npm test` | `test:api` | `smoke:ui` | `/tmp` 副本 build |
|---|---|---|---|---|---|
| 1 | 0 新增 | 663 → **677**（+14） | 81 → **82**（`24a`） | **48 必跑** | 是 |
| 2 | 0 新增 | 677 → **686**（+9） | 82 | **48 必跑**（fixture 的 alpha 有 key，报告里会多一个 Clear 按钮 → 截图变、条数不变） | 是 |
| 3 | 0 新增 | 686 | 82 | 48 → **49**（`--many` 52） | 是 |
| 4（release） | 0 新增 | 686 | 82 | 49 / `--many` **52** | 是 |

**`24a` 的内容**：用 `agentDir` 的 `models.json` 放一个带 model 级 header 的条目，`GET` 脱敏后改 `models[0].id`
再 `PUT`（带 `modelIdFrom`）→ 200，且回读磁盘时新 id 上的 model 级 header 值等于原值（**端到端钉住 §11**）。

---

### 批次 5 · `0.8.172`（**延后，预留版本位**）—— §13 进阶：revision / 409

**决定：本轮不做。** 触发条件（写回 `docs/tech-debt.md` §13）：①第二个标签页真实出现「保存把另一边的改动回滚」
的反馈；②给脚本 / 扩展正式开这条路由；③同 `agentDir` 多进程成为常态。

**理由**：形状护栏 + 数值闸门（批次 1/2）已经消掉「整份文件报废」这个真实损失面；revision 只解决「整份覆盖会
回滚非凭据字段」的并发窗口，而 `getModelsPath()` 在 SDK dist 里没有调用点（§2.4 抽查 2）意味着 pi CLI 不是写者。
它的成本是再改一次 `handleSave`（热区）并新增一条 HTTP 协议。

**已经定好的设计（触发时照做，不要重新设计）**：

1. revision 用**内容 sha256**（`lib/models-config-revision.ts`，`sha256(raw).slice(0,32)`，文件不存在 → `""`），
   不用 mtime+size（原子写在幂等重存时会变 mtime，制造假冲突）；`readModelsJson()` 改成也返回 `raw`。
2. 传递用 HTTP 头：`GET` 响应加 `X-Models-Config-Revision`；`PUT` 读 `x-models-config-revision`，
   **无该头 = 无条件写**（老客户端/脚本零影响）。不要走 body 字段——那要把新键加进 `UI_ONLY_KEYS`
   和 `fetchModelsConfig` 的 delete 名单两处，否则 GET 响应原样 PUT 回来会落进磁盘。
3. 比较时机：`readModelsJson()` 之后、`merge` 之前；不匹配 → `409 MODELS_CONFIG_CONFLICT` + `expose: true` + 字节不变。
4. 客户端：`fetchModelsConfig` 存 revision；`handleSave` 带头；409 → 提示「配置已在别处被修改，已重新加载」+
   走现有 `loadModelsConfig()` 重载；回读失败时 **revision 置 `null`**（下次无条件写，避免假冲突）。
5. 测试：`lib/models-config-revision.test.mjs`（同字节同 hash / 不同字节不同 hash / `null` → `""` / 32 位 hex）；
   `api-smoke` `25a`（过期 revision → 409 + 字节不变）、`25b`（当前 revision 与无头 → 200）。
6. 残余 TOCTOU（比较与 `rename` 之间的毫秒级窗口）记录为**接受风险**，不引入文件锁。

---

## 5. 验收脚本（可直接粘贴）

### 5.1 通用块（每个实现提交）

```bash
cd /Volumes/data/github/seqyuan/annovibe
node_modules/.bin/tsc --noEmit
npm run lint
npm test                      # 记下实际条数，与 §4 的预期对比
node scripts/audit-prod.mjs
```

### 5.2 `/tmp` 副本：生产构建 + `test:api`（每批必须，尤其改了 route）

```bash
set -euo pipefail
REPO=/Volumes/data/github/seqyuan/annovibe
VER=0.8.169                          # ← 改成本批版本
COPY=/tmp/annovibe-$VER

rm -rf "$COPY" && mkdir -p "$COPY"
rsync -a --exclude '.git' --exclude '.next' --exclude 'node_modules' "$REPO/" "$COPY/"
ln -s "$REPO/node_modules" "$COPY/node_modules"

cd "$COPY"
npm run build                        # 绝不在工作区跑 next build
npm run test:api                     # 自起 31299（API_SMOKE_PORT 可覆盖）；预期条数见 §4
```

### 5.3 `smoke:ui`（换端口，避开 31234 上的残留 server）

```bash
set -euo pipefail
REPO=/Volumes/data/github/seqyuan/annovibe
VER=0.8.170
COPY=/tmp/annovibe-$VER
UI_PORT=31235                        # 31234 可能被上一次的 next start 占着
UI_AGENT_DIR=/tmp/ui-test-$VER
UI_SHOTS=/tmp/ui-shots-$VER

lsof -ti "tcp:$UI_PORT" | xargs -r kill 2>/dev/null || true
rm -rf "$UI_AGENT_DIR" "$UI_SHOTS"

cd "$COPY"
PI_CODING_AGENT_DIR="$UI_AGENT_DIR" ANNOVIBE_ENABLE_SMOKE=1 \
  node_modules/.bin/next start -p "$UI_PORT" -H 127.0.0.1 >/tmp/ui-server-$VER.log 2>&1 &
SERVER_PID=$!
sleep 3

export UI_SMOKE_BASE="http://127.0.0.1:$UI_PORT"
export UI_FIXTURE_DIR="$UI_AGENT_DIR"
export UI_SMOKE_SHOTS="$UI_SHOTS"
scripts/ui-fixture.sh
npm run smoke:ui                     # 预期 48/48（批次 4 起 49/49）

UI_FIXTURE_DIR="$UI_AGENT_DIR" scripts/ui-fixture.sh --many 300
UI_SMOKE_MANY=1 npm run smoke:ui     # 预期 51/51（批次 4 起 52/52）

kill "$SERVER_PID"
```

要点：
- `scripts/ui-fixture.sh` 会用 `UI_SMOKE_BASE` 校验 server 是否可达，并用 `UI_FIXTURE_DIR` 决定它写哪个 agent dir
  → **server 的 `PI_CODING_AGENT_DIR` 必须与 `UI_FIXTURE_DIR` 相同**。
- `expectedChecks`（`scripts/ui-smoke.mjs:987`）是**严格相等**：条数不符时脚本直接 `exit 1`，
  所以同一次提交里必须同时改常量与 `:986` 的注释。
- 每次都换 `UI_FIXTURE_DIR`，避免上一轮 fixture 的 `trust.json` / 会话数污染（§9 的连跑问题）。

### 5.4 发版（每批最后一个提交）

```bash
cd /Volumes/data/github/seqyuan/annovibe
# 1) package.json + package-lock.json 的版本（patch）
# 2) CHANGELOG.md 顶部新条目（写清行为变化：哪条配置现在会被拒绝、哪些默认值不再写盘）
# 3) 文档：AGENTS.md 基线段 / docs/prompts/00-context-primer.md / docs/NEXT-SESSION-HANDOFF.md / docs/tech-debt.md
node_modules/.bin/tsc --noEmit
npm test
git commit -m "release: v$VER ..."
git tag -a "v$VER" -m "..."      # annotated，release notes 进 tag message
git push origin main && git push origin "v$VER"   # 一次只推一个 tag
```

---

## 6. 明确不做清单（每条带触发条件）

| # | 不做的事 | 触发条件（什么时候才做） |
|---|---|---|
| 1 | §13 revision / 409 | 见 §4 批次 5 的三条触发；否则只保留 §13 的形状护栏（0.8.168） |
| 2 | 409 的自动三方合并 / 文件 watch / 跨进程锁 | revision 落地后仍出现真实并发丢失；语义复杂，先不做 |
| 3 | per-field 就地红字高亮（每个输入框下方） | §1 的 `ModelsConfigForm` 搬完之后；当前用「footer 首条 + Save 禁用」+ 客户端预检 |
| 4 | `input[]` 的 enum 拒绝放进写盘闸门 | 永不（改由 sanitize 收敛，见 §2.3-8）；若用户否决 §2.3-8，则本项改为「UI 常量收窄挪到批次 3」 |
| 5 | 内置 provider id 撞名拦截（`anthropic` 等） | 第一次收到「建了个和内置同名的 provider，内置模型全乱了」的反馈 |
| 6 | `modelOverrides` 的旧 id 自动迁移（改名时搬 override key） | 下次动 `ModelOverridesSection`，或第一次收到「改了 model id 后 override 失效」。**本轮记为新债条目**（孤儿 key 可见、可手改，自动搬会静默覆盖一份用户可见配置） |
| 7 | model 粒度的 `headersConfiguredModel`（GET 形状变更） | 下次要改 `redactModelsConfigSecrets` 的返回形状时；`blankSecretsForBaseline` 的别名修好后占位符已自洽 |
| 8 | §3 的浏览器版 project-trust 横幅断言 | 下次动 `ProjectTrustBanner`（用 **route mock**，不要用真 fixture：`trust.json` 会持久化） |
| 9 | §3 的浏览器版「deferred media 展开后图片出现」断言 | 下次动 `SessionMediaContext` / `ToolResultPreview`；api 层 3 条已在 0.8.170 钉住 |
| 10 | §4 的白名单结构改造（`reviewBy` 字段 + `WARN overdue` + 门禁测试 + `schedule` 工作流） | 2027-01-31 到期后仍未复核，或第一次因「不知道什么时候跑」漏跑 |
| 11 | §14 的「index 当身份」 | 出现树行内删除/重命名入口，或「保存后要跟随某一行」，或第一次因下标漂移选错行（前置条件已由 0.8.169 提供） |
| 12 | 直接 import SDK `ModelsConfigSchema` 做整份校验 | 永不（深路径 import + typebox 依赖 + SDK 版本漂移会静默改变我们的行为） |
| 13 | 在 `smoke:ui` 里做写操作（PUT models-config） | 永不（会污染 fixture；写路径由 `test:api` 覆盖） |
| 14 | 为行数单独拆 `ChatInput` / `useAgentSession` / `SessionSidebar` | 各自下一次**功能性**改动（`docs/tech-debt.md` §1） |

---

## 7. 文档同步规则

**谁负责**：**每批的 release commit 作者**。实现提交里**不允许**顺手改门禁数字（否则 revert 实现提交会留下错数字）。

**必须同提交更新的文件与位置**：

| 文件 | 位置 | 什么时候变 |
|---|---|---|
| `AGENTS.md` | 顶部 `Current baseline (0.8.167…)` 段 | 任何 `npm test` / `test:api` / `smoke:ui` 计数变化 |
| `AGENTS.md` | 「Browser smoke test」段（「the browser version plus project-trust / deferred-media coverage are tracked in tech-debt」） | 批次 3 提交 4（改写为当前事实） |
| `docs/prompts/00-context-primer.md` | `npm test` 计数、`smoke:ui` / `test:api` 命令行注释里的条数、`ModelsConfig` 行数（`:54` 的 2569 已过期） | 计数变化的那批 + 批次 3（行数） |
| `docs/NEXT-SESSION-HANDOFF.md` | 顶部基线段（`npm test` / `test:api` / `smoke:ui`） | 计数变化的每批 |
| `CHANGELOG.md` | 顶部新条目 | 每批 |
| `package.json` + `package-lock.json` | `version` | 每批 |

**`docs/tech-debt.md` 的关账规则（逐条）**：

1. **关闭的条目移入 §6「已经落地、不要重复做的项」**，写清版本 + 验收点（照 §6 现有条目的写法，一行一条）。
2. **只做了一半的条目就地改写**「现状 → 触发条件 → 验收」，并显式写「已完成 X（版本）/ 未做 Y（触发条件）」。
3. 具体到本轮：
   - 批次 1：§13 → 改写为「形状护栏 ✅ 0.8.168；revision/409 未做，触发见 §4 批次 5」。
   - 批次 2：§10 → 整条移入 §6（附 `npm test` / `test:api` 的 6 条断言编号）。顺手把「该 provider 的模型整体消失」
     改成「**整份 models.json 作废**」。
   - 批次 3：§14 → 整条移入 §6，但「index 当身份」抽出来改写成一个独立条目（现状 / 触发 / 验收）；
     §3 → 删掉 deferred media 的 api 层缺口，保留两条浏览器断言并写触发；§1 → 记「触发已消费，第一块
     `ModelsConfigFields.tsx` 已搬（0.8.170）」，把下一块边界写成 `ModelsConfigTest` → `ModelsConfigForm`。
   - 批次 4：§11 / §12 → 整条移入 §6（附断言编号 `T-1…T-16` 与 api `24a`）；新增一条债
     「modelOverrides 的旧 id 孤儿 key」（触发见 §6-6）；§14-7 的根治一并算在 §14 的关账里。
   - 批次 5（若触发）：§13 整条移入 §6。
4. **§4 的到期日**：批次 3 的 release commit 在 `docs/tech-debt.md` §4 加一行
   `**下一次到期：2027-01-31**`，并把 `docs/plans/2026-10-31-next-steps.md` §9 的 playbook 改成指向 tech-debt 的指针。
5. **行号漂移**：每批 release commit 顺手修自己碰到的过期行号（§2.4-更正 6 的清单），改动仅限「出处」行。

---

## 8. 风险与回退总表

| 批次 | 主要风险 | 回退动作 | 数据要不要修 |
|---|---|---|---|
| 1 | `400` 太严挡住非 UI 客户端 | `git revert` 提交 1（+ release 提交）；`providers` 缺失才 400，GET 恒有 providers | 否 |
| 2 | ①`sanitize` 变严后「保存 → 回读」多一次收敛，用户看到字段被补 0；②保存前置校验让磁盘上本来非法的配置**暂时不能保存** | 按提交回退：回退提交 3（客户端）即恢复「能存但存坏」的旧行为；回退提交 2 必须同时回退 `22f`/`22g`（否则断言红） | 否（`{providers:{}}` 之类的历史文件不需要处理） |
| 2 | `input` 模态过滤会让手写文件里的 `pdf` 在保存后消失 | 回退提交 2 的 `input` 过滤一行 + 恢复 `INPUT_CAPABILITIES` | 否（那种文件本来就加载不了） |
| 3 | ①删挂载副作用后，手写 provider 的 `models[]` 全无 `api` 时合成会抛错（用户文件本身的问题，现由 b3/提交2 的保存预检提示）；②`deleteProvider`/`addModel` 依赖数组从 `[]` 变 `[config.providers]`（`ModelsConfigTree` 未 memo，无可观测影响）；③`removeModel` 一并删 override 可能删掉用户「故意只留覆盖」的场景 | 每个提交独立回退；搬迁提交（提交 5）单独 revert 即回到 2645 行 | ③ 的 override 在磁盘上仍在，回退后重新加载即恢复 |
| 3 | 搬迁提交与后续批次的 rebase | 提交 5 排在**本批最后**，只动 import；若它导致 `smoke:ui` 红，先 revert 它再查 | 否 |
| 4 | ①别名指错会把同 provider 内另一个 model 的 header 写给新 id（约束：单跳、目标必须已存在、不跨 provider）；②**§12 的 Clear 是不可逆操作**——header/apiKey 值不回传浏览器，删掉后只能手改 `models.json` 或重新取 key；③保存后采用回读会让「未保存的界面值」消失（那时本来也没有） | 4a/4b/4c 各自独立 revert；`apiKeyRemoved` 只有请求里带墓碑才生效，revert 后旧代码不认识这两个键 → 退化成今天的行为（不迁移/不删除） | ② 是唯一需要人工修数据的路径：删 provider 前的 `models.json` 值只能从备份/重新签发恢复 → **必须靠二次确认文案 + 不提供批量清除来降低概率** |
| 5（延后） | 头缺省 = 无条件写，脚本行为不变；残余 TOCTOU 毫秒级 | 单提交 revert（GET 多一个头、PUT 多一段比较，无数据迁移） | 否 |

---

## 9. 完成定义（DoD）

一批只有在以下全部成立时才算完成（口径同 `docs/plans/2026-10-31-next-steps.md` §13）：

1. 每个实现提交**单次提交、可独立回滚**（不用 `--no-verify`，不夹带其他批的改动）；
2. §5 的验证矩阵全过：`tsc` / `lint`（0 新增）/ `npm test`（只增不减）/ `node scripts/audit-prod.mjs` /
   `/tmp` 副本 `npm run build && npm run test:api` / `smoke:ui`（含 `--many 300` 一次）；发版批另加三条 CI 绿；
3. 断言数变化时，`AGENTS.md` / `docs/prompts/00-context-primer.md` / `docs/NEXT-SESSION-HANDOFF.md`
   的计数在**同一提交**更新；
4. 关闭的债务条目移入 `docs/tech-debt.md` §6 并写清版本与验收点；只做了一半的条目改写触发条件；
5. 新引入的已知限制写进 `docs/tech-debt.md`（带触发条件与验收），不留在聊天记录或代码注释里；
6. 三条硬行为仍被测试钉住：**凭据留空 = 沿用磁盘值**、**`headersRemoved` 墓碑**、**`apiKeyFrom` 改名叫 key 跟着走**
   （批次 4 之后再加一条：**`modelIdFrom` 改 id 让 header 跟着走**）；
7. 对外 API 不变：`components/SettingsDialog.tsx` 的 `import { ModelsConfig }` 零改动，
   `PUT /api/models-config` 的无头/老载荷行为向后兼容。

---

## 10. 附录：给执行者的实测行号（不要写进代码注释）

| 位置 | 现状 | 用途 |
|---|---|---|
| `app/api/models-config/route.ts:39-47` | `readModelsJson()` 丢原始文本 | revision 批要加 `raw` |
| `:52-57` | `writeModelsJson()` → `writePrivateFileAtomicSync`（temp+rename+0600） | 写盘唯一入口 |
| `:88-90` | 只拒绝非对象，裸 `NextResponse.json`、无 `code` | 批次 1 改这里 |
| `:91` / `:95-100` / `:104-106` | 读盘 / `parseError` → 500 / merge → 写盘 + `invalidateModelsCache()` | 批次 2 在 `:91` 与 `:104` 之间插校验 |
| `lib/models-config-secrets.ts:50-57` | `UI_ONLY_KEYS` 六个键 | 批次 4 追加 `modelIdFrom` / `apiKeyRemoved` |
| `:106-164` | `redactModelsConfigSecrets`（`providers` 非对象按 `{}`） | 形状护栏零影响的依据 |
| `:189-232` | `mergeHeaders` / `mergeModelSecrets` | §11 的 fallback 落点 |
| `:285-370` | `parseHeaderRemovals` / `applyHeaderRemovals` | §12 的模板 |
| `:372-386` | `mergeModelEntries` | §11 第 3 参 |
| `:410-424` | `storedProvider`（`apiKeyFrom` 别名） | §11 的同构模板 |
| `:426-461` | `mergeProviderSecrets` | 透传 model 别名 |
| `:463-489` | `mergeModelsConfigSecrets`（尾部 = 墓碑 + `stripUiOnlyKeys`） | 两轨唯一共享 hunk |
| `:493-534` | `storedProviderSecrets` / `storedModelSecrets` | 行号漂移的原引用点 |
| `lib/models-config-sanitize.ts:39-53` | `sanitizeModelCost`（只补 `input`/`output`；`:47` 丢 tiers-only） | 批次 2 提交 2 |
| `:61-63` / `:68-88` | `isUsableModelEntry` / `sanitizeModelsConfig`（`:71` 非对象 providers） | 同上 |
| `lib/models-config-model.ts:22` | `INPUT_CAPABILITIES` 含 `pdf`/`audio` | 批次 2 收窄 |
| `components/ModelsConfig.tsx:100-122` | `fetchModelsConfig`（delete 名单） | revision 若走 body 才需改（≠ 采用头方案） |
| `:286` | `NumInput` 裸 input | 批次 2 提交 3 |
| `:574-577` | `ProviderDetail` 挂载补 `api` 的 effect | 批次 3 提交 1 删掉 |
| `:632` | `provider.api ?? "openai-completions"` 显示默认 | 同上（说明「不需要写配置」） |
| `:1069-1072` / `:1292` | `setCost` / cost 四框 | 批次 2 提交 3 |
| `:1233-1240` | Input capabilities 勾选框 | 批次 2 提交 2 |
| `:1867` / `:1894-1929` / `:1896` / `:1902` / `:2051` | Discover 预设 / 导入 / 手写归一化 / footer | 批次 3 提交 3 |
| `:2097-2119` | `config` / `apiKeyConfigured` / `apiKeyFrom` 状态 | 批次 4 加状态的位置 |
| `:2178` / `:2191-2238` | `addCustomProvider` / `renameProvider` | 批次 3 提交 2 与批次 4 |
| `:2240-2291` | `deleteProvider` / `addModel` / `updateModel` / `removeModel` | 批次 3 提交 1（`updateModel` 留给批次 4） |
| `:2318-2331` | `readBackSavedConfig` | 批次 4 提交 3 |
| `:2333-2419` | `handleSave`（别名/墓碑载荷、成功分支、依赖数组） | 批次 3 提交 2 + 批次 4 |
| `:2422-2436` | `handleCancel`（`dirty` 判定 + embedded 回滚） | 批次 4 提交 2 加墓碑脏判定 |
| `:2593-2620` | footer（`saveError` / Cancel / Save） | 批次 2 提交 3 |
