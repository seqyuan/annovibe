/**
 * 「把 SKILL.md frontmatter 里的一个布尔键打开/关掉」—— 纯函数，零 import。
 *
 * 为什么单独一层：`PATCH /api/skills` 原本是
 *
 *     updated = content.replace(/^---\r?\n/, `---\n${key}: true\n`);
 *     if (updated === content) updated = `---\n${key}: true\n---\n${content}`;
 *
 * 第二行是「本来就没有 frontmatter」的分支，但**正则失败不等于没有 frontmatter**。
 * 文件带 UTF-8 BOM（`\uFEFF---`）、或开栏那行有 trailing space（`--- `）时正则不匹配，
 * 于是给一个**已经有** frontmatter 的文件再前置一整个新块：
 *
 *     ---
 *     disable-model-invocation: true
 *     ---
 *     \uFEFF---
 *     name: demo
 *     description: ...
 *     ---
 *     <正文>
 *
 * 第一个块成为唯一的 frontmatter，原来的 `name` / `description` 变成正文 —— 技能从
 * `loadSkillsWithInstallInfo()` 的视角里失去名字与描述（`scripts/api-smoke.mjs` 的 14 号
 * 断言只检查 `name: demo` 还在文件里，所以它看不出这件事）。写坏一个用户的 SKILL.md 是
 * 不可逆的，所以这里的规则是：**定位不到就拒绝**，而不是猜。
 *
 * 六条规则：
 * 1. BOM 原样保留在文件最前面（不是正文的一部分，也不是丢掉的字符）；
 * 2. 换行风格跟随开栏那行（CRLF 文件不要被掺进 LF）；
 * 3. 键按**行首、零缩进**匹配（`key:` 在 YAML 顶层），避免误伤同名嵌套键。注意
 *    `key:#x`（冒号后没有空白）在 YAML 里是一行游离标量、不是映射项；这里认它、并把它改成
 *    真正的映射项 —— 那是"打开这个开关"的意思，不是把注释吃掉；
 * 4. 改值时**只替换值 token**，行尾注释、缩进、键名写法全部原样保留 ——
 *    `disable-model-invocation: false  # 暂时` 必须变成 `... true  # 暂时`，
 *    而不是变成 `... true`（那是在删用户写的东西）；
 * 5. 值是结构（`|` `>` `[` `{` `&` `*` `!` `%` `@` 引号）或**跨行**（`key:` 后面跟缩进行）时
 *    **拒绝，两个方向都拒绝**：改写会产出 `key: true` + 游离缩进行（非法 YAML）；删除会留下
 *    缩进正文挂到上一行去（`name: demo` + `  false` 被折成 `name: "demo false"`，静默改值）；
 * 6. 同一个键出现多次（本来就是非法 YAML）时**每一行都改写**，不留下一份旧值。
 */

const BOM = "\uFEFF";

/** 失败原因的闭集。调用方据它给不同的 409 文案，不要都叫"未闭合"。 */
export type FrontmatterToggleFailure =
  | "frontmatter-not-closed"
  | "invalid-key"
  | "value-not-scalar"
  | "mixed-line-endings";

export type FrontmatterToggleResult =
  | { ok: true; content: string; changed: boolean; hadKey: boolean; hadFrontmatter: boolean }
  | { ok: false; reason: FrontmatterToggleFailure };

/** 每一种失败都要说清"这个文件哪里不对"，因为用户只能自己去改它。 */
export const FRONTMATTER_TOGGLE_MESSAGE: Record<FrontmatterToggleFailure, string> = {
  "frontmatter-not-closed": "This SKILL.md has an unclosed YAML frontmatter block; refusing to rewrite it.",
  "invalid-key": "Refusing to toggle an invalid frontmatter key name.",
  "value-not-scalar":
    "This frontmatter key does not hold a single-line boolean value; refusing to rewrite it.",
  "mixed-line-endings":
    "This SKILL.md mixes CRLF and LF line endings inside its frontmatter; refusing to rewrite it.",
};

/** YAML 顶层键名的形状：不接受空串、空白、`:`、`#`、引号、块/流指示符。 */
const KEY_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/** `---`（允许行尾空格）单独成行。 */
const FENCE_RE = /^---[ \t]*$/;

/**
 * 值里出现这些字符时说明它不是"一个单行标量"：block scalar、flow 集合、锚点/别名、
 * 标签、指令、保留符，或引号包裹。逐行改写它们会产出非法 YAML，所以一律拒绝。
 *
 * **`"` 与 `'` 不能从这个集合里删掉**：注释判据（`splitValueParts()`）只认"空白 + `#`"，
 * 所以 `key: "a #b"` 会被切成值 `"a` + 注释 `#b"`；它能被拦住完全靠这里的引号命中。
 * 删掉引号，那个输入就会变成 `key: true #b"` —— 一个尾部残留引号的坏文件。
 */
const NON_SCALAR_RE = /[|>[{&*!%@`"']/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 把一行 `key: <value>` 拆成「冒号后的缩进 / 值 / 行尾注释」三块。
 *
 * 注释的判据只有一条：`#` 前面是空格或制表符。`key:#foo` 里的 `#` 前面是冒号，
 * 它是**值的一部分**（YAML 里注释必须由空白引入），所以扫描从下标 1 起。
 *
 * 为什么必须先拆再判：`key: # 说明` 后面跟一行 `  false` 是跨行值（注释只是聊胜于无），
 * 只看 `rest.trim() === ""` 会被注释骗过去，于是把 `key:` 改成 `key: true` 并留下游离的
 * 缩进行 —— 那正是一个非法 YAML 文件，而且是静默写出去的。
 */
interface ValueParts {
  /** 冒号后原有的空白（`key:  false` 里是两个空格）。 */
  lead: string;
  /** 去掉注释与首尾空白后的值。 */
  value: string;
  /** 注释，含它前面那段空白（原样回写，用户排版不动）。 */
  comment: string;
}

function splitValueParts(rest: string): ValueParts {
  let valueRegion = rest;
  let comment = "";
  for (let i = 1; i < rest.length; i += 1) {
    if (rest[i] !== "#") continue;
    if (rest[i - 1] !== " " && rest[i - 1] !== "\t") continue;
    // 连同注释前的那段空白一起保留。
    let start = i;
    while (start > 0 && (rest[start - 1] === " " || rest[start - 1] === "\t")) start -= 1;
    valueRegion = rest.slice(0, start);
    comment = rest.slice(start);
    break;
  }
  const lead = /^[ \t]*/.exec(valueRegion)?.[0] ?? "";
  return { lead, value: valueRegion.slice(lead.length).replace(/[ \t]+$/, ""), comment };
}

/**
 * 把值换成 `true`，保留冒号前的写法、原有缩进与行尾注释。
 * 返回 null 表示这一行的值不是单行标量（调用方据此拒绝整个操作）。
 */
function rewriteValueToken(colonPrefix: string, rest: string): string | null {
  const parts = splitValueParts(rest);
  if (NON_SCALAR_RE.test(parts.value)) return null;
  // 空值统一补一个空格，`key:` 不要写成 `key:true`。
  return `${colonPrefix}${parts.lead || " "}true${parts.comment}`;
}

export function toggleFrontmatterBoolean(
  content: string,
  key: string,
  enabled: boolean,
): FrontmatterToggleResult {
  // 键名来自代码常量；形状检查只为两件事：不能拼出坏正则，不能写出非法 YAML 行。
  // 与 `lib/safe-session-id.ts` 同一套纪律（先校验，再拼接）。
  if (!KEY_NAME_RE.test(key)) return { ok: false, reason: "invalid-key" };

  const hasBom = content.startsWith(BOM);
  const body = hasBom ? content.slice(BOM.length) : content;
  const bom = hasBom ? BOM : "";

  // 开栏：文件必须以 `---` 起头（后接换行，或整份文件就只有一个 `---`）。
  const openMatch = /^(---[ \t]*)(\r?\n)/.exec(body);
  if (!openMatch) {
    // 只有 `---` 没有换行，等于有开栏没闭栏：拒绝，不要凭空补一个闭栏。
    if (FENCE_RE.test(body)) return { ok: false, reason: "frontmatter-not-closed" };
    if (!enabled) return { ok: true, content, changed: false, hadKey: false, hadFrontmatter: false };
    // 真的没有 frontmatter：新建一个。保留 BOM 与原有换行风格（按正文里第一种换行推断）。
    const eol = body.includes("\r\n") ? "\r\n" : "\n";
    return {
      ok: true,
      content: `${bom}---${eol}${key}: true${eol}---${eol}${body}`,
      changed: true,
      hadKey: false,
      hadFrontmatter: false,
    };
  }

  const eol = openMatch[2];
  const afterOpen = body.slice(openMatch[0].length);

  // 闭栏：从开栏之后逐行找。找不到 = 结构坏了，拒绝。
  const lines = afterOpen.split(eol);
  let closeIndex = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (FENCE_RE.test(lines[i])) {
      closeIndex = i;
      break;
    }
  }
  if (closeIndex < 0) return { ok: false, reason: "frontmatter-not-closed" };

  const block = lines.slice(0, closeIndex);
  const rest = lines.slice(closeIndex);
  // 行尾可能残留一个 `\r`（开栏用 LF、正文混进 CRLF 的文件）：它既不能被 `.*` 吃掉，
  // 也不能当成键行的一部分写回去，否则同一个键会被判成"不存在"并追加出重复键。
  const keyLineRe = new RegExp(`^(${escapeRegExp(key)})([ \\t]*:)([^\\r\\n]*)(\\r)?$`);
  const keyIndexes: number[] = [];
  for (let i = 0; i < block.length; i += 1) if (keyLineRe.test(block[i])) keyIndexes.push(i);
  const hadKey = keyIndexes.length > 0;

  // 先对每一行命中做“形状体检”，**两个方向都要**：删掉 `key: |` 却留下缩进正文，
  // 和把 `key:` 改成 `key: true` 却留下缩进正文，是同一个把文件改坏的结果。
  // 混合换行（开栏 `\r\n`、块内某行以 `\n` 结尾）时该行不是独立的块元素，`keyLineRe` 跨不过去，
  // 于是 hadKey=false、块尾又被追加一行 —— 落盘就是同一个键两行（js-yaml 的 duplicated mapping
  // key）。宁可拒绝：这种文件本来就该先被整理。
  const startsWithKey = new RegExp(`^${escapeRegExp(key)}[ \\t]*:`);
  const unrecognized = block.some((line) => startsWithKey.test(line.replace(/\r/g, "")) && !keyLineRe.test(line));
  if (unrecognized) return { ok: false, reason: "mixed-line-endings" };

  const inspected = keyIndexes.map((index) => {
    const match = keyLineRe.exec(block[index])!;
    const parts = splitValueParts(match[3]);
    const nextLine = block[index + 1];
    const continuation = parts.value === "" && nextLine !== undefined && /^[ \t]+\S/.test(nextLine);
    if (continuation || NON_SCALAR_RE.test(parts.value)) return null;
    // 原样保留冒号之后的整段：重建（lead+value+comment）会经过一次解析，直接传原文不会。
    return { index, prefix: `${match[1]}${match[2]}`, rest: match[3], cr: match[4] ?? "" };
  });
  if (inspected.some((item) => item === null)) return { ok: false, reason: "value-not-scalar" };

  let nextBlock = block;
  if (enabled && hadKey) {
    const rewritten = [...block];
    for (const item of inspected) {
      const line = rewriteValueToken(item!.prefix, item!.rest);
      // 与上面 `inspected` 的体检是同一条判据、同一个入参（`splitValueParts` 是纯函数），
      // 所以这里今天不可达。留着是因为删掉它就得让"体检"成为唯一的守卫 —— 那意味着
      // 未来任何一次改写路径的改动都少一道兜底。改一边必须同时改另一边。
      if (line === null) return { ok: false, reason: "value-not-scalar" };
      rewritten[item!.index] = `${line}${item!.cr}`;
    }
    nextBlock = rewritten;
  } else if (enabled) {
    nextBlock = [...block, `${key}: true`];
  } else if (hadKey) {
    nextBlock = block.filter((_line, index) => !keyIndexes.includes(index));
  }

  const changed = nextBlock.length !== block.length || nextBlock.some((line, index) => line !== block[index]);
  if (!changed) return { ok: true, content, changed: false, hadKey, hadFrontmatter: true };

  const rebuilt = `${bom}${openMatch[1]}${eol}${nextBlock.join(eol)}` +
    `${nextBlock.length > 0 ? eol : ""}${rest.join(eol)}`;
  return { ok: true, content: rebuilt, changed: true, hadKey, hadFrontmatter: true };
}
