import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// A stand-in React (one component, effects after render) plus fake window and
// document emitters: the shortcut, what it selects and what Copy receives can
// be played out without a browser.
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, tryNative: false, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { usePreviewSelectAll } = await jiti.import("./usePreviewSelectAll.ts");

function emitter() {
  const listeners = new Map();
  const key = (type, capture) => `${type}:${capture ? "capture" : "bubble"}`;
  return {
    addEventListener(type, fn, capture = false) {
      if (!listeners.has(key(type, capture))) listeners.set(key(type, capture), new Set());
      listeners.get(key(type, capture)).add(fn);
    },
    removeEventListener(type, fn, capture = false) {
      listeners.get(key(type, capture))?.delete(fn);
    },
    emit(type, event, capture = false) {
      for (const fn of [...(listeners.get(key(type, capture)) ?? [])]) fn(event);
    },
    count(type, capture = false) {
      return listeners.get(key(type, capture))?.size ?? 0;
    },
  };
}

function makeHarness() {
  const selection = {
    anchorNode: null,
    ranges: [],
    removeAllRanges() { this.ranges = []; this.anchorNode = null; },
    addRange(range) { this.ranges = [range]; this.anchorNode = range.node; },
  };
  const win = Object.assign(emitter(), { getSelection: () => selection });
  const doc = Object.assign(emitter(), {
    activeElement: null,
    createRange: () => ({ node: null, selectNodeContents(node) { this.node = node; } }),
  });
  globalThis.window = win;
  globalThis.document = doc;
  const shell = {
    nodes: new Set(),
    hidden: false,
    contains(node) { return this.nodes.has(node); },
    getClientRects() { return this.hidden ? [] : [{}]; },
  };
  const content = { id: "preview-content" };
  const button = { closest: () => null };
  const field = { closest: (selector) => (selector.includes("input") ? {} : null) };
  for (const node of [content, button, field]) shell.nodes.add(node);
  return { win, doc, shell, content, button, field, selection };
}

function mount(harness, options = {}) {
  const shellRef = { current: harness.shell };
  const contentRef = { current: harness.content };
  const view = renderHook(() => usePreviewSelectAll(shellRef, contentRef, options));
  return { view, shellRef, contentRef };
}

function keydown(key, options = {}) {
  return {
    key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    ...options,
  };
}

function copyEvent() {
  const data = {};
  return {
    data,
    defaultPrevented: false,
    clipboardData: { setData: (type, text) => { data[type] = text; } },
    preventDefault() { this.defaultPrevented = true; },
  };
}

test("Cmd/Ctrl+A selects the preview's content, not the document, while the shell has focus", (t) => {
  const harness = makeHarness();
  const { view } = mount(harness);
  t.after(() => view.unmount());
  harness.doc.activeElement = harness.button;

  for (const modifier of ["metaKey", "ctrlKey"]) {
    harness.selection.removeAllRanges();
    const event = keydown("a", { [modifier]: true });
    harness.win.emit("keydown", event);
    assert.equal(event.defaultPrevented, true, `${modifier}+A is taken by the preview`);
    assert.equal(harness.selection.ranges.length, 1);
    assert.equal(harness.selection.anchorNode, harness.content);
  }
});

test("with focus outside the preview, or nothing visible, the shortcut is left to the page", (t) => {
  const harness = makeHarness();
  const { view } = mount(harness);
  t.after(() => view.unmount());

  harness.doc.activeElement = { closest: () => null };
  let event = keydown("a", { metaKey: true });
  harness.win.emit("keydown", event);
  assert.equal(event.defaultPrevented, false);
  assert.equal(harness.selection.ranges.length, 0);

  harness.doc.activeElement = harness.button;
  harness.shell.hidden = true;
  event = keydown("a", { metaKey: true });
  harness.win.emit("keydown", event);
  assert.equal(event.defaultPrevented, false);
});

test("fields and editable boxes inside the preview keep their own select-all", (t) => {
  const harness = makeHarness();
  const { view } = mount(harness);
  t.after(() => view.unmount());

  harness.doc.activeElement = harness.field;
  const event = keydown("a", { metaKey: true });
  harness.win.emit("keydown", event);
  assert.equal(event.defaultPrevented, false);
  assert.equal(harness.selection.ranges.length, 0);
});

test("a windowed view hands Copy the full text its select-all stood for", (t) => {
  const harness = makeHarness();
  const { view } = mount(harness, { allText: () => "first line\nsecond line\n" });
  t.after(() => view.unmount());
  harness.doc.activeElement = harness.button;

  harness.win.emit("keydown", keydown("a", { metaKey: true }));
  // Copying fires the modifier keydown first, then "c": neither drops the text.
  harness.win.emit("keydown", keydown("Meta", { metaKey: true }));
  harness.win.emit("keydown", keydown("c", { metaKey: true }));
  const copy = copyEvent();
  harness.win.emit("copy", copy, true);
  assert.equal(copy.defaultPrevented, true);
  assert.equal(copy.data["text/plain"], "first line\nsecond line\n");

  // Repeated Copy still writes the same clean text.
  const next = copyEvent();
  harness.win.emit("copy", next, true);
  assert.equal(next.defaultPrevented, true);
  assert.equal(next.data["text/plain"], "first line\nsecond line\n");
});

test("a click, a drag or most keys drop the pending select-all text", (t) => {
  for (const interruption of ["pointerdown", "keydown"]) {
    const harness = makeHarness();
    const { view } = mount(harness, { allText: () => "whole file" });
    t.after(() => view.unmount());
    harness.doc.activeElement = harness.button;

    harness.win.emit("keydown", keydown("a", { metaKey: true }));
    if (interruption === "pointerdown") harness.win.emit("pointerdown", {}, true);
    else harness.win.emit("keydown", keydown("f", { metaKey: true }));
    const copy = copyEvent();
    harness.win.emit("copy", copy, true);
    assert.equal(copy.defaultPrevented, false, `after ${interruption} Copy is native`);
  }
});

test("without a text callback, Copy stays the browser's own over the selected DOM", (t) => {
  const harness = makeHarness();
  const { view } = mount(harness);
  t.after(() => view.unmount());
  harness.doc.activeElement = harness.button;

  harness.win.emit("keydown", keydown("a", { metaKey: true }));
  const copy = copyEvent();
  harness.win.emit("copy", copy, true);
  assert.equal(copy.defaultPrevented, false);
});
