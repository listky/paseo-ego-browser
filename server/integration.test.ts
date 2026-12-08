import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { BrowserController } from "./controller";
import { processAlive } from "./root-lease";
import { BrowserSettingsSchema } from "../shared/settings";
import type { BrowserResult, Locator } from "../shared/browser";
import { WorkerRunner } from "./worker-runner";
import type { BrowserState } from "./state-store";

type Observed = {
  candidates: { locator: Locator; description: string }[];
  text: string;
};
function succeeded(result: BrowserResult): BrowserResult {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}
function locator(
  result: BrowserResult,
  match: (value: Locator) => boolean,
): Locator {
  const snapshot = result.data?.snapshot as Observed | undefined;
  assert.ok(snapshot, JSON.stringify(result));
  const candidate = snapshot.candidates.find((item) => match(item.locator));
  assert.ok(candidate, JSON.stringify(snapshot.candidates));
  return candidate.locator;
}
function target(result: BrowserResult, value: Locator) {
  return {
    pageId: result.pageId,
    snapshotId: result.snapshotId,
    locator: value,
  };
}

async function browserFailureContext(root: string): Promise<unknown> {
  const files = await Promise.all(
    ["browser.json", "browser-starting.json", "profile/DevToolsActivePort"].map(
      async (file) => {
        try {
          const content = await readFile(path.join(root, file), "utf8");
          const metadata = await stat(path.join(root, file));
          const value = file.endsWith(".json") ? JSON.parse(content) : content;
          return {
            file,
            modifiedAt: metadata.mtime.toISOString(),
            value,
            ...(typeof value === "object" && value?.pid
              ? { processAlive: processAlive(value.pid) }
              : {}),
          };
        } catch (error) {
          return { file, error: (error as NodeJS.ErrnoException).code };
        }
      },
    ),
  );
  let endpoint: unknown;
  const portFile = files.find(
    ({ file }) => file === "profile/DevToolsActivePort",
  );
  if (portFile && "value" in portFile && typeof portFile.value === "string") {
    const [port, browserPath] = portFile.value.trim().split(/\r?\n/u);
    if (/^\d+$/u.test(port) && Number(port) > 0 && Number(port) <= 65535) {
      const probe = new AbortController();
      const timer = setTimeout(() => probe.abort(), 750);
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
          signal: probe.signal,
        });
        endpoint = {
          expectedBrowserPath: browserPath,
          status: response.status,
          value: await response.json(),
        };
      } catch (error) {
        endpoint = { error: (error as Error).message };
      } finally {
        clearTimeout(timer);
      }
    }
  }
  let profileProcesses: unknown;
  if (process.platform === "win32") {
    try {
      const { stdout } = await promisify(execFile)(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          "@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:PASEO_TEST_PROFILE) } | Select-Object ProcessId,ParentProcessId,Name) | ConvertTo-Json -Compress",
        ],
        {
          env: {
            ...process.env,
            PASEO_TEST_PROFILE: path.join(root, "profile"),
          },
          timeout: 3000,
          windowsHide: true,
        },
      );
      profileProcesses = JSON.parse(stdout || "[]");
    } catch (error) {
      profileProcesses = { error: (error as Error).message };
    }
  }
  return { root, files, endpoint, profileProcesses };
}

async function closeTestBrowser(root: string): Promise<void> {
  let identity: { wsUrl?: string; pid: number; profileDir: string } | undefined;
  for (const file of ["browser.json", "browser-starting.json"]) {
    let candidate: NonNullable<typeof identity>;
    try {
      candidate = JSON.parse(await readFile(path.join(root, file), "utf8"));
    } catch (error) {
      // A startup failure can leave only browser-starting.json.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    assert.equal(
      path.resolve(candidate.profileDir),
      path.join(root, "profile"),
    );
    assert.ok(Number.isInteger(candidate.pid) && candidate.pid > 0);
    if (processAlive(candidate.pid)) {
      identity = candidate;
      break;
    }
  }
  if (!identity) return;
  if (!identity.wsUrl) {
    // A failed bootstrap can leave its owned Chrome running before browser.json
    // is committed. Close it before removing the profile or Windows retries
    // locked-file removal for minutes and hides the original startup failure.
    try {
      const [port, browserPath] = (
        await readFile(
          path.join(identity.profileDir, "DevToolsActivePort"),
          "utf8",
        )
      )
        .trim()
        .split(/\r?\n/u);
      assert.match(port, /^\d+$/u);
      assert.match(browserPath, /^\/devtools\/browser\/[\w-]+$/u);
      identity.wsUrl = `ws://127.0.0.1:${port}${browserPath}`;
    } catch {
      process.kill(identity.pid);
      for (
        let attempt = 0;
        attempt < 50 && processAlive(identity.pid);
        attempt++
      )
        await delay(100);
      assert.equal(
        processAlive(identity.pid),
        false,
        "Starting test browser still alive",
      );
      return;
    }
  }
  const wsUrl = identity.wsUrl;
  try {
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        socket.close();
        reject(new Error("Test browser did not close."));
      }, 5000);
      socket.onopen = () =>
        socket.send(JSON.stringify({ id: 1, method: "Browser.close" }));
      socket.onclose = () => {
        clearTimeout(timer);
        resolve();
      };
      socket.onerror = () => {
        clearTimeout(timer);
        reject(new Error("Cannot connect to test browser for cleanup."));
      };
    });
  } catch {
    // A failed startup may publish a port before CDP becomes reachable. The
    // recorded process belongs to this exact temporary profile and must still
    // be reaped before removing its files.
  }
  for (let attempt = 0; attempt < 50 && processAlive(identity.pid); attempt++)
    await delay(100);
  if (processAlive(identity.pid)) {
    // Chrome and Edge may retain a background process after Browser.close.
    process.kill(identity.pid);
    for (let attempt = 0; attempt < 50 && processAlive(identity.pid); attempt++)
      await delay(100);
  }
  assert.equal(processAlive(identity.pid), false, "Test browser still alive");
}

test(
  "real browser: isolation, strict actions, pause, reload and restart",
  { skip: process.env.PASEO_EGO_INTEGRATION !== "1", timeout: 180_000 },
  async (suite) => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "paseo-ego-integration-"),
    );
    const server = createServer((request, response) => {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(`<!doctype html><html><head><title>Fixture ${request.url}</title></head><body>
      <h1>Browser fixture</h1><label for="name">Full name</label><input id="name" data-testid="name" onkeydown="if(event.key==='Enter')document.title='Entered'">
      <button id="save" onclick="document.title='Saved';document.querySelector('#message').textContent=document.querySelector('#name').value">Save</button>
      <button id="duplicate" onclick="document.querySelector('#save').after(document.querySelector('#save').cloneNode(true))">Duplicate save</button>
      <select id="choice" aria-label="Choice" onchange="document.title='Choice '+this.value"><option value="one">One</option><option value="two">Two</option></select>
      <p id="message">Waiting</p><a href="/next">Next page</a><div style="height:2000px">Scrollable area</div>
      <script>addEventListener('scroll',()=>document.querySelector('#message').textContent='Scrolled '+Math.round(scrollY))</script></body></html>`);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}`;
    let browserExecutable = "";
    const settings = async () =>
      BrowserSettingsSchema.parse({
        nodeExecutable: process.execPath,
        browserExecutable,
      });
    let controller = new BrowserController(settings, { dataRoot: root });
    let a: BrowserResult;
    let b: BrowserResult;
    try {
      await suite.test("status does not launch the browser", async () => {
        const status = succeeded(await controller.status());
        assert.equal(
          (status.data?.browser as { state: string }).state,
          "stopped",
        );
      });
      await suite.test("agents get separate owned pages", async () => {
        [a, b] = await Promise.all([
          controller.execute("agent-a", "navigate", { url: `${url}/a` }),
          controller.execute("agent-b", "navigate", { url: `${url}/b` }),
        ]);
        succeeded(a);
        succeeded(b);
        assert.notEqual(a.pageId, b.pageId);
        const denied = await controller.execute("agent-a", "snapshot", {
          pageId: b.pageId,
        });
        assert.equal(denied.error?.code, "PAGE_NOT_FOUND");
        const freshDenied = await controller.execute("new-agent", "close_tab", {
          pageId: b.pageId,
        });
        assert.equal(freshDenied.error?.code, "PAGE_NOT_FOUND");
        assert.equal(
          (
            succeeded(await controller.status("new-agent")).data
              ?.sessions as unknown[]
          ).length,
          0,
        );
      });
      await suite.test(
        "fill and click use observed locators; prior snapshots expire",
        async () => {
          const input = locator(
            a,
            (item) =>
              (item.kind === "label" && item.text === "Full name") ||
              (item.kind === "testId" && item.value === "name"),
          );
          const filled = succeeded(
            await controller.execute("agent-a", "fill", {
              ...target(a, input),
              text: "Ada",
            }),
          );
          const expired = await controller.execute("agent-a", "fill", {
            ...target(a, input),
            text: "Wrong",
          });
          assert.equal(expired.error?.code, "STALE_SNAPSHOT");
          const save = locator(
            filled,
            (item) =>
              item.kind === "role" &&
              item.role === "button" &&
              item.name === "Save",
          );
          a = succeeded(
            await controller.execute("agent-a", "click", target(filled, save)),
          );
          assert.match((a.data?.snapshot as Observed).text, /Ada/u);
          assert.equal(
            (a.data?.snapshot as { title: string }).title,
            "Saved",
            "click must trigger the site's handler",
          );
        },
      );
      await suite.test(
        "current ambiguity fails instead of choosing the first match",
        async () => {
          const save = locator(
            a,
            (item) => item.kind === "role" && item.name === "Save",
          );
          const duplicate = locator(
            a,
            (item) => item.kind === "role" && item.name === "Duplicate save",
          );
          a = succeeded(
            await controller.execute("agent-a", "click", target(a, duplicate)),
          );
          const result = await controller.execute(
            "agent-a",
            "click",
            target(a, save),
          );
          assert.ok(
            ["AMBIGUOUS_TARGET", "LOCATOR_NOT_OBSERVED"].includes(
              result.error?.code ?? "",
            ),
            JSON.stringify(result),
          );
        },
      );
      await suite.test(
        "select, press, scroll and condition waits affect the real page",
        async () => {
          b = succeeded(await controller.execute("agent-b", "snapshot", {}));
          b = succeeded(
            await controller.execute("agent-b", "select", {
              ...target(
                b,
                locator(
                  b,
                  (item) => item.kind === "label" && item.text === "Choice",
                ),
              ),
              option: { value: "two" },
            }),
          );
          assert.equal(
            (b.data?.snapshot as { title: string }).title,
            "Choice two",
          );
          b = succeeded(
            await controller.execute("agent-b", "press", {
              ...target(
                b,
                locator(
                  b,
                  (item) => item.kind === "testId" && item.value === "name",
                ),
              ),
              key: "Enter",
            }),
          );
          assert.equal(
            (b.data?.snapshot as { title: string }).title,
            "Entered",
          );
          b = succeeded(
            await controller.execute("agent-b", "wait", {
              pageId: b.pageId,
              snapshotId: b.snapshotId,
              condition: {
                kind: "element",
                locator: locator(
                  b,
                  (item) => item.kind === "testId" && item.value === "name",
                ),
                state: "visible",
              },
            }),
          );
          b = succeeded(
            await controller.execute("agent-b", "scroll", {
              ...target(
                b,
                locator(
                  b,
                  (item) => item.kind === "css" && item.selector === "body",
                ),
              ),
              deltaY: 600,
            }),
          );
          await delay(150);
          b = succeeded(await controller.execute("agent-b", "snapshot", {}));
          assert.match((b.data?.snapshot as Observed).text, /Scrolled [1-9]/u);
          const info = succeeded(
            await controller.execute("agent-b", "page_info", {}),
          );
          assert.equal(info.data?.url, `${url}/b`);
        },
      );
      await suite.test(
        "handoff cancels an active wait while other agents remain usable",
        async () => {
          const waiting = controller.execute("agent-a", "wait", {
            pageId: a.pageId,
            condition: { kind: "url", value: "/never", match: "contains" },
            timeoutMs: 20_000,
          });
          await delay(300);
          succeeded(await controller.handoff("agent-a"));
          assert.equal((await waiting).ok, false);
          const paused = await controller.execute("agent-a", "navigate", {
            url,
          });
          assert.equal(paused.error?.code, "SPACE_PAUSED");
          succeeded(await controller.execute("agent-b", "snapshot", {}));
          a = succeeded(await controller.resume("agent-a"));
        },
      );
      await suite.test(
        "multi-tab resume requires an explicit page",
        async () => {
          const second = succeeded(
            await controller.execute("agent-a", "new_tab", {
              url: `${url}/second`,
            }),
          );
          succeeded(await controller.handoff("agent-a"));
          assert.equal(
            (await controller.resume("agent-a")).error?.code,
            "PAGE_REQUIRED",
          );
          a = succeeded(await controller.resume("agent-a", second.pageId));
          assert.equal(a.pageId, second.pageId);
        },
      );
      await suite.test(
        "reload keeps the browser and page ownership, but discards old snapshots",
        async () => {
          const before = JSON.parse(
            await readFile(path.join(root, "browser.json"), "utf8"),
          );
          await controller.dispose();
          assert.equal(processAlive(before.pid), true);
          controller = new BrowserController(settings, { dataRoot: root });
          const tabs = succeeded(
            await controller.execute("agent-a", "tabs", {}),
          );
          assert.equal((tabs.data?.pages as unknown[]).length, 2);
          const stale = await controller.execute(
            "agent-a",
            "click",
            target(
              a,
              locator(
                a,
                (item) => item.kind === "role" && item.name === "Save",
              ),
            ),
          );
          assert.equal(stale.error?.code, "STALE_SNAPSHOT");
          b = succeeded(await controller.execute("agent-b", "snapshot", {}));
        },
      );
      await suite.test(
        "closing the last page never switches to another agent",
        async () => {
          succeeded(
            await controller.execute("agent-b", "close_tab", {
              pageId: b.pageId,
            }),
          );
          assert.equal(
            (await controller.execute("agent-b", "snapshot", {})).error?.code,
            "PAGE_NOT_FOUND",
          );
          assert.deepEqual(
            succeeded(await controller.execute("agent-b", "tabs", {})).data
              ?.pages,
            [],
          );
          succeeded(await controller.handoff("agent-b"));
          const resumed = succeeded(await controller.resume("agent-b"));
          assert.equal(resumed.data?.state, "ready");
          b = succeeded(await controller.execute("agent-b", "new_tab", {}));
          assert.notEqual(b.pageId, a.pageId);
        },
      );
      await suite.test(
        "lost creation responses recover only the exact owned nonce",
        async () => {
          await controller.dispose();
          const identity = JSON.parse(
            await readFile(path.join(root, "browser.json"), "utf8"),
          );
          const state = JSON.parse(
            await readFile(path.join(root, "state.json"), "utf8"),
          ) as BrowserState;
          const owner = state.sessions.find(
            (item) => item.agentId === "agent-b",
          )!;
          const intent = {
            requestId: "lost-create-response",
            agentId: owner.agentId,
            spaceId: owner.spaceId,
            pageId: "recovered-page",
            browserGeneration: identity.generation,
            nonce: "recover-exact-marker",
          };
          state.intents.push(intent);
          await writeFile(path.join(root, "state.json"), JSON.stringify(state));
          const versions = await readdir(path.join(root, "runtime"));
          const runner = new WorkerRunner({
            nodeExecutable: process.execPath,
            runtimeDirectory: path.join(root, "runtime", versions[0]),
          });
          const created = await runner.run("worker", {
            browser: identity,
            operation: { type: "create", nonce: intent.nonce },
          });
          assert.equal(created.ok, true, JSON.stringify(created));
          const unmanaged = await runner.run("worker", {
            browser: identity,
            operation: { type: "create", nonce: "manual-unmanaged-marker" },
          });
          assert.equal(unmanaged.ok, true);
          await runner.dispose();
          controller = new BrowserController(settings, { dataRoot: root });
          const recovered = succeeded(
            await controller.execute("agent-b", "tabs", {}),
          );
          const pages = recovered.data?.pages as {
            pageId: string;
            url: string;
          }[];
          assert.equal(pages.length, 2);
          assert.equal(
            pages.find((item) => item.pageId === intent.pageId)?.url,
            `about:blank#paseo-init-${intent.nonce}`,
          );
          assert.ok(
            !pages.some((item) => item.url.includes("manual-unmanaged-marker")),
          );
          const saved = JSON.parse(
            await readFile(path.join(root, "state.json"), "utf8"),
          ) as BrowserState;
          assert.equal(saved.intents.length, 0);
        },
      );
      await suite.test(
        "browser restart invalidates old pages instead of adopting by URL",
        async () => {
          const previous = JSON.parse(
            await readFile(path.join(root, "browser.json"), "utf8"),
          );
          await closeTestBrowser(root);
          const previousEndpoint = new URL(previous.wsUrl);
          const endpointFile = path.join(root, "profile", "DevToolsActivePort");
          // A stopped browser can leave its old endpoint file behind. Always
          // exercise this restart path, including on Chrome builds that remove
          // the file during shutdown.
          await writeFile(
            endpointFile,
            `${previousEndpoint.port}\n${previousEndpoint.pathname}`,
          );
          const result = await controller.execute("agent-a", "snapshot", {
            pageId: a.pageId,
          });
          if (result.error?.code !== "SESSION_LOST")
            suite.diagnostic(JSON.stringify(await browserFailureContext(root)));
          assert.equal(
            result.error?.code,
            "SESSION_LOST",
            JSON.stringify(result),
          );
          const restarted = JSON.parse(
            await readFile(path.join(root, "browser.json"), "utf8"),
          );
          assert.notEqual(restarted.browserId, previous.browserId);
          assert.notEqual(restarted.generation, previous.generation);
          const restartedEndpoint = new URL(restarted.wsUrl);
          assert.equal(
            (await readFile(endpointFile, "utf8")).trim(),
            `${restartedEndpoint.port}\n${restartedEndpoint.pathname}`,
            "A restarted browser must publish its own endpoint, not reuse the stale file.",
          );
          const replacement = succeeded(
            await controller.execute("agent-a", "new_tab", {}),
          );
          assert.notEqual(replacement.pageId, a.pageId);
        },
      );
      const edgePath = path.join(
        process.env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)",
        "Microsoft",
        "Edge",
        "Application",
        "msedge.exe",
      );
      await suite.test(
        "a stopped browser can be explicitly changed from Chrome to Edge",
        { skip: process.platform !== "win32" || !existsSync(edgePath) },
        async () => {
          await closeTestBrowser(root);
          await controller.dispose();
          browserExecutable = edgePath;
          controller = new BrowserController(settings, { dataRoot: root });
          const result = await controller.execute("edge-agent", "navigate", {
            url: `${url}/edge`,
          });
          if (!result.ok)
            suite.diagnostic(JSON.stringify(await browserFailureContext(root)));
          succeeded(result);
          const identity = JSON.parse(
            await readFile(path.join(root, "browser.json"), "utf8"),
          );
          assert.equal(
            identity.executable.toLowerCase(),
            edgePath.toLowerCase(),
          );
        },
      );
    } finally {
      await controller.dispose();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await closeTestBrowser(root);
      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    }
  },
);

test(
  "real browser: observation improvements",
  { skip: process.env.PASEO_EGO_INTEGRATION !== "1", timeout: 90_000 },
  async (suite) => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "paseo-ego-observation-"),
    );
    const server = createServer((request, response) => {
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
      let body: string;
      if (pathname === "/scope") {
        const navigation = Array.from(
          { length: 250 },
          (_, index) =>
            `<button>Global navigation ${index}: ${"Navigation information ".repeat(6)}</button>`,
        ).join("\n");
        body = `<nav>${navigation}</nav>
          <main id="main-content"><h1>Search users</h1>
            <section id="results" aria-label="Results">
              <article><h2><a id="display-name" href="/profile">Listky</a> <a id="username" href="/profile">listky</a></h2>
                <p>Repository author from the search results</p>
              </article>
              <button id="result-action">Shared action</button>
              <a href="/same">Repeated profile</a><a href="/same">Repeated profile</a>
            </section>
            <p>Outside the results region</p>
          </main><footer><button>Shared action</button></footer>`;
      } else if (pathname === "/viewport") {
        body = `<header>Visible viewport banner</header><main>
          <p>Viewport opening content</p><button id="top-action">Top action</button>
          <div style="height:4000px"></div>
          <p>Below viewport content</p><button id="bottom-action">Bottom action</button>
        </main>`;
      } else if (pathname === "/destination") {
        body = '<main data-testid="route-ready">Destination content</main>';
      } else {
        body = `<button id="repositories">Repositories 34</button>
          <a id="destination" href="/destination">Open destination</a>
          <main id="content">Overview</main>
          <script>
            let clicks = 0;
            document.querySelector('#repositories').onclick = () => {
              document.title = 'Clicks ' + (++clicks);
              history.pushState({}, '', '?tab=repositories');
              setTimeout(() => {
                document.querySelector('#content').innerHTML = '<input type="search" aria-label="Find a repository…" placeholder="Find a repository…"><p>Repository list is ready</p>';
              }, 800);
            };
          </script>`;
      }
      response.end(
        `<!doctype html><html><head><title>Observation fixture</title></head><body>${body}</body></html>`,
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}`;
    const controller = new BrowserController(
      async () =>
        BrowserSettingsSchema.parse({ nodeExecutable: process.execPath }),
      { dataRoot: root },
    );
    const navigate = async (route: string) =>
      succeeded(
        await controller.execute("observer", "navigate", {
          url: `${url}${route}`,
        }),
      );
    const repositories = (result: BrowserResult) =>
      target(
        result,
        locator(
          result,
          (item) => item.kind === "role" && item.name === "Repositories 34",
        ),
      );
    try {
      await suite.test(
        "click waits for delayed content after an immediate SPA URL change",
        async () => {
          const before = await navigate("/spa");
          assert.match((before.data?.snapshot as Observed).text, /Overview/u);
          assert.ok(
            !(before.data?.snapshot as Observed).candidates.some(
              ({ locator }) =>
                locator.kind === "role" &&
                locator.name === "Find a repository…",
            ),
          );
          const result = succeeded(
            await controller.execute("observer", "click", {
              ...repositories(before),
              waitFor: {
                kind: "element",
                locator: {
                  kind: "role",
                  role: "searchbox",
                  name: "Find a repository…",
                },
                state: "visible",
              },
              waitTimeoutMs: 5000,
            }),
          );
          assert.equal(result.actionState, "completed");
          const snapshot = result.data?.snapshot as Observed & {
            url: string;
            title: string;
          };
          assert.match(snapshot.url, /\?tab=repositories$/u);
          assert.match(snapshot.text, /Repository list is ready/u);
          assert.doesNotMatch(snapshot.text, /Overview/u);
          assert.equal(snapshot.title, "Clicks 1");
          assert.equal(
            (result.data?.wait as { status: string }).status,
            "satisfied",
          );
        },
      );
      await suite.test(
        "post-click timeout preserves completion, observation and one click",
        async () => {
          const before = await navigate("/spa");
          const result = await controller.execute("observer", "click", {
            ...repositories(before),
            waitFor: {
              kind: "element",
              locator: { kind: "testId", value: "never-created" },
              state: "visible",
            },
            waitTimeoutMs: 100,
          });
          assert.equal(result.ok, false, JSON.stringify(result));
          assert.equal(result.error?.code, "WAIT_TIMEOUT");
          assert.equal(result.actionState, "completed");
          assert.equal(
            (result.data?.wait as { status: string }).status,
            "timed_out",
          );
          assert.ok(
            result.snapshotId,
            "A wait timeout must retain a usable observation.",
          );
          assert.equal(
            (result.data?.snapshot as { title: string }).title,
            "Clicks 1",
          );
          const info = succeeded(
            await controller.execute("observer", "page_info", {}),
          );
          assert.equal(
            info.data?.title,
            "Clicks 1",
            "Waiting must never replay the click.",
          );
        },
      );
      await suite.test(
        "post-click element waits follow a full document navigation",
        async () => {
          const before = await navigate("/spa");
          const result = succeeded(
            await controller.execute("observer", "click", {
              ...target(
                before,
                locator(
                  before,
                  (item) =>
                    item.kind === "css" && item.selector === "#destination",
                ),
              ),
              waitFor: {
                kind: "element",
                locator: { kind: "testId", value: "route-ready" },
                state: "visible",
              },
              waitTimeoutMs: 5000,
            }),
          );
          assert.match(
            (result.data?.snapshot as Observed).text,
            /Destination content/u,
          );
          assert.equal(
            (result.data?.wait as { status: string }).status,
            "satisfied",
          );
        },
      );
      await suite.test(
        "main and observed region scopes filter before output limits",
        async () => {
          const full = await navigate("/scope");
          assert.equal(full.truncated, true);
          assert.match((full.data?.snapshot as Observed).text, /\[TRUNCATED:/u);
          assert.equal(
            (full.data?.snapshot as { truncation: { text: boolean } })
              .truncation.text,
            true,
          );
          const main = succeeded(
            await controller.execute("observer", "snapshot", { scope: "main" }),
          );
          const snapshot = main.data?.snapshot as Observed;
          assert.match(snapshot.text, /Search users/u);
          assert.match(
            snapshot.text,
            /Repository author from the search results/u,
          );
          assert.doesNotMatch(snapshot.text, /Global navigation/u);
          assert.equal(main.truncated, false);
          const region = succeeded(
            await controller.execute("observer", "snapshot", {
              ...target(
                main,
                locator(
                  main,
                  (item) => item.kind === "css" && item.selector === "#results",
                ),
              ),
              scope: "region",
            }),
          );
          assert.match(
            (region.data?.snapshot as Observed).text,
            /Repository author from the search results/u,
          );
          assert.doesNotMatch(
            (region.data?.snapshot as Observed).text,
            /Search users|Outside the results region/u,
          );
          const unobserved = await controller.execute("observer", "snapshot", {
            ...target(region, { kind: "css", selector: "#not-observed" }),
            scope: "region",
          });
          assert.equal(unobserved.error?.code, "LOCATOR_NOT_OBSERVED");
          const stale = await controller.execute("observer", "snapshot", {
            ...target(main, { kind: "css", selector: "#results" }),
            scope: "region",
          });
          assert.equal(stale.error?.code, "STALE_SNAPSHOT");
        },
      );
      await suite.test(
        "nested result links carry exact inline locators and global uniqueness",
        async () => {
          await navigate("/scope");
          const result = succeeded(
            await controller.execute("observer", "snapshot", { scope: "main" }),
          );
          const snapshot = result.data?.snapshot as Observed;
          for (const name of ["Listky", "listky"]) {
            const inline = snapshot.text
              .split("\n")
              .find((line) => line.includes(`link "${name}"`));
            assert.ok(inline, snapshot.text);
            const value = locator(
              result,
              (item) =>
                item.kind === "role" &&
                item.role === "link" &&
                item.name === name,
            );
            assert.ok(
              inline.includes(`locator=${JSON.stringify(value)}`),
              inline,
            );
            assert.match(inline, /matchCount=1, unique=true/u);
          }
          const ambiguous = snapshot.text
            .split("\n")
            .filter((line) => line.includes('link "Repeated profile"'));
          assert.equal(ambiguous.length, 2, snapshot.text);
          for (const line of ambiguous)
            assert.match(line, /matchCount=2, unique=false/u);
          assert.ok(
            !snapshot.candidates.some(
              ({ locator }) =>
                locator.kind === "role" && locator.name === "Repeated profile",
            ),
          );
          assert.ok(
            !snapshot.candidates.some(
              ({ locator }) =>
                locator.kind === "role" && locator.name === "Shared action",
            ),
            "A locator must stay ambiguous when another match is outside the selected scope.",
          );
          const clicked = succeeded(
            await controller.execute("observer", "click", {
              ...target(
                result,
                locator(
                  result,
                  (item) =>
                    item.kind === "role" &&
                    item.role === "link" &&
                    item.name === "listky",
                ),
              ),
              waitFor: { kind: "url", value: "/profile", match: "contains" },
              waitTimeoutMs: 5000,
            }),
          );
          assert.equal(clicked.actionState, "completed");
          const info = succeeded(
            await controller.execute("observer", "page_info", {}),
          );
          assert.equal(info.data?.url, `${url}/profile`);
        },
      );
      await suite.test(
        "viewport scope excludes rendered content below the fold",
        async () => {
          const full = await navigate("/viewport");
          assert.match(
            (full.data?.snapshot as Observed).text,
            /Below viewport content/u,
          );
          const viewport = succeeded(
            await controller.execute("observer", "snapshot", {
              scope: "viewport",
            }),
          );
          const snapshot = viewport.data?.snapshot as Observed;
          assert.match(snapshot.text, /Viewport opening content/u);
          assert.doesNotMatch(
            snapshot.text,
            /Below viewport content|Bottom action/u,
          );
          assert.ok(
            !snapshot.candidates.some(
              ({ locator }) =>
                locator.kind === "css" && locator.selector === "#bottom-action",
            ),
          );
        },
      );
    } finally {
      await controller.dispose();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await closeTestBrowser(root);
      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    }
  },
);

test(
  "real browser: navigation readiness with an unfinished image",
  { skip: process.env.PASEO_EGO_INTEGRATION !== "1", timeout: 45_000 },
  async (suite) => {
    const root = await mkdtemp(
      path.join(os.tmpdir(), "paseo-ego-navigation-readiness-"),
    );
    const pageRequests = new Map<string, number>();
    const server = createServer((request, response) => {
      if (request.url?.startsWith("/never.png")) {
        response.writeHead(200, { "Content-Type": "image/png" });
        response.flushHeaders();
        // Keep the load event pending while DOMContentLoaded and body are ready.
        return;
      }
      const requestPath = request.url ?? "/";
      pageRequests.set(requestPath, (pageRequests.get(requestPath) ?? 0) + 1);
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(`<!doctype html><html><head><title>Loading</title></head><body>
        <main><h1>Readable navigation content</h1><p>Body available before the image finishes.</p>
        <img src="/never.png?from=${encodeURIComponent(requestPath)}" alt="Pending image"></main>
        <script>
          addEventListener('DOMContentLoaded', () => document.title = 'Document ready');
          addEventListener('load', () => document.title = 'Fully loaded');
        </script></body></html>`);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}`;
    const controller = new BrowserController(
      async () =>
        BrowserSettingsSchema.parse({ nodeExecutable: process.execPath }),
      { dataRoot: root },
    );
    const navigationTimeoutMs = 5000;
    function assertNavigation(
      result: BrowserResult,
      status: "ready" | "timed_out",
      waitUntil: "domcontentloaded" | "load",
    ) {
      const { timeoutMs, ...navigation } = result.data?.navigation as {
        timeoutMs: number;
      };
      assert.deepEqual(navigation, { status, waitUntil, committed: true });
      assert.ok(timeoutMs > 0 && timeoutMs <= navigationTimeoutMs);
      assert.equal(result.actionState, "completed");
      assert.ok(result.snapshotId, JSON.stringify(result));
      assert.match(
        (result.data?.snapshot as Observed).text,
        /Readable navigation content/u,
      );
    }
    try {
      // Exclude browser startup from each navigation's short readiness budget.
      succeeded(await controller.execute("navigator", "new_tab", {}));
      for (const action of ["navigate", "new_tab"] as const) {
        await suite.test(
          `${action} defaults to DOMContentLoaded and returns a readable body`,
          async () => {
            const requestPath = `/${action}-default`;
            const result = succeeded(
              await controller.execute("navigator", action, {
                url: `${url}${requestPath}`,
                timeoutMs: navigationTimeoutMs,
              }),
            );
            assertNavigation(result, "ready", "domcontentloaded");
            assert.equal(pageRequests.get(requestPath), 1);
          },
        );
        await suite.test(
          `${action} reports a completed navigation with a snapshot when load times out`,
          async () => {
            const requestPath = `/${action}-load`;
            const result = await controller.execute("navigator", action, {
              url: `${url}${requestPath}`,
              waitUntil: "load",
              timeoutMs: navigationTimeoutMs,
            });
            assert.equal(result.ok, false, JSON.stringify(result));
            assert.equal(
              result.error?.code,
              "NAVIGATION_TIMEOUT",
              JSON.stringify(result),
            );
            assertNavigation(result, "timed_out", "load");
            assert.equal(
              pageRequests.get(requestPath),
              1,
              "Navigation must not replay.",
            );
          },
        );
      }
    } finally {
      await controller.dispose();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await closeTestBrowser(root);
      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    }
  },
);

test(
  "canceling cold startup leaves an idle browser without navigating",
  { skip: process.env.PASEO_EGO_INTEGRATION !== "1", timeout: 60_000 },
  async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "paseo-ego-cancel-"));
    const controller = new BrowserController(
      async () =>
        BrowserSettingsSchema.parse({ nodeExecutable: process.execPath }),
      { dataRoot: root },
    );
    try {
      succeeded(await controller.status());
      const abort = new AbortController();
      const navigation = controller.execute(
        "cancelled-agent",
        "navigate",
        { url: "http://127.0.0.1:1/must-not-navigate" },
        abort.signal,
      );
      for (let i = 0; i < 100; i++) {
        const status = succeeded(await controller.status());
        if ((status.data?.browser as { state: string }).state === "starting")
          break;
        await delay(10);
      }
      abort.abort();
      assert.equal((await navigation).ok, false);
      // dispose waits for the independent bounded bootstrap, while retaining Chrome.
      await controller.dispose();
      const identity = JSON.parse(
        await readFile(path.join(root, "browser.json"), "utf8"),
      );
      assert.equal(processAlive(identity.pid), true);
      const state = JSON.parse(
        await readFile(path.join(root, "state.json"), "utf8"),
      ) as BrowserState;
      assert.equal(state.sessions.flatMap((item) => item.pages).length, 0);
    } finally {
      await controller.dispose();
      await closeTestBrowser(root);
      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    }
  },
);
