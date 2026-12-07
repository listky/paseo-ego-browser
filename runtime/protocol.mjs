import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { RuntimeError, publicError } from "./errors.mjs";

export class Control {
  revoked = false;
  actionState = "not_started";
  reason;
  abort = new AbortController();
  cleanup = { inputReleased: true };
  deadline = Infinity;
  assert() {
    if (this.revoked) throw this.reason;
  }
  revoke(reason = new RuntimeError("CANCELED", "Browser operation canceled.")) {
    if (this.revoked) return;
    this.revoked = true;
    this.reason = reason;
    this.abort.abort(reason);
  }
  dispatched() {
    this.assert();
    this.actionState = "unknown";
  }
  completed() {
    this.assert();
    this.actionState = "completed";
  }
}

/** One grant, one result. The input stays open for cancellation during execution. */
export async function serve(
  execute,
  { bootstrap = false, input = process.stdin, output = process.stdout } = {},
) {
  const identityIndex = process.argv.indexOf("--identity");
  const identity =
    identityIndex >= 0 ? process.argv[identityIndex + 1] : randomUUID();
  if (!identity || !/^[A-Za-z0-9_-]{1,256}$/.test(identity))
    throw new Error("Invalid process identity.");
  const write = (message) =>
    new Promise((resolve, reject) => {
      output.write(`${JSON.stringify(message)}\n`, (error) =>
        error ? reject(error) : resolve(),
      );
    });
  const control = new Control();
  let request;
  let finished = false;
  let buffer = "";
  let timer;
  const decoder = new StringDecoder("utf8");
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });
  const finish = async (result) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    if (request) {
      const message = {
        v: 1,
        type: "result",
        requestId: request.requestId,
        nonce: request.nonce,
        ...result,
        cleanup: control.cleanup,
      };
      try {
        await write(message);
      } catch {
        /* Parent has gone; browser actions are already stopped. */
      }
    }
    input.off("data", onData);
    input.off("end", onEnd);
    input.off("error", onEnd);
    input.pause();
    resolveDone();
  };
  const rejectProtocol = (message) => {
    const error = new RuntimeError("PROTOCOL_INVALID", message);
    control.revoke(error);
    if (!request)
      void finish({
        ok: false,
        actionState: "not_started",
        error: publicError(error),
      });
  };
  const accept = (line) => {
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      rejectProtocol("Malformed JSON protocol message.");
      return;
    }
    if (value?.v !== 1) {
      rejectProtocol("Unsupported protocol version.");
      return;
    }
    if (
      value.type === "cancel" &&
      request &&
      value.requestId === request.requestId &&
      value.nonce === request.nonce
    ) {
      if (!bootstrap) control.revoke();
      return;
    }
    if (
      value.type !== "run" ||
      request ||
      typeof value.requestId !== "string" ||
      typeof value.nonce !== "string" ||
      !/^[A-Za-z0-9_-]{1,256}$/.test(value.requestId) ||
      !/^[A-Za-z0-9_-]{1,256}$/.test(value.nonce) ||
      !value.payload ||
      typeof value.payload !== "object"
    ) {
      rejectProtocol(
        "Expected one valid run grant or matching cancel message.",
      );
      return;
    }
    request = value;
    const timeout = Math.min(
      60_000,
      Math.max(100, Number(value.payload.timeoutMs) || 30_000),
    );
    control.deadline = performance.now() + timeout;
    timer = setTimeout(
      () =>
        control.revoke(
          new RuntimeError(
            "OPERATION_TIMEOUT",
            "Browser operation exceeded its deadline.",
          ),
        ),
      timeout,
    );
    void (async () => {
      try {
        const data = await execute(value.payload, control);
        control.assert();
        // Completion describes the requested operation, including observations.
        // Before this point a canceled read still has no dispatched mutation.
        if (control.actionState === "not_started") control.completed();
        await finish({ ok: true, actionState: control.actionState, data });
      } catch (error) {
        await finish({
          ok: false,
          actionState: control.actionState,
          error: publicError(control.revoked ? control.reason : error),
        });
      }
    })();
  };
  function onData(chunk) {
    if (finished) return;
    buffer += decoder.write(
      Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk),
    );
    if (Buffer.byteLength(buffer) > 1_048_576) {
      rejectProtocol("Input exceeds protocol limit.");
      return;
    }
    let end;
    while ((end = buffer.indexOf("\n")) !== -1 && !finished) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (line) accept(line);
    }
  }
  function onEnd() {
    if (!request) {
      void finish({});
      return;
    }
    if (!bootstrap)
      control.revoke(new RuntimeError("CANCELED", "Controller disconnected."));
  }
  input.on("data", onData);
  input.once("end", onEnd);
  input.once("error", onEnd);
  output.on("error", () => {
    if (!bootstrap)
      control.revoke(
        new RuntimeError("CANCELED", "Controller output disconnected."),
      );
  });
  await write({
    v: 1,
    type: "ready",
    pid: process.pid,
    identity,
    runtimeVersion: "1",
  });
  input.resume();
  await done;
}
