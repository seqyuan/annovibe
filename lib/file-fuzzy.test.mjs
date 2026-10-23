import assert from "node:assert/strict";
import test from "node:test";

const {
  extractAtQuery,
  filterFileEntries,
  formatAtCompletion,
  isSubsequence,
} = await import("./file-fuzzy.ts");

test("detects an @ token at the start and after whitespace", () => {
  assert.deepEqual(extractAtQuery("@sam"), { start: 0, query: "sam", quoted: false });
  assert.deepEqual(extractAtQuery("look at @data/sam"), { start: 8, query: "data/sam", quoted: false });
});

test("does not trigger on emails or mid-word @", () => {
  assert.equal(extractAtQuery("foo@bar"), null);
  assert.equal(extractAtQuery("user@example.com"), null);
});

test("supports the quoted form", () => {
  assert.deepEqual(extractAtQuery('@"my dir/fi'), { start: 0, query: "my dir/fi", quoted: true });
});

test("does not trigger when the cursor is followed by more text", () => {
  assert.equal(extractAtQuery("@sam done"), null);
});

const entries = [
  { path: "data/sample.h5ad", isDir: false },
  { path: "data/sample_raw.h5ad", isDir: false },
  { path: "src/sample.ts", isDir: false },
  { path: "README.md", isDir: false },
  { path: "data", isDir: true },
];

test("ranks basename prefix matches", () => {
  const result = filterFileEntries(entries, "sample", 5);
  assert.deepEqual(new Set(result.map((entry) => entry.path)), new Set([
    "data/sample.h5ad",
    "data/sample_raw.h5ad",
    "src/sample.ts",
  ]));
});

test("an exact basename wins", () => {
  assert.equal(filterFileEntries(entries, "sample.h5ad", 5)[0].path, "data/sample.h5ad");
});

test("subsequence matching finds nested paths", () => {
  const result = filterFileEntries(entries, "rme", 5);
  assert.equal(result[0].path, "README.md");
});

test("empty query keeps the list stable", () => {
  assert.equal(filterFileEntries(entries, "", 2).length, 2);
});

test("formats plain and space-containing paths", () => {
  assert.equal(formatAtCompletion("data/sample.h5ad"), "@data/sample.h5ad ");
  assert.equal(formatAtCompletion("my dir/a.txt"), '@"my dir/a.txt" ');
});

test("subsequence helper", () => {
  assert.equal(isSubsequence("claude-sonnet-4", "csonnet"), true);
  assert.equal(isSubsequence("claude-sonnet-4", "zzz"), false);
});
