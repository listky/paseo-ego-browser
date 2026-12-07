import { connectBrowser, documentIdentity, assertDocument } from "./cdp.mjs";
import { fail, RuntimeError, boundedInteger, publicError } from "./errors.mjs";
import { createSnapshotApi } from "./ego/snapshot.mjs";
import {
  validateLocator,
  domCandidatesExpression,
  checkEvaluation,
  resolveLocator,
  callOnNode,
  pointForNode,
} from "./locators.mjs";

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

export async function snapshotPage(cdp, limit = 24_000) {
  const document = await documentIdentity(cdp);
  const session = await cdp.fixedSession();
  const info = checkEvaluation(
    await cdp.call(
      "Runtime.evaluate",
      {
        expression: "({url:location.href,title:document.title})",
        returnByValue: true,
      },
      session,
    ),
  ).result.value;
  const rendered = await createSnapshotApi(cdp, {
    listTabs: async () => ({ tabs: [] }),
  }).snapshot({ includeStableLocator: false, includeActionMarks: false });
  const text = rendered.content.replace(/\s*ref=\d+/g, "");
  const candidates =
    checkEvaluation(
      await cdp.call(
        "Runtime.evaluate",
        { expression: domCandidatesExpression(), returnByValue: true },
        session,
      ),
    ).result.value || [];
  const { nodes = [] } = await cdp.call(
    "Accessibility.getFullAXTree",
    { frameId: document.frameId },
    session,
  );
  const topNodeIds = new Set(rendered.topBackendNodeIds || []);
  const roleMatches = new Map();
  const roles = new Set([
    "button",
    "link",
    "textbox",
    "checkbox",
    "radio",
    "combobox",
    "tab",
    "menuitem",
    "searchbox",
    "switch",
    "slider",
    "spinbutton",
  ]);
  for (const node of nodes) {
    if (
      node.ignored ||
      !roles.has(node.role?.value) ||
      !node.name?.value ||
      node.name.value.length > 16_384 ||
      !topNodeIds.has(node.backendDOMNodeId)
    )
      continue;
    const locator = {
      kind: "role",
      role: node.role.value,
      name: node.name.value,
    };
    const key = JSON.stringify(locator);
    const entry = roleMatches.get(key);
    if (entry) entry.count++;
    else roleMatches.set(key, { count: 1, locator });
  }
  for (const { count, locator } of roleMatches.values())
    if (count === 1 && candidates.length < 150)
      candidates.push({
        locator,
        description: `${locator.role}: ${locator.name}`.slice(0, 200),
      });
  await assertDocument(cdp, document);
  let budget = 200_000;
  const boundedCandidates = [];
  for (const candidate of candidates) {
    const size = JSON.stringify(candidate).length;
    if (size > budget) continue;
    boundedCandidates.push(candidate);
    budget -= size;
  }
  return {
    ...info,
    document,
    text: text.slice(0, limit),
    candidates: boundedCandidates,
    truncated:
      text.length > limit || boundedCandidates.length !== candidates.length,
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
    if (type === "navigate") {
      const url = validHttpUrl(operation.url);
      const eventName =
        operation.waitUntil === "domcontentloaded"
          ? "DOMContentLoaded"
          : "load";
      if (
        operation.waitUntil !== undefined &&
        !["load", "domcontentloaded"].includes(operation.waitUntil)
      )
        fail("INVALID_INPUT", "Unsupported navigation wait condition.");
      const loaded = new Set();
      const stop = cdp.onEvent((event) => {
        if (
          event.sessionId === session &&
          event.method === "Page.lifecycleEvent" &&
          event.params.name === eventName
        )
          loaded.add(event.params.loaderId);
      });
      try {
        await cdp.call(
          "Page.setLifecycleEventsEnabled",
          { enabled: true },
          session,
        );
        control.dispatched();
        const navigation = await cdp.call("Page.navigate", { url }, session);
        if (navigation.errorText)
          fail(
            "NAVIGATION_FAILED",
            `Navigation failed: ${navigation.errorText}`,
          );
        if (navigation.loaderId)
          while (!loaded.has(navigation.loaderId)) await delay(control);
        control.completed();
      } finally {
        stop();
      }
    } else if (type === "wait") {
      await waitForCondition(cdp, operation, control);
    } else if (type !== "snapshot") {
      await performElementAction(cdp, operation, control);
    }
    try {
      return {
        snapshot: await snapshotPage(
          cdp,
          boundedInteger(payload.snapshotLimit, 24_000, 1000, 100_000),
        ),
        ...(dialog ? { dialog } : {}),
      };
    } catch (error) {
      if (control.revoked || control.actionState !== "completed") throw error;
      return { observationError: publicError(error), actionCompleted: true };
    }
  } finally {
    removeListener();
    cdp.close();
  }
}

async function waitForCondition(cdp, operation, control) {
  const condition = operation.condition;
  if (!condition || !["url", "element"].includes(condition.kind))
    fail("INVALID_INPUT", "A supported wait condition is required.");
  const session = await cdp.fixedSession();
  if (condition.kind === "element") validateLocator(condition.locator);
  while (true) {
    control.assert();
    let done = false;
    if (condition.kind === "url") {
      if (
        typeof condition.value !== "string" ||
        !["exact", "contains"].includes(condition.match || "exact")
      )
        fail("INVALID_INPUT", "Invalid URL wait.");
      const result = await cdp.call(
        "Runtime.evaluate",
        { expression: "location.href", returnByValue: true },
        session,
      );
      const url = result.result?.value || "";
      done =
        condition.match === "contains"
          ? url.includes(condition.value)
          : url === condition.value;
    } else {
      if (
        !["attached", "detached", "visible", "hidden"].includes(condition.state)
      )
        fail("INVALID_INPUT", "Invalid element wait state.");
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
        const visible = await callOnNode(
          cdp,
          handle,
          `function(){if(!this.isConnected) return false; const s=getComputedStyle(this); return !!this.getClientRects().length && s.visibility !== 'hidden' && s.display !== 'none';}`,
        );
        done =
          condition.state === "attached" ||
          (condition.state === "visible" && visible) ||
          (condition.state === "hidden" && !visible);
        await cdp.call(
          "Runtime.releaseObject",
          { objectId: handle.objectId },
          session,
        );
      }
    }
    if (done) return;
    await delay(control);
  }
}

async function performElementAction(cdp, operation, control) {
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
}
