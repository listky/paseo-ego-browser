import test from "node:test";
import assert from "node:assert/strict";
import { performElementAction } from "./operations.mjs";
import { Control } from "./protocol.mjs";

function harness({
  appearsAfter = 3,
  navigation = false,
  ambiguous = false,
  onPoll,
} = {}) {
  let clicks = 0;
  let polls = 0;
  let ready = false;
  const document = { frameId: "frame", loaderId: "initial" };
  const cdp = {
    fixedSession: async () => "session",
    async call(method, params) {
      if (method === "Page.getFrameTree")
        return {
          frameTree: {
            frame: {
              id: "frame",
              loaderId: navigation && clicks ? "next" : "initial",
            },
          },
        };
      if (method === "Runtime.evaluate") {
        if (params.expression.startsWith("(() => { document.querySelectorAll("))
          return params.expression.includes('querySelectorAll("[")')
            ? { exceptionDetails: { text: "SyntaxError: Invalid selector" } }
            : { result: { value: true } };
        if (params.expression.includes('"#repositories"')) {
          polls++;
          onPoll?.();
          if (ambiguous)
            return { exceptionDetails: { text: "AMBIGUOUS_TARGET" } };
          ready = polls >= appearsAfter;
          if (!ready) return { exceptionDetails: { text: "TARGET_NOT_FOUND" } };
          return { result: { objectId: "repositories" } };
        }
        if (params.expression === "location.href")
          return {
            result: {
              value: clicks
                ? "https://example.test/?tab=repositories"
                : "https://example.test/",
            },
          };
        return { result: { objectId: "click-target" } };
      }
      if (method === "Runtime.callFunctionOn")
        return {
          result: {
            value: params.functionDeclaration.includes("getBoundingClientRect")
              ? { x: 20, y: 20 }
              : true,
          },
        };
      if (
        method === "Input.dispatchMouseEvent" &&
        params.type === "mouseReleased"
      )
        clicks++;
      return {};
    },
  };
  const operation = {
    type: "click",
    locator: { kind: "css", selector: "#tab" },
    expectedDocument: document,
    waitFor: {
      kind: "element",
      locator: { kind: "css", selector: "#repositories" },
      state: "visible",
    },
    waitTimeoutMs: 300,
  };
  return {
    cdp,
    operation,
    clicks: () => clicks,
    polls: () => polls,
    ready: () => ready,
  };
}

test("click waits for delayed content even after the URL already changes", async () => {
  const fixture = harness();
  const control = new Control();
  const wait = await performElementAction(
    fixture.cdp,
    fixture.operation,
    control,
  );
  assert.equal(
    fixture.ready(),
    true,
    "The observation must wait for the repository search field.",
  );
  assert.equal(wait.status, "satisfied");
  assert.equal(fixture.clicks(), 1);
  assert.equal(control.actionState, "completed");
});

test("wait timeout keeps the click completed and does not replay it", async () => {
  const fixture = harness({ appearsAfter: Infinity });
  const control = new Control();
  const wait = await performElementAction(
    fixture.cdp,
    { ...fixture.operation, waitTimeoutMs: 100 },
    control,
  );
  assert.equal(wait.status, "timed_out");
  assert.equal(fixture.clicks(), 1);
  assert.equal(control.actionState, "completed");
  assert.equal(control.revoked, false);
});

test("post-click wait reserves observation time within the overall deadline", async () => {
  const fixture = harness({ appearsAfter: Infinity });
  const control = new Control();
  const operationBudget = 300;
  control.deadline = performance.now() + operationBudget;
  const wait = await performElementAction(
    fixture.cdp,
    { ...fixture.operation, waitTimeoutMs: 1000 },
    control,
  );
  assert.equal(wait.status, "timed_out");
  assert.ok(wait.timeoutMs >= 0 && wait.timeoutMs <= operationBudget * 0.8);
  assert.equal(fixture.clicks(), 1);
  assert.equal(control.actionState, "completed");
  assert.equal(control.revoked, false);
});

test("a condition query timer firing a fraction before the wait deadline preserves the click", async (t) => {
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const fixture = harness({ appearsAfter: Infinity });
  const call = fixture.cdp.call;
  fixture.cdp.call = async (method, params, session, options) => {
    if (
      method === "Runtime.evaluate" &&
      params.expression.includes('"#repositories"') &&
      !params.expression.startsWith("(() => { document.querySelectorAll(")
    ) {
      assert.equal(options.timeoutMs, 240);
      now = 1239.75;
      throw Object.assign(new Error("Browser command timed out"), {
        code: "OPERATION_TIMEOUT",
      });
    }
    return call(method, params, session, options);
  };
  const control = new Control();
  control.deadline = performance.now() + 300;
  const wait = await performElementAction(
    fixture.cdp,
    { ...fixture.operation, waitTimeoutMs: 1000 },
    control,
  );
  assert.equal(wait.status, "timed_out");
  assert.equal(wait.timeoutMs, 240);
  assert.equal(fixture.clicks(), 1);
  assert.equal(control.actionState, "completed");
  assert.equal(control.revoked, false);
});

test("a shorter CDP command timeout retains its own error", async () => {
  const fixture = harness({
    onPoll: () => {
      throw Object.assign(new Error("Browser command timed out"), {
        code: "OPERATION_TIMEOUT",
      });
    },
  });
  const control = new Control();
  await assert.rejects(
    performElementAction(
      fixture.cdp,
      { ...fixture.operation, waitTimeoutMs: 15_000 },
      control,
    ),
    { code: "OPERATION_TIMEOUT" },
  );
  assert.equal(fixture.clicks(), 1);
  assert.equal(control.actionState, "completed");
});

test("post-click condition can observe the new document", async () => {
  const fixture = harness({ navigation: true, appearsAfter: 1 });
  const wait = await performElementAction(
    fixture.cdp,
    fixture.operation,
    new Control(),
  );
  assert.equal(wait.status, "satisfied");
  assert.equal(fixture.clicks(), 1);
});

test("URL postcondition succeeds without polling an element", async () => {
  const fixture = harness();
  const wait = await performElementAction(
    fixture.cdp,
    {
      ...fixture.operation,
      waitFor: { kind: "url", value: "?tab=repositories", match: "contains" },
    },
    new Control(),
  );
  assert.equal(wait.status, "satisfied");
  assert.equal(fixture.polls(), 0);
  assert.equal(fixture.clicks(), 1);
});

test("click without waitFor keeps its immediate behavior", async () => {
  const fixture = harness();
  const { waitFor, waitTimeoutMs, ...operation } = fixture.operation;
  assert.equal(
    await performElementAction(fixture.cdp, operation, new Control()),
    undefined,
  );
  assert.equal(fixture.polls(), 0);
  assert.equal(fixture.clicks(), 1);
});

test("invalid postcondition is rejected before any click is sent", async () => {
  const fixture = harness();
  const control = new Control();
  await assert.rejects(
    performElementAction(
      fixture.cdp,
      {
        ...fixture.operation,
        waitFor: {
          kind: "element",
          locator: fixture.operation.waitFor.locator,
          state: "invalid",
        },
      },
      control,
    ),
    { code: "INVALID_INPUT" },
  );
  assert.equal(fixture.clicks(), 0);
  assert.equal(control.actionState, "not_started");
});

test("invalid CSS postcondition is rejected before clicking", async () => {
  const fixture = harness();
  const control = new Control();
  await assert.rejects(
    performElementAction(
      fixture.cdp,
      {
        ...fixture.operation,
        waitFor: {
          kind: "element",
          locator: { kind: "css", selector: "[" },
          state: "visible",
        },
      },
      control,
    ),
    { code: "INVALID_LOCATOR" },
  );
  assert.equal(fixture.clicks(), 0);
  assert.equal(control.actionState, "not_started");
});

test("ambiguous postcondition preserves completed click without choosing a match", async () => {
  const fixture = harness({ ambiguous: true });
  const control = new Control();
  await assert.rejects(
    performElementAction(fixture.cdp, fixture.operation, control),
    { code: "AMBIGUOUS_TARGET" },
  );
  assert.equal(fixture.clicks(), 1);
  assert.equal(fixture.polls(), 1);
  assert.equal(control.actionState, "completed");
});

test("cancellation during post-click wait preserves completed action state", async () => {
  const control = new Control();
  const fixture = harness({ onPoll: () => control.revoke() });
  await assert.rejects(
    performElementAction(fixture.cdp, fixture.operation, control),
    { code: "CANCELED" },
  );
  assert.equal(fixture.clicks(), 1);
  assert.equal(control.actionState, "completed");
});
