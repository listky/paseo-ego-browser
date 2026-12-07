import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import fileSystem from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { bootstrap, discoverBrowser } from "./bootstrap.mjs";
import { Control } from "./protocol.mjs";
import { RuntimeError, publicError } from "./errors.mjs";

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

async function endpointReadFixture(t, readEndpoint) {
  const root = await mkdtemp(join(tmpdir(), "paseo-ego-busy-port-test-"));
  const endpointPath = join(root, "profile", "DevToolsActivePort");
  const originalReadFile = fileSystem.readFile;
  const mockedRead = t.mock.method(fileSystem, "readFile", (path, ...args) =>
    path === endpointPath
      ? readEndpoint(() => originalReadFile(path, ...args))
      : originalReadFile(path, ...args),
  );
  syncBuiltinESMExports();
  t.after(async () => {
    mockedRead.mock.restore();
    syncBuiltinESMExports();
    await rm(root, { recursive: true, force: true });
  });
  return {
    dataRoot: root,
    browserExecutable: join(root, "missing-browser.exe"),
  };
}

test("a temporarily busy DevToolsActivePort file is retried before startup continues", async (t) => {
  let attempts = 0;
  const payload = await endpointReadFixture(t, async (read) => {
    if (++attempts === 1)
      throw Object.assign(new Error("Chrome is writing its endpoint"), {
        code: "EBUSY",
      });
    return read();
  });
  await assert.rejects(bootstrap(payload, new Control()), {
    code: "BROWSER_NOT_FOUND",
  });
  assert.equal(attempts, 2);
});

test("busy endpoint retries remain bounded by the existing startup deadline", async (t) => {
  let attempts = 0;
  const control = new Control();
  const reason = Object.assign(new Error("Original startup deadline"), {
    code: "OPERATION_TIMEOUT",
  });
  let timer;
  const payload = await endpointReadFixture(t, async () => {
    if (++attempts === 1) timer = setTimeout(() => control.revoke(reason), 30);
    throw Object.assign(new Error("Endpoint remains busy"), { code: "EBUSY" });
  });
  try {
    await assert.rejects(
      bootstrap(payload, control),
      (error) => error === reason,
    );
    assert.equal(attempts, 1);
  } finally {
    clearTimeout(timer);
  }
});

test("a busy stopped profile reports preflight timeout details on the original reason", async (t) => {
  const control = new Control();
  const reason = new RuntimeError(
    "OPERATION_TIMEOUT",
    "Startup deadline reached.",
  );
  let timer;
  const payload = await endpointReadFixture(t, async () => {
    timer ??= setTimeout(() => control.revoke(reason), 30);
    throw Object.assign(new Error("Old endpoint remains busy"), {
      code: "EBUSY",
    });
  });
  const exited = spawnSync(process.execPath, ["-e", ""], { windowsHide: true });
  assert.equal(exited.status, 0);
  await writeFile(
    join(payload.dataRoot, "browser.json"),
    JSON.stringify({
      pid: exited.pid,
      profileDir: join(payload.dataRoot, "profile"),
      executable: process.execPath,
      generation: "old-generation",
    }),
  );
  try {
    await assert.rejects(
      bootstrap(payload, control),
      (error) => error === reason,
    );
    assert.equal(control.actionState, "not_started");
    assert.equal(publicError(control.reason).code, "OPERATION_TIMEOUT");
    assert.match(
      publicError(control.reason).message,
      /checking the profile before launch/u,
    );
    assert.match(reason.message, /DevToolsActivePort: EBUSY; busy reads: 1/u);
    assert.ok(!reason.message.includes(payload.dataRoot));
  } finally {
    clearTimeout(timer);
  }
});

test("a launched browser endpoint timeout reports its stage and process state", async (t) => {
  const control = new Control();
  const reason = new RuntimeError(
    "OPERATION_TIMEOUT",
    "Startup deadline reached.",
  );
  const payload = await endpointReadFixture(t, (read) => read());
  payload.browserExecutable = process.execPath;
  let timer;
  const mockedSpawn = t.mock.method(childProcess, "spawn", () => {
    const child = new EventEmitter();
    child.pid = process.pid;
    child.unref = () => {};
    setImmediate(() => {
      child.emit("spawn");
      timer = setTimeout(() => control.revoke(reason), 30);
    });
    return child;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      bootstrap(payload, control),
      (error) => error === reason,
    );
    assert.equal(control.actionState, "unknown");
    assert.equal(publicError(control.reason).code, "OPERATION_TIMEOUT");
    assert.match(reason.message, /waiting for the launched browser endpoint/u);
    assert.match(reason.message, /DevToolsActivePort: missing/u);
    assert.match(reason.message, /browser process alive: true/u);
    assert.ok(!reason.message.includes(payload.dataRoot));
  } finally {
    clearTimeout(timer);
    mockedSpawn.mock.restore();
    syncBuiltinESMExports();
  }
});

for (const code of ["EACCES", "EPERM"]) {
  test(`endpoint ${code} remains an error instead of being retried`, async (t) => {
    let attempts = 0;
    const permissionError = Object.assign(new Error("Endpoint access denied"), {
      code,
    });
    const payload = await endpointReadFixture(t, async () => {
      attempts++;
      throw permissionError;
    });
    await assert.rejects(
      bootstrap(payload, new Control()),
      (error) => error === permissionError,
    );
    assert.equal(attempts, 1);
  });
}
