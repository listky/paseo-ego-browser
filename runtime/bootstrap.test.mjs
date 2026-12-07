import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { bootstrap, discoverBrowser } from "./bootstrap.mjs";
import { Control } from "./protocol.mjs";

test("explicit invalid browser path does not fall back to another installed browser", async () => {
  await assert.rejects(
    discoverBrowser("relative-browser.exe"),
    (error) => error.code === "BROWSER_NOT_FOUND",
  );
  await assert.rejects(
    discoverBrowser(join(tmpdir(), "nonexistent-paseo-browser.exe")),
    (error) => error.code === "BROWSER_NOT_FOUND",
  );
});

test("an occupied launch lock prevents starting a second browser", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-ego-lock-test-"));
  try {
    const locked = JSON.stringify({ pid: process.pid, identity: "test-owner" });
    await writeFile(join(root, "launch.lock"), locked);
    await assert.rejects(
      bootstrap({ dataRoot: root }, new Control()),
      (error) => error.code === "STATE_BUSY",
    );
    assert.equal(await readFile(join(root, "launch.lock"), "utf8"), locked);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("corrupt browser state is preserved and never treated as first launch", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-ego-state-test-"));
  try {
    await writeFile(join(root, "browser.json"), "{truncated");
    await assert.rejects(
      bootstrap({ dataRoot: root }, new Control()),
      (error) => error.code === "STATE_CORRUPT",
    );
    assert.equal(
      await readFile(join(root, "browser.json"), "utf8"),
      "{truncated",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("bootstrap cannot be pointed at the user daily-browser profile", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-ego-profile-test-"));
  try {
    await assert.rejects(
      bootstrap(
        { dataRoot: root, profileDir: join(root, "different-profile") },
        new Control(),
      ),
      (error) => error.code === "INVALID_INPUT",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a stopped browser allows a changed executable to enter new-launch validation", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-ego-switch-test-"));
  try {
    const exited = spawnSync(process.execPath, ["-e", ""], {
      windowsHide: true,
    });
    assert.equal(exited.status, 0);
    assert.throws(
      () => process.kill(exited.pid, 0),
      (error) => error.code === "ESRCH",
    );
    const oldIdentity = {
      pid: exited.pid,
      profileDir: join(root, "profile"),
      executable: join(root, "old-browser.exe"),
      generation: "old-generation",
    };
    await writeFile(join(root, "browser.json"), JSON.stringify(oldIdentity));
    await assert.rejects(
      bootstrap(
        {
          dataRoot: root,
          browserExecutable: join(root, "missing-new-browser.exe"),
        },
        new Control(),
      ),
      (error) => error.code === "BROWSER_NOT_FOUND",
    );
    assert.deepEqual(
      JSON.parse(await readFile(join(root, "browser.json"), "utf8")),
      oldIdentity,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
