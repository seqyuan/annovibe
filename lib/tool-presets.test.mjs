import assert from "node:assert/strict";
import test from "node:test";

// 「能力工具」通道的两条回归断言。契约见
// `docs/plans/2026-11-11-automation-create-tool.md` §2.1 / §7。
//
// 这个文件存在的**唯一**理由是一个真实会吃到的回归：`getPresetFromToolEntries()` 是精确集合
// 比对，把 `automation_create` 放进 `PRESET_FULL` 会让所有**现有**会话（active 集合里没有这个
// 新名字）落到兜底的 `default` —— 用户什么都没做，工具集被静默收窄。第 1 条就是这条的哨兵。
const {
  AUTOMATION_TOOL_NAMES,
  MEMORY_TOOL_NAMES,
  PRESET_DEFAULT,
  PRESET_FULL,
  getPresetFromToolEntries,
  mergePresetAndMemoryTools,
  getToolNamesForPreset,
  PRESET_NONE,
} = await import("./tool-presets.ts");

function entries(names, { inactive = [] } = {}) {
  return [
    ...names.map((name) => ({ name, active: true })),
    ...inactive.map((name) => ({ name, active: false })),
  ];
}

test("getPresetFromToolEntries is blind to AUTOMATION_TOOL_NAMES (old sessions keep their preset)", () => {
  assert.deepEqual([...AUTOMATION_TOOL_NAMES], ["automation_create"]);

  // ① 今天（0.8.214 之后）的会话：FULL + 能力工具 ⇒ 仍然是 full。
  assert.equal(getPresetFromToolEntries(entries([...PRESET_FULL, "automation_create"])), "full");
  // ② 升级前的会话：active 集合里**没有**新名字 ⇒ 必须同样是 full。这就是 §2.1 那个坑。
  assert.equal(getPresetFromToolEntries(entries(PRESET_FULL)), "full");
  // ③ 记忆工具 + 能力工具混在同一份 loadout 里也不影响推断（两头都滤）。
  assert.equal(
    getPresetFromToolEntries(entries([...PRESET_FULL, "automation_create", ...MEMORY_TOOL_NAMES])),
    "full",
  );
  // ④ 只有能力工具被激活 ⇒ 「没有工具」（不是被兜底成 default）。
  assert.equal(getPresetFromToolEntries(entries(["automation_create"])), "none");
  // ⑤ 未激活的能力工具更不该影响任何东西。
  assert.equal(getPresetFromToolEntries(entries(PRESET_DEFAULT, { inactive: ["automation_create"] })), "default");

  // 对照：preset 数组本身没被动过（上面四条都建立在“数组里没有它”之上）。
  assert.equal(PRESET_FULL.includes("automation_create"), false);
  assert.equal(PRESET_DEFAULT.includes("automation_create"), false);
});

test("mergePresetAndMemoryTools only adds automation_create when the third argument says so", () => {
  const withAutomation = mergePresetAndMemoryTools("full", ["recall"], { automation: true });
  assert.ok(withAutomation.includes("automation_create"), "{ automation: true } 必须并进去");
  // preset 与 memory 的选择没有被顶掉。
  for (const name of [...PRESET_FULL, "recall"]) assert.ok(withAutomation.includes(name), `丢了 ${name}`);
  assert.equal(withAutomation.length, PRESET_FULL.length + 1 + 1);

  // 向后兼容：不传第三参 / 传 false / 传 `{}` 都是老行为。
  for (const options of [undefined, { automation: false }, {}]) {
    const names = mergePresetAndMemoryTools("full", ["recall"], options);
    assert.equal(
      names.includes("automation_create"),
      false,
      `options=${JSON.stringify(options)} 不该带 automation_create`,
    );
    assert.equal(names.length, PRESET_FULL.length + 1);
  }

  // 去重：重复传一次不会变成两个（`uniqueToolNames` 的唯一意义）。
  const duplicated = mergePresetAndMemoryTools("none", [], { automation: true });
  assert.deepEqual(duplicated, ["automation_create"]);
});

test("the automation tool is registered only when the scheduler is enabled", async () => {
  // `15ab` 只能证明"门禁没被拆"，证明不了"工具真的装上了"（工厂抛错会被 bindExtensions 的
  // try/catch 吞掉，`name` 拼错也一样静默）。这条用假 `pi` 直接钉注册本身。
  const { registerAnnoVibeAutomationToolExtension } = await import("./automation-tool-extension.ts");
  const previous = process.env.ANNOVIBE_AUTOMATION_RUNNER;
  const fakePi = () => {
    const registered = [];
    return {
      registered,
      pi: { registerTool: (tool) => registered.push(tool), on: () => undefined },
    };
  };
  try {
    delete process.env.ANNOVIBE_AUTOMATION_RUNNER;
    const enabled = fakePi();
    registerAnnoVibeAutomationToolExtension(enabled.pi);
    assert.equal(enabled.registered.length, 1, "runner on ⇒ exactly one tool registered");
    assert.equal(enabled.registered[0].name, "automation_create");
    assert.match(
      String(enabled.registered[0].description),
      /PAUSED/i,
      "the model-facing description must say the task starts paused",
    );

    process.env.ANNOVIBE_AUTOMATION_RUNNER = "0";
    const disabled = fakePi();
    registerAnnoVibeAutomationToolExtension(disabled.pi);
    assert.equal(disabled.registered.length, 0, "runner off ⇒ the tool must not exist at all");
  } finally {
    if (previous === undefined) delete process.env.ANNOVIBE_AUTOMATION_RUNNER;
    else process.env.ANNOVIBE_AUTOMATION_RUNNER = previous;
  }
});

test("the create-path length limits cannot drift from the store's hard caps", async () => {
  // 工具先判、store 再判。两者一旦漂移，工具会"通过"，然后写盘抛 —— 模型看到的是
  // "任务文件写不进去"这种误导性文案。这条把两份常量焊在一起。
  const create = await import("./automation-create.ts");
  const store = await import("./automation-store.ts");
  assert.equal(create.MAX_CREATE_NAME_LENGTH, store.MAX_NAME_LENGTH);
  assert.equal(create.MAX_CREATE_PROMPT_LENGTH, store.MAX_PROMPT_LENGTH);
});

test("the Off preset keeps the capability tools — the label says so, the code agrees", () => {
  // §29 的裁决（2026-11-11）：**改文案，不改行为**。
  // "Off" 只关掉动手的工具（read/bash/edit/write/…）；项目记忆与任务提案是人给的常驻能力，
  // 而且提案的产物恒为 `paused`（要人点一下才跑），不属于"动手"。
  // 这条把行为钉住；composer 的 Off 档文案（`components/ChatInput.tsx` 的 `TOOL_PRESET_DESC`）必须与它一致：
  // 「No built-in tools (memory & task proposals stay on)」。
  const names = mergePresetAndMemoryTools("none", [], { automation: true });
  assert.deepEqual(names, ["automation_create"]);
  // 而记忆工具是调用方（`useAgentSession` 的 memoryTools）传进来的，同样不会被 preset 吃掉。
  const withMemory = mergePresetAndMemoryTools("none", [...MEMORY_TOOL_NAMES], { automation: true });
  for (const name of [...MEMORY_TOOL_NAMES, "automation_create"]) {
    assert.ok(withMemory.includes(name), `Off 仍然保留能力工具：丢了 ${name}`);
  }
  // 反向：**动手的**内置工具一个都不许在 Off 里。钉源头而不是名字表 ——
  // 将来把新工具塞进 `PRESET_NONE` 时，硬编码的 7 个名字看不见。
  assert.deepEqual(getToolNamesForPreset("none"), []);
  assert.deepEqual(PRESET_NONE, []);
});

test("the composer's Off label does not claim an empty toolset", async () => {
  // §29 的**活的那一处**在 `components/ChatInput.tsx` 的 `TOOL_PRESET_DESC`，不是 ToolPanel
  // （那个组件没有渲染点）。这条治的是"文案退回去"：这句话今天在 Off 档是假的 ——
  // 只有动手的内置工具会关掉，记忆与任务提案仍然可用。
  const fs = await import("node:fs");
  const source = fs.readFileSync(new URL("../components/ChatInput.tsx", import.meta.url), "utf8");
  // `TOOL_PRESET_MAP` also has an `off:` key (`off: "none"`) — anchor on the DESC block,
  // or the guard silently reads the wrong string and passes for the wrong reason.
  const match = source.match(/TOOL_PRESET_DESC[^}]*\boff:\s*"([^"]+)"/s);
  assert.ok(match, "TOOL_PRESET_DESC.off 没找到（rename 了？同步更新这条断言）");
  const desc = match[1];
  assert.equal(desc.includes("无工具"), false, `Off 的文案不能声称"无工具"：${desc}`);
  assert.equal(desc.includes("纯聊天"), false, `Off 的文案不能声称"纯聊天"：${desc}`);
  assert.ok(desc.includes("内置"), `Off 的文案要说明关掉的是内置工具：${desc}`);
});
