import { connectBrowser, documentIdentity, assertDocument } from "./cdp.mjs";
import { fail, RuntimeError, boundedInteger, publicError } from "./errors.mjs";
import { snapshotPage } from "./observation.mjs";
import { navigatePage } from "./navigation.mjs";
import {
  validateLocator,
  checkEvaluation,
  resolveLocator,
  callOnNode,
  pointForNode,
} from "./locators.mjs";
export { snapshotPage } from "./observation.mjs";

const pageOperations = new Set([
  "snapshot",
  "info",
  "navigate",
  "click",
  "fill",
  "press",
  "select",
  "scroll",
  "wait",
  "close",
]);
const keys = {
  Enter: ["Enter", 13, "\r"],
  Tab: ["Tab", 9],
  Escape: ["Escape", 27],
  Backspace: ["Backspace", 8],
  Delete: ["Delete", 46],
  ArrowUp: ["ArrowUp", 38],
  ArrowDown: ["ArrowDown", 40],
  ArrowLeft: ["ArrowLeft", 37],
  ArrowRight: ["ArrowRight", 39],
  Home: ["Home", 36],
  End: ["End", 35],
  PageUp: ["PageUp", 33],
  PageDown: ["PageDown", 34],
  Space: ["Space", 32, " "],
};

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

function observationConnection(cdp, control) {
  if (!Number.isFinite(control.deadline)) return cdp;
  const remaining = Math.max(0, control.deadline - performance.now());
  // A slow final read must not consume the reporting margin and discard an
  // already completed action or a structured navigation/post-click timeout.
  const deadline = control.deadline - Math.min(100, remaining / 3);
  return {
    ...cdp,
    call(method, params, session, options = {}) {
      control.assert();
      const left = deadline - performance.now();
      if (left <= 0)
        fail("OPERATION_TIMEOUT", "Final page observation timed out.");
      return cdp.call(method, params, session, {
        ...options,
        timeoutMs: Math.max(
          1,
          Math.min(options.timeoutMs ?? 10_000, Math.floor(left)),
        ),
      });
    },
  };
}

export async function executeOperation(payload, control) {
  const operation = payload?.operation;
  if (!operation || typeof operation.type !== "string")
    fail("INVALID_INPUT", "A fixed operation type is required.");
  const type = operation.type;
  if (!pageOperations.has(type) && !["targets", "create"].includes(type))
    fail("INVALID_INPUT", "Unsupported browser operation.");
  const scope = payload.scope;
  if (pageOperations.has(type)) {
    if (
      !scope ||
      !["agentId", "spaceId", "pageId", "targetId", "browserGeneration"].every(
        (key) => typeof scope[key] === "string" && scope[key],
      ) ||
      !Number.isInteger(scope.controlEpoch)
    )
      fail(
        "PAGE_SCOPE_VIOLATION",
        "Page operation needs a complete fixed scope.",
      );
    if (scope.browserGeneration !== payload.browser?.generation)
      fail(
        "BROWSER_GENERATION_CHANGED",
        "Browser generation no longer matches the page.",
      );
  }
  const cdp = await connectBrowser(payload.browser, control, {
    targetId: scope?.targetId,
    management: type === "targets" || type === "create",
  });
  let dialog = null;
  const removeListener = cdp.onEvent((event) => {
    if (event.method === "Page.javascriptDialogOpening") {
      dialog = { type: event.params?.type || "dialog" };
      control.revoke(
        new RuntimeError(
          "HUMAN_ACTION_REQUIRED",
          "A browser dialog requires manual attention. Pause and handle it in the browser.",
        ),
      );
    }
  });
  try {
    if (type === "targets") {
      const { targetInfos = [] } = await cdp.call("Target.getTargets");
      // This is an internal management result. The controller filters it by ownership.
      return {
        targets: targetInfos
          .filter((item) => item.type === "page")
          .map(({ targetId, url, title, openerId }) => ({
            targetId,
            url,
            title,
            ...(openerId ? { openerId } : {}),
          })),
      };
    }
    if (type === "create") {
      if (
        typeof operation.nonce !== "string" ||
        !/^[A-Za-z0-9_-]{1,256}$/.test(operation.nonce)
      )
        fail("INVALID_INPUT", "Creation requires a recorded nonce.");
      const url = `about:blank#paseo-init-${operation.nonce}`;
      control.dispatched();
      const { targetId } = await cdp.call("Target.createTarget", {
        url,
        background: true,
      });
      if (!targetId)
        fail(
          "BROWSER_OPERATION_FAILED",
          "Browser did not return a created target.",
        );
      control.completed();
      return { targetId, url };
    }
    const session = await cdp.fixedSession();
    if (type === "close") {
      control.dispatched();
      const { success } = await cdp.call("Target.closeTarget", {
        targetId: scope.targetId,
      });
      if (!success)
        fail("PAGE_NOT_FOUND", "The fixed page could not be closed.");
      control.completed();
      return { closed: true };
    }
    if (type === "info") {
      const value = checkEvaluation(
        await cdp.call(
          "Runtime.evaluate",
          {
            expression: "({url:location.href,title:document.title})",
            returnByValue: true,
          },
          session,
        ),
      ).result.value;
      return { ...value, document: await documentIdentity(cdp) };
    }
    let wait;
    let navigation;
    if (type === "navigate") {
      navigation = await navigatePage(cdp, operation, control);
    } else if (type === "wait") {
      await waitForCondition(cdp, operation, control);
    } else if (type !== "snapshot") {
      wait = await performElementAction(cdp, operation, control);
    }
    try {
      return {
        snapshot: await snapshotPage(
          observationConnection(cdp, control),
          boundedInteger(payload.snapshotLimit, 24_000, 1000, 100_000),
          type === "snapshot" ? operation : {},
        ),
        ...(wait ? { wait, actionCompleted: true } : {}),
        ...(navigation
          ? { navigation, actionCompleted: navigation.committed }
          : {}),
        ...(dialog ? { dialog } : {}),
      };
    } catch (error) {
      if (
        control.revoked ||
        (control.actionState !== "completed" && !navigation)
      )
        throw error;
      return {
        observationError: publicError(error),
        actionCompleted: control.actionState === "completed",
        ...(wait ? { wait } : {}),
        ...(navigation ? { navigation } : {}),
      };
    }
  } finally {
    removeListener();
    cdp.close();
  }
}

function validateWaitCondition(condition) {
  if (
    !condition ||
    typeof condition !== "object" ||
    Array.isArray(condition) ||
    !["url", "element"].includes(condition.kind)
  )
    fail("INVALID_INPUT", "A supported wait condition is required.");
  const fields =
    condition.kind === "url"
      ? ["kind", "value", "match"]
      : ["kind", "locator", "state"];
  if (Object.keys(condition).some((field) => !fields.includes(field)))
    fail("INVALID_INPUT", "Unsupported wait condition field.");
  if (condition.kind === "element") {
    validateLocator(condition.locator);
    if (
      !["attached", "detached", "visible", "hidden"].includes(condition.state)
    )
      fail("INVALID_INPUT", "Invalid element wait state.");
  } else if (
    typeof condition.value !== "string" ||
    !condition.value ||
    condition.value.length > 8192 ||
    !["exact", "contains"].includes(condition.match ?? "exact")
  )
    fail("INVALID_INPUT", "Invalid URL wait.");
}

async function waitForCondition(
  cdp,
  operation,
  control,
  { deadline = Infinity, allowDocumentChange = false } = {},
) {
  const condition = operation.condition;
  validateWaitCondition(condition);
  const session = await cdp.fixedSession();
  if (Number.isFinite(deadline)) {
    const source = cdp;
    const timeoutMessage = "The post-click condition exceeded its deadline.";
    cdp = {
      ...source,
      async call(method, params, sessionId, options = {}) {
        const remaining = deadline - performance.now();
        if (remaining <= 0) fail("WAIT_TIMEOUT", timeoutMessage);
        const waitTimeoutMs = Math.ceil(remaining);
        const commandTimeoutMs = options.timeoutMs ?? 10_000;
        try {
          return await source.call(method, params, sessionId, {
            ...options,
            timeoutMs: Math.max(1, Math.min(commandTimeoutMs, waitTimeoutMs)),
          });
        } catch (error) {
          // A wait-limited CDP timer can fire just before the monotonic deadline.
          if (
            error.code === "OPERATION_TIMEOUT" &&
            waitTimeoutMs <= commandTimeoutMs
          )
            fail("WAIT_TIMEOUT", timeoutMessage);
          throw error;
        }
      },
    };
  }
  while (true) {
    control.assert();
    if (performance.now() >= deadline) return false;
    let done = false;
    try {
      if (condition.kind === "url") {
        const result = checkEvaluation(
          await cdp.call(
            "Runtime.evaluate",
            { expression: "location.href", returnByValue: true },
            session,
          ),
        );
        const url = result.result?.value || "";
        done =
          condition.match === "contains"
            ? url.includes(condition.value)
            : url === condition.value;
      } else {
        if (!allowDocumentChange)
          await assertDocument(cdp, operation.expectedDocument);
        let handle;
        try {
          handle = await resolveLocator(cdp, condition.locator);
        } catch (error) {
          if (error.code !== "TARGET_NOT_FOUND") throw error;
        }
        if (!handle)
          done = condition.state === "detached" || condition.state === "hidden";
        else {
          try {
            const visible = await callOnNode(
              cdp,
              handle,
              `function(){if(!this.isConnected) return false; const s=getComputedStyle(this); return !!this.getClientRects().length && s.visibility !== 'hidden' && s.display !== 'none';}`,
            );
            done =
              condition.state === "attached" ||
              (condition.state === "visible" && visible) ||
              (condition.state === "hidden" && !visible);
          } finally {
            if (!control.revoked)
              await cdp
                .call(
                  "Runtime.releaseObject",
                  { objectId: handle.objectId },
                  session,
                )
                .catch(() => {});
          }
        }
      }
    } catch (error) {
      control.assert();
      if (error.code === "WAIT_TIMEOUT") return false;
      // Navigation can replace an execution context between two read calls.
      // Retry only the observation; never replay the click or ignore ambiguity.
      if (
        control.revoked ||
        !allowDocumentChange ||
        !(
          error.code === "TARGET_CHANGED" ||
          (error.code === "CDP_ERROR" &&
            /execution context|cannot find context|cannot find object|node with given id/i.test(
              error.message,
            ))
        )
      )
        throw error;
    }
    control.assert();
    if (done) return true;
    const remaining = deadline - performance.now();
    if (remaining <= 0) return false;
    await delay(control, Math.min(50, remaining));
  }
}

export async function performElementAction(cdp, operation, control) {
  const postcondition =
    operation.type === "click" ? operation.waitFor : undefined;
  if (operation.waitTimeoutMs !== undefined && !postcondition)
    fail("INVALID_INPUT", "waitTimeoutMs requires a click waitFor condition.");
  let waitTimeoutMs;
  if (postcondition !== undefined) {
    validateWaitCondition(postcondition);
    waitTimeoutMs = boundedInteger(operation.waitTimeoutMs, 5000, 100, 60_000);
    if (
      postcondition.kind === "element" &&
      postcondition.locator.kind === "css"
    )
      checkEvaluation(
        await cdp.call(
          "Runtime.evaluate",
          {
            expression: `(() => { document.querySelectorAll(${JSON.stringify(postcondition.locator.selector)}); return true; })()`,
            returnByValue: true,
          },
          await cdp.fixedSession(),
        ),
      );
  }
  await assertDocument(cdp, operation.expectedDocument);
  const handle = await resolveLocator(cdp, operation.locator);
  const session = handle.session;
  let mouseDown = false;
  let keyDown;
  let point = { x: 0, y: 0 };
  try {
    await assertDocument(cdp, operation.expectedDocument);
    control.dispatched();
    // Native input on a background tab can be silently discarded by Chromium.
    // Activate only the already attached, fixed page; never synthesize a retry.
    await cdp.call(
      "Emulation.setFocusEmulationEnabled",
      { enabled: true },
      session,
    );
    await cdp.call("Page.bringToFront", {}, session);
    point = await pointForNode(cdp, handle, {
      focus: operation.type === "press",
    });
    await assertDocument(cdp, operation.expectedDocument);
    if (operation.type === "click") {
      await cdp.call(
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", ...point, button: "none", buttons: 0 },
        session,
      );
      point = await pointForNode(cdp, handle); // Recheck the same node after hover handlers.
      mouseDown = true;
      control.cleanup.inputReleased = false;
      await cdp.call(
        "Input.dispatchMouseEvent",
        {
          type: "mousePressed",
          ...point,
          button: "left",
          buttons: 1,
          clickCount: 1,
        },
        session,
      );
      await cdp.call(
        "Input.dispatchMouseEvent",
        {
          type: "mouseReleased",
          ...point,
          button: "left",
          buttons: 0,
          clickCount: 1,
        },
        session,
      );
      mouseDown = false;
      control.cleanup.inputReleased = true;
    } else if (operation.type === "fill") {
      if (typeof operation.text !== "string" || operation.text.length > 100_000)
        fail("INVALID_INPUT", "Fill text exceeds the supported size.");
      await callOnNode(
        cdp,
        handle,
        `function(value){
        if(!this.isConnected || this.ownerDocument !== document) throw new Error('TARGET_CHANGED');
        if(this.disabled || this.readOnly) throw new Error('TARGET_NOT_ACTIONABLE');
        this.focus();
        if(this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) {
          const prototype=this instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter=Object.getOwnPropertyDescriptor(prototype,'value').set; setter.call(this,value);
        } else if(this.isContentEditable) this.textContent=value;
        else throw new Error('TARGET_NOT_ACTIONABLE');
        this.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:value}));
        this.dispatchEvent(new Event('change',{bubbles:true}));
      }`,
        [operation.text],
      );
    } else if (operation.type === "press") {
      const details = keys[operation.key];
      if (!details) fail("INVALID_INPUT", "Unsupported key.");
      const [code, virtualKey, text] = details;
      keyDown = {
        key: operation.key === "Space" ? " " : operation.key,
        code,
        windowsVirtualKeyCode: virtualKey,
        nativeVirtualKeyCode: virtualKey,
      };
      control.cleanup.inputReleased = false;
      await cdp.call(
        "Input.dispatchKeyEvent",
        {
          type: text ? "keyDown" : "rawKeyDown",
          ...keyDown,
          ...(text ? { text, unmodifiedText: text } : {}),
        },
        session,
      );
      await cdp.call(
        "Input.dispatchKeyEvent",
        { type: "keyUp", ...keyDown },
        session,
      );
      keyDown = undefined;
      control.cleanup.inputReleased = true;
    } else if (operation.type === "select") {
      const option = operation.option;
      if (
        !option ||
        Object.keys(option).length !== 1 ||
        !["value", "label"].some((key) => typeof option[key] === "string")
      )
        fail(
          "INVALID_INPUT",
          "Select requires an exact option value or label.",
        );
      await callOnNode(
        cdp,
        handle,
        `function(option){
        if(!this.isConnected || this.ownerDocument !== document) throw new Error('TARGET_CHANGED');
        if(!(this instanceof HTMLSelectElement) || this.disabled) throw new Error('TARGET_NOT_ACTIONABLE');
        const matches=[...this.options].filter(item => 'value' in option ? item.value===option.value : item.label===option.label);
        if(matches.length !== 1 || matches[0].disabled) throw new Error(matches.length > 1 ? 'AMBIGUOUS_TARGET' : 'OPTION_NOT_FOUND');
        this.value=matches[0].value; this.dispatchEvent(new Event('input',{bubbles:true})); this.dispatchEvent(new Event('change',{bubbles:true}));
      }`,
        [option],
      );
    } else if (operation.type === "scroll") {
      const deltaX = boundedInteger(operation.deltaX, 0, -2000, 2000);
      const deltaY = boundedInteger(operation.deltaY, 0, -2000, 2000);
      await cdp.call(
        "Input.dispatchMouseEvent",
        {
          type: "mouseWheel",
          ...point,
          deltaX,
          deltaY,
          button: "none",
          buttons: 0,
        },
        session,
      );
    }
    control.completed();
  } finally {
    if (mouseDown || keyDown) {
      try {
        if (mouseDown)
          await cdp.call(
            "Input.dispatchMouseEvent",
            {
              type: "mouseReleased",
              ...point,
              button: "left",
              buttons: 0,
              clickCount: 1,
            },
            session,
            { cleanup: true, timeoutMs: 300 },
          );
        if (keyDown)
          await cdp.call(
            "Input.dispatchKeyEvent",
            { type: "keyUp", ...keyDown },
            session,
            { cleanup: true, timeoutMs: 300 },
          );
        control.cleanup.inputReleased = true;
      } catch {
        control.cleanup.inputReleased = false;
      }
    }
    if (!control.revoked)
      await cdp
        .call("Runtime.releaseObject", { objectId: handle.objectId }, session)
        .catch(() => {});
  }
  if (postcondition) {
    const remaining = Math.max(
      0,
      (control.deadline ?? Infinity) - performance.now(),
    );
    // Leave time for the result snapshot inside the operation's overall cap.
    const budget = Math.min(
      waitTimeoutMs,
      Number.isFinite(remaining)
        ? Math.max(0, remaining - Math.min(1000, remaining / 5))
        : waitTimeoutMs,
    );
    const satisfied = await waitForCondition(
      cdp,
      { condition: postcondition },
      control,
      {
        deadline: performance.now() + budget,
        allowDocumentChange: true,
      },
    );
    return {
      status: satisfied ? "satisfied" : "timed_out",
      condition: postcondition,
      timeoutMs: Math.floor(budget),
    };
  }
}
