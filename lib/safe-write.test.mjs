import assert from "node:assert/strict";
import test from "node:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { isNewPathWithinRoots } = await import("./path-security.ts");
const { writeFileNoFollow } = await import("./safe-write.ts");
const { saveBase64Images } = await import("./image-uploads.ts");

function tree() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-nofollow-")));
  const root = join(base, "root");
  const outside = join(base, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  return { base, root, outside };
}

test("dangling symlink is not an allowed new path and writeFileNoFollow does not create the outside target", () => {
  const { base, root, outside } = tree();
  const outsideFile = join(outside, "pwned.txt");
  const link = join(root, "dangling.txt");
  symlinkSync(outsideFile, link);
  try {
    assert.equal(isNewPathWithinRoots(link, [root]), false);
    assert.throws(
      () => writeFileNoFollow(link, "owned"),
      (error) => error && error.code === "ELOOP",
    );
    assert.equal(existsSync(outsideFile), false);
    assert.equal(lstatSync(link).isSymbolicLink(), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("writeFileNoFollow does not follow a symlink whose target already exists inside the root", () => {
  const { base, root } = tree();
  const real = join(root, "real.txt");
  const alias = join(root, "alias.txt");
  writeFileSync(real, "kept");
  symlinkSync(real, alias);
  try {
    assert.throws(
      () => writeFileNoFollow(alias, "changed"),
      (error) => error && error.code === "ELOOP",
    );
    assert.equal(readFileSync(real, "utf8"), "kept");
    assert.equal(lstatSync(alias).isSymbolicLink(), true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("writeFileNoFollow creates a regular file and exclusive mode does not truncate it", () => {
  const { base, root } = tree();
  const file = join(root, "new.txt");
  try {
    writeFileNoFollow(file, "ok");
    assert.equal(readFileSync(file, "utf8"), "ok");
    assert.throws(
      () => writeFileNoFollow(file, "second", { exclusive: true }),
      (error) => error && error.code === "EEXIST",
    );
    assert.equal(readFileSync(file, "utf8"), "ok");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("a symlinked .annovibe-uploads directory is refused and not unlinked", () => {
  const { base, root, outside } = tree();
  const link = join(root, ".annovibe-uploads");
  symlinkSync(outside, link);
  try {
    assert.throws(() => saveBase64Images(root, [{
      data: Buffer.from("hi").toString("base64"),
      mimeType: "image/png",
      name: "pic.png",
    }]));
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.deepEqual(readdirSync(outside), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
