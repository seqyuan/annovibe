import assert from "node:assert/strict";
import test from "node:test";

const { FRONTMATTER_TOGGLE_MESSAGE, toggleFrontmatterBoolean } = await import("./skill-frontmatter-toggle.ts");

const KEY = "disable-model-invocation";
const BOM = "\uFEFF";

function toggled(content, enabled = true) {
  const result = toggleFrontmatterBoolean(content, KEY, enabled);
  assert.equal(result.ok, true, `expected ok, got ${JSON.stringify(result)}`);
  return result;
}

function refused(content, enabled = true) {
  const result = toggleFrontmatterBoolean(content, KEY, enabled);
  assert.equal(result.ok, false, `expected refusal, got ${JSON.stringify(result)}`);
  return result.reason;
}

test("inserting into an existing frontmatter keeps every other field byte-identical", () => {
  const source = "---\nname: demo\ndescription: does things\n---\n\n# Body\n";
  const result = toggled(source);
  assert.equal(result.changed, true);
  assert.equal(result.hadFrontmatter, true);
  assert.equal(result.hadKey, false);
  assert.equal(
    result.content,
    `---\nname: demo\ndescription: does things\n${KEY}: true\n---\n\n# Body\n`,
  );
});

test("a UTF-8 BOM is preserved and must NOT trigger a second frontmatter block", () => {
  // The pre-fix route matched `/^---\r?\n/`, which fails after a BOM, and then took
  // the "no frontmatter" branch — prepending a whole new block and demoting the
  // original `name` / `description` into the body (the skill loses its identity).
  const source = `${BOM}---\nname: demo\ndescription: does things\n---\n\n# Body\n`;
  const result = toggled(source);
  const fences = result.content.split("\n").filter((line) => line.trim() === "---");
  assert.equal(fences.length, 2, "exactly one frontmatter block");
  assert.equal(result.content.startsWith(`${BOM}---`), true);
  assert.equal(result.content.includes("name: demo"), true);
  assert.equal(result.content.includes("description: does things"), true);
  assert.equal(result.content.includes(`${KEY}: true`), true);
});

test("CRLF files keep CRLF on the inserted line", () => {
  const source = "---\r\nname: demo\r\n---\r\nbody\r\n";
  const result = toggled(source);
  assert.equal(result.content, `---\r\nname: demo\r\n${KEY}: true\r\n---\r\nbody\r\n`);
  assert.equal(result.content.includes("\n") && !result.content.includes("\r\n"), false);
});

test("an open fence with trailing spaces is still the same frontmatter", () => {
  const result = toggled("--- \nname: demo\n---\nbody\n");
  assert.equal(result.content, `--- \nname: demo\n${KEY}: true\n---\nbody\n`);
});

test("an existing key is rewritten, never duplicated (a duplicate YAML mapping key throws)", () => {
  const off = toggled("---\nname: demo\ndisable-model-invocation: false\n---\nbody\n");
  assert.equal(off.content, `---\nname: demo\n${KEY}: true\n---\nbody\n`);

  const alreadyOn = toggled(`---\nname: demo\n${KEY}: true\n---\nbody\n`);
  assert.equal(alreadyOn.changed, false, "idempotent");
  assert.equal(alreadyOn.content, `---\nname: demo\n${KEY}: true\n---\nbody\n`);
});

test("a trailing comment and the user's spacing survive the rewrite", () => {
  // Rewriting the whole line would delete `# 暂时` — that is deleting something the
  // user wrote, on a file we are only supposed to toggle one boolean in.
  const annotated = toggled(`---\nname: demo\ndisable-model-invocation: false  # 暂时\n---\nbody\n`);
  assert.equal(annotated.content, `---\nname: demo\n${KEY}: true  # 暂时\n---\nbody\n`);

  const padded = toggled(`---\nname: demo\ndisable-model-invocation:  false\n---\nbody\n`);
  assert.equal(padded.content, `---\nname: demo\n${KEY}:  true\n---\nbody\n`);
});

test("every duplicate occurrence is rewritten, not just the first", () => {
  const result = toggled(`---\n${KEY}: true\nname: demo\n${KEY}: false\n---\nbody\n`);
  assert.equal(
    result.content,
    `---\n${KEY}: true\nname: demo\n${KEY}: true\n---\nbody\n`,
  );
});

test("a quoted value is refused instead of being mangled", () => {
  assert.equal(refused(`---\nname: demo\n${KEY}: "false"\n---\nbody\n`), "value-not-scalar");
});

test("a multi-line value is refused (rewriting the line would orphan its continuation)", () => {
  assert.equal(refused(`---\nname: demo\n${KEY}:\n  false\n---\nbody\n`), "value-not-scalar");
});

test("a comment does not disguise a multi-line value", () => {
  // `key: # 说明` 后面跟缩进行：只看 `rest.trim()` 会被注释骗过去，把 `key:` 改成
  // `key: true` 并留下游离的 `  false` —— 一个非法 YAML 文件，而且是静默写出去的。
  assert.equal(refused(`---\nname: demo\n${KEY}: # 暂时\n  false\n---\nbody\n`), "value-not-scalar");
});

test("a block scalar is refused in BOTH directions (removal would orphan its body)", () => {
  const source = `---\nname: demo\n${KEY}: |\n  false\n---\nbody\n`;
  assert.equal(refused(source, true), "value-not-scalar");
  assert.equal(refused(source, false), "value-not-scalar");
});

test("`key:#foo` is a value, not a comment (YAML needs whitespace before `#`)", () => {
  const result = toggled(`---\nname: demo\n${KEY}:#note\n---\nbody\n`);
  assert.equal(result.content, `---\nname: demo\n${KEY}: true\n---\nbody\n`);
});

test("a stray CR on the key line is still recognised (and kept)", () => {
  const result = toggled(`---\nname: demo\n${KEY}: false\r\n---\nbody\n`);
  assert.equal(result.hadKey, true, "no duplicate key appended");
  assert.equal(result.content, `---\nname: demo\n${KEY}: true\r\n---\nbody\n`);
});

test("mixed line endings inside the frontmatter are refused, never duplicated", () => {
  // 开栏 CRLF、块内某行以 LF 结尾时，那行不是独立的块元素 → `keyLineRe` 跳过去 →
  // 块尾再追加一行 = 同一个键两行（js-yaml 的 duplicated mapping key）。
  assert.equal(
    refused(`---\r\nname: demo\r\n${KEY}: false\nother: 1\r\n---\r\nbody`),
    "mixed-line-endings",
  );
});

test("an invalid key name is refused with its own reason", () => {
  for (const bad of ["", "-x", "a b", "a:b"]) {
    assert.equal(toggleFrontmatterBoolean("---\n---\n", bad, true).reason, "invalid-key", bad);
  }
  assert.equal(typeof FRONTMATTER_TOGGLE_MESSAGE["invalid-key"], "string");
});

test("removing the key leaves the rest of the frontmatter alone", () => {
  const result = toggled(`---\nname: demo\n${KEY}: true\ndescription: x\n---\nbody\n`, false);
  assert.equal(result.changed, true);
  assert.equal(result.content, "---\nname: demo\ndescription: x\n---\nbody\n");
});

test("removing an absent key is a no-op that reports no change", () => {
  const source = "---\nname: demo\n---\nbody\n";
  const result = toggled(source, false);
  assert.equal(result.changed, false);
  assert.equal(result.content, source);
});

test("a file without frontmatter gets one created (this is the legitimate branch)", () => {
  const result = toggled("# Just markdown\n");
  assert.equal(result.content, `---\n${KEY}: true\n---\n# Just markdown\n`);
});

test("an unclosed frontmatter block is refused instead of being rewritten", () => {
  assert.equal(refused("---\nname: demo\nbody without a close\n"), "frontmatter-not-closed");
  // `---` with no trailing newline is an open fence without a close, not "no frontmatter".
  assert.equal(refused("---"), "frontmatter-not-closed");
  assert.equal(refused("---   "), "frontmatter-not-closed");
});

test("a nested key with the same name is left alone; the top-level key is inserted", () => {
  const source = "---\nname: demo\nmeta:\n  disable-model-invocation: true\n---\nbody\n";
  const result = toggled(source);
  assert.equal(result.hadKey, false);
  assert.equal(result.content.includes(`\n${KEY}: true\n`), true);
  assert.equal(result.content.includes("  disable-model-invocation: true"), true);
});
