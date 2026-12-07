import assert from "node:assert/strict";
import test from "node:test";
import {
  defineAgentTool,
  type AgentToolContext,
  type PluginHookContext,
  type PluginHookPayload,
  type PluginHookResult,
  type PluginServerContext,
  type PluginSessionOpenRequest,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import contribute from "./index.server";
import { BrowserController } from "./server/controller";
import { browserInstructions } from "./server/tools";
import { BrowserSettingsSchema, browserSettings } from "./shared/settings";

type OpenHook = (
  payload: PluginHookPayload<"agent.open.before">,
  context: PluginHookContext,
) => Promise<PluginHookResult<"agent.open.before">>;

function harness() {
  let hook: OpenHook | undefined;
  let reads = 0;
  let values = BrowserSettingsSchema.parse({});
  let invalid = false;
  const rpcNames: string[] = [];
  // The strict proxy supplies only the three public SDK members used by this
  // entry point. Any accidental host/browser API access fails immediately.
  const server = new Proxy(
    {},
    {
      get(_target, key) {
        if (key === "registerSettings")
          return (definition: unknown) => {
            assert.equal(definition, browserSettings);
            return {
              read: async () => {
                reads += 1;
                return invalid
                  ? { status: "invalid", error: "Bad settings", revision: "r1" }
                  : { status: "ready", values, revision: "r1" };
              },
            };
          };
        if (key === "addHook")
          return (name: string, handler: OpenHook) => {
            assert.equal(name, "agent.open.before");
            assert.equal(hook, undefined);
            hook = handler;
            return () => {};
          };
        if (key === "handle")
          return (contract: { name: string }) => {
            rpcNames.push(contract.name);
          };
        throw new Error(`Unexpected SDK access: ${String(key)}`);
      },
    },
  ) as PluginServerContext;
  const cleanup = contribute(server);
  const context: PluginHookContext = {
    paseo: new Proxy(
      {},
      {
        get() {
          throw new Error("Hook must not access Paseo API");
        },
      },
    ) as PluginHookContext["paseo"],
    signal: new AbortController().signal,
  };
  const existingTool = defineAgentTool({
    name: "existing_tool",
    description: "An unrelated tool",
    input: z.strictObject({}),
    execute: async () => ({ text: "ok" }),
  });
  const request: PluginSessionOpenRequest = {
    agentId: "main-agent",
    workspaceId: null,
    provider: "custom-provider",
    cwd: "C:\\workspace",
    reason: "create",
    purpose: "interactive",
    title: null,
    background: false,
    labels: {},
    metadata: {},
    tools: [existingTool],
    appendSystemPrompt: ["Existing instruction"],
    env: { TEST: "preserved" },
    mcpServers: {},
  };
  return {
    cleanup,
    request,
    existingTool,
    context,
    rpcNames,
    get reads() {
      return reads;
    },
    open: (patch: Partial<PluginSessionOpenRequest> = {}) => {
      assert.ok(hook);
      return hook({ request: { ...request, ...patch } }, context);
    },
    disableBackground() {
      values = { ...values, includeBackgroundAgents: false };
    },
    invalidateSettings() {
      invalid = true;
    },
  };
}

test("plugin registration is lazy and wires public settings, open hook and RPCs", async (t) => {
  const methods = ["execute", "status", "handoff", "resume"] as const;
  for (const method of methods)
    t.mock.method(BrowserController.prototype, method, async () => {
      assert.fail(`Registration invoked ${method}`);
    });
  const h = harness();
  assert.equal(h.reads, 0);
  assert.deepEqual(h.rpcNames.sort(), [
    "browser.handoff",
    "browser.resume",
    "browser.status",
  ]);
  await h.cleanup();
  assert.equal(
    h.reads,
    0,
    "Even disposal must not initialize runtime dependencies",
  );
});

test("interactive main and Paseo-created child opens preserve existing configuration and receive all tools", async () => {
  const h = harness();
  for (const patch of [
    { agentId: "main-agent", provider: "codex" },
    {
      agentId: "paseo-child",
      provider: "claude",
      metadata: { parentAgentId: "main-agent" },
    },
  ]) {
    const opened = await h.open(patch);
    assert.ok(opened);
    assert.equal(opened.agentId, patch.agentId);
    assert.equal(opened.tools.length, 16);
    assert.equal(opened.tools[0], h.existingTool);
    assert.equal(
      opened.tools.filter((tool) => tool.name.startsWith("ego_")).length,
      15,
    );
    assert.deepEqual(opened.appendSystemPrompt, [
      "Existing instruction",
      browserInstructions,
    ]);
    assert.equal(opened.env, h.request.env);
    assert.equal(opened.mcpServers, h.request.mcpServers);
    assert.equal(
      h.request.tools.length,
      1,
      "The request's existing tool array is never mutated",
    );
  }
  await h.cleanup();
});

test("background helpers receive tools by default, while history opens are untouched", async () => {
  const h = harness();
  const background = await h.open({
    agentId: "background-helper",
    background: true,
  });
  assert.ok(background);
  assert.equal(background.tools.length, 16);
  const reads = h.reads;
  assert.equal(await h.open({ purpose: "history" }), undefined);
  assert.equal(
    h.reads,
    reads,
    "History opens must not initialize settings or browser state",
  );
  await h.cleanup();
});

test("a hook-supplied tool dispatches with the trusted Paseo child agent identity", async (t) => {
  const dispatches: unknown[][] = [];
  t.mock.method(
    BrowserController.prototype,
    "execute",
    async (...args: unknown[]) => {
      dispatches.push(args);
      return { ok: true, actionState: "completed", data: {} };
    },
  );
  const h = harness();
  const opened = await h.open({
    agentId: "child-agent",
    provider: "another-provider",
  });
  assert.ok(opened);
  const tool = opened.tools.find((item) => item.name === "ego_navigate");
  assert.ok(tool);
  const context: AgentToolContext = {
    ...h.context,
    agent: {
      id: "child-agent",
      parentAgentId: "main-agent",
      workspaceId: null,
      provider: "another-provider",
      cwd: h.request.cwd,
      title: null,
      background: false,
      metadata: {},
    },
  };
  const result = await tool.execute({ url: "https://example.com" }, context);
  assert.equal(result.isError, false);
  assert.deepEqual(dispatches, [
    ["child-agent", "navigate", { url: "https://example.com" }, context.signal],
  ]);
  await h.cleanup();
});

test("disabled background coverage takes effect on subsequent opens without disabling interactive agents", async () => {
  const h = harness();
  h.disableBackground();
  assert.equal(await h.open({ background: true }), undefined);
  const interactive = await h.open({ background: false, reason: "refresh" });
  assert.ok(interactive);
  assert.equal(interactive.tools.length, 16);
  await h.cleanup();
});

test("invalid settings do not prevent unrelated sessions from opening", async () => {
  const h = harness();
  h.invalidateSettings();
  const opened = await h.open();
  assert.ok(opened);
  assert.equal(opened.tools.length, 16);
  await h.cleanup();
});
