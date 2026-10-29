import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const {
  EXTERNAL_APP_OUTSIDE_MESSAGE,
  ExternalAppInputError,
  assertExternalAppPaths,
  scrubExternalAppEnv,
} = await import("./external-app-guard.ts");

test("a symlink to a file outside the project is rejected", () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "annovibe-app-")));
  const project = join(base, "project");
  const outside = join(base, "outside");
  mkdirSync(project);
  mkdirSync(outside);
  const secret = join(outside, "secret.rds");
  writeFileSync(secret, "nope");
  writeFileSync(join(project, "inside.rds"), "ok");
  const link = join(project, "data.rds");
  symlinkSync(secret, link);
  try {
    assert.throws(
      () => assertExternalAppPaths(project, link),
      (error) => {
        assert.equal(error instanceof ExternalAppInputError, true);
        assert.equal(error.status, 403);
        assert.equal(error.message, EXTERNAL_APP_OUTSIDE_MESSAGE);
        assert.equal(error.message.includes(outside), false);
        return true;
      },
    );
    const ok = assertExternalAppPaths(project, join(project, "inside.rds"));
    assert.equal(ok.filePath, realpathSync(join(project, "inside.rds")));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("scrubExternalAppEnv removes credential variables and keeps PATH", () => {
  const env = scrubExternalAppEnv(
    {
      PATH: "/usr/bin",
      HOME: "/home/me",
      R_HOME: "/usr/lib/R",
      ANNOVIBE_HOSTNAME: "box",
      ANNOVIBE_INTERNAL_TOKEN: "sekret",
      ANNOVIBE_AUTH_SECRET: "a",
      PIDEX_AUTH_SECRET: "b",
      ANNOVIBE_GATEWAY_TOKEN: "c",
      ANNOVIBE_PASSWORD: "d",
      PIDEX_PASSWORD: "e",
    },
    {
      PATH: "/usr/bin:/opt/r",
      ANNOVIBE_APP_ID: "app1",
      ANNOVIBE_INTERNAL_TOKEN: "nope",
    },
  );
  assert.equal(env.PATH, "/usr/bin:/opt/r");
  assert.equal(env.HOME, "/home/me");
  assert.equal(env.R_HOME, "/usr/lib/R");
  assert.equal(env.ANNOVIBE_HOSTNAME, "box");
  assert.equal(env.ANNOVIBE_APP_ID, "app1");
  assert.equal(Object.prototype.hasOwnProperty.call(env, "ANNOVIBE_INTERNAL_TOKEN"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(env, "ANNOVIBE_AUTH_SECRET"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(env, "PIDEX_AUTH_SECRET"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(env, "ANNOVIBE_GATEWAY_TOKEN"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(env, "ANNOVIBE_PASSWORD"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(env, "PIDEX_PASSWORD"), false);
});
