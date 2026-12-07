import { RuntimeError, fail } from "./errors.mjs";

export function validateEndpoint(wsUrl, browserId) {
  let url;
  try {
    url = new URL(wsUrl);
  } catch {
    fail("BROWSER_UNAVAILABLE", "Invalid browser endpoint.");
  }
  if (
    url.protocol !== "ws:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== `/devtools/browser/${browserId}` ||
    !browserId
  ) {
    fail(
      "BROWSER_UNAVAILABLE",
      "Endpoint does not match the managed loopback browser identity.",
    );
  }
  return url;
}

const BROWSER_METHODS = new Set([
  "Browser.getVersion",
  "Browser.getBrowserCommandLine",
  "Target.getTargets",
  "Target.getTargetInfo",
  "Target.attachToTarget",
  "Target.detachFromTarget",
  "Target.createTarget",
  "Target.closeTarget",
]);

export async function connectBrowser(
  browser,
  control,
  { targetId, management = false, WebSocketClass = WebSocket } = {},
) {
  validateEndpoint(browser?.wsUrl, browser?.browserId);
  if (typeof browser.generation !== "string" || !browser.generation)
    fail("BROWSER_UNAVAILABLE", "Missing browser generation.");
  control.assert();
  const socket = new WebSocketClass(browser.wsUrl);
  const pending = new Map();
  const events = new Set();
  const sessions = new Set();
  let sequence = 0;
  let sessionPromise;
  let closed = false;
  const rejectPending = (error) => {
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    pending.clear();
  };
  const onAbort = () => rejectPending(control.reason);
  control.abort.signal.addEventListener("abort", onAbort);
  socket.addEventListener("message", (event) => {
    let message;
    try {
      message = JSON.parse(
        typeof event.data === "string"
          ? event.data
          : new TextDecoder().decode(event.data),
      );
    } catch {
      return;
    }
    if (message.id !== undefined) {
      const item = pending.get(message.id);
      if (!item) return;
      pending.delete(message.id);
      clearTimeout(item.timer);
      if (message.error)
        item.reject(
          new RuntimeError(
            "CDP_ERROR",
            String(message.error.message || "Browser protocol error."),
          ),
        );
      else item.resolve(message.result || {});
      return;
    }
    for (const listener of events) listener(message);
  });
  socket.addEventListener("close", () => {
    closed = true;
    rejectPending(
      new RuntimeError("BROWSER_UNAVAILABLE", "Browser connection closed."),
    );
  });
  socket.addEventListener("error", () => {
    rejectPending(
      new RuntimeError("BROWSER_UNAVAILABLE", "Browser connection failed."),
    );
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.close();
      reject(
        new RuntimeError(
          "BROWSER_UNAVAILABLE",
          "Browser connection timed out.",
        ),
      );
    }, 5000);
    const abort = () => {
      clearTimeout(timer);
      socket.close();
      reject(control.reason);
    };
    control.abort.signal.addEventListener("abort", abort, { once: true });
    const end = (error) => {
      clearTimeout(timer);
      control.abort.signal.removeEventListener("abort", abort);
      error ? reject(error) : resolve();
    };
    socket.addEventListener("open", () => end(), { once: true });
    socket.addEventListener(
      "error",
      () =>
        end(
          new RuntimeError(
            "BROWSER_UNAVAILABLE",
            "Cannot connect to managed browser.",
          ),
        ),
      { once: true },
    );
  });

  function call(
    method,
    params = {},
    sessionId,
    { cleanup = false, timeoutMs = 10_000 } = {},
  ) {
    if (!cleanup) control.assert();
    if (closed || socket.readyState !== 1)
      fail("BROWSER_UNAVAILABLE", "Browser connection is not open.");
    if (sessionId) {
      if (!sessions.has(sessionId))
        fail("PAGE_SCOPE_VIOLATION", "CDP session is outside the fixed page.");
      if (method.startsWith("Target.") || method.startsWith("Browser."))
        fail(
          "PAGE_SCOPE_VIOLATION",
          "Browser command cannot use a page session.",
        );
    } else {
      if (!BROWSER_METHODS.has(method))
        fail(
          "PAGE_SCOPE_VIOLATION",
          "Page command requires the fixed session.",
        );
      if (params.targetId && params.targetId !== targetId)
        fail(
          "PAGE_SCOPE_VIOLATION",
          "Command target differs from the fixed page.",
        );
      if (method === "Target.createTarget" && !management)
        fail("PAGE_SCOPE_VIOLATION", "Operation cannot create a page.");
      if (method === "Target.closeTarget" && !targetId)
        fail("PAGE_SCOPE_VIOLATION", "Closing a page requires a fixed target.");
    }
    if (
      cleanup &&
      !(
        (method === "Input.dispatchMouseEvent" &&
          params.type === "mouseReleased") ||
        (method === "Input.dispatchKeyEvent" && params.type === "keyUp")
      )
    )
      fail("PAGE_SCOPE_VIOLATION", "Invalid cancellation cleanup command.");
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(
          new RuntimeError(
            "OPERATION_TIMEOUT",
            `Browser command timed out: ${method}`,
          ),
        );
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try {
        // No awaits or asynchronous helpers between the final check and send.
        if (!cleanup) control.assert();
        socket.send(
          JSON.stringify({
            id,
            method,
            params,
            ...(sessionId ? { sessionId } : {}),
          }),
        );
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
  }
  async function fixedSession() {
    if (!targetId) fail("PAGE_NOT_FOUND", "This operation has no fixed page.");
    if (!sessionPromise)
      sessionPromise = (async () => {
        const info = await call("Target.getTargetInfo", { targetId });
        if (
          info.targetInfo?.targetId !== targetId ||
          info.targetInfo?.type !== "page"
        )
          fail("PAGE_NOT_FOUND", "The fixed browser page no longer exists.");
        const attached = await call("Target.attachToTarget", {
          targetId,
          flatten: true,
        });
        if (!attached.sessionId)
          fail(
            "BROWSER_UNAVAILABLE",
            "Browser did not attach to the fixed page.",
          );
        sessions.add(attached.sessionId);
        await call("Page.enable", {}, attached.sessionId);
        return attached.sessionId;
      })();
    return sessionPromise;
  }
  return {
    call,
    fixedSession,
    onEvent(listener) {
      events.add(listener);
      return () => events.delete(listener);
    },
    close() {
      control.abort.signal.removeEventListener("abort", onAbort);
      rejectPending(
        new RuntimeError("CANCELED", "Operation connection closed."),
      );
      socket.close();
    },
  };
}

export async function documentIdentity(cdp) {
  const session = await cdp.fixedSession();
  const { frameTree } = await cdp.call("Page.getFrameTree", {}, session);
  const frame = frameTree?.frame;
  if (!frame?.id || !frame.loaderId)
    fail("PAGE_NOT_FOUND", "Page has no live document.");
  return { frameId: frame.id, loaderId: frame.loaderId };
}

export async function assertDocument(cdp, expected) {
  const current = await documentIdentity(cdp);
  if (
    !expected ||
    current.frameId !== expected.frameId ||
    current.loaderId !== expected.loaderId
  )
    fail("STALE_SNAPSHOT", "The page document changed; take a new snapshot.");
  return current;
}
