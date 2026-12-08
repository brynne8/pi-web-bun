import assert from "node:assert/strict";
import test from "node:test";

import {
  isThinkingExpandedByDefault,
  isThinkingFolded,
  setThinkingExpandedByDefault,
  setThinkingFolded,
  THINKING_EXPANDED_EVENT,
} from "./thinking-expansion-preference.ts";

function installWindow() {
  const store = new Map();
  const listeners = new Set();
  const fakeWindow = {
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    },
    addEventListener: (_type, handler) => listeners.add(handler),
    removeEventListener: (_type, handler) => listeners.delete(handler),
    dispatchEvent: (event) => {
      for (const handler of listeners) handler(event);
      return true;
    },
  };
  globalThis.window = fakeWindow;
  return { fakeWindow, listeners };
}

test("defaults to collapsed when no preference is stored", () => {
  installWindow();
  assert.equal(isThinkingExpandedByDefault(), false);
});

test("persists the preference and notifies listeners on change", () => {
  installWindow();
  let notified = 0;
  globalThis.window.addEventListener(THINKING_EXPANDED_EVENT, () => notified++);

  setThinkingExpandedByDefault(true);
  assert.equal(isThinkingExpandedByDefault(), true);
  assert.equal(notified, 1);

  setThinkingExpandedByDefault(false);
  assert.equal(isThinkingExpandedByDefault(), false);
  assert.equal(notified, 2);
});

test("falls back to collapsed when accessing window.localStorage throws", () => {
  const { fakeWindow } = installWindow();
  Object.defineProperty(fakeWindow, "localStorage", {
    get() { throw new DOMException("blocked", "SecurityError"); },
  });
  let notified = 0;
  fakeWindow.addEventListener(THINKING_EXPANDED_EVENT, () => notified++);

  assert.equal(isThinkingExpandedByDefault(), false);
  assert.doesNotThrow(() => setThinkingExpandedByDefault(true));
  assert.equal(isThinkingExpandedByDefault(), false);
  assert.equal(notified, 0, "nothing was saved, so nothing is announced");
});

test("returns false when window is unavailable (SSR)", () => {
  const original = globalThis.window;
  delete globalThis.window;
  try {
    assert.equal(isThinkingExpandedByDefault(), false);
  } finally {
    if (original !== undefined) globalThis.window = original;
  }
});

// The fold's memory: a block the view put away because it left the screen opens
// folded again after a remount, and a block the reader opened is theirs.
test("a block the fold put away opens folded again, and opening it is the reader's own", () => {
  installWindow();
  setThinkingExpandedByDefault(true);
  const key = "s1:live:e0:3:0";
  assert.equal(isThinkingFolded(key), false, "nothing was folded yet");

  setThinkingFolded(key, true);
  assert.equal(isThinkingFolded(key), true);
  assert.equal(isThinkingExpandedByDefault(), true, "the preference is how a block starts, not what overrode it");

  setThinkingFolded(key, false);
  assert.equal(isThinkingFolded(key), false);
});

test("two blocks of one session keep their own fold", () => {
  installWindow();
  const first = "s1:live:e0:3:0";
  const second = "s1:live:e0:3:1";
  setThinkingFolded(first, true);
  assert.equal(isThinkingFolded(second), false, "a folded block says nothing about its neighbour");

  // The memory holds a browsing session's worth of folds, not an unbounded set:
  // the oldest goes, and the newest stays.
  for (let i = 0; i < 1200; i++) setThinkingFolded(`s1:e${i}:0`, true);
  assert.equal(isThinkingFolded(second), false);
  assert.equal(isThinkingFolded("s1:e1199:0"), true);
});
