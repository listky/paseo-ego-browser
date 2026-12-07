import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import test from "node:test";
import { ensureRuntimeAssets } from "./runtime-assets";

test("embedded runtime extracts once into a stable absolute version directory", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "paseo-assets-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [first, second] = await Promise.all([
    ensureRuntimeAssets(root),
    ensureRuntimeAssets(root),
  ]);
  assert.deepEqual(first, second);
  assert.equal(isAbsolute(first.directory), true);
  assert.match(first.hash, /^[a-f0-9]{64}$/);
  assert.ok((await readFile(join(first.directory, "worker.mjs"))).length > 0);
  assert.ok(
    (await readFile(join(first.directory, "bootstrap.mjs"))).length > 0,
  );
});

test("a corrupted extracted runtime is reported and never silently overwritten", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "paseo-assets-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = await ensureRuntimeAssets(root);
  const worker = join(runtime.directory, "worker.mjs");
  await writeFile(worker, "corrupted");
  await assert.rejects(ensureRuntimeAssets(root), /Runtime asset is corrupt/);
  assert.equal(await readFile(worker, "utf8"), "corrupted");
});
