import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { BrowserSettingsSchema } from "../shared/settings";
import { BrowserOwner } from "./browser-owner";
import { BrowserController } from "./controller";
import {
  RuntimeProcessError,
  WorkerRunner,
  type RuntimeResult,
} from "./worker-runner";

test("creation cancellation distinguishes an unsent request from a lost outcome", async (suite) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ego-controller-"));
  const browser = {
    pid: process.pid,
    generation: "generation-one",
    browserId: "browser-one",
    wsUrl: "ws://127.0.0.1:1234/devtools/browser/browser-one",
    profileDir: path.join(root, "profile"),
    executable: process.execPath,
    version: "fixture",
    startedAt: new Date().toISOString(),
  };
  const controller = new BrowserController(
    async () =>
      BrowserSettingsSchema.parse({
        nodeExecutable: process.execPath,
        browserExecutable: process.execPath,
      }),
    { dataRoot: root },
  );
  let creation: "not_started" | "unknown" | "success" = "not_started";
  let creations = 0;
  suite.mock.method(BrowserOwner.prototype, "ensure", async () => browser);
  suite.mock.method(BrowserOwner.prototype, "inspect", async () => ({
    state: "ready",
    identity: browser,
  }));
  suite.mock.method(
    WorkerRunner.prototype,
    "run",
    async (
      _entry: unknown,
      payload: Record<string, unknown>,
    ): Promise<RuntimeResult> => {
      const operation = payload.operation as { type: string; nonce?: string };
      const base = {
        v: 1 as const,
        type: "result" as const,
        requestId: "fixture",
        nonce: "fixture",
        ok: true,
        actionState: "completed" as const,
      };
      if (operation.type === "create") {
        creations += 1;
        if (creation !== "success")
          throw new RuntimeProcessError(
            "CANCELLED",
            "Fixture cancellation",
            creation,
          );
        return {
          ...base,
          data: {
            targetId: "owned-target",
            url: `about:blank#paseo-init-${operation.nonce}`,
          },
        };
      }
      if (operation.type === "targets")
        return { ...base, data: { targets: [] } };
      return {
        ...base,
        data: {
          snapshot: {
            url: "about:blank",
            title: "",
            document: { frameId: "frame", loaderId: "loader" },
            text: "",
            candidates: [],
            truncated: false,
          },
        },
      };
    },
  );
  try {
    const unsent = await controller.execute("agent", "new_tab", {});
    assert.equal(unsent.actionState, "not_started");
    assert.equal(
      JSON.parse(await readFile(path.join(root, "state.json"), "utf8")).intents
        .length,
      0,
    );
    creation = "unknown";
    const uncertain = await controller.execute("agent", "new_tab", {});
    assert.equal(uncertain.actionState, "unknown");
    assert.equal(
      JSON.parse(await readFile(path.join(root, "state.json"), "utf8")).intents
        .length,
      1,
    );
    creation = "success";
    const retry = await controller.execute("agent", "new_tab", {});
    assert.equal(retry.error?.code, "CREATION_UNRESOLVED");
    assert.equal(creations, 2, "an uncertain create must not be replayed");
  } finally {
    await controller.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
