import test from "node:test";
import assert from "node:assert/strict";
import { connectBrowser, validateEndpoint } from "./cdp.mjs";
import { Control } from "./protocol.mjs";

class FakeSocket extends EventTarget {
  static last;
  readyState = 0;
  sent = [];
  constructor() {
    super();
    FakeSocket.last = this;
    queueMicrotask(() => {
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    });
  }
  send(raw) {
    const message = JSON.parse(raw);
    this.sent.push(message);
    let result = {};
    if (message.method === "Target.getTargetInfo")
      result = { targetInfo: { targetId: "owned", type: "page" } };
    if (message.method === "Target.attachToTarget")
      result = { sessionId: "session-owned" };
    if (message.method === "Input.insertText") return;
    queueMicrotask(() =>
      this.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({ id: message.id, result }),
        }),
      ),
    );
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
}
const browser = {
  wsUrl: "ws://127.0.0.1:9222/devtools/browser/browser-id",
  browserId: "browser-id",
  generation: "generation",
};

test("fixed-target transport rejects other pages and foreign CDP sessions before sending", async () => {
  const control = new Control();
  const cdp = await connectBrowser(browser, control, {
    targetId: "owned",
    WebSocketClass: FakeSocket,
  });
  try {
    await cdp.fixedSession();
    const count = FakeSocket.last.sent.length;
    assert.throws(
      () =>
        cdp.call("Target.attachToTarget", { targetId: "other", flatten: true }),
      /fixed page/,
    );
    assert.throws(
      () => cdp.call("Runtime.evaluate", {}, "foreign-session"),
      /outside/,
    );
    assert.equal(FakeSocket.last.sent.length, count);
  } finally {
    cdp.close();
  }
});

test("cancellation rejects in-flight work and blocks every later normal dispatch", async () => {
  const control = new Control();
  const cdp = await connectBrowser(browser, control, {
    targetId: "owned",
    WebSocketClass: FakeSocket,
  });
  try {
    const session = await cdp.fixedSession();
    const pending = cdp.call("Input.insertText", { text: "private" }, session);
    control.revoke();
    await assert.rejects(pending, /canceled/);
    const count = FakeSocket.last.sent.length;
    assert.throws(
      () => cdp.call("Input.insertText", { text: "later" }, session),
      /canceled/,
    );
    assert.equal(FakeSocket.last.sent.length, count);
    await cdp.call(
      "Input.dispatchKeyEvent",
      { type: "keyUp", key: "Enter" },
      session,
      { cleanup: true },
    );
    assert.throws(
      () => cdp.call("Runtime.evaluate", {}, session, { cleanup: true }),
      /Invalid cancellation/,
    );
  } finally {
    cdp.close();
  }
});

test("endpoint cannot switch to remote host or another browser identity", () => {
  for (const endpoint of [
    "ws://example.com:9222/devtools/browser/browser-id",
    "ws://127.0.0.1:9222/devtools/browser/other",
    "ws://user:pass@127.0.0.1:9222/devtools/browser/browser-id",
  ]) {
    assert.throws(() => validateEndpoint(endpoint, "browser-id"));
  }
});
