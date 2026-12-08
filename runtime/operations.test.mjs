import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import test from "node:test";
import { executeOperation } from "./operations.mjs";
import { serve } from "./protocol.mjs";

function fixture(t, { cancelObservation = false } = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const messages = [];
  const calls = [];
  const request = {
    v: 1,
    type: "run",
    requestId: "navigation",
    nonce: "once",
    payload: {
      timeoutMs: 500,
      browser: {
        wsUrl: "ws://127.0.0.1:9222/devtools/browser/browser",
        browserId: "browser",
        generation: "generation",
      },
      scope: {
        agentId: "agent",
        spaceId: "space",
        pageId: "page",
        targetId: "target",
        browserGeneration: "generation",
        controlEpoch: 0,
      },
      operation: {
        type: "navigate",
        url: "https://example.test/ready",
        waitUntil: "load",
      },
    },
  };
  const send = (message) => input.write(`${JSON.stringify(message)}\n`);
  let buffer = "";
  output.on("data", (chunk) => {
    buffer += chunk.toString();
    let end;
    while ((end = buffer.indexOf("\n")) >= 0) {
      messages.push(JSON.parse(buffer.slice(0, end)));
      buffer = buffer.slice(end + 1);
    }
  });
  class BrowserSocket extends EventTarget {
    readyState = 0;
    navigated = false;
    constructor() {
      super();
      queueMicrotask(() => {
        this.readyState = 1;
        this.dispatchEvent(new Event("open"));
      });
    }
    send(raw) {
      const command = JSON.parse(raw);
      calls.push(command.method);
      let result = {};
      switch (command.method) {
        case "Target.getTargetInfo":
          result = { targetInfo: { targetId: "target", type: "page" } };
          break;
        case "Target.attachToTarget":
          result = { sessionId: "session" };
          break;
        case "Page.getFrameTree":
          result = {
            frameTree: {
              frame: {
                id: "frame",
                loaderId: this.navigated ? "ready" : "previous",
              },
            },
          };
          break;
        case "Page.navigate":
          this.navigated = true;
          result = { frameId: "frame", loaderId: "ready" };
          break;
        case "Runtime.evaluate":
          result = {
            result: {
              value: command.params.expression.includes("readyState")
                ? {
                    readyState: "interactive",
                    url: request.payload.operation.url,
                    domContentLoadedEventStart: 1,
                  }
                : { url: request.payload.operation.url, title: "Ready" },
            },
          };
          break;
        case "DOMSnapshot.captureSnapshot":
          // A committed page can remain readable while the renderer stops
          // responding to its final, relatively expensive observation.
          if (cancelObservation)
            send({
              v: 1,
              type: "cancel",
              requestId: request.requestId,
              nonce: request.nonce,
            });
          return;
      }
      queueMicrotask(() =>
        this.dispatchEvent(
          new MessageEvent("message", {
            data: JSON.stringify({ id: command.id, result }),
          }),
        ),
      );
    }
    close() {
      this.readyState = 3;
      this.dispatchEvent(new Event("close"));
    }
  }
  const originalSocket = globalThis.WebSocket;
  globalThis.WebSocket = BrowserSocket;
  t.after(() => {
    globalThis.WebSocket = originalSocket;
  });
  return {
    calls,
    async run() {
      const serving = serve(executeOperation, { input, output });
      send(request);
      await serving;
      return messages.find((message) => message.type === "result");
    },
  };
}

test("a stalled final snapshot preserves the committed navigation and readiness timeout", async (t) => {
  const browser = fixture(t);
  const result = await browser.run();
  assert.equal(
    result.ok,
    true,
    JSON.stringify({ result, calls: browser.calls }),
  );
  assert.equal(result.actionState, "completed");
  assert.equal(result.data.navigation.status, "timed_out");
  assert.equal(result.data.navigation.committed, true);
  assert.equal(result.data.actionCompleted, true);
  assert.equal(result.data.observationError.code, "OPERATION_TIMEOUT");
  assert.equal(
    browser.calls.filter((method) => method === "Page.navigate").length,
    1,
  );
  assert.equal(browser.calls.at(-1), "DOMSnapshot.captureSnapshot");
});

test("explicit cancellation during the final snapshot still revokes browser access", async (t) => {
  const browser = fixture(t, { cancelObservation: true });
  const result = await browser.run();
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "CANCELED");
  assert.equal(result.actionState, "completed");
  assert.equal(browser.calls.at(-1), "DOMSnapshot.captureSnapshot");
});
