import path from "node:path";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { BrowserError, throwIfAborted } from "./errors";
import { processAlive } from "./root-lease";
import { readJson } from "./state-store";

export const BrowserIdentitySchema = z.object({
  pid: z.number().int().positive(),
  wsUrl: z.string().url(),
  browserId: z.string(),
  generation: z.string(),
  profileDir: z.string(),
  executable: z.string(),
  version: z.string(),
  startedAt: z.string(),
});
export type BrowserIdentity = z.infer<typeof BrowserIdentitySchema>;

export async function abortable<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  throwIfAborted(signal);
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const abort = () =>
      reject(new BrowserError("CANCELED", "The request was canceled."));
    signal.addEventListener("abort", abort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

/** Cold startup has its own lifetime; ordinary workers can only connect. */
export class BrowserOwner {
  private startup?: Promise<BrowserIdentity>;
  constructor(
    private readonly root: string,
    private readonly executable: string,
    private readonly bootstrap: () => Promise<unknown>,
  ) {}

  async inspect(): Promise<{
    state: "stopped" | "starting" | "ready";
    identity?: BrowserIdentity;
  }> {
    if (this.startup) return { state: "starting" };
    const raw = await readJson(path.join(this.root, "browser.json"));
    if (!raw) return { state: "stopped" };
    const parsed = BrowserIdentitySchema.safeParse(raw);
    if (!parsed.success)
      throw new BrowserError(
        "BROWSER_IDENTITY_INVALID",
        "browser.json is invalid. It was not reset.",
      );
    const identity = parsed.data;
    if (path.resolve(identity.profileDir) !== path.join(this.root, "profile")) {
      throw new BrowserError(
        "PROFILE_MISMATCH",
        "The saved browser profile does not belong to this runtime.",
      );
    }
    if (!processAlive(identity.pid)) return { state: "stopped" };
    if (
      path.resolve(identity.executable).toLowerCase() !==
      path.resolve(this.executable).toLowerCase()
    ) {
      throw new BrowserError(
        "BROWSER_SETTINGS_CHANGED",
        "Close the dedicated browser before applying a different browser executable.",
      );
    }
    const endpoint = new URL(identity.wsUrl);
    if (
      endpoint.protocol !== "ws:" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname) ||
      endpoint.pathname !== `/devtools/browser/${identity.browserId}`
    ) {
      throw new BrowserError(
        "ENDPOINT_MISMATCH",
        "The saved browser endpoint is not a local browser identity.",
      );
    }
    try {
      const portFile = await readFile(
        path.join(identity.profileDir, "DevToolsActivePort"),
        "utf8",
      );
      const [port, browserPath] = portFile.trim().split(/\r?\n/u);
      if (port !== endpoint.port || browserPath !== endpoint.pathname)
        throw new Error("profile endpoint changed");
      const probe = new AbortController();
      const timer = setTimeout(() => probe.abort(), 2000);
      let version: { webSocketDebuggerUrl?: string };
      try {
        const response = await fetch(
          `http://127.0.0.1:${endpoint.port}/json/version`,
          { signal: probe.signal },
        );
        version = (await response.json()) as { webSocketDebuggerUrl?: string };
      } finally {
        clearTimeout(timer);
      }
      if (version.webSocketDebuggerUrl !== identity.wsUrl)
        throw new Error("browser id changed");
    } catch {
      throw new BrowserError(
        "BROWSER_UNREACHABLE",
        "The saved browser process is alive but its profile and endpoint cannot be verified. Close it before starting again.",
      );
    }
    return { state: "ready", identity };
  }

  async ensure(signal?: AbortSignal): Promise<BrowserIdentity> {
    throwIfAborted(signal);
    if (this.startup) return abortable(this.startup, signal);
    const current = await this.inspect();
    throwIfAborted(signal);
    if (current.identity) return current.identity;
    this.startup = this.bootstrap().then((data) =>
      BrowserIdentitySchema.parse(data),
    );
    const startup = this.startup;
    void startup
      .finally(() => {
        if (this.startup === startup) this.startup = undefined;
      })
      .catch(() => {});
    return abortable(startup, signal);
  }

  async settle(): Promise<void> {
    await this.startup?.then(
      () => {},
      () => {},
    );
  }
}
