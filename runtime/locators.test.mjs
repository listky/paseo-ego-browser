import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { strictQueryExpression, validateLocator } from "./locators.mjs";

test("strict resolution checks and returns the same query result, never count then query again", () => {
  let calls = 0;
  const original = { id: "observed" };
  const document = {
    querySelectorAll() {
      calls++;
      return calls === 1 ? [original] : [{ id: "replacement" }, original];
    },
  };
  const result = vm.runInNewContext(
    strictQueryExpression({ kind: "css", selector: "#observed" }),
    { document },
  );
  assert.equal(result, original);
  assert.equal(calls, 1);
});

test("duplicate elements fail instead of choosing the first", () => {
  assert.throws(
    () =>
      vm.runInNewContext(
        strictQueryExpression({ kind: "css", selector: "button" }),
        {
          document: { querySelectorAll: () => [{}, {}] },
        },
      ),
    /AMBIGUOUS_TARGET/,
  );
});

test("locator data cannot escape into script execution", () => {
  let received;
  const selector = '#x\";globalThis.compromised=true;//';
  const context = {
    document: {
      querySelectorAll(value) {
        received = value;
        return [{}];
      },
    },
  };
  vm.runInNewContext(strictQueryExpression({ kind: "css", selector }), context);
  assert.equal(received, selector);
  assert.equal(context.compromised, undefined);
});

test("raw refs, internal syntax and positional selectors are refused", () => {
  for (const selector of [
    "@8",
    "ref=8",
    "internal:nth=0;button",
    "button:nth-child(1)",
    "button:first-child",
  ]) {
    assert.throws(
      () => validateLocator({ kind: "css", selector }),
      /not supported/,
    );
  }
  assert.throws(() =>
    validateLocator({ kind: "role", role: "button", name: "Save", nth: 0 }),
  );
});
