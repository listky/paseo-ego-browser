import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BrowserError } from "./errors";
import { BrowserQueue } from "./queue";

test("FIFO runs one browser operation at a time", async () => {
  const queue = new BrowserQueue();
  const events: string[] = [];
  await Promise.all(
    ["a", "b", "c"].map((id) =>
      queue.enqueue(id, async () => {
        events.push(`start ${id}`);
        await delay(5);
        events.push(`end ${id}`);
      }),
    ),
  );
  assert.deepEqual(events, [
    "start a",
    "end a",
    "start b",
    "end b",
    "start c",
    "end c",
  ]);
  await queue.close();
});

test("pause cancels queued work and waits for active work to stop", async () => {
  const queue = new BrowserQueue();
  let stopped = false;
  const first = queue.enqueue("a", async (signal) => {
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    await delay(10);
    stopped = true;
  });
  const queued = queue.enqueue("a", async () =>
    assert.fail("canceled job ran"),
  );
  const rejected = assert.rejects(queued, { code: "CANCELED" });
  await delay(0);
  await queue.cancel("a");
  assert.equal(stopped, true);
  await Promise.all([first, rejected]);
  assert.equal(await queue.enqueue("b", async () => "ok"), "ok");
  await queue.close();
});

test("unconfirmed worker exit blocks all subsequent dispatch", async () => {
  const queue = new BrowserQueue();
  const failed = queue.enqueue("a", async () => {
    throw new BrowserError("STOP_UNCONFIRMED", "still alive");
  });
  const blocked = queue.enqueue("b", async () =>
    assert.fail("another worker ran"),
  );
  await Promise.all([
    assert.rejects(failed, { code: "STOP_UNCONFIRMED" }),
    assert.rejects(blocked, { code: "BLOCKED" }),
  ]);
  await assert.rejects(queue.cancel("a"), { code: "STOP_UNCONFIRMED" });
  await queue.close();
});

test("a canceled queued operation never reaches the browser", async () => {
  const queue = new BrowserQueue();
  const active = queue.enqueue("a", async () => delay(20));
  const controller = new AbortController();
  const queued = queue.enqueue(
    "b",
    async () => assert.fail("aborted job ran"),
    controller.signal,
  );
  controller.abort();
  await assert.rejects(queued, { code: "CANCELED" });
  await active;
  await queue.close();
});
