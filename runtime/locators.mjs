import { fail } from "./errors.mjs";

export function validateLocator(locator) {
  if (!locator || typeof locator !== "object" || Array.isArray(locator))
    fail("INVALID_INPUT", "A structured locator is required.");
  const fields = {
    css: ["kind", "selector"],
    role: ["kind", "role", "name"],
    text: ["kind", "text"],
    label: ["kind", "text"],
    testId: ["kind", "value"],
  }[locator.kind];
  if (
    !fields ||
    Object.keys(locator).some((field) => !fields.includes(field)) ||
    fields.some(
      (field) =>
        typeof locator[field] !== "string" ||
        !locator[field] ||
        locator[field].length > 16_384,
    )
  )
    fail("INVALID_INPUT", "Invalid structured locator.");
  if (
    locator.kind === "css" &&
    (/^(?:@|ref=|internal:|loc=|xpath=)/.test(locator.selector) ||
      /:nth-|:first-|:last-/i.test(locator.selector))
  )
    fail(
      "INVALID_INPUT",
      "Positional and runtime-internal selectors are not supported.",
    );
  return locator;
}

/** This fixed function is serialized into the top document; input remains data. */
export function queryElements(locator) {
  const norm = (value) =>
    String(value || "")
      .replace(/\s+/g, " ")
      .trim();
  if (locator.kind === "css")
    return [...document.querySelectorAll(locator.selector)];
  if (locator.kind === "testId")
    return [...document.querySelectorAll("[data-testid]")].filter(
      (node) => node.getAttribute("data-testid") === locator.value,
    );
  if (locator.kind === "label") {
    const nodes = [...document.querySelectorAll("label")]
      .filter((label) => norm(label.textContent) === norm(locator.text))
      .map((label) => label.control)
      .filter(Boolean);
    for (const node of document.querySelectorAll("[aria-label]"))
      if (norm(node.getAttribute("aria-label")) === norm(locator.text))
        nodes.push(node);
    return [...new Set(nodes)];
  }
  if (locator.kind === "text") {
    return [...document.querySelectorAll("body *")].filter(
      (node) =>
        !["SCRIPT", "STYLE", "NOSCRIPT"].includes(node.tagName) &&
        norm(node.textContent) === norm(locator.text) &&
        ![...node.children].some(
          (child) => norm(child.textContent) === norm(locator.text),
        ),
    );
  }
  throw new Error("Unsupported DOM locator.");
}

export function strictQueryExpression(locator) {
  validateLocator(locator);
  return `(() => { const matches = (${queryElements.toString()})(${JSON.stringify(locator)}); if(matches.length !== 1) throw new Error(matches.length ? 'AMBIGUOUS_TARGET' : 'TARGET_NOT_FOUND'); return matches[0]; })()`;
}

export function domCandidatesExpression() {
  return `(() => {
    const query = ${queryElements.toString()};
    const result = []; const seen = new Set();
    const add = (locator, description) => {
      const key = JSON.stringify(locator);
      if (seen.has(key) || result.length >= 100 || Object.values(locator).some(v => typeof v === 'string' && v.length > 16384)) return;
      try { if (query(locator).length !== 1) return; } catch { return; }
      seen.add(key); result.push({locator, description: String(description).slice(0,200)});
    };
    for (const node of document.querySelectorAll('input,button,a,textarea,select,[role],[contenteditable="true"],[data-testid],main,form,dialog,[tabindex]')) {
      if (node.getAttribute('type') === 'hidden' || !node.getClientRects().length) continue;
      const label = node.getAttribute('aria-label') || node.textContent?.replace(/\\s+/g,' ').trim() || node.getAttribute('placeholder') || node.tagName.toLowerCase();
      if (node.id) add({kind:'css',selector:'#'+CSS.escape(node.id)}, label);
      const testId = node.getAttribute('data-testid'); if(testId) add({kind:'testId',value:testId},label);
      const name = node.getAttribute('name'); if(name) add({kind:'css',selector:node.tagName.toLowerCase()+'[name='+JSON.stringify(name)+']'},label);
      const aria = node.getAttribute('aria-label'); if(aria) add({kind:'label',text:aria},label);
      for (const associated of node.labels || []) { const text=associated.textContent.replace(/\\s+/g,' ').trim(); if(text) add({kind:'label',text},label); }
      if (['BUTTON','A','SUMMARY'].includes(node.tagName)) { const text=node.textContent.replace(/\\s+/g,' ').trim(); if(text) add({kind:'text',text},label); }
      if (['MAIN','FORM','DIALOG'].includes(node.tagName)) add({kind:'css',selector:node.tagName.toLowerCase()},label);
    }
    if (!result.some(item => item.locator.kind === 'css' && item.locator.selector === 'body') && document.body) add({kind:'css',selector:'body'},'Page scroll area');
    return result;
  })()`;
}

function exceptionCode(result) {
  const text =
    result.exceptionDetails?.exception?.description ||
    result.exceptionDetails?.text ||
    "";
  if (text.includes("AMBIGUOUS_TARGET")) return "AMBIGUOUS_TARGET";
  if (text.includes("TARGET_NOT_FOUND")) return "TARGET_NOT_FOUND";
  if (text.includes("TARGET_CHANGED")) return "TARGET_CHANGED";
  if (text.includes("TARGET_NOT_ACTIONABLE")) return "TARGET_NOT_ACTIONABLE";
  if (text.includes("OPTION_NOT_FOUND")) return "OPTION_NOT_FOUND";
  return "INVALID_LOCATOR";
}

export function checkEvaluation(result) {
  if (result.exceptionDetails || result.result?.subtype === "error")
    fail(
      exceptionCode(result),
      "The observed target is missing, ambiguous, or no longer actionable. Take a new snapshot.",
    );
  return result;
}

export async function resolveLocator(cdp, locator) {
  validateLocator(locator);
  const session = await cdp.fixedSession();
  let result;
  if (locator.kind === "role") {
    const { frameTree } = await cdp.call("Page.getFrameTree", {}, session);
    const { nodes = [] } = await cdp.call(
      "Accessibility.getFullAXTree",
      { frameId: frameTree.frame.id },
      session,
    );
    const dom = await cdp.call(
      "DOMSnapshot.captureSnapshot",
      { computedStyles: [] },
      session,
    );
    const topNodes = new Set(dom.documents?.[0]?.nodes?.backendNodeId || []);
    const matches = nodes.filter(
      (node) =>
        !node.ignored &&
        node.role?.value === locator.role &&
        node.name?.value === locator.name &&
        topNodes.has(node.backendDOMNodeId),
    );
    if (matches.length !== 1)
      fail(
        matches.length ? "AMBIGUOUS_TARGET" : "TARGET_NOT_FOUND",
        "Role locator must match exactly one node in the top document.",
      );
    result = await cdp.call(
      "DOM.resolveNode",
      { backendNodeId: matches[0].backendDOMNodeId },
      session,
    );
    result = { result: result.object };
  } else
    result = checkEvaluation(
      await cdp.call(
        "Runtime.evaluate",
        {
          expression: strictQueryExpression(locator),
          returnByValue: false,
          objectGroup: "paseo-operation",
        },
        session,
      ),
    );
  if (!result.result?.objectId)
    fail("TARGET_NOT_FOUND", "The observed element no longer exists.");
  const handle = { objectId: result.result.objectId, session };
  // This also rejects an AX entry from a child document.
  await callOnNode(
    cdp,
    handle,
    `function(){ if(!this.isConnected || this.ownerDocument !== document) throw new Error('TARGET_CHANGED'); return true; }`,
  );
  return handle;
}

export async function callOnNode(cdp, handle, functionDeclaration, args = []) {
  const result = checkEvaluation(
    await cdp.call(
      "Runtime.callFunctionOn",
      {
        objectId: handle.objectId,
        functionDeclaration,
        arguments: args.map((value) => ({ value })),
        returnByValue: true,
        awaitPromise: false,
      },
      handle.session,
    ),
  );
  return result.result?.value;
}

export async function pointForNode(cdp, handle, { focus = false } = {}) {
  return callOnNode(
    cdp,
    handle,
    `function(focus){
    if(!this.isConnected || this.ownerDocument !== document) throw new Error('TARGET_CHANGED');
    if(this.disabled || this.getAttribute('aria-disabled') === 'true') throw new Error('TARGET_NOT_ACTIONABLE');
    if(this !== document.body) this.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
    const rect=this.getBoundingClientRect(); const style=getComputedStyle(this);
    if(!rect.width || !rect.height || style.visibility === 'hidden' || style.display === 'none') throw new Error('TARGET_NOT_ACTIONABLE');
    const x=this === document.body ? innerWidth/2 : Math.max(0,Math.min(innerWidth-1,rect.x+rect.width/2));
    const y=this === document.body ? innerHeight/2 : Math.max(0,Math.min(innerHeight-1,rect.y+rect.height/2));
    const hit=document.elementFromPoint(x,y);
    if(!hit || !(this === hit || this.contains(hit)) && this !== document.body) throw new Error('TARGET_NOT_ACTIONABLE');
    if(focus) this.focus();
    return {x,y};
  }`,
    [focus],
  );
}
