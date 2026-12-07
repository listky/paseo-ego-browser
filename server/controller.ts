import { randomUUID } from "node:crypto";
import { mkdir, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  LocatorSchema,
  OperationSchemas,
  SnapshotScopeSchema,
  type BrowserOperation,
  type BrowserResult,
  type Locator,
  type OperationInput,
} from "../shared/browser";
import {
  BrowserSettingsSchema,
  type BrowserSettings,
} from "../shared/settings";
import { BrowserOwner, type BrowserIdentity } from "./browser-owner";
import {
  resolveBrowserExecutable,
  resolveNodeExecutable,
  runtimeEnvironment,
} from "./dependencies";
import { BrowserError, errorDetails, throwIfAborted } from "./errors";
import { BrowserQueue } from "./queue";
import { RootLease } from "./root-lease";
import { ensureRuntimeAssets } from "./runtime-assets";
import {
  atomicJson,
  StateStore,
  type BrowserPage,
  type BrowserSession,
  type CreationIntent,
} from "./state-store";
import {
  WorkerRunner,
  type RuntimeResult,
  type WorkerIdentity,
} from "./worker-runner";

const SnapshotSchema = z.object({
  url: z.string(),
  title: z.string(),
  document: z.object({ frameId: z.string(), loaderId: z.string() }),
  text: z.string(),
  candidates: z.array(
    z.object({
      locator: LocatorSchema,
      description: z.string(),
      matchCount: z.number().int().positive().optional(),
      unique: z.boolean().optional(),
    }),
  ),
  truncated: z.boolean(),
  scope: SnapshotScopeSchema.optional(),
  truncation: z
    .object({
      text: z.boolean(),
      candidates: z.boolean(),
      omittedLines: z.number().int().nonnegative(),
      omittedCandidates: z.number().int().nonnegative(),
    })
    .optional(),
});
type Snapshot = z.infer<typeof SnapshotSchema>;
type SavedSnapshot = {
  snapshotId: string;
  agentId: string;
  pageId: string;
  generation: string;
  epoch: number;
  snapshot: Snapshot;
};
const TargetSchema = z.object({
  targetId: z.string(),
  url: z.string(),
  title: z.string().optional(),
});
type Target = z.infer<typeof TargetSchema>;
type Runtime = {
  root: string;
  settings: BrowserSettings;
  store: StateStore;
  lease: RootLease;
  runner: WorkerRunner;
  owner: BrowserOwner;
  node: { path: string; version: string };
  browser: { path: string };
};

const writeOperations = new Set<BrowserOperation>([
  "navigate",
  "click",
  "fill",
  "press",
  "select",
  "scroll",
  "close_tab",
]);
const runtimeOperation = { page_info: "info", close_tab: "close" } as const;

function resultError(error: unknown, requestId?: string): BrowserResult {
  const state =
    error instanceof Error && "actionState" in error
      ? error.actionState
      : "not_started";
  return {
    ok: false,
    actionState:
      state === "unknown" || state === "completed" ? state : "not_started",
    ...(requestId ? { requestId } : {}),
    error: errorDetails(error),
  };
}

function dataRoot(runtimeKey: string): string {
  const base =
    process.platform === "win32"
      ? (process.env.LOCALAPPDATA ??
        path.join(os.homedir(), "AppData", "Local"))
      : process.platform === "darwin"
        ? path.join(os.homedir(), "Library", "Application Support")
        : (process.env.XDG_DATA_HOME ??
          path.join(os.homedir(), ".local", "share"));
  return path.resolve(base, "paseo-ego-browser", runtimeKey);
}

/** Owns page membership and control epochs. Neither tools nor workers choose another agent's target. */
export class BrowserController {
  private readonly queue = new BrowserQueue();
  private initialization?: Promise<Runtime>;
  private runtime?: Runtime;
  private snapshots = new Map<string, SavedSnapshot>();
  private lastOperations = new Map<
    string,
    { actionState: RuntimeResult["actionState"]; inputReleased: boolean }
  >();
  private closed = false;

  constructor(
    private readonly readSettings: () => Promise<BrowserSettings>,
    private readonly options: { dataRoot?: string } = {},
  ) {}

  private initialize(): Promise<Runtime> {
    if (this.closed)
      throw new BrowserError("STOPPED", "The plugin is stopping.");
    if (!this.initialization) {
      this.initialization = this.openRuntime();
      void this.initialization.catch(() => {
        this.initialization = undefined;
      });
    }
    return this.initialization;
  }

  private async openRuntime(): Promise<Runtime> {
    const settings = BrowserSettingsSchema.parse(await this.readSettings());
    const root = path.resolve(
      this.options.dataRoot ?? dataRoot(settings.runtimeKey),
    );
    const [node, browser] = await Promise.all([
      resolveNodeExecutable(settings.nodeExecutable || undefined),
      resolveBrowserExecutable(settings.browserExecutable || undefined),
    ]);
    const lease = await RootLease.acquire(root);
    try {
      const store = await StateStore.open(root);
      const assets = await ensureRuntimeAssets(root);
      await mkdir(path.join(root, "processes"), { recursive: true });
      const runner = new WorkerRunner({
        nodeExecutable: node.path,
        runtimeDirectory: assets.directory,
        env: runtimeEnvironment(),
      });
      const runtime = {
        root,
        settings,
        store,
        lease,
        runner,
        node,
        browser,
      } as Runtime;
      runtime.owner = new BrowserOwner(root, browser.path, async () => {
        const result = await this.run(
          runtime,
          "bootstrap",
          {
            dataRoot: root,
            browserExecutable: browser.path,
            timeoutMs: 30_000,
          },
          randomUUID(),
          undefined,
          35_000,
        );
        if (!result.ok)
          throw new BrowserError(
            result.error?.code ?? "STARTUP_FAILED",
            result.error?.message ?? "Browser startup failed.",
          );
        return result.data;
      });
      await store.save();
      this.runtime = runtime;
      return runtime;
    } catch (error) {
      await lease.release();
      throw error;
    }
  }

  private async run(
    runtime: Runtime,
    entry: "worker" | "bootstrap",
    payload: Record<string, unknown>,
    requestId: string,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<RuntimeResult> {
    const recordPath = (identity: WorkerIdentity) =>
      path.join(runtime.root, "processes", `${identity.identity}.json`);
    const result = await runtime.runner.run(entry, payload, {
      requestId,
      signal,
      timeoutMs: timeoutMs ?? runtime.settings.defaultTimeoutMs + 2000,
      onReady: async (identity) => atomicJson(recordPath(identity), identity),
      onExit: async (identity) => {
        await unlink(recordPath(identity)).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
          },
        );
      },
    });
    if (result.error?.code === "STOP_UNCONFIRMED") {
      this.queue.block(result.error.message);
      throw new BrowserError(
        "STOP_UNCONFIRMED",
        result.error.message,
        "unknown",
      );
    }
    return result;
  }

  private async ensureBrowser(
    runtime: Runtime,
    signal?: AbortSignal,
  ): Promise<BrowserIdentity> {
    const browser = await runtime.owner.ensure(signal);
    if (runtime.store.state.browserGeneration !== browser.generation) {
      for (const session of runtime.store.state.sessions) {
        if (session.pages.length) session.state = "lost";
        session.controlEpoch += 1;
        session.pages = [];
        delete session.defaultPageId;
      }
      runtime.store.state.browserGeneration = browser.generation;
      this.snapshots.clear();
      await runtime.store.save();
    }
    return browser;
  }

  private async worker(
    runtime: Runtime,
    browser: BrowserIdentity,
    operation: Record<string, unknown>,
    requestId: string,
    signal?: AbortSignal,
    session?: BrowserSession,
    page?: BrowserPage,
    timeoutMs?: number,
  ): Promise<RuntimeResult> {
    try {
      const result = await this.run(
        runtime,
        "worker",
        {
          browser: {
            wsUrl: browser.wsUrl,
            generation: browser.generation,
            browserId: browser.browserId,
          },
          ...(session && page
            ? {
                scope: {
                  browserGeneration: browser.generation,
                  agentId: session.agentId,
                  spaceId: session.spaceId,
                  pageId: page.pageId,
                  targetId: page.targetId,
                  controlEpoch: session.controlEpoch,
                },
              }
            : {}),
          operation,
          timeoutMs: timeoutMs ?? runtime.settings.defaultTimeoutMs,
          snapshotLimit: runtime.settings.maxSnapshotChars,
        },
        requestId,
        signal,
        (timeoutMs ?? runtime.settings.defaultTimeoutMs) + 2000,
      );
      if (session)
        this.lastOperations.set(session.agentId, {
          actionState: result.actionState,
          inputReleased: result.cleanup?.inputReleased ?? true,
        });
      return result;
    } catch (error) {
      if (session)
        this.lastOperations.set(session.agentId, {
          actionState: resultError(error).actionState,
          inputReleased: resultError(error).actionState === "not_started",
        });
      throw error;
    }
  }

  private findSession(
    runtime: Runtime,
    agentId: string,
  ): BrowserSession | undefined {
    return runtime.store.state.sessions.find(
      (session) => session.agentId === agentId,
    );
  }

  private page(session: BrowserSession, pageId?: string): BrowserPage {
    const page = session.pages.find(
      (entry) => entry.pageId === (pageId ?? session.defaultPageId),
    );
    if (!page)
      throw new BrowserError(
        "PAGE_NOT_FOUND",
        "No owned page matches this request. Use ego_tabs, or explicitly create a new tab.",
      );
    return page;
  }

  private assertReady(session?: BrowserSession): void {
    if (session && ["paused", "pausing", "blocked"].includes(session.state)) {
      throw new BrowserError(
        "SPACE_PAUSED",
        "This browser space is paused. Resume only after the user asks you to continue.",
      );
    }
  }

  private async targets(
    runtime: Runtime,
    browser: BrowserIdentity,
    requestId: string,
    signal?: AbortSignal,
  ): Promise<Target[]> {
    const result = await this.worker(
      runtime,
      browser,
      { type: "targets" },
      requestId,
      signal,
    );
    if (!result.ok)
      throw new BrowserError(
        result.error?.code ?? "TARGETS_FAILED",
        result.error?.message ?? "Cannot read browser targets.",
      );
    return z.object({ targets: z.array(TargetSchema) }).parse(result.data)
      .targets;
  }

  private async recoverIntents(
    runtime: Runtime,
    browser: BrowserIdentity,
    requestId: string,
    signal?: AbortSignal,
  ): Promise<void> {
    const intents = runtime.store.state.intents.filter(
      (intent) => intent.browserGeneration === browser.generation,
    );
    if (!intents.length) return;
    const targets = await this.targets(runtime, browser, requestId, signal);
    for (const intent of intents) {
      const matches = targets.filter(
        (target) => target.url === `about:blank#paseo-init-${intent.nonce}`,
      );
      if (matches.length > 1)
        throw new BrowserError(
          "CREATION_CONFLICT",
          "More than one tab matches a pending creation marker. No page was adopted.",
        );
      if (matches.length === 1) this.commitPage(runtime, intent, matches[0]);
    }
    await runtime.store.save();
  }

  private commitPage(
    runtime: Runtime,
    intent: CreationIntent,
    target: { targetId: string; url: string; title?: string },
  ): BrowserPage {
    const session = this.findSession(runtime, intent.agentId);
    if (!session || session.spaceId !== intent.spaceId)
      throw new BrowserError(
        "SPACE_NOT_FOUND",
        "The page's original owner no longer exists.",
      );
    if (
      runtime.store.state.sessions.some((owner) =>
        owner.pages.some((page) => page.targetId === target.targetId),
      )
    ) {
      throw new BrowserError(
        "CREATION_CONFLICT",
        "This browser target is already managed. Ownership was not changed.",
      );
    }
    const page: BrowserPage = {
      pageId: intent.pageId,
      targetId: target.targetId,
      url: target.url,
      ...(target.title ? { title: target.title } : {}),
    };
    session.pages.push(page);
    session.defaultPageId = page.pageId;
    runtime.store.state.intents = runtime.store.state.intents.filter(
      (entry) => entry !== intent,
    );
    return page;
  }

  private async createPage(
    runtime: Runtime,
    browser: BrowserIdentity,
    session: BrowserSession,
    requestId: string,
    signal: AbortSignal,
  ): Promise<BrowserPage> {
    if (
      runtime.store.state.intents.some(
        (intent) =>
          intent.agentId === session.agentId &&
          intent.browserGeneration === browser.generation,
      )
    ) {
      throw new BrowserError(
        "CREATION_UNRESOLVED",
        "A previous tab creation is unresolved. Its marker is missing; creation was not repeated.",
        "unknown",
      );
    }
    const intent: CreationIntent = {
      requestId,
      agentId: session.agentId,
      spaceId: session.spaceId,
      pageId: randomUUID(),
      browserGeneration: browser.generation,
      nonce: randomUUID(),
    };
    runtime.store.state.intents.push(intent);
    await runtime.store.save();
    let result: RuntimeResult;
    try {
      result = await this.worker(
        runtime,
        browser,
        { type: "create", nonce: intent.nonce },
        requestId,
        signal,
      );
    } catch (error) {
      if (resultError(error).actionState === "not_started") {
        runtime.store.state.intents = runtime.store.state.intents.filter(
          (entry) => entry !== intent,
        );
        await runtime.store.save();
      }
      throw error;
    }
    if (!result.ok) {
      if (result.actionState === "not_started") {
        runtime.store.state.intents = runtime.store.state.intents.filter(
          (entry) => entry !== intent,
        );
        await runtime.store.save();
      }
      throw new BrowserError(
        result.error?.code ?? "CREATE_FAILED",
        result.error?.message ?? "Tab creation failed.",
        result.actionState === "not_started" ? "not_started" : "unknown",
      );
    }
    try {
      const target = z
        .object({ targetId: z.string(), url: z.string() })
        .parse(result.data);
      const page = this.commitPage(runtime, intent, target);
      await runtime.store.save();
      return page;
    } catch (error) {
      throw new BrowserError(
        "CREATION_UNRESOLVED",
        `A tab was created but its ownership could not be committed: ${errorDetails(error).message}`,
        "unknown",
      );
    }
  }

  private saveSnapshot(
    browser: BrowserIdentity,
    session: BrowserSession,
    page: BrowserPage,
    raw: unknown,
  ): SavedSnapshot {
    const snapshot = SnapshotSchema.parse(raw);
    const saved: SavedSnapshot = {
      snapshotId: randomUUID(),
      agentId: session.agentId,
      pageId: page.pageId,
      generation: browser.generation,
      epoch: session.controlEpoch,
      snapshot,
    };
    this.snapshots.set(page.pageId, saved);
    page.url = snapshot.url;
    page.title = snapshot.title;
    return saved;
  }

  private expectedDocument(
    browser: BrowserIdentity,
    session: BrowserSession,
    page: BrowserPage,
    input: OperationInput,
  ): Snapshot["document"] | undefined {
    const condition = input.condition as
      { kind?: string; locator?: Locator } | undefined;
    const locator = (input.locator ??
      (condition?.kind === "element" ? condition.locator : undefined)) as
      Locator | undefined;
    if (!locator) return undefined;
    const saved = this.snapshots.get(page.pageId);
    if (
      !saved ||
      saved.snapshotId !== input.snapshotId ||
      saved.agentId !== session.agentId ||
      saved.generation !== browser.generation ||
      saved.epoch !== session.controlEpoch
    ) {
      throw new BrowserError(
        "STALE_SNAPSHOT",
        "Observe this page with ego_snapshot before acting.",
      );
    }
    const normalized = JSON.stringify(LocatorSchema.parse(locator));
    if (
      !saved.snapshot.candidates.some(
        (candidate) =>
          candidate.unique !== false &&
          (candidate.matchCount === undefined || candidate.matchCount === 1) &&
          JSON.stringify(candidate.locator) === normalized,
      )
    ) {
      throw new BrowserError(
        "LOCATOR_NOT_OBSERVED",
        "Copy a complete locator from this snapshot's candidates. Arbitrary selectors are not accepted.",
      );
    }
    return saved.snapshot.document;
  }

  private response(
    result: RuntimeResult,
    requestId: string,
    browser: BrowserIdentity,
    session: BrowserSession,
    page: BrowserPage,
    epoch: number,
  ): BrowserResult {
    const data =
      result.data && typeof result.data === "object"
        ? ({ ...result.data } as Record<string, unknown>)
        : {};
    let saved: SavedSnapshot | undefined;
    if (
      data.snapshot &&
      session.controlEpoch === epoch &&
      session.state === "running"
    ) {
      saved = this.saveSnapshot(browser, session, page, data.snapshot);
      data.snapshot = {
        ...saved.snapshot,
        pageId: page.pageId,
        snapshotId: saved.snapshotId,
      };
    }
    const waitTimedOut =
      result.ok &&
      result.actionState === "completed" &&
      data.actionCompleted === true &&
      (data.wait as { status?: string } | undefined)?.status === "timed_out";
    const navigation = data.navigation as
      { status?: string; committed?: boolean; waitUntil?: string } | undefined;
    const navigationTimedOut = result.ok && navigation?.status === "timed_out";
    return {
      ok: result.ok && !waitTimedOut && !navigationTimedOut,
      actionState: result.actionState,
      requestId,
      pageId: page.pageId,
      ...(saved
        ? { snapshotId: saved.snapshotId, truncated: saved.snapshot.truncated }
        : {}),
      ...(Object.keys(data).length ? { data } : {}),
      ...(navigationTimedOut
        ? {
            error: {
              code: "NAVIGATION_TIMEOUT",
              message: navigation.committed
                ? `Navigation committed, but the requested ${navigation.waitUntil} state did not arrive before the deadline.`
                : "Navigation was sent, but its commit and requested readiness could not be confirmed before the deadline.",
              nextStep:
                "Inspect the returned snapshot or call ego_snapshot. Do not repeat navigation or create another tab solely to repair the wait.",
            },
          }
        : waitTimedOut
          ? {
              error: {
                code: "WAIT_TIMEOUT",
                message:
                  "The click completed, but the requested post-click condition did not appear before the wait deadline.",
                nextStep:
                  "Do not repeat the click. Inspect the returned snapshot or call ego_snapshot to observe the page again.",
              },
            }
          : result.error
            ? { error: result.error }
            : {}),
    };
  }

  async execute(
    agentId: string,
    operation: BrowserOperation,
    input: OperationInput,
    signal?: AbortSignal,
  ): Promise<BrowserResult> {
    const requestId = randomUUID();
    try {
      const parsed = OperationSchemas[operation].parse(input) as OperationInput;
      const runtime = await this.initialize();
      await runtime.store.flush();
      const currentSettings = BrowserSettingsSchema.parse(
        await this.readSettings(),
      );
      runtime.settings.defaultTimeoutMs = currentSettings.defaultTimeoutMs;
      runtime.settings.maxSnapshotChars = currentSettings.maxSnapshotChars;
      if (operation !== "tabs")
        this.assertReady(this.findSession(runtime, agentId));
      return await this.queue.enqueue(
        agentId,
        async (activeSignal) => {
          let session = this.findSession(runtime, agentId);
          if (operation !== "tabs") this.assertReady(session);
          if (operation === "tabs") {
            const current = await runtime.owner.inspect();
            if (current.identity) {
              await this.recoverIntents(
                runtime,
                current.identity,
                requestId,
                activeSignal,
              );
              const live = await this.targets(
                runtime,
                current.identity,
                requestId,
                activeSignal,
              );
              return {
                ok: true,
                actionState: "completed",
                requestId,
                data: {
                  pages:
                    session?.pages.map(({ pageId, targetId }) => {
                      const target = live.find(
                        (item) => item.targetId === targetId,
                      );
                      return {
                        pageId,
                        ...(target
                          ? {
                              url: target.url,
                              title: target.title ?? "",
                              available: true,
                            }
                          : { available: false }),
                      };
                    }) ?? [],
                },
              };
            }
            return {
              ok: true,
              actionState: "completed",
              requestId,
              data: {
                pages:
                  session?.pages.map(({ pageId }) => ({
                    pageId,
                    available: false,
                  })) ?? [],
              },
            };
          }
          const fresh = !session;
          if (fresh && parsed.pageId)
            throw new BrowserError(
              "PAGE_NOT_FOUND",
              "This agent does not own the requested page.",
            );
          if (fresh && (parsed.locator || parsed.snapshotId))
            throw new BrowserError(
              "STALE_SNAPSHOT",
              "This agent has no observed page. Navigate or create a tab first.",
            );
          if (!session) {
            session = {
              agentId,
              spaceId: randomUUID(),
              state: "ready",
              controlEpoch: 0,
              pages: [],
            };
            runtime.store.state.sessions.push(session);
            await runtime.store.save();
          }
          let browser: BrowserIdentity;
          try {
            browser = await this.ensureBrowser(runtime, activeSignal);
          } catch (error) {
            if (
              fresh &&
              session.state === "ready" &&
              !session.pages.length &&
              !runtime.store.state.intents.some(
                (intent) => intent.agentId === agentId,
              )
            ) {
              runtime.store.state.sessions =
                runtime.store.state.sessions.filter((item) => item !== session);
              await runtime.store.save();
            }
            throw error;
          }
          await this.recoverIntents(runtime, browser, requestId, activeSignal);
          this.assertReady(session);
          if (session.state === "lost" && operation !== "new_tab")
            throw new BrowserError(
              "SESSION_LOST",
              "The browser was restarted. Old pages are invalid; explicitly create a new tab to continue.",
            );
          const epoch = session.controlEpoch;
          session.state = "running";
          let page: BrowserPage;
          let created = false;
          let actionState: RuntimeResult["actionState"] = "not_started";
          try {
            page =
              fresh || operation === "new_tab"
                ? await this.createPage(
                    runtime,
                    browser,
                    session,
                    requestId,
                    activeSignal,
                  )
                : this.page(session, parsed.pageId as string | undefined);
            created = fresh || operation === "new_tab";
            if (created) actionState = "unknown";
            throwIfAborted(activeSignal);
            if (session.controlEpoch !== epoch)
              throw new BrowserError(
                "CANCELED",
                "Control of this space changed.",
              );
            const expectedDocument = this.expectedDocument(
              browser,
              session,
              page,
              parsed,
            );
            const type =
              operation === "new_tab"
                ? parsed.url
                  ? "navigate"
                  : "snapshot"
                : (runtimeOperation[
                    operation as keyof typeof runtimeOperation
                  ] ?? operation);
            const {
              pageId: _pageId,
              snapshotId: _snapshotId,
              timeoutMs,
              ...parameters
            } = parsed;
            if (writeOperations.has(operation))
              this.snapshots.delete(page.pageId);
            const result = await this.worker(
              runtime,
              browser,
              {
                ...parameters,
                type,
                ...(expectedDocument ? { expectedDocument } : {}),
              },
              requestId,
              activeSignal,
              session,
              page,
              timeoutMs as number | undefined,
            );
            if (created && result.actionState === "not_started") {
              result.actionState = "unknown";
              result.data = { ...result.data, createdPageId: page.pageId };
            }
            actionState = result.actionState;
            if (operation === "close_tab" && result.ok) {
              session.pages = session.pages.filter(
                (entry) => entry.pageId !== page.pageId,
              );
              if (session.defaultPageId === page.pageId)
                session.defaultPageId = session.pages[0]?.pageId;
            }
            try {
              return this.response(
                result,
                requestId,
                browser,
                session,
                page,
                epoch,
              );
            } catch (error) {
              return {
                ok: false,
                actionState: result.actionState,
                requestId,
                pageId: page.pageId,
                error: {
                  code: "INVALID_OBSERVATION",
                  message: errorDetails(error).message,
                },
              };
            }
          } catch (error) {
            if (resultError(error).actionState !== "not_started")
              actionState = resultError(error).actionState;
            if (
              created &&
              error instanceof Error &&
              (!("actionState" in error) || error.actionState === "not_started")
            ) {
              throw new BrowserError(
                errorDetails(error).code,
                `${error.message} A blank tab was already created; use ego_tabs before retrying.`,
                "unknown",
              );
            }
            throw error;
          } finally {
            if (session.state === "running") session.state = "ready";
            try {
              await runtime.store.save();
            } catch {
              throw new BrowserError(
                "PERSISTENCE_FAILED",
                "Browser state could not be saved. Inspect the page before retrying any action.",
                actionState,
              );
            }
          }
        },
        signal,
      );
    } catch (error) {
      return resultError(error, requestId);
    }
  }

  async status(agentId?: string): Promise<BrowserResult> {
    try {
      const runtime = await this.initialize();
      const browser = await runtime.owner.inspect();
      const configured = BrowserSettingsSchema.parse(await this.readSettings());
      const restartRequired = [
        "runtimeKey",
        "nodeExecutable",
        "browserExecutable",
      ].some(
        (key) =>
          configured[key as keyof BrowserSettings] !==
          runtime.settings[key as keyof BrowserSettings],
      );
      return {
        ok: true,
        actionState: "completed",
        data: JSON.parse(
          JSON.stringify({
            dependencies: { node: runtime.node, browser: runtime.browser },
            browser: {
              state: browser.state,
              generation: browser.identity?.generation,
              version: browser.identity?.version,
            },
            sessions: runtime.store.state.sessions
              .filter((session) => !agentId || session.agentId === agentId)
              .map(({ pages, ...session }) => ({
                ...session,
                pages: pages.map(({ targetId: _targetId, ...page }) => page),
              })),
            pendingCreations: runtime.store.state.intents.filter(
              (intent) => !agentId || intent.agentId === agentId,
            ).length,
            queue: this.queue.state,
            restartRequired,
          }),
        ) as Record<string, unknown>,
      };
    } catch (error) {
      return resultError(error);
    }
  }

  async handoff(agentId: string): Promise<BrowserResult> {
    try {
      const runtime = await this.initialize();
      const session = this.findSession(runtime, agentId);
      if (!session)
        throw new BrowserError(
          "SPACE_NOT_FOUND",
          "This agent has no managed browser space.",
        );
      session.state = "pausing";
      session.controlEpoch += 1;
      for (const page of session.pages) this.snapshots.delete(page.pageId);
      // Revoke immediately; persistence must not delay cancellation behind disk I/O.
      const stopping = this.queue.cancel(agentId);
      void stopping.catch(() => {});
      await runtime.store.save();
      try {
        await stopping;
      } catch (error) {
        session.state = "blocked";
        await runtime.store.save();
        throw error;
      }
      session.state = "paused";
      await runtime.store.save();
      const last = this.lastOperations.get(agentId);
      return {
        ok: true,
        actionState: "completed",
        data: {
          state: "paused",
          ...(last ? { lastOperation: last } : {}),
          message:
            last?.inputReleased === false
              ? "The worker has stopped, but input release could not be confirmed. Check for held keys or mouse buttons before using this window. Already-sent actions and site scripts may still finish."
              : "The worker has stopped. You can use this space's tabs. Already-sent actions and site scripts may still finish.",
        },
      };
    } catch (error) {
      return resultError(error);
    }
  }

  async resume(
    agentId: string,
    pageId?: string,
    signal?: AbortSignal,
  ): Promise<BrowserResult> {
    const requestId = randomUUID();
    try {
      const runtime = await this.initialize();
      return await this.queue.enqueue(
        agentId,
        async (activeSignal) => {
          const session = this.findSession(runtime, agentId);
          if (!session)
            throw new BrowserError(
              "SPACE_NOT_FOUND",
              "This agent has no managed browser space.",
            );
          if (session.state === "pausing")
            throw new BrowserError(
              "PAUSE_IN_PROGRESS",
              "Wait for the active worker to stop before resuming.",
            );
          if (session.state === "blocked")
            throw new BrowserError(
              "BLOCKED",
              "A previous worker must exit before resuming.",
            );
          if (session.pages.length === 0 && !pageId) {
            session.controlEpoch += 1;
            session.state = "ready";
            await runtime.store.save();
            return {
              ok: true,
              actionState: "completed",
              requestId,
              data: {
                state: "ready",
                message:
                  "This empty space is resumed. Explicitly create a new tab to continue.",
              },
            };
          }
          if (!pageId && session.pages.length > 1)
            throw new BrowserError(
              "PAGE_REQUIRED",
              "Choose a pageId when resuming a space with multiple tabs.",
            );
          const page = this.page(session, pageId ?? session.pages[0]?.pageId);
          const current = await runtime.owner.inspect();
          if (
            !current.identity ||
            current.identity.generation !==
              runtime.store.state.browserGeneration
          )
            throw new BrowserError(
              "SESSION_LOST",
              "The original browser is no longer available.",
            );
          session.controlEpoch += 1;
          const epoch = session.controlEpoch;
          session.state = "running";
          this.snapshots.delete(page.pageId);
          try {
            const result = await this.worker(
              runtime,
              current.identity,
              { type: "snapshot" },
              requestId,
              activeSignal,
              session,
              page,
            );
            const response = this.response(
              result,
              requestId,
              current.identity,
              session,
              page,
              epoch,
            );
            if (result.ok && session.controlEpoch === epoch) {
              session.defaultPageId = page.pageId;
              session.state = "ready";
            }
            return response;
          } finally {
            if (session.state === "running") session.state = "paused";
            await runtime.store.save();
          }
        },
        signal,
      );
    } catch (error) {
      return resultError(error, requestId);
    }
  }

  async dispose(): Promise<void> {
    this.closed = true;
    await this.queue.close();
    const runtime =
      this.runtime ?? (await this.initialization?.catch(() => undefined));
    if (!runtime) return;
    await runtime.runner.dispose();
    await runtime.owner.settle();
    await runtime.store.flush();
    await runtime.lease.release();
  }
}
