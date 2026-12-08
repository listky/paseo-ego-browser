import test from "node:test";
import assert from "node:assert/strict";
import { navigatePage } from "./navigation.mjs";
import { Control } from "./protocol.mjs";

function harness({
  eventName = "DOMContentLoaded",
  eventFrame = "main",
  eventSession = "session",
  readyState = "interactive",
  domContentLoadedEventStart = 1,
  commit = true,
  sameDocument = false,
  onEvaluate,
} = {}) {
  const listeners = new Set();
  let navigations = 0;
  let frame = { id: "main", loaderId: "old" };
  let url = "https://example.test/old";
  const requests = [];
  const cdp = {
    fixedSession: async () => "session",
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async call(method, params, session, options) {
      requests.push({ method, options });
      if (method === "Page.setLifecycleEventsEnabled") return {};
      if (method === "Page.navigate") {
        navigations++;
        if (commit) {
          if (!sameDocument) frame = { id: "main", loaderId: "target" };
          url = params.url;
        }
        if (eventName)
          for (const listener of listeners)
            listener({
              sessionId: eventSession,
              method: "Page.lifecycleEvent",
              params: {
                frameId: eventFrame,
                loaderId: "target",
                name: eventName,
              },
            });
        return {
          frameId: "main",
          ...(sameDocument ? {} : { loaderId: "target" }),
        };
      }
      if (method === "Page.getFrameTree") return { frameTree: { frame } };
      if (method === "Runtime.evaluate") {
        onEvaluate?.({
          replaceFrame: (value) => {
            frame = value;
          },
        });
        return {
          result: { value: { readyState, url, domContentLoadedEventStart } },
        };
      }
      throw new Error(`Unexpected CDP method: ${method}`);
    },
  };
  return { cdp, navigations: () => navigations, listeners, requests };
}

const operation = { url: "https://example.test/search?q=listky" };
function controlWithBudget(milliseconds = 200) {
  const control = new Control();
  control.deadline = performance.now() + milliseconds;
  return control;
}

test("default navigation returns available content while an external resource prevents load", async () => {
  const fixture = harness();
  const control = controlWithBudget();
  const timer = setTimeout(() => control.revoke(), 200);
  try {
    const navigation = await navigatePage(fixture.cdp, operation, control);
    assert.equal(navigation.status, "ready");
    assert.equal(navigation.waitUntil, "domcontentloaded");
    assert.equal(navigation.committed, true);
    assert.equal(fixture.navigations(), 1);
    assert.equal(control.actionState, "completed");
  } finally {
    clearTimeout(timer);
  }
});

test("missed lifecycle events fall back to the requested document's readyState", async () => {
  const fixture = harness({ eventName: null });
  const control = controlWithBudget();
  const navigation = await navigatePage(fixture.cdp, operation, control);
  assert.equal(navigation.status, "ready");
  assert.equal(navigation.committed, true);
  assert.equal(fixture.navigations(), 1);
  assert.equal(fixture.listeners.size, 0);
});

test("explicit load remains strict and its timeout preserves the committed navigation", async () => {
  const fixture = harness();
  const control = controlWithBudget();
  const navigation = await navigatePage(
    fixture.cdp,
    { ...operation, waitUntil: "load" },
    control,
  );
  assert.equal(navigation.status, "timed_out");
  assert.equal(navigation.waitUntil, "load");
  assert.equal(navigation.committed, true);
  assert.ok(navigation.timeoutMs > 0 && navigation.timeoutMs <= 160);
  assert.equal(control.actionState, "completed");
  assert.equal(control.revoked, false);
  assert.equal(fixture.navigations(), 1);
  assert.ok(
    control.deadline > performance.now(),
    "Observation must retain a deadline budget.",
  );
});

test("explicit load accepts complete readyState even without lifecycle events", async () => {
  const fixture = harness({ eventName: null, readyState: "complete" });
  const navigation = await navigatePage(
    fixture.cdp,
    { ...operation, waitUntil: "load" },
    controlWithBudget(),
  );
  assert.equal(navigation.status, "ready");
  assert.equal(navigation.committed, true);
});

for (const mismatch of [{ eventFrame: "child" }, { eventSession: "other" }]) {
  test(`lifecycle events from ${mismatch.eventFrame ? "a child frame" : "another session"} cannot satisfy readiness`, async () => {
    const fixture = harness({ ...mismatch, readyState: "loading" });
    const navigation = await navigatePage(
      fixture.cdp,
      operation,
      controlWithBudget(),
    );
    assert.equal(navigation.status, "timed_out");
    assert.equal(navigation.committed, true);
  });
}

test("old complete content cannot complete a navigation that has not committed", async () => {
  const fixture = harness({ commit: false, readyState: "complete" });
  const control = controlWithBudget();
  const navigation = await navigatePage(fixture.cdp, operation, control);
  assert.equal(navigation.status, "timed_out");
  assert.equal(navigation.committed, false);
  assert.equal(control.actionState, "unknown");
  assert.equal(fixture.navigations(), 1);
  assert.equal(
    fixture.requests.some((request) => request.method === "Runtime.evaluate"),
    false,
  );
});

test("document replacement during readiness evaluation cannot satisfy the original navigation", async () => {
  const fixture = harness({
    eventName: null,
    readyState: "complete",
    onEvaluate: ({ replaceFrame }) =>
      replaceFrame({ id: "main", loaderId: "unrelated" }),
  });
  const navigation = await navigatePage(
    fixture.cdp,
    operation,
    controlWithBudget(),
  );
  assert.equal(navigation.status, "timed_out");
  assert.equal(navigation.committed, true);
  assert.equal(fixture.navigations(), 1);
});

test("same-document navigation confirms the requested URL before completion", async () => {
  const fixture = harness({ sameDocument: true, eventName: null });
  const navigation = await navigatePage(
    fixture.cdp,
    { url: "https://example.test/old#section" },
    controlWithBudget(),
  );
  assert.equal(navigation.status, "ready");
  assert.equal(navigation.committed, true);
  assert.equal(fixture.navigations(), 1);
});

test("same-document navigation does not accept an unchanged URL", async () => {
  const fixture = harness({ sameDocument: true, commit: false });
  const navigation = await navigatePage(
    fixture.cdp,
    operation,
    controlWithBudget(),
  );
  assert.equal(navigation.status, "timed_out");
  assert.equal(navigation.committed, false);
});

test("cancellation during observation preserves a confirmed commit without replay", async () => {
  const control = controlWithBudget();
  const fixture = harness({
    eventName: null,
    onEvaluate: () => control.revoke(),
  });
  await assert.rejects(navigatePage(fixture.cdp, operation, control), {
    code: "CANCELED",
  });
  assert.equal(control.actionState, "completed");
  assert.equal(fixture.navigations(), 1);
  assert.equal(fixture.listeners.size, 0);
});

test("a stalled navigation reply returns an unconfirmed timeout before overall cancellation", async () => {
  const fixture = harness();
  const call = fixture.cdp.call;
  fixture.cdp.call = async (method, params, session, options) => {
    const response = await call(method, params, session, options);
    if (method === "Page.navigate") {
      assert.ok(options.timeoutMs > 0 && options.timeoutMs <= 160);
      await new Promise((resolve) =>
        setTimeout(resolve, options.timeoutMs + 1),
      );
      throw Object.assign(new Error("Navigation command timed out"), {
        code: "OPERATION_TIMEOUT",
      });
    }
    return response;
  };
  const control = controlWithBudget();
  const navigation = await navigatePage(fixture.cdp, operation, control);
  assert.equal(navigation.status, "timed_out");
  assert.equal(navigation.committed, false);
  assert.equal(control.actionState, "unknown");
  assert.equal(control.revoked, false);
  assert.equal(fixture.navigations(), 1);
});

test("invalid navigation inputs fail before dispatch", async () => {
  for (const invalid of [
    { url: "javascript:alert(1)" },
    { ...operation, waitUntil: "networkidle" },
  ]) {
    const fixture = harness();
    const control = controlWithBudget();
    await assert.rejects(navigatePage(fixture.cdp, invalid, control), {
      code: "INVALID_INPUT",
    });
    assert.equal(fixture.navigations(), 0);
    assert.equal(control.actionState, "not_started");
  }
});

test("a transient destroyed execution context retries only the readiness read", async () => {
  const fixture = harness({ eventName: null });
  const call = fixture.cdp.call;
  let evaluations = 0;
  fixture.cdp.call = async (method, ...args) => {
    if (method === "Runtime.evaluate" && evaluations++ === 0)
      throw Object.assign(new Error("Execution context was destroyed."), {
        code: "CDP_ERROR",
      });
    return call(method, ...args);
  };
  const navigation = await navigatePage(
    fixture.cdp,
    operation,
    controlWithBudget(),
  );
  assert.equal(navigation.status, "ready");
  assert.equal(navigation.committed, true);
  assert.equal(evaluations, 2);
  assert.equal(fixture.navigations(), 1);
});

test("a stalled readyState read preserves the confirmed commit and remaining snapshot budget", async () => {
  const fixture = harness({ eventName: null });
  const call = fixture.cdp.call;
  fixture.cdp.call = async (method, params, session, options) => {
    if (method === "Runtime.evaluate") {
      assert.ok(options.timeoutMs > 0 && options.timeoutMs <= 160);
      await new Promise((resolve) =>
        setTimeout(resolve, options.timeoutMs + 1),
      );
      throw Object.assign(new Error("Browser command timed out"), {
        code: "OPERATION_TIMEOUT",
      });
    }
    return call(method, params, session, options);
  };
  const control = controlWithBudget();
  const navigation = await navigatePage(fixture.cdp, operation, control);
  assert.equal(navigation.status, "timed_out");
  assert.equal(navigation.committed, true);
  assert.equal(control.actionState, "completed");
  assert.equal(control.revoked, false);
  assert.equal(fixture.navigations(), 1);
});

test("a navigation CDP timer firing a fraction before the readiness deadline retains its timeout result", async (t) => {
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const fixture = harness({ eventName: null });
  const call = fixture.cdp.call;
  const control = controlWithBudget();
  const readinessDeadline = now + 160;
  let timedOutReads = 0;
  fixture.cdp.call = async (method, params, session, options) => {
    if (method === "Runtime.evaluate") {
      assert.equal(options.timeoutMs, 160);
      // Node's millisecond timer and performance.now() need not cross the
      // deadline at the same instant. The allocated CDP timer is authoritative.
      now = readinessDeadline - 0.25;
      timedOutReads++;
      throw Object.assign(new Error("Browser command timed out"), {
        code: "OPERATION_TIMEOUT",
      });
    }
    return call(method, params, session, options);
  };
  const navigation = await navigatePage(fixture.cdp, operation, control);
  assert.equal(performance.now(), readinessDeadline - 0.25);
  assert.equal(navigation.status, "timed_out");
  assert.equal(navigation.committed, true);
  assert.equal(control.actionState, "completed");
  assert.equal(control.revoked, false);
  assert.ok(control.deadline > performance.now());
  assert.equal(timedOutReads, 1);
  assert.equal(fixture.navigations(), 1);
  assert.equal(fixture.listeners.size, 0);
});

test("an unrelated browser error is not relabeled as a navigation timeout", async () => {
  const fixture = harness({ eventName: null });
  const call = fixture.cdp.call;
  fixture.cdp.call = async (method, ...args) => {
    if (method === "Runtime.evaluate")
      throw Object.assign(new Error("Browser connection closed"), {
        code: "BROWSER_UNAVAILABLE",
      });
    return call(method, ...args);
  };
  const control = controlWithBudget();
  await assert.rejects(navigatePage(fixture.cdp, operation, control), {
    code: "BROWSER_UNAVAILABLE",
  });
  assert.equal(control.actionState, "completed");
  assert.equal(fixture.navigations(), 1);
});

test("interactive with a deferred script still pending does not satisfy DOMContentLoaded", async () => {
  const fixture = harness({ eventName: null, domContentLoadedEventStart: 0 });
  const navigation = await navigatePage(
    fixture.cdp,
    operation,
    controlWithBudget(),
  );
  assert.equal(navigation.status, "timed_out");
  assert.equal(navigation.committed, true);
  assert.equal(fixture.navigations(), 1);
});

test("the readyState fallback waits until deferred scripts have allowed DOMContentLoaded", async () => {
  const fixture = harness({ eventName: null, domContentLoadedEventStart: 0 });
  const call = fixture.cdp.call;
  let evaluations = 0;
  fixture.cdp.call = async (method, ...args) => {
    const response = await call(method, ...args);
    if (method === "Runtime.evaluate" && ++evaluations > 1)
      response.result.value.domContentLoadedEventStart = 50;
    return response;
  };
  const navigation = await navigatePage(
    fixture.cdp,
    operation,
    controlWithBudget(),
  );
  assert.equal(navigation.status, "ready");
  assert.equal(evaluations, 2);
  assert.equal(fixture.navigations(), 1);
});

test("timeout before dispatch retains not_started instead of reporting a completed navigation", async () => {
  const fixture = harness();
  fixture.cdp.call = async (method, params, session, options) => {
    assert.equal(method, "Page.getFrameTree");
    await new Promise((resolve) => setTimeout(resolve, options.timeoutMs + 1));
    throw Object.assign(new Error("Browser command timed out"), {
      code: "OPERATION_TIMEOUT",
    });
  };
  const control = controlWithBudget();
  await assert.rejects(navigatePage(fixture.cdp, operation, control), {
    code: "OPERATION_TIMEOUT",
  });
  assert.equal(control.actionState, "not_started");
  assert.equal(fixture.navigations(), 0);
});
