import assert from "node:assert/strict";
import test from "node:test";
import { ATTENTION_INPUT_EVENTS, ATTENTION_WINDOW_MS, createAttentionTracker, isPageAttended, subscribePageAttention } from "./user-attention.ts";

/**
 * Fake `window`/`document` that record what the module registers and unregisters,
 * so which events the page listens to is read from the calls, not from the source.
 */
function installDomProbes() {
  const added = { window: [], document: [] };
  const removed = { window: [], document: [] };
  const probe = (which) => ({
    addEventListener: (type) => added[which].push({ type }),
    removeEventListener: (type) => removed[which].push(type),
    visibilityState: "visible",
    hasFocus: () => true,
  });
  const previous = { window: globalThis.window, document: globalThis.document };
  globalThis.window = probe("window");
  globalThis.document = probe("document");
  return {
    added,
    removed,
    restore() {
      if (previous.window === undefined) delete globalThis.window;
      else globalThis.window = previous.window;
      if (previous.document === undefined) delete globalThis.document;
      else globalThis.document = previous.document;
    },
  };
}

function setup() {
  const page = { active: true, now: 0 };
  const tracker = createAttentionTracker(() => page.active, () => page.now, 1_000);
  const calls = [];
  tracker.onAttended(() => calls.push(page.now));
  return { page, tracker, calls };
}

test("a page is attended only after an input, while visible and focused, within the window", () => {
  const { page, tracker } = setup();
  assert.equal(tracker.isAttended(), false, "a restored tab nobody touched reads nothing");
  tracker.noteInput();
  assert.equal(tracker.isAttended(), true);
  page.now = 999;
  assert.equal(tracker.isAttended(), true);
  page.now = 1_000;
  assert.equal(tracker.isAttended(), false, "the window lapsed");
  page.now = 500;
  page.active = false;
  assert.equal(tracker.isAttended(), false, "hidden or unfocused");
});

test("the listener fires each time the page turns attended, not on every input", () => {
  const { page, tracker, calls } = setup();
  tracker.noteInput();
  page.now = 200;
  tracker.noteInput();
  assert.deepEqual(calls, [0], "a second input in the window is no return");

  // Away past the window, back with a key press.
  page.now = 2_000;
  tracker.noteInput();
  assert.deepEqual(calls, [0, 2_000]);

  // Another window took focus, then this one has it again soon after an input.
  page.active = false;
  page.now = 2_100;
  tracker.notePageChange();
  page.active = true;
  page.now = 2_200;
  tracker.notePageChange();
  assert.deepEqual(calls, [0, 2_000, 2_200]);

  // Focus back long after the last input is no look: nobody pressed anything.
  page.active = false;
  tracker.notePageChange();
  page.active = true;
  page.now = 9_000;
  tracker.notePageChange();
  assert.deepEqual(calls, [0, 2_000, 2_200]);
});

// The four input events, written as literals: reading them back from the exported
// constant would let a new event widen both sides of the comparison at once.
const INPUT_EVENTS = ["pointerdown", "keydown", "wheel", "touchstart"];

test("what it listens to is the four input events, never a pointer move", () => {
  const dom = installDomProbes();
  let off;
  try {
    off = subscribePageAttention(() => {});
    assert.deepEqual(
      dom.added.window.map((entry) => entry.type).sort(),
      [...INPUT_EVENTS, "blur", "focus"].sort(),
      "a moving pointer is nobody's input: only these events keep the page attended",
    );
    assert.deepEqual(dom.added.document.map((entry) => entry.type), ["visibilitychange"]);
  } finally {
    off?.();
    dom.restore();
  }
  // Everything installed came back out, so a remount cannot stack listeners.
  assert.deepEqual(dom.removed.window.sort(), [...ATTENTION_INPUT_EVENTS, "blur", "focus"].sort());
  assert.deepEqual(dom.removed.document, ["visibilitychange"]);
  assert.equal(isPageAttended(), false, "unsubscribing stops watching the page");
});

test("nothing is attended on the server or before anyone subscribes", () => {
  assert.deepEqual([...ATTENTION_INPUT_EVENTS], INPUT_EVENTS);
  assert.equal(ATTENTION_WINDOW_MS, 120_000);
  assert.equal(isPageAttended(), false);
});
