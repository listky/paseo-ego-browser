import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { runtimeEnvironment } from "./dependencies";

export type RuntimeEntry = "worker" | "bootstrap";
export type ActionState = "not_started" | "completed" | "unknown";

export interface RuntimeResult {
  v: 1;
  type: "result";
  requestId: string;
  nonce: string;
  ok: boolean;
  actionState: ActionState;
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
  cleanup?: { inputReleased: boolean };
}

export interface WorkerIdentity {
  pid: number;
  identity: string;
  entry: RuntimeEntry;
  requestId: string;
  nonce: string;
  runtimeVersion: string;
}

export interface RunOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  requestId?: string;
  onReady?: (identity: WorkerIdentity) => Promise<void>;
  onExit?: (identity: WorkerIdentity) => Promise<void>;
}

export class RuntimeProcessError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly actionState: ActionState = "not_started",
  ) {
    super(message);
    this.name = "RuntimeProcessError";
  }
}

interface ActiveProcess {
  entry: RuntimeEntry;
  stop: () => void;
  done: Promise<RuntimeResult>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validResult(value: Record<string, unknown>): boolean {
  if (
    typeof value.ok !== "boolean" ||
    !["not_started", "completed", "unknown"].includes(String(value.actionState))
  )
    return false;
  if (value.data !== undefined && !isRecord(value.data)) return false;
  if (
    !value.ok &&
    (!isRecord(value.error) ||
      typeof value.error.code !== "string" ||
      typeof value.error.message !== "string")
  )
    return false;
  return (
    value.cleanup === undefined ||
    (isRecord(value.cleanup) &&
      typeof value.cleanup.inputReleased === "boolean")
  );
}

async function forceStop(
  child: ChildProcessWithoutNullStreams,
  entry: RuntimeEntry,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid)
    return;
  if (process.platform === "win32") {
    // Bootstrap owns Chrome. Its descendants must survive a bootstrap timeout.
    const args = [
      "/PID",
      String(child.pid),
      ...(entry === "worker" ? ["/T"] : []),
      "/F",
    ];
    await new Promise<void>((resolve) => {
      const killer = spawn("taskkill.exe", args, {
        windowsHide: true,
        stdio: "ignore",
      });
      killer.once("error", () => resolve());
      killer.once("exit", () => resolve());
    });
  } else {
    child.kill("SIGKILL");
  }
}

/** Runs one fixed operation. A grant follows persistent process registration, never precedes it. */
export class WorkerRunner {
  private readonly active = new Set<ActiveProcess>();
  private disposed = false;

  constructor(
    private readonly options: {
      nodeExecutable: string;
      runtimeDirectory: string;
      env?: NodeJS.ProcessEnv;
    },
  ) {}

  run(
    entry: RuntimeEntry,
    payload: Record<string, unknown>,
    options: RunOptions = {},
  ): Promise<RuntimeResult> {
    if (this.disposed)
      return Promise.reject(
        new RuntimeProcessError(
          "SHUTTING_DOWN",
          "The plugin is shutting down.",
        ),
      );
    if (entry === "worker" && options.signal?.aborted)
      return Promise.reject(
        new RuntimeProcessError(
          "CANCELLED",
          "The operation was cancelled before it started.",
        ),
      );

    const requestId = options.requestId ?? randomUUID();
    const nonce = randomUUID();
    const identity = randomUUID();
    const child = spawn(
      this.options.nodeExecutable,
      [
        join(this.options.runtimeDirectory, `${entry}.mjs`),
        "--identity",
        identity,
      ],
      {
        env: runtimeEnvironment(this.options.env),
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let stop = () => {};
    let active: ActiveProcess;
    const done = new Promise<RuntimeResult>((resolve, reject) => {
      const decoder = new StringDecoder("utf8");
      let pending = "";
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let registered: WorkerIdentity | undefined;
      let receivedReady = false;
      let granted = false;
      let closed = false;
      let settled = false;
      let stopping = false;
      let result: RuntimeResult | undefined;
      let failure: RuntimeProcessError | undefined;
      let processing = Promise.resolve();
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      let confirmTimer: ReturnType<typeof setTimeout> | undefined;
      const signal = entry === "worker" ? options.signal : undefined;

      const clear = () => {
        clearTimeout(deadline);
        if (killTimer) clearTimeout(killTimer);
        if (confirmTimer) clearTimeout(confirmTimer);
        signal?.removeEventListener("abort", abort);
      };
      const fail = (error: RuntimeProcessError) => {
        failure ??= error;
        if (stopping || closed) return;
        stopping = true;
        if (granted && child.stdin.writable) {
          child.stdin.write(
            `${JSON.stringify({ v: 1, type: "cancel", requestId, nonce })}\n`,
          );
        } else {
          child.stdin.end();
        }
        killTimer = setTimeout(() => {
          void forceStop(child, entry);
        }, 1_000);
        confirmTimer = setTimeout(() => {
          if (closed || settled) return;
          settled = true;
          clear();
          reject(
            new RuntimeProcessError(
              "STOP_UNCONFIRMED",
              "The worker did not exit within five seconds; browser operations must remain blocked.",
              granted ? "unknown" : "not_started",
            ),
          );
        }, 5_000);
      };
      const abort = () =>
        fail(
          new RuntimeProcessError(
            "CANCELLED",
            "The operation was cancelled.",
            granted ? "unknown" : "not_started",
          ),
        );
      stop = abort;
      const deadline = setTimeout(
        () =>
          fail(
            new RuntimeProcessError(
              "WORKER_TIMEOUT",
              "The runtime operation exceeded its deadline.",
              granted ? "unknown" : "not_started",
            ),
          ),
        // The controller adds two seconds to the runtime's 60s operation
        // budget so it can report its own timeout and finish input cleanup.
        Math.min(options.timeoutMs ?? 30_000, 62_000),
      );
      signal?.addEventListener("abort", abort, { once: true });

      const consume = async (line: string) => {
        if (failure && !["CANCELLED", "WORKER_TIMEOUT"].includes(failure.code))
          return;
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          throw new Error("Runtime output was not JSON.");
        }
        if (!isRecord(message) || message.v !== 1)
          throw new Error("Unsupported runtime protocol.");
        if (message.type === "ready") {
          if (
            receivedReady ||
            message.pid !== child.pid ||
            message.identity !== identity ||
            message.runtimeVersion !== "1"
          )
            throw new Error(
              "Runtime process identity did not match its launch.",
            );
          receivedReady = true;
          const record: WorkerIdentity = {
            pid: child.pid!,
            identity,
            entry,
            requestId,
            nonce,
            runtimeVersion: "1",
          };
          await options.onReady?.(record);
          registered = record;
          if (closed || stopping) return;
          granted = true;
          child.stdin.write(
            `${JSON.stringify({ v: 1, type: "run", requestId, nonce, payload })}\n`,
          );
          return;
        }
        if (
          message.type !== "result" ||
          !granted ||
          result ||
          message.requestId !== requestId ||
          message.nonce !== nonce ||
          !validResult(message)
        )
          throw new Error(
            "Runtime result did not match the operation protocol.",
          );
        result = message as unknown as RuntimeResult;
      };

      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > 1_048_576) {
          fail(
            new RuntimeProcessError(
              "OUTPUT_LIMIT",
              "Runtime stdout exceeded 1 MiB.",
              granted ? "unknown" : "not_started",
            ),
          );
          return;
        }
        pending += decoder.write(chunk);
        let newline: number;
        while ((newline = pending.indexOf("\n")) !== -1) {
          const line = pending.slice(0, newline).replace(/\r$/, "");
          pending = pending.slice(newline + 1);
          processing = processing
            .then(() => consume(line))
            .catch((error: unknown) => {
              fail(
                new RuntimeProcessError(
                  "WORKER_PROTOCOL",
                  error instanceof Error ? error.message : String(error),
                  granted ? "unknown" : "not_started",
                ),
              );
            });
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderrBytes += chunk.length;
        if (stderrBytes > 65_536)
          fail(
            new RuntimeProcessError(
              "OUTPUT_LIMIT",
              "Runtime stderr exceeded 64 KiB.",
              granted ? "unknown" : "not_started",
            ),
          );
      });
      child.stdin.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code !== "EPIPE")
          fail(
            new RuntimeProcessError(
              "WORKER_IO",
              error.message,
              granted ? "unknown" : "not_started",
            ),
          );
      });
      child.on("error", (error) => {
        failure ??= new RuntimeProcessError("WORKER_START", error.message);
      });
      child.on("close", (code) => {
        closed = true;
        clear();
        void (async () => {
          await processing;
          if (registered) await options.onExit?.(registered);
          this.active.delete(active);
          if (settled) return;
          settled = true;
          if (failure) {
            if (
              result &&
              code === 0 &&
              ["CANCELLED", "WORKER_TIMEOUT"].includes(failure.code)
            )
              resolve(result);
            else reject(failure);
          } else if (pending + decoder.end() || !result || code !== 0) {
            reject(
              new RuntimeProcessError(
                "WORKER_PROTOCOL",
                `Runtime exited without one complete successful protocol exchange (exit ${code}).`,
                granted ? "unknown" : "not_started",
              ),
            );
          } else resolve(result);
        })().catch((error: unknown) => {
          this.active.delete(active);
          if (!settled) {
            settled = true;
            reject(error);
          }
        });
      });
      if (signal?.aborted) abort();
    });
    active = { entry, stop: () => stop(), done };
    this.active.add(active);
    return done;
  }

  async cancelAll(): Promise<void> {
    const workers = [...this.active].filter(
      (active) => active.entry === "worker",
    );
    for (const worker of workers) worker.stop();
    const outcomes = await Promise.allSettled(
      workers.map((worker) => worker.done),
    );
    const unconfirmed = outcomes.find(
      (outcome) =>
        outcome.status === "rejected" &&
        outcome.reason instanceof RuntimeProcessError &&
        outcome.reason.code === "STOP_UNCONFIRMED",
    );
    if (unconfirmed?.status === "rejected") throw unconfirmed.reason;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.cancelAll();
    // Startup has its own deadline; cancelling an agent or reloading must not kill Chrome.
    await Promise.allSettled(
      [...this.active]
        .filter((active) => active.entry === "bootstrap")
        .map((active) => active.done),
    );
  }
}
