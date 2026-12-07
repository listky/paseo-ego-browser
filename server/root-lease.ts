import { randomUUID } from "node:crypto";
import { mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { BrowserError } from "./errors";
import { readJson } from "./state-store";

const LeaseSchema = z.object({
  pid: z.number().int().positive(),
  token: z.string(),
});
const ProcessSchema = z.object({
  pid: z.number().int().positive(),
  entry: z.enum(["worker", "bootstrap"]),
});

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** No expiry-based stealing: the previous controller and its workers must be gone. */
export class RootLease {
  private constructor(
    private readonly file: string,
    private readonly token: string,
  ) {}

  static async acquire(root: string): Promise<RootLease> {
    await mkdir(root, { recursive: true });
    const file = path.join(root, "controller.lock");
    const token = randomUUID();
    const claim = () =>
      writeFile(file, JSON.stringify({ pid: process.pid, token }), {
        flag: "wx",
        mode: 0o600,
      });
    try {
      await claim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const owner = LeaseSchema.safeParse(await readJson(file));
      if (!owner.success)
        throw new BrowserError(
          "LEASE_INVALID",
          "The controller lock is invalid. Preserve it for diagnosis.",
        );
      if (processAlive(owner.data.pid))
        throw new BrowserError(
          "RUNTIME_IN_USE",
          "Another plugin instance owns this runtimeKey. Use one installation per key.",
        );
      // Serialize stale-lock recovery so two starting plugin processes cannot remove each other's lease.
      const recovery = path.join(root, "controller.recovery.lock");
      try {
        await writeFile(recovery, JSON.stringify({ pid: process.pid, token }), {
          flag: "wx",
          mode: 0o600,
        });
      } catch (recoveryError) {
        if ((recoveryError as NodeJS.ErrnoException).code !== "EEXIST")
          throw recoveryError;
        throw new BrowserError(
          "RECOVERY_BUSY",
          "Another recovery is active. If it crashed, verify its PID before removing controller.recovery.lock.",
        );
      }
      try {
        const current = LeaseSchema.safeParse(await readJson(file));
        if (
          !current.success ||
          current.data.token !== owner.data.token ||
          processAlive(current.data.pid)
        ) {
          throw new BrowserError(
            "RUNTIME_IN_USE",
            "The runtime lease changed during recovery. Retry later.",
          );
        }
        await RootLease.waitForChildren(root);
        await unlink(file);
        await claim();
      } finally {
        await unlink(recovery);
      }
    }
    try {
      await RootLease.waitForChildren(root);
    } catch (error) {
      await unlink(file);
      throw error;
    }
    return new RootLease(file, token);
  }

  private static async waitForChildren(root: string): Promise<void> {
    const directory = path.join(root, "processes");
    await mkdir(directory, { recursive: true });
    for (const name of await readdir(directory)) {
      if (!name.endsWith(".json")) continue;
      const file = path.join(directory, name);
      const record = ProcessSchema.safeParse(await readJson(file));
      if (!record.success)
        throw new BrowserError(
          "PROCESS_STATE_INVALID",
          "A saved worker identity is invalid. Recovery stopped.",
        );
      const deadline =
        Date.now() + (record.data.entry === "bootstrap" ? 35_000 : 5_000);
      while (processAlive(record.data.pid) && Date.now() < deadline)
        await delay(100);
      if (processAlive(record.data.pid)) {
        throw new BrowserError(
          "STOP_UNCONFIRMED",
          `Previous ${record.data.entry} ${record.data.pid} is still alive. Close that process before retrying.`,
          "unknown",
        );
      }
      await unlink(file);
    }
  }

  async release(): Promise<void> {
    const owner = LeaseSchema.safeParse(await readJson(this.file));
    if (owner.success && owner.data.token === this.token)
      await unlink(this.file);
  }
}
