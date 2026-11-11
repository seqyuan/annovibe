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
