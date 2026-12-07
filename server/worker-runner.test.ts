import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { WorkerRunner, type WorkerIdentity } from "./worker-runner";

const program = `
import {createInterface} from 'node:readline';
const identity = process.argv[process.argv.indexOf('--identity') + 1];
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
send({v:1,type:'ready',pid:process.pid,identity,runtimeVersion:'1'});
const input = createInterface({input:process.stdin});
let request;
input.on('line', line => {
  const message = JSON.parse(line);
  if (message.type === 'cancel' && request?.payload.mode === 'cooperative') {
    send({v:1,type:'result',requestId:request.requestId,nonce:request.nonce,ok:false,actionState:'unknown',error:{code:'CANCELED',message:'Stopped'},cleanup:{inputReleased:true}});
    process.exit(0);
  }
  if (message.type !== 'run') return;
  request = message;
  const result = {v:1,type:'result',requestId:message.requestId,nonce:message.nonce,ok:true,actionState:'completed',data:{mode:message.payload.mode,hasInjection:!!process.env.NODE_OPTIONS}};
  if (message.payload.mode === 'hang' || message.payload.mode === 'cooperative') return;
  if (message.payload.mode === 'overflow') {process.stdout.write('x'.repeat(1048577)); return;}
  if (message.payload.mode === 'wrong-id') result.requestId = 'other';
  if (message.payload.mode === 'no-result') {process.exit(0);return;}
  send(result);
  if (message.payload.mode === 'duplicate') send(result);
  setTimeout(() => process.exit(0), 10);
});
`;

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "paseo-runner-"));
  await Promise.all(
    ["worker", "bootstrap"].map((entry) =>
      writeFile(join(directory, `${entry}.mjs`), program),
    ),
  );
  const runner = new WorkerRunner({
    nodeExecutable: process.execPath,
    runtimeDirectory: directory,
    env: {
      ...process.env,
      NODE_OPTIONS: "--require definitely-does-not-exist",
    },
  });
  t.after(async () => {
    await runner.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  return runner;
}

test("grant follows registration and successful result waits for process exit", async (t) => {
  const runner = await fixture(t);
  const events: string[] = [];
  let saved: WorkerIdentity | undefined;
  const result = await runner.run(
    "worker",
    { mode: "ok" },
    {
      requestId: "owned-operation",
      onReady: async (identity) => {
        saved = identity;
        events.push("registered");
      },
      onExit: async (identity) => {
        assert.deepEqual(identity, saved);
        events.push("exited");
      },
    },
  );
  assert.deepEqual(events, ["registered", "exited"]);
  assert.equal(result.requestId, "owned-operation");
  assert.equal(result.data?.hasInjection, false);
});

test("registration failure never grants an operation", async (t) => {
  const runner = await fixture(t);
  await assert.rejects(
    runner.run(
      "worker",
      { mode: "ok" },
      {
        onReady: async () => {
          throw new Error("cannot persist process");
        },
      },
    ),
    { code: "WORKER_PROTOCOL", actionState: "not_started" },
  );
});

for (const mode of ["wrong-id", "duplicate", "no-result"]) {
  test(`rejects ${mode} protocol output`, async (t) => {
    const runner = await fixture(t);
    await assert.rejects(runner.run("worker", { mode }), {
      code: "WORKER_PROTOCOL",
    });
  });
}

test("output limit stops a runtime with an incomplete response", async (t) => {
  const runner = await fixture(t);
  await assert.rejects(runner.run("worker", { mode: "overflow" }), {
    code: "OUTPUT_LIMIT",
  });
});

test("cancellation waits for confirmed worker exit and retains unknown action state", async (t) => {
  const runner = await fixture(t);
  const abort = new AbortController();
  let exited = false;
  const result = runner.run(
    "worker",
    { mode: "hang" },
    {
      signal: abort.signal,
      onReady: async () => {
        setTimeout(() => abort.abort(), 30);
      },
      onExit: async () => {
        exited = true;
      },
    },
  );
  await assert.rejects(result, { code: "CANCELLED", actionState: "unknown" });
  assert.equal(exited, true);
});

test("already cancelled calls never launch and bootstrap ignores agent cancellation", async (t) => {
  const runner = await fixture(t);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(
    runner.run("worker", { mode: "ok" }, { signal: abort.signal }),
    { code: "CANCELLED", actionState: "not_started" },
  );
  const result = await runner.run(
    "bootstrap",
    { mode: "ok" },
    { signal: abort.signal },
  );
  assert.equal(result.ok, true);
});

test("cooperative cancellation preserves the runtime's input cleanup outcome", async (t) => {
  const runner = await fixture(t);
  const abort = new AbortController();
  const result = await runner.run(
    "worker",
    { mode: "cooperative" },
    {
      signal: abort.signal,
      onReady: async () => {
        setTimeout(() => abort.abort(), 30);
      },
    },
  );
  assert.equal(result.ok, false);
  assert.equal(result.actionState, "unknown");
  assert.equal(result.error?.code, "CANCELED");
  assert.equal(result.cleanup?.inputReleased, true);
});
