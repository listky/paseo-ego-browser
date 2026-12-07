import assert from "node:assert/strict";
import test from "node:test";
import {
  BrowserResultSchema,
  HttpUrlSchema,
  LocatorSchema,
  OperationSchemas,
} from "./browser";
import { BrowserSettingsSchema } from "./settings";

test("navigation accepts development URLs and rejects executable protocols and embedded credentials", () => {
  for (const url of [
    "https://example.com/path",
    "http://localhost:3000",
    "http://127.0.0.1/test",
  ])
    assert.equal(HttpUrlSchema.safeParse(url).success, true);
  for (const url of [
    "file:///secret",
    "javascript:alert(1)",
    "chrome://settings",
    "https://user:password@example.com",
    "https://user@example.com",
    "not a url",
  ])
    assert.equal(HttpUrlSchema.safeParse(url).success, false);
});

test("navigation readiness is available for both existing and newly created pages", () => {
  for (const operation of ["navigate", "new_tab"] as const) {
    for (const waitUntil of [undefined, "load", "domcontentloaded"])
      assert.equal(
        OperationSchemas[operation].safeParse({
          url: "https://example.com",
          waitUntil,
        }).success,
        true,
      );
    assert.equal(
      OperationSchemas[operation].safeParse({
        url: "https://example.com",
        waitUntil: "networkidle",
      }).success,
      false,
    );
  }
  assert.equal(
    OperationSchemas.new_tab.safeParse({ waitUntil: "load" }).success,
    false,
  );
});

test("action schemas require observed snapshots and reject arbitrary identity or raw references", () => {
  const valid = {
    pageId: "page-1",
    snapshotId: "snapshot-1",
    locator: { kind: "role", role: "button", name: "保存\n中文" },
  };
  assert.equal(OperationSchemas.click.safeParse(valid).success, true);
  assert.equal(
    OperationSchemas.click.safeParse({ ...valid, agentId: "someone-else" })
      .success,
    false,
  );
  assert.equal(
    OperationSchemas.click.safeParse({ ...valid, locator: "@42" }).success,
    false,
  );
  assert.equal(
    OperationSchemas.click.safeParse({ ...valid, snapshotId: undefined })
      .success,
    false,
  );
  assert.equal(
    LocatorSchema.safeParse({
      kind: "role",
      role: "button",
      name: "保存",
      nth: 0,
    }).success,
    false,
  );
});

test("wait validates mutually exclusive conditions and requires a snapshot for element waits", () => {
  assert.equal(
    OperationSchemas.wait.safeParse({
      condition: { kind: "url", value: "/done", match: "contains" },
    }).success,
    true,
  );
  const condition = {
    kind: "element",
    locator: { kind: "text", text: "Done" },
    state: "visible",
  };
  assert.equal(OperationSchemas.wait.safeParse({ condition }).success, false);
  assert.equal(
    OperationSchemas.wait.safeParse({ condition, snapshotId: "snap1" }).success,
    true,
  );
  assert.equal(
    OperationSchemas.wait.safeParse({
      condition: { ...condition, value: "/done" },
      snapshotId: "snap1",
    }).success,
    false,
  );
});

test("click postconditions may describe new content without weakening the action target", () => {
  const click = {
    snapshotId: "observed",
    locator: { kind: "text", text: "Repositories 34" },
    waitFor: {
      kind: "element",
      locator: { kind: "role", role: "searchbox", name: "Find a repository…" },
      state: "visible",
    },
    waitTimeoutMs: 1000,
  };
  assert.equal(OperationSchemas.click.safeParse(click).success, true);
  for (const input of [
    { ...click, snapshotId: undefined },
    { ...click, waitFor: undefined },
    { ...click, waitTimeoutMs: 0 },
    { ...click, waitTimeoutMs: 60_001 },
    { ...click, waitFor: { ...click.waitFor, state: "ready" } },
  ])
    assert.equal(OperationSchemas.click.safeParse(input).success, false);
});

test("scoped snapshots require observed region targets only when selecting a region", () => {
  for (const scope of [undefined, "full_page", "main", "viewport"])
    assert.equal(OperationSchemas.snapshot.safeParse({ scope }).success, true);
  const region = {
    scope: "region",
    snapshotId: "observed",
    locator: { kind: "css", selector: "#results" },
  };
  assert.equal(OperationSchemas.snapshot.safeParse(region).success, true);
  for (const input of [
    { ...region, locator: undefined },
    { ...region, snapshotId: undefined },
    { ...region, scope: "main" },
    { scope: "unknown" },
  ])
    assert.equal(OperationSchemas.snapshot.safeParse(input).success, false);
});

test("settings have complete bounded defaults and explicit paths cannot be relative", () => {
  assert.deepEqual(BrowserSettingsSchema.parse({}), {
    runtimeKey: "default",
    nodeExecutable: "",
    browserExecutable: "",
    includeBackgroundAgents: true,
    defaultTimeoutMs: 30_000,
    maxSnapshotChars: 24_000,
  });
  for (const path of [
    "C:\\Program Files\\nodejs\\node.exe",
    "/usr/bin/node",
    "\\\\server\\share\\node.exe",
  ])
    assert.equal(
      BrowserSettingsSchema.safeParse({ nodeExecutable: path }).success,
      true,
    );
  for (const value of [
    { nodeExecutable: "node.exe" },
    { runtimeKey: "../shared" },
    { defaultTimeoutMs: 60_001 },
    { maxSnapshotChars: -1 },
  ])
    assert.equal(BrowserSettingsSchema.safeParse(value).success, false);
});

test("results reject objects that JSON cannot preserve and require a failure explanation", () => {
  const result = {
    ok: true,
    actionState: "completed",
    data: { text: "中文", nested: [1, true, null] },
  };
  assert.equal(BrowserResultSchema.safeParse(result).success, true);
  for (const value of [BigInt(2), Number.NaN, undefined, new Date(), () => {}])
    assert.equal(
      BrowserResultSchema.safeParse({ ...result, data: { value } }).success,
      false,
    );
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.equal(
    BrowserResultSchema.safeParse({ ...result, data: circular }).success,
    false,
  );
  assert.equal(
    BrowserResultSchema.safeParse({ ok: false, actionState: "unknown" })
      .success,
    false,
  );
});
