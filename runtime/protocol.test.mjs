import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { serve } from "./protocol.mjs";

function harness() {
  const input = new PassThrough();
  const output = new PassThrough();
  const messages = [];
  let buffer = "";
  output.on("data", (chunk) => {
    buffer += chunk.toString();
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      messages.push(JSON.parse(buffer.slice(0, end)));
      buffer = buffer.slice(end + 1);
    }
  });
  return {
    input,
    output,
    messages,
    send: (message) => input.write(`${JSON.stringify(message)}\n`),
  };
}
const run = {
  v: 1,
  type: "run",
  requestId: "request",
  nonce: "nonce",
  payload: { timeoutMs: 500 },
};

test("worker waits for grant and reports one canceled result after stdin closes", async () => {
  const io = harness();
  let calls = 0;
  const serving = serve(async (_payload, control) => {
    calls++;
    await new Promise((resolve, reject) =>
      control.abort.signal.addEventListener(
        "abort",
        () => reject(control.reason),
        { once: true },
      ),
    );
  }, io);
  assert.equal(calls, 0);
  assert.equal(io.messages[0].type, "ready");
  io.send(run);
  io.input.end();
  await serving;
  assert.equal(calls, 1);
  assert.equal(io.messages.filter((item) => item.type === "result").length, 1);
  assert.equal(io.messages.at(-1).error.code, "CANCELED");
});

test("bootstrap grant survives parent stdin EOF but remains bounded", async () => {
  const io = harness();
  const serving = serve(
    async (_payload, control) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      control.assert();
      return { launched: true };
    },
    { ...io, bootstrap: true },
  );
  io.send(run);
  io.input.end();
  await serving;
  assert.equal(io.messages.at(-1).ok, true);
});

test("duplicate run never invokes a second operation", async () => {
  const io = harness();
  let calls = 0;
  const serving = serve(async (_payload, control) => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 10));
    control.assert();
  }, io);
  io.send(run);
  io.send(run);
  await serving;
  assert.equal(calls, 1);
  assert.equal(io.messages.at(-1).error.code, "PROTOCOL_INVALID");
});

test("closing before grant starts no operation", async () => {
  const io = harness();
  let calls = 0;
  const serving = serve(async () => {
    calls++;
  }, io);
  io.input.end();
  await serving;
  assert.equal(calls, 0);
  assert.deepEqual(
    io.messages.map((item) => item.type),
    ["ready"],
  );
});

test("a successful read is completed even though it dispatched no mutation", async () => {
  const io = harness();
  const serving = serve(async () => ({ title: "Observed" }), io);
  io.send(run);
  await serving;
  assert.equal(io.messages.at(-1).actionState, "completed");
  assert.equal(io.messages.at(-1).data.title, "Observed");
});
