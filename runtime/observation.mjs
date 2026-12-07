import { documentIdentity, assertDocument } from "./cdp.mjs";
import { fail } from "./errors.mjs";
import { createSnapshotApi } from "./ego/snapshot.mjs";
import {
  checkEvaluation,
  queryElements,
  resolveLocator,
  validateLocator,
} from "./locators.mjs";

const OBSERVABLE_ROLES = new Set([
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
  "option",
  "main",
  "navigation",
  "region",
  "form",
  "dialog",
  "article",
  "complementary",
]);
const cssString = (value) =>
  `"${String(value)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/[\n\r\f]/g, (char) => `\\${char.charCodeAt(0).toString(16)} `)}"`;
const normalize = (value) =>
  String(value || "")
    .replace(/\s+/g, " ")
    .trim();

function nodeText(doc, index) {
  const node = doc.nodes[index];
  if (!node) return "";
  if (node.nodeType === 3) return node.value;
  return (doc.children.get(index) || [])
    .map((child) => nodeText(doc, child))
    .join("");
}

// Proposals come from this captured document; the live query below uses the
// exact same global matching function as actions. Scoping never makes a
// globally ambiguous locator appear unique.
function domProposals(rendered) {
  const result = [];
  const doc = rendered.topDocument;
  if (!doc) return result;
  const labels = new Map();
  for (const node of doc.nodes) {
    if (node.tag === "label" && node.attributes.for) {
      const texts = labels.get(node.attributes.for) || [];
      texts.push(normalize(nodeText(doc, node.index)));
      labels.set(node.attributes.for, texts);
    }
  }
  for (const node of doc.nodes) {
    if (!rendered.scopedNodeIds.has(node.backendNodeId)) continue;
    const attrs = node.attributes;
    const add = (locator) => {
      try {
        validateLocator(locator);
      } catch {
        return;
      }
      result.push({ backendNodeId: node.backendNodeId, locator });
    };
    if (attrs.id)
      add({
        kind: "css",
        selector: /^[A-Za-z][\w-]*$/.test(attrs.id)
          ? `#${attrs.id}`
          : `[id=${cssString(attrs.id)}]`,
      });
    if (attrs["data-testid"])
      add({ kind: "testId", value: attrs["data-testid"] });
    if (attrs.name)
      add({
        kind: "css",
        selector: `${node.tag}[name=${cssString(attrs.name)}]`,
      });
    if (attrs["aria-label"]) add({ kind: "label", text: attrs["aria-label"] });
    if (["input", "select", "textarea", "button"].includes(node.tag)) {
      for (const text of labels.get(attrs.id) || [])
        if (text) add({ kind: "label", text });
      let parent = node.parent;
      while (parent >= 0) {
        const ancestor = doc.nodes[parent];
        if (!ancestor) break;
        if (ancestor.tag === "label") {
          const text = normalize(nodeText(doc, ancestor.index));
          if (text) add({ kind: "label", text });
          break;
        }
        parent = ancestor.parent;
      }
    }
    if (attrs.placeholder)
      add({
        kind: "css",
        selector: `${node.tag}[placeholder=${cssString(attrs.placeholder)}]`,
      });
    if (node.tag === "a" && attrs.href)
      add({ kind: "css", selector: `a[href=${cssString(attrs.href)}]` });
    if (["a", "button", "summary"].includes(node.tag)) {
      const text = normalize(nodeText(doc, node.index));
      // The text matcher selects the innermost matching element. Do not put
      // its locator on an ancestor link when it actually resolves to a span.
      if (
        text &&
        !(doc.children.get(node.index) || []).some(
          (index) =>
            doc.nodes[index].nodeType === 1 &&
            normalize(nodeText(doc, index)) === text,
        )
      )
        add({ kind: "text", text });
    }
    if (
      [
        "body",
        "main",
        "nav",
        "article",
        "section",
        "form",
        "dialog",
        "aside",
      ].includes(node.tag)
    )
      add({ kind: "css", selector: node.tag });
  }
  return result;
}

function roleProposals(nodes, rendered) {
  const topNodes = new Set(rendered.topBackendNodeIds || []);
  const matches = new Map();
  for (const node of nodes) {
    if (
      node.ignored ||
      !topNodes.has(node.backendDOMNodeId) ||
      !OBSERVABLE_ROLES.has(node.role?.value) ||
      !node.name?.value ||
      node.name.value.length > 16_384
    )
      continue;
    const locator = {
      kind: "role",
      role: node.role.value,
      name: node.name.value,
    };
    const key = JSON.stringify(locator);
    const entry = matches.get(key) || { locator, backendNodeIds: [] };
    entry.backendNodeIds.push(node.backendDOMNodeId);
    matches.set(key, entry);
  }
  const result = [];
  for (const entry of matches.values()) {
    for (const backendNodeId of entry.backendNodeIds) {
      if (rendered.scopedNodeIds.has(backendNodeId))
        result.push({
          backendNodeId,
          locator: entry.locator,
          matchCount: entry.backendNodeIds.length,
        });
    }
  }
  return result;
}

export function formatObservation(
  rendered,
  proposals,
  limit,
  scope = "full_page",
) {
  const byNode = new Map();
  const all = new Map();
  for (const entry of proposals) {
    if (!entry.matchCount) continue;
    const choices = byNode.get(entry.backendNodeId) || [];
    choices.push(entry);
    byNode.set(entry.backendNodeId, choices);
    const key = JSON.stringify(entry.locator);
    if (entry.matchCount === 1 && !all.has(key)) {
      const line = rendered.lines.find(
        (item) =>
          item.backendNodeId === entry.backendNodeId && item.topDocument,
      );
      all.set(key, {
        locator: entry.locator,
        description: line?.text.trim().slice(0, 200) || "Page scroll area",
        matchCount: 1,
        unique: true,
      });
    }
  }
  const candidates = [];
  const accepted = new Set();
  let budget = 200_000;
  const accept = (entry) => {
    const key = JSON.stringify(entry.locator);
    const candidate = all.get(key);
    if (!candidate || accepted.has(key)) return;
    const size = JSON.stringify(candidate).length;
    if (candidates.length >= 150 || size > budget) return;
    candidates.push(candidate);
    accepted.add(key);
    budget -= size;
  };
  // Keep drilldown and scrolling available even when navigation controls fill
  // the candidate budget. This selection never expands the snapshot's scope.
  for (const entry of proposals) {
    if (entry.locator.kind === "css" && entry.locator.selector === "body")
      accept(entry);
  }
  const preferredForLine = (line) =>
    byNode.get(line.backendNodeId)?.find((item) => item.matchCount === 1);
  for (const line of rendered.lines) {
    if (
      !line.topDocument ||
      !/^\s*(?:main|navigation|region|form|dialog|article|complementary)(?:\s|$)/.test(
        line.text,
      )
    )
      continue;
    const preferred = preferredForLine(line);
    if (preferred) accept(preferred);
  }
  // One useful locator beside each remaining line takes priority over aliases
  // from the first few controls. Compatibility aliases use the remaining space.
  for (const line of rendered.lines) {
    if (!line.topDocument) continue;
    const preferred = preferredForLine(line);
    if (preferred) accept(preferred);
  }
  for (const entry of proposals) accept(entry);

  const lines = rendered.lines.map((line) => {
    const choices = line.topDocument
      ? byNode.get(line.backendNodeId) || []
      : [];
    const preferred =
      choices.find((item) => accepted.has(JSON.stringify(item.locator))) ||
      choices.find((item) => item.matchCount > 1);
    if (!preferred) return line.text;
    return `${line.text} [locator=${JSON.stringify(preferred.locator)}, matchCount=${preferred.matchCount}, unique=${preferred.matchCount === 1}]`;
  });
  let used = 0;
  const kept = [];
  for (const line of lines) {
    const size = line.length + (kept.length ? 1 : 0);
    if (used + size > limit) break;
    kept.push(line);
    used += size;
  }
  const truncation = {
    text: kept.length < lines.length,
    candidates: candidates.length < all.size,
    omittedLines: lines.length - kept.length,
    omittedCandidates: all.size - candidates.length,
  };
  const truncated = truncation.text || truncation.candidates;
  if (truncated) {
    let marker;
    while (true) {
      truncation.omittedLines = lines.length - kept.length;
      truncation.text = truncation.omittedLines > 0;
      marker = `[TRUNCATED: ${truncation.omittedLines} text lines and ${truncation.omittedCandidates} locator candidates omitted. Request scope main, region, or viewport to inspect a smaller area.]`;
      if (!kept.length || kept.join("\n").length + 1 + marker.length <= limit)
        break;
      kept.pop();
    }
    kept.push(marker.slice(0, limit));
  }
  return { text: kept.join("\n"), candidates, scope, truncated, truncation };
}

export async function snapshotPage(cdp, limit = 24_000, options = {}) {
  const scope = options.scope || "full_page";
  if (!["full_page", "main", "viewport", "region"].includes(scope))
    fail("INVALID_INPUT", "Unsupported snapshot scope.");
  const document = await documentIdentity(cdp);
  const session = await cdp.fixedSession();
  let rootBackendNodeId;
  if (scope === "region") {
    await assertDocument(cdp, options.expectedDocument);
    const handle = await resolveLocator(cdp, options.locator);
    try {
      const { node } = await cdp.call(
        "DOM.describeNode",
        { objectId: handle.objectId },
        session,
      );
      rootBackendNodeId = node.backendNodeId;
    } finally {
      await cdp.call(
        "Runtime.releaseObject",
        { objectId: handle.objectId },
        session,
      );
    }
  }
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
  }).snapshot({
    scope,
    rootBackendNodeId,
    includeRefs: false,
    includeStableLocator: false,
    includeActionMarks: false,
  });
  const { nodes = [] } = await cdp.call(
    "Accessibility.getFullAXTree",
    { frameId: document.frameId },
    session,
  );
  const proposals = domProposals(rendered);
  const locators = [
    ...new Map(
      proposals.map((entry) => [JSON.stringify(entry.locator), entry.locator]),
    ).values(),
  ];
  const counts = locators.length
    ? checkEvaluation(
        await cdp.call(
          "Runtime.evaluate",
          {
            expression: `(() => { const query = ${queryElements.toString()}; return ${JSON.stringify(locators)}.map(locator => { try { return query(locator).length; } catch { return 0; } }); })()`,
            returnByValue: true,
          },
          session,
        ),
      ).result.value
    : [];
  const countByLocator = new Map(
    locators.map((locator, index) => [JSON.stringify(locator), counts[index]]),
  );
  for (const entry of proposals)
    entry.matchCount = countByLocator.get(JSON.stringify(entry.locator));
  await assertDocument(cdp, document);
  return {
    ...info,
    document,
    ...formatObservation(
      rendered,
      [...roleProposals(nodes, rendered), ...proposals],
      limit,
      scope,
    ),
  };
}
