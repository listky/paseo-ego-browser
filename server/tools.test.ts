import assert from "node:assert/strict";
import test from "node:test";
import type { AgentToolContext } from "@getpaseo/plugin/server";
import { BrowserSettingsSchema } from "../shared/settings";
import {
  createBrowserTools,
  toAgentResult,
  type ControllerLike,
} from "./tools";

function setup() {
  const calls: unknown[][] = [];
  let settings = BrowserSettingsSchema.parse({});
  const controller: ControllerLike = {
    async execute(...args) {
      calls.push(["execute", ...args]);
      return { ok: true, actionState: "completed", data: { title: "Example" } };
    },
    async status(...args) {
      calls.push(["status", ...args]);
      return { ok: true, actionState: "not_started", data: {} };
    },
    async handoff(...args) {
      calls.push(["handoff", ...args]);
      return { ok: true, actionState: "completed", data: { state: "paused" } };
    },
    async resume(...args) {
      calls.push(["resume", ...args]);
      return { ok: true, actionState: "completed", data: {} };
    },
    dispose() {},
  };
  const tools = createBrowserTools(controller, async () => settings);
  const abort = new AbortController();
  // No test handler accesses the SDK; a throwing proxy detects accidental access.
  const paseo = new Proxy(
    {},
    {
      get() {
        throw new Error("Unexpected SDK access");
      },
    },
  ) as AgentToolContext["paseo"];
  const context: AgentToolContext = {
    agent: {
      id: "trusted-agent",
      workspaceId: null,
      parentAgentId: null,
      provider: "custom-provider",
      cwd: "C:\\workspace",
      title: null,
      background: false,
      metadata: {},
    },
    paseo,
    signal: abort.signal,
  };
  function get(name: string) {
    const tool = tools.find((item) => item.name === name);
    assert.ok(tool);
    return tool;
  }
  return {
    tools,
    calls,
    context,
    abort,
    controller,
    get,
    disableBackground() {
      settings = { ...settings, includeBackgroundAgents: false };
    },
  };
}

test("all 15 tools are provider-neutral, scoped to the caller and carry cancellation", async () => {
  const h = setup();
  assert.equal(h.tools.length, 15);
  assert.equal(new Set(h.tools.map((tool) => tool.name)).size, 15);
  const result = await h
    .get("ego_navigate")
    .execute({ url: "https://example.com" }, h.context);
  assert.equal(result.isError, false);
  assert.deepEqual(h.calls[0], [
    "execute",
    "trusted-agent",
    "navigate",
    { url: "https://example.com" },
    h.abort.signal,
  ]);
  assert.ok(result.text);
  assert.ok(result.structuredContent);
});

test("invalid input cannot inject another agent identity even when execute is called directly", async () => {
  const h = setup();
  const result = await h
    .get("ego_navigate")
    .execute({ url: "https://example.com", agentId: "victim" }, h.context);
  assert.equal(result.isError, true);
  assert.equal(h.calls.length, 0);
});

test("old tool definitions check current background policy on every call", async () => {
  const h = setup();
  h.context.agent = { ...h.context.agent, background: true };
  await h.get("ego_status").execute({}, h.context);
  h.disableBackground();
  const denied = await h.get("ego_status").execute({}, h.context);
  assert.equal(denied.isError, true);
  assert.match(denied.text ?? "", /AGENT_DISABLED/u);
  assert.equal(h.calls.length, 1);
});

test("handoff and resume bypass the ordinary execution queue contract", async () => {
  const h = setup();
  await h.get("ego_handoff").execute({ reason: "Login needed" }, h.context);
  await h.get("ego_resume").execute({ pageId: "page2" }, h.context);
  await h.get("ego_resume").execute({}, h.context);
  assert.deepEqual(h.calls, [
    ["handoff", "trusted-agent"],
    ["resume", "trusted-agent", "page2", h.abort.signal],
    ["resume", "trusted-agent", undefined, h.abort.signal],
  ]);
});

test("already canceled tools do not dispatch and unexpected failures do not leak host paths", async () => {
  const h = setup();
  h.abort.abort();
  const result = await h.get("ego_status").execute({}, h.context);
  assert.equal(result.isError, true);
  assert.equal(h.calls.length, 0);
  const h2 = setup();
  h2.controller.execute = async () => {
    throw new Error("secret C:\\Users\\private\\token");
  };
  const failure = await h2
    .get("ego_navigate")
    .execute({ url: "https://example.com" }, h2.context);
  assert.equal(failure.isError, true);
  assert.doesNotMatch(failure.text ?? "", /secret|private|token/u);
  assert.match(failure.text ?? "", /unknown/u);
});

test("non-JSON controller results become a bounded protocol error", () => {
  const result = toAgentResult({
    ok: true,
    actionState: "completed",
    data: { bad: BigInt(1) },
  });
  assert.equal(result.isError, true);
  assert.match(result.text ?? "", /OUTPUT_INVALID/u);
});

test("wait timeout keeps the completed click and fresh observation in text-only tool output", () => {
  const value = {
    ok: false,
    actionState: "completed" as const,
    snapshotId: "after-click",
    data: {
      wait: { status: "timed_out" },
      snapshot: { text: "Loading repositories" },
    },
    error: {
      code: "WAIT_TIMEOUT",
      message: "Click completed but the postcondition timed out.",
      nextStep: "Do not repeat the click. Observe again.",
    },
  };
  const result = toAgentResult(value);
  assert.equal(result.isError, true);
  assert.deepEqual(JSON.parse(result.text ?? ""), value);
  assert.deepEqual(result.structuredContent, value);
});
