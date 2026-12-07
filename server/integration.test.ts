import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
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

async function closeTestBrowser(root: string): Promise<void> {
  let identity: { wsUrl: string; pid: number };
  try {
    identity = JSON.parse(
      await readFile(path.join(root, "browser.json"), "utf8"),
    );
  } catch {
    return;
  }
  if (!processAlive(identity.pid)) return;
  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(identity.wsUrl);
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
  for (let attempt = 0; attempt < 50 && processAlive(identity.pid); attempt++)
    await delay(100);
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
          await closeTestBrowser(root);
          const result = await controller.execute("agent-a", "snapshot", {
            pageId: a.pageId,
          });
          assert.equal(
            result.error?.code,
            "SESSION_LOST",
            JSON.stringify(result),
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
          succeeded(
            await controller.execute("edge-agent", "navigate", {
              url: `${url}/edge`,
            }),
          );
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
