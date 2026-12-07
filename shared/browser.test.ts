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
