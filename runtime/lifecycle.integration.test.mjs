import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, access } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const directory = fileURLToPath(new URL(".", import.meta.url));

function launch(entry, { discardResult = false } = {}) {
  const identity = randomUUID();
  const child = spawn(
    process.execPath,
    [join(directory, `${entry}.mjs`), "--identity", identity],
    { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
  );
  let buffer = "";
  let stderr = "";
  let readyResolve;
  let resultResolve;
  const ready = new Promise((resolve) => {
    readyResolve = resolve;
  });
  const result = new Promise((resolve) => {
    resultResolve = resolve;
  });
  const exit = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code));
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (message.type === "ready") {
        assert.equal(message.identity, identity);
        assert.equal(message.pid, child.pid);
        readyResolve(message);
      }
      if (message.type === "result" && !discardResult) resultResolve(message);
    }
  });
  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  return { child, ready, result, exit, send, stderr: () => stderr };
}

async function runWorker(browser, operation, options = {}) {
  const worker = launch("worker", options);
  await worker.ready;
  worker.send({
    v: 1,
    type: "run",
    requestId: randomUUID(),
    nonce: randomUUID(),
    payload: { browser, operation, timeoutMs: 10_000 },
  });
  if (options.discardResult) {
    assert.equal(await worker.exit, 0, worker.stderr());
    return undefined;
  }
  const result = await worker.result;
  assert.equal(await worker.exit, 0, worker.stderr());
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.data;
}

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

async function closeBrowser(identity) {
  if (!identity || !processAlive(identity.pid)) return;
  await new Promise((resolve, reject) => {
    const socket = new WebSocket(identity.wsUrl);
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error("Test browser cleanup timed out."));
    }, 5000);
    socket.onopen = () =>
      socket.send(JSON.stringify({ id: 1, method: "Browser.close" }));
    socket.onclose = () => {
      clearTimeout(timer);
      resolve();
    };
    socket.onerror = () => {
      clearTimeout(timer);
      reject(new Error("Test browser cleanup connection failed."));
    };
  });
  for (let count = 0; count < 50 && processAlive(identity.pid); count++)
    await delay(100);
  assert.equal(processAlive(identity.pid), false, "Test browser did not stop.");
}

test(
  "real runtime lifecycle: grant, canceled startup and lost creation output",
  {
    skip: process.env.PASEO_EGO_INTEGRATION !== "1",
    timeout: 90_000,
  },
  async (suite) => {
    const root = await mkdtemp(join(tmpdir(), "paseo-ego-runtime-lifecycle-"));
    let browser;
    try {
      await suite.test(
        "EOF before startup grant creates no browser",
        async () => {
          const worker = launch("bootstrap");
          await worker.ready;
          worker.child.stdin.end();
          assert.equal(await worker.exit, 0);
          await assert.rejects(access(join(root, "browser.json")));
        },
      );
      await suite.test(
        "a canceled caller cannot kill or redirect an already granted cold startup",
        async () => {
          const worker = launch("bootstrap");
          await worker.ready;
          const requestId = randomUUID();
          const nonce = randomUUID();
          worker.send({
            v: 1,
            type: "run",
            requestId,
            nonce,
            payload: { dataRoot: root, timeoutMs: 30_000 },
          });
          worker.send({ v: 1, type: "cancel", requestId, nonce });
          worker.child.stdin.end(); // Bootstrap alone is allowed to finish after parent EOF.
          const result = await worker.result;
          assert.equal(await worker.exit, 0, worker.stderr());
          assert.equal(result.ok, true, JSON.stringify(result));
          browser = JSON.parse(
            await readFile(join(root, "browser.json"), "utf8"),
          );
          assert.equal(browser.browserId, result.data.browserId);
          assert.equal(processAlive(browser.pid), true);
          const { targets } = await runWorker(browser, { type: "targets" });
          assert.ok(targets.length >= 1);
          assert.ok(
            targets.every((target) => target.url === "about:blank"),
            "Canceled startup must not navigate a business URL.",
          );
        },
      );
      await suite.test(
        "a second bootstrap reuses the same provable browser identity",
        async () => {
          const worker = launch("bootstrap");
          await worker.ready;
          worker.send({
            v: 1,
            type: "run",
            requestId: randomUUID(),
            nonce: randomUUID(),
            payload: { dataRoot: root, timeoutMs: 10_000 },
          });
          const result = await worker.result;
          assert.equal(await worker.exit, 0);
          assert.equal(result.ok, true, JSON.stringify(result));
          assert.equal(result.data.pid, browser.pid);
          assert.equal(result.data.browserId, browser.browserId);
          assert.equal(result.data.generation, browser.generation);
        },
      );
      await suite.test(
        "a lost create result is recoverable only by its exact recorded nonce",
        async () => {
          const nonce = randomUUID();
          // The controller intentionally receives no creation result, as after lost stdout.
          await runWorker(
            browser,
            { type: "create", nonce },
            { discardResult: true },
          );
          const first = await runWorker(browser, { type: "targets" });
          const recovered = first.targets.filter(
            (target) => target.url === `about:blank#paseo-init-${nonce}`,
          );
          assert.equal(recovered.length, 1);
          const second = await runWorker(browser, { type: "targets" });
          assert.equal(
            second.targets.filter(
              (target) => target.url === `about:blank#paseo-init-${nonce}`,
            ).length,
            1,
          );
          assert.equal(
            second.targets.find(
              (target) => target.targetId === recovered[0].targetId,
            ).url,
            recovered[0].url,
          );
          assert.equal(
            processAlive(browser.pid),
            true,
            "Short worker exits must preserve the browser.",
          );
        },
      );
    } finally {
      if (!browser) {
        try {
          browser = JSON.parse(
            await readFile(join(root, "browser.json"), "utf8"),
          );
        } catch {
          /* Startup failed before identity commit. */
        }
      }
      await closeBrowser(browser);
      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      });
    }
  },
);
