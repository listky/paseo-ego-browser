import test from "node:test";
import assert from "node:assert/strict";
import { createSnapshotApi } from "./ego/snapshot.mjs";
import { formatObservation } from "./observation.mjs";

function fixture(tree) {
  const strings = [];
  const str = (value) => {
    let index = strings.indexOf(value);
    if (index < 0) {
      index = strings.length;
      strings.push(value);
    }
    return index;
  };
  const nodes = {
    nodeName: [],
    nodeType: [],
    nodeValue: [],
    parentIndex: [],
    backendNodeId: [],
    attributes: [],
  };
  const layout = { nodeIndex: [], bounds: [], text: [], styles: [] };
  const ids = {};
  function add(item, parent = -1) {
    const index = nodes.nodeName.length;
    nodes.nodeName.push(str(item.text !== undefined ? "#text" : item.tag));
    nodes.nodeType.push(item.text !== undefined ? 3 : 1);
    nodes.nodeValue.push(str(item.text || ""));
    nodes.parentIndex.push(parent);
    nodes.backendNodeId.push(index + 1);
    nodes.attributes.push(
      Object.entries(item.attrs || {}).flatMap(([key, value]) => [
        str(key),
        str(value),
      ]),
    );
    if (item.attrs?.id) ids[item.attrs.id] = index + 1;
    layout.nodeIndex.push(index);
    layout.bounds.push(item.bounds || [0, 0, 800, 30]);
    layout.text.push(str(item.text || ""));
    layout.styles.push([str(item.visibility || "visible")]);
    for (const child of item.children || []) add(child, index);
  }
  add(tree);
  const captured = {
    strings,
    documents: [{ nodes, layout, documentURL: str("https://fixture.test") }],
  };
  const cdp = {
    async fixedSession() {
      return "session";
    },
    async call(method) {
      if (method === "DOMSnapshot.captureSnapshot") return captured;
      if (method === "Page.getLayoutMetrics")
        return {
          cssVisualViewport: {
            pageX: 0,
            pageY: 0,
            clientWidth: 800,
            clientHeight: 600,
          },
        };
      throw new Error(method);
    },
  };
  return { api: createSnapshotApi(cdp, {}), ids };
}

const link = (text, id) => ({
  tag: "a",
  attrs: { href: `/${text}`, ...(id ? { id } : {}) },
  children: [{ text }],
});

test("main scopes before output budgets and preserves each nested username link", async () => {
  const { api, ids } = fixture({
    tag: "body",
    children: [
      {
        tag: "nav",
        children: Array.from({ length: 200 }, (_, i) =>
          link(`Navigation item ${i}`),
        ),
      },
      {
        tag: "main",
        children: [
          {
            tag: "h2",
            children: [link("Listky", "display"), link("listky", "username")],
          },
        ],
      },
    ],
  });
  const full = await api.snapshot({ includeRefs: false });
  const main = await api.snapshot({ scope: "main", includeRefs: false });
  assert.match(full.content, /Navigation item/);
  assert.doesNotMatch(main.content, /Navigation item/);
  assert.match(main.content, /link "Listky"/);
  assert.match(main.content, /link "listky"/);
  assert.ok(main.scopedNodeIds.has(ids.username));
  const proposals = ["display", "username"].map((id, index) => ({
    backendNodeId: ids[id],
    locator: { kind: "role", role: "link", name: index ? "listky" : "Listky" },
    matchCount: 1,
  }));
  const result = formatObservation(main, proposals, 1000, "main");
  assert.equal(result.truncated, false);
  assert.match(
    result.text,
    /link "listky".*locator=\{"kind":"role","role":"link","name":"listky"\}, matchCount=1, unique=true/,
  );
  assert.equal(result.candidates.length, 2);
});

test("viewport scopes text and controls; region scopes exactly the observed subtree", async () => {
  const { api, ids } = fixture({
    tag: "body",
    children: [
      {
        tag: "section",
        attrs: { id: "results" },
        children: [link("Result")],
        bounds: [0, 0, 800, 100],
      },
      {
        tag: "div",
        children: [
          { text: "Below fold", bounds: [0, 2000, 800, 30] },
          { ...link("Offscreen"), bounds: [0, 2100, 800, 30] },
        ],
        bounds: [0, 2000, 800, 200],
      },
    ],
  });
  const viewport = await api.snapshot({ scope: "viewport" });
  assert.match(viewport.content, /Result/);
  assert.doesNotMatch(viewport.content, /Below fold|link "Offscreen"/);
  const region = await api.snapshot({
    scope: "region",
    rootBackendNodeId: ids.results,
  });
  assert.match(region.content, /Result/);
  assert.doesNotMatch(region.content, /Below fold|Offscreen/);
  await assert.rejects(
    api.snapshot({ scope: "region", rootBackendNodeId: 999 }),
    { code: "TARGET_NOT_FOUND" },
  );
});

test("missing or ambiguous main never silently falls back to the full page", async () => {
  await assert.rejects(
    fixture({ tag: "body" }).api.snapshot({ scope: "main" }),
    { code: "TARGET_NOT_FOUND" },
  );
  await assert.rejects(
    fixture({
      tag: "body",
      children: [{ tag: "main" }, { tag: "main" }],
    }).api.snapshot({ scope: "main" }),
    { code: "AMBIGUOUS_TARGET" },
  );
});

test("long headings and paragraphs keep their tails until explicit output truncation", async () => {
  const heading = `${"Heading ".repeat(30)}HEADING_TAIL`;
  const paragraph = `${"Paragraph ".repeat(50)}PARAGRAPH_TAIL`;
  const { api } = fixture({
    tag: "main",
    children: [
      { tag: "h1", children: [{ text: heading }] },
      { tag: "p", children: [{ text: paragraph }] },
    ],
  });
  const rendered = await api.snapshot({ scope: "main" });
  const full = formatObservation(rendered, [], 2000, "main");
  assert.equal(full.truncated, false);
  assert.match(full.text, /HEADING_TAIL/);
  assert.match(full.text, /PARAGRAPH_TAIL/);
  const limited = formatObservation(rendered, [], 300, "main");
  assert.equal(limited.truncation.text, true);
  assert.match(limited.text, /TRUNCATED/);
  assert.ok(limited.text.length <= 300);
});

test("an observed region inside an aria-hidden ancestor cannot bypass suppression", async () => {
  const { api, ids } = fixture({
    tag: "body",
    attrs: { "aria-hidden": "true" },
    children: [
      {
        tag: "section",
        attrs: { id: "private" },
        children: [{ text: "Hidden content" }],
      },
    ],
  });
  await assert.rejects(
    api.snapshot({ scope: "region", rootBackendNodeId: ids.private }),
    { code: "TARGET_NOT_FOUND" },
  );
});

test("visibility-hidden containers do not suppress explicitly visible descendants", async () => {
  const { api } = fixture({
    tag: "body",
    children: [
      {
        tag: "section",
        visibility: "hidden",
        children: [
          { text: "Invisible text", visibility: "hidden" },
          {
            tag: "main",
            visibility: "visible",
            children: [link("Visible child")],
          },
        ],
      },
    ],
  });
  for (const scope of ["full_page", "main", "viewport"]) {
    const rendered = await api.snapshot({ scope });
    assert.match(rendered.content, /Visible child/);
    assert.doesNotMatch(rendered.content, /Invisible text/);
  }
});

test("ambiguous inline locators are marked and cannot enter actionable candidates", () => {
  const rendered = {
    lines: [{ text: 'link "Same"', backendNodeId: 1, topDocument: true }],
  };
  const result = formatObservation(
    rendered,
    [
      {
        backendNodeId: 1,
        locator: { kind: "role", role: "link", name: "Same" },
        matchCount: 2,
      },
    ],
    1000,
  );
  assert.match(result.text, /matchCount=2, unique=false/);
  assert.deepEqual(result.candidates, []);
});

test("text and candidate truncation are explicit; returned inline unique locators remain actionable", () => {
  const rendered = {
    lines: Array.from({ length: 180 }, (_, index) => ({
      text: `button "Button ${index}"`,
      backendNodeId: index,
      topDocument: true,
    })),
  };
  const proposals = rendered.lines.map((line) => ({
    backendNodeId: line.backendNodeId,
    locator: { kind: "css", selector: `#button-${line.backendNodeId}` },
    matchCount: 1,
  }));
  const result = formatObservation(rendered, proposals, 1000);
  assert.equal(result.truncated, true);
  assert.equal(result.truncation.text, true);
  assert.equal(result.truncation.candidates, true);
  assert.equal(result.truncation.omittedCandidates, 30);
  assert.ok(result.text.length <= 1000);
  assert.match(result.text, /\[TRUNCATED:/);
  for (const match of result.text.matchAll(
    /locator=(\{[^}]+\}), matchCount=1, unique=true/g,
  )) {
    assert.ok(
      result.candidates.some(
        (item) => JSON.stringify(item.locator) === match[1],
      ),
    );
  }
});

test("landmarks and page scrolling survive a navigation candidate flood", () => {
  const rendered = {
    lines: [
      ...Array.from({ length: 180 }, (_, index) => ({
        text: `link "Navigation ${index}"`,
        backendNodeId: index,
        topDocument: true,
      })),
      {
        text: 'region "Search results"',
        backendNodeId: 200,
        topDocument: true,
      },
    ],
  };
  const region = { kind: "role", role: "region", name: "Search results" };
  const body = { kind: "css", selector: "body" };
  const proposals = [
    ...rendered.lines.slice(0, 180).map((line) => ({
      backendNodeId: line.backendNodeId,
      locator: { kind: "css", selector: `#nav-${line.backendNodeId}` },
      matchCount: 1,
    })),
    { backendNodeId: 200, locator: region, matchCount: 1 },
    { backendNodeId: 300, locator: body, matchCount: 1 },
  ];
  const result = formatObservation(rendered, proposals, 24_000);
  assert.equal(result.candidates.length, 150);
  assert.equal(result.truncation.omittedCandidates, 32);
  assert.ok(
    result.candidates.some(
      (item) => JSON.stringify(item.locator) === JSON.stringify(region),
    ),
  );
  assert.ok(
    result.candidates.some(
      (item) => JSON.stringify(item.locator) === JSON.stringify(body),
    ),
  );
  assert.match(result.text, /region "Search results".*unique=true/);
});
