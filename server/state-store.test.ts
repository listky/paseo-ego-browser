import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { RootLease } from "./root-lease";
import { StateStore } from "./state-store";

test("state writes preserve call order and a reload advances control epochs", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ego-state-"));
  try {
    const store = await StateStore.open(root);
    store.state.sessions.push({
      agentId: "a",
      spaceId: "s",
      state: "running",
      controlEpoch: 0,
      pages: [],
    });
    const first = store.save();
    store.state.sessions[0].state = "pausing";
    const second = store.save();
    await Promise.all([first, second]);
    const reloaded = await StateStore.open(root);
    assert.equal(reloaded.state.sessions[0].state, "paused");
    assert.equal(reloaded.state.sessions[0].controlEpoch, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("corrupt state is reported without being overwritten", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ego-state-"));
  try {
    await writeFile(path.join(root, "state.json"), "{broken");
    await assert.rejects(StateStore.open(root), { code: "STATE_INVALID" });
    assert.equal(
      await readFile(path.join(root, "state.json"), "utf8"),
      "{broken",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("two installations cannot own the same runtime root", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ego-lease-"));
  try {
    const lease = await RootLease.acquire(root);
    await assert.rejects(RootLease.acquire(root), { code: "RUNTIME_IN_USE" });
    await lease.release();
    const next = await RootLease.acquire(root);
    await next.release();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
