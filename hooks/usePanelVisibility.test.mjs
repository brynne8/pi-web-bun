import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { renderHook, useState } from "./__fixtures__/react-hook-shim.mjs";

const react = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, tryNative: false, alias: { react } });
const { usePanelVisibility, rememberPanel } = await jiti.import("./usePanelVisibility.ts");

function tab(width) {
  const listeners = new Set();
  const prefs = new Map();
  globalThis.window = {
    innerWidth: width,
    localStorage: { getItem: () => null },
    sessionStorage: { getItem: key => prefs.get(key) ?? null, setItem: (key, value) => prefs.set(key, value) },
    matchMedia(query) {
      const cutoff = Number(query.match(/\d+/)[0]);
      return {
        get matches() { return query.includes("min-width") ? window.innerWidth >= cutoff : window.innerWidth <= cutoff; },
        addEventListener(_, fn) { listeners.add(fn); },
        removeEventListener(_, fn) { listeners.delete(fn); },
      };
    },
  };
  let view;
  function load(collapsed = false) {
    view?.unmount();
    view = renderHook(() => {
      const [left, setLeft] = useState(!collapsed);
      const [right, setRight] = useState(false);
      const toggle = usePanelVisibility(collapsed, left, right, setLeft, setRight);
      return { left, right, toggle, setRight };
    });
  }
  load();
  return {
    load,
    get open() { view.flush(); return [view.result.left, view.result.right]; },
    toggleLeft() { view.result.toggle(); view.flush(); },
    toggleRight() {
      rememberPanel("right", !view.result.right);
      view.result.setRight(!view.result.right);
      view.flush();
    },
    resize(next) {
      const crossing = [641, 960].some(w => (window.innerWidth >= w) !== (next >= w));
      window.innerWidth = next;
      if (crossing) for (const fn of listeners) fn();
      view.flush();
    },
  };
}

test("compact actions do not replace desktop toggles, and a new tab has independent visibility", () => {
  const page = tab(2007);
  assert.deepEqual(page.open, [true, true]);
  page.toggleRight();
  page.resize(820);
  assert.deepEqual(page.open, [false, false]);
  page.toggleRight();
  page.resize(390);
  assert.deepEqual(page.open, [false, false]);
  page.toggleLeft();
  page.resize(2007);
  assert.deepEqual(page.open, [true, false]);
  page.toggleLeft();
  page.load();
  assert.deepEqual(page.open, [false, false]);
  assert.deepEqual(tab(2007).open, [true, true]);
});

test("widening does not open Activity unasked; a reload respects explicit choices and the URL", () => {
  const page = tab(1024);
  page.resize(2007);
  assert.deepEqual(page.open, [true, false]);
  page.toggleRight();
  page.toggleLeft();
  page.toggleLeft();
  page.resize(1470);
  page.load();
  assert.deepEqual(page.open, [true, true]);
  page.load(true);
  assert.deepEqual(page.open, [false, true]);
});
