import { BrowserError, throwIfAborted } from "./errors";

type Job = {
  agentId: string;
  controller: AbortController;
  start(): Promise<void>;
  reject(error: Error): void;
  cleanup(): void;
};

/** A single dispatch point for every operation on the shared browser. */
export class BrowserQueue {
  private pending: Job[] = [];
  private active?: { job: Job; done: Promise<void> };
  private blocked?: string;
  private closed = false;

  constructor(
    private readonly maxQueued = 32,
    private readonly queueTimeoutMs = 60_000,
  ) {}

  enqueue<T>(
    agentId: string,
    run: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    throwIfAborted(signal);
    if (this.closed)
      return Promise.reject(
        new BrowserError("STOPPED", "The plugin is stopping."),
      );
    if (this.blocked)
      return Promise.reject(new BrowserError("BLOCKED", this.blocked));
    if (this.pending.length >= this.maxQueued) {
      return Promise.reject(
        new BrowserError(
          "QUEUE_FULL",
          "The browser queue is full. Try again later.",
        ),
      );
    }
    return new Promise<T>((resolve, reject) => {
      const controller = new AbortController();
      const abort = () => {
        controller.abort();
        const index = this.pending.indexOf(job);
        if (index !== -1) {
          this.pending.splice(index, 1);
          job.cleanup();
          reject(
            new BrowserError("CANCELED", "The queued request was canceled."),
          );
        }
      };
      const timeout = setTimeout(() => {
        const index = this.pending.indexOf(job);
        if (index === -1) return;
        this.pending.splice(index, 1);
        job.cleanup();
        reject(
          new BrowserError(
            "QUEUE_TIMEOUT",
            "The browser queue wait exceeded its deadline.",
          ),
        );
      }, this.queueTimeoutMs);
      const job: Job = {
        agentId,
        controller,
        reject,
        cleanup: () => {
          clearTimeout(timeout);
          signal?.removeEventListener("abort", abort);
        },
        start: async () => {
          clearTimeout(timeout);
          try {
            throwIfAborted(controller.signal);
            resolve(await run(controller.signal));
          } catch (error) {
            if (
              error instanceof Error &&
              "code" in error &&
              error.code === "STOP_UNCONFIRMED"
            ) {
              this.block(
                "A browser worker has not confirmed its exit. Reload after it stops.",
              );
            }
            reject(error);
          } finally {
            job.cleanup();
          }
        },
      };
      signal?.addEventListener("abort", abort, { once: true });
      this.pending.push(job);
      this.dispatch();
    });
  }

  private dispatch(): void {
    if (this.active || this.closed || this.blocked) return;
    const job = this.pending.shift();
    if (!job) return;
    // Set active before the callback can synchronously re-enter the queue.
    const done = Promise.resolve().then(job.start);
    this.active = { job, done };
    void done.finally(() => {
      this.active = undefined;
      this.dispatch();
    });
  }

  async cancel(agentId: string): Promise<void> {
    for (const job of this.pending.filter((item) => item.agentId === agentId)) {
      this.pending.splice(this.pending.indexOf(job), 1);
      job.cleanup();
      job.reject(new BrowserError("CANCELED", "The browser space was paused."));
    }
    if (this.active?.job.agentId === agentId) {
      this.active.job.controller.abort();
      await this.active.done;
    }
    if (this.blocked)
      throw new BrowserError("STOP_UNCONFIRMED", this.blocked, "unknown");
  }

  block(reason: string): void {
    this.blocked = reason;
    for (const job of this.pending.splice(0)) {
      job.cleanup();
      job.reject(new BrowserError("BLOCKED", reason));
    }
  }

  get state(): { queued: number; activeAgentId?: string; blocked?: string } {
    return {
      queued: this.pending.length,
      activeAgentId: this.active?.job.agentId,
      blocked: this.blocked,
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    this.block("The plugin is stopping.");
    this.active?.job.controller.abort();
    await this.active?.done;
  }
}
