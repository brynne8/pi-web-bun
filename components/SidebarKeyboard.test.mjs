import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const { watchSidebarEditor } = await jiti.import("./SessionSidebar.tsx");
const { trackRename } = await jiti.import("./SidebarRenameInput.tsx");
const { SessionSearch } = await jiti.import("./SessionSearch.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { createElement: h } = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");

function observe(run) {
  const original = globalThis.ResizeObserver;
  const targets = new Set();
  let resize;
  globalThis.ResizeObserver = class {
    constructor(callback) { resize = callback; }
    observe(target) { targets.add(target); }
    unobserve(target) { targets.delete(target); }
    disconnect() { targets.clear(); }
  };
  try {
    run(() => resize(), targets);
    assert.equal(targets.size, 0);
  } finally {
    if (original) globalThis.ResizeObserver = original;
    else delete globalThis.ResizeObserver;
  }
}

test("the active sidebar field borrows space only while the viewport is short or the keyboard is open", () => {
  observe((resize, targets) => {
    const dataset = {};
    const doc = { documentElement: { dataset }, activeElement: { id: "session-search-input" } };
    const sidebar = Object.assign(new EventTarget(), { ownerDocument: doc, clientHeight: 667, contains: field => !field.outside });
    let mode;
    const stop = watchSidebarEditor(sidebar, value => { mode = value; });
    resize();
    assert.equal(mode, null);
    dataset.keyboardOpen = "true";
    sidebar.clientHeight = 510;
    resize();
    assert.equal(mode, "sessions");
    delete dataset.keyboardOpen;
    sidebar.clientHeight = 317;
    doc.activeElement = { id: "file-search-input" };
    resize();
    assert.equal(mode, "files");
    assert.ok(targets.has(doc.activeElement));
    for (const [selector, name] of [[".file-tree-rename", "file-name"], [".session-tree-rename", "session-name"]]) {
      doc.activeElement = { matches: value => value === selector };
      resize();
      assert.equal(mode, name);
    }
    doc.activeElement = { outside: true };
    resize();
    assert.equal(mode, null, "removing a focused rename restores the other panel even without blur");
    doc.activeElement = { id: "session-search-input" };
    sidebar.clientHeight = 667;
    resize();
    assert.equal(mode, null, "dismissing the keyboard restores the drawer without clearing or blurring the field");
    stop();
  });
});

test("project matches and the session status share the results scroller", () => {
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SessionSearch, {
    open: true, query: "project", sessions: [], selectedSessionId: null,
    projectResults: h("button", null, "project-tabs"),
  })));
  assert.match(html, /sidebar-session-results[^>]*overflow-y-auto[^>]*><button>project-tabs<\/button><div role="status"/);
});

test("last-row rename follows list and IME resizes, leaves visible rows still, and restores the original position", () => {
  observe(resize => {
    const list = {
      clientHeight: 420, scrollTop: 140,
      getBoundingClientRect() { return { top: 50, bottom: 50 + this.clientHeight }; },
    };
    const field = { getBoundingClientRect: () => ({ top: 481 - list.scrollTop, bottom: 513 - list.scrollTop }) };
    const finish = trackRename(field, list);
    assert.equal(list.scrollTop, 140);
    for (const height of [210, 165, 110]) {
      list.clientHeight = height;
      resize();
      assert.equal(field.getBoundingClientRect().bottom, list.getBoundingClientRect().bottom - 6);
    }
    const scrolled = list.scrollTop;
    list.clientHeight = 420;
    resize();
    assert.equal(list.scrollTop, scrolled);
    list.scrollTop = 450;
    resize();
    assert.equal(field.getBoundingClientRect().top, 56);
    finish();
    assert.equal(list.scrollTop, 140);
  });
});
