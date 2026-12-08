import { fail } from "./errors.mjs";
import { checkEvaluation } from "./locators.mjs";

function validHttpUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    fail("INVALID_INPUT", "Navigation requires an HTTP(S) URL.");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    fail(
      "INVALID_INPUT",
      "Navigation requires HTTP(S) without embedded credentials.",
    );
  return url.href;
}

async function delay(control, milliseconds = 50) {
  control.assert();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      control.abort.signal.removeEventListener("abort", aborted);
      resolve();
    }, milliseconds);
    const aborted = () => {
      clearTimeout(timer);
      reject(control.reason);
    };
    control.abort.signal.addEventListener("abort", aborted, { once: true });
  });
}

export async function navigatePage(cdp, operation, control) {
  const url = validHttpUrl(operation.url);
  const waitUntil = operation.waitUntil ?? "domcontentloaded";
  const eventName =
    waitUntil === "domcontentloaded" ? "DOMContentLoaded" : "load";
  if (!["load", "domcontentloaded"].includes(waitUntil))
    fail("INVALID_INPUT", "Unsupported navigation wait condition.");
  const session = await cdp.fixedSession();
  const remaining = Math.max(0, control.deadline - performance.now());
  // Leave time for the final observation and structured result before the
  // operation's cancellation timer revokes all browser access.
  const budget = Number.isFinite(remaining)
    ? Math.max(0, remaining - Math.min(1000, remaining / 5))
    : 30_000;
  const deadline = performance.now() + budget;
  const result = (status) => ({
    status,
    waitUntil,
    committed: control.actionState === "completed",
    timeoutMs: Math.floor(budget),
  });
  const call = (method, params = {}) => {
    control.assert();
    const left = deadline - performance.now();
    if (left <= 0)
      fail("NAVIGATION_TIMEOUT", "Navigation readiness wait timed out.");
    return cdp.call(method, params, session, {
      timeoutMs: Math.max(1, Math.ceil(left)),
    });
  };
  const currentFrame = async () => {
    const { frameTree } = await call("Page.getFrameTree");
    const frame = frameTree?.frame;
    if (!frame?.id || !frame.loaderId)
      fail("PAGE_NOT_FOUND", "Page has no live document.");
    return frame;
  };
  const loaded = new Set();
  const committed = new Set();
  const identity = (frameId, loaderId) => JSON.stringify([frameId, loaderId]);
  const stop = cdp.onEvent((event) => {
    if (event.sessionId !== session) return;
    if (
      event.method === "Page.lifecycleEvent" &&
      event.params?.name === eventName
    )
      loaded.add(identity(event.params.frameId, event.params.loaderId));
    if (
      event.method === "Page.frameNavigated" &&
      !event.params?.frame?.parentId
    ) {
      const frame = event.params?.frame;
      if (frame?.id && frame.loaderId)
        committed.add(identity(frame.id, frame.loaderId));
    }
  });
  try {
    const previousFrame = await currentFrame();
    await call("Page.setLifecycleEventsEnabled", { enabled: true });
    control.dispatched();
    // Dispatch once. A readiness timeout never repeats this mutation.
    const navigation = await call("Page.navigate", { url });
    if (navigation.errorText)
      fail("NAVIGATION_FAILED", `Navigation failed: ${navigation.errorText}`);
    if (!navigation.frameId || navigation.frameId !== previousFrame.id)
      fail(
        "NAVIGATION_FAILED",
        "Navigation did not identify the fixed top frame.",
      );
    const loaderId = navigation.loaderId || previousFrame.loaderId;
    const expected = identity(navigation.frameId, loaderId);
    const matches = (frame) =>
      frame.id === navigation.frameId && frame.loaderId === loaderId;
    if (navigation.loaderId && committed.has(expected)) control.completed();
    while (performance.now() < deadline) {
      control.assert();
      try {
        const before = await currentFrame();
        if (matches(before)) {
          if (navigation.loaderId) control.completed();
          if (navigation.loaderId && loaded.has(expected))
            return result("ready");
          // Lifecycle notifications can precede the reply or be missed during
          // attachment. Readiness belongs to this exact top-frame document;
          // a new, unrelated loader must never satisfy the requested navigation.
          const state = checkEvaluation(
            await call("Runtime.evaluate", {
              expression:
                "({readyState:document.readyState,url:location.href,domContentLoadedEventStart:performance.getEntriesByType('navigation')[0]?.domContentLoadedEventStart || 0})",
              returnByValue: true,
            }),
          ).result?.value;
          const after = await currentFrame();
          if (matches(after) && (navigation.loaderId || state?.url === url)) {
            control.completed();
            if (
              state?.readyState === "complete" ||
              (waitUntil === "domcontentloaded" &&
                state?.readyState === "interactive" &&
                state?.domContentLoadedEventStart > 0)
            )
              return result("ready");
          }
        }
      } catch (error) {
        control.assert();
        // An execution context can disappear between the two document reads.
        // Retry only observation, retaining the navigation's original loader.
        if (!(
          error.code === "CDP_ERROR" &&
          /execution context|cannot find context/i.test(error.message)
        ))
          throw error;
      }
      const left = deadline - performance.now();
      if (left <= 0) break;
      await delay(control, Math.min(50, left));
    }
    control.assert();
    return result("timed_out");
  } catch (error) {
    control.assert();
    // Every command above uses the remaining readiness budget. Its timer can
    // fire a fraction before performance.now() reaches the same deadline.
    // Trust that timer instead of losing the structured navigation result.
    if (
      control.actionState !== "not_started" &&
      (error.code === "NAVIGATION_TIMEOUT" ||
        error.code === "OPERATION_TIMEOUT")
    )
      return result("timed_out");
    throw error;
  } finally {
    stop();
  }
}
