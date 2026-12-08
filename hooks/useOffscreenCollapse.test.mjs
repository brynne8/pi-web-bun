import assert from "node:assert/strict";
import { test } from "node:test";
import { createJiti } from "jiti";

// A card the reader scrolled past is folded, and folding it shortens the
// transcript: this checks the bookkeeping that keeps the reader's screen still —
// which cards count as read past (never one only partly out, and never one below
// the reader), and that the scroll is corrected for what the fold took away above
// the viewport. The layout itself needs a browser (`e2e/offscreen-collapse.mjs`).

const SCROLLER_HEIGHT = 500;

class FakeStyle {
  setProperty(name, value) { this[name] = value; }
  removeProperty(name) { delete this[name]; }
}

/** An element in a fake document: `contentTop` is its top inside the scroll content. */
class FakeElement {
  constructor(scroller, { contentTop = 0, height = 0, width = 800, position = "static" } = {}) {
    this.scroller = scroller;
    this.contentTop = contentTop;
    this.height = height;
    this.width = width;
    this.position = position;
    this.style = new FakeStyle();
    this.parentNode = null;
    this.childNodes = [];
    this.isConnected = true;
    this.listeners = new Map();
  }
  get parentElement() { return this.parentNode; }
  append(child) {
    child.parentNode = this;
    this.childNodes.push(child);
  }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  removeEventListener(type) { this.listeners.delete(type); }
  contains(node) {
    for (let current = node; current; current = current.parentNode) {
      if (current === this) return true;
    }
    return false;
  }
  getBoundingClientRect() {
    const top = this.scroller ? this.contentTop - this.scroller.scrollTop : this.contentTop;
    return { top, bottom: top + this.height, height: this.height, width: this.width, left: 0, right: this.width };
  }
}

const FAKE_GLOBALS = ["HTMLElement", "document", "getComputedStyle", "requestAnimationFrame", "window"];
const originalGlobals = new Map(FAKE_GLOBALS.map((key) => [key, globalThis[key]]));
test.after(() => {
  for (const [key, value] of originalGlobals) {
    if (value === undefined) delete globalThis[key];
    else globalThis[key] = value;
  }
});

const frames = [];
let probe = null;
globalThis.HTMLElement = FakeElement;
globalThis.requestAnimationFrame = (callback) => frames.push(callback);
globalThis.getComputedStyle = (element) => ({ overflowY: element.overflowY ?? "visible", position: element.position });
globalThis.window = { addEventListener() {}, removeEventListener() {} };
globalThis.document = { elementsFromPoint: () => (probe ? [probe] : []) };

/** A scroller at the viewport's top, holding one rows element the cards sit in. */
function transcript(scrollTop = 1000) {
  const scroller = new FakeElement(null, { height: SCROLLER_HEIGHT });
  scroller.overflowY = "auto";
  scroller.scrollTop = scrollTop;
  const rows = new FakeElement(scroller, { height: 4000 });
  scroller.append(rows);
  const add = (options) => {
    const element = new FakeElement(scroller, options);
    rows.append(element);
    return element;
  };
  return { scroller, rows, add };
}

/** Folding a card takes `shrink` px out of the content above every later element. */
function fold(element, shrink, collapse) {
  element.height -= shrink;
  const siblings = element.parentElement.childNodes;
  for (const later of siblings.slice(siblings.indexOf(element) + 1)) later.contentTop -= shrink;
  collapse();
}

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { collapseOffscreen } = await jiti.import("./useOffscreenCollapse.ts");

const settle = () => new Promise((resolve) => setTimeout(resolve, 260));
function flushFrame() {
  frames.shift()?.();
}
function flushFrames() {
  for (let guard = 0; guard < 50 && frames.length > 0; guard += 1) flushFrame();
}

test("a card scrolled out past the top folds; one still showing, and one below, keep their state", async () => {
  const { add } = transcript();
  const above = add({ contentTop: 850, height: 150 });
  const partly = add({ contentTop: 990, height: 120 });
  const below = add({ contentTop: 1600, height: 200 });
  probe = partly;
  const folded = [];
  const unregister = [
    collapseOffscreen([above], () => folded.push("above")),
    collapseOffscreen([partly], () => folded.push("partly")),
    collapseOffscreen([below], () => folded.push("below")),
  ];
  await settle();
  assert.deepEqual(folded, ["above"], "a card ahead of the reader is left as it is");
  flushFrames();
  unregister.forEach((fn) => fn());
});

test("the reader's view is put back by what the fold took away above it", async () => {
  const { scroller, add } = transcript(1000);
  const above = add({ contentTop: 850, height: 150 });
  const shown = add({ contentTop: 1000, height: 120 });
  probe = add({ contentTop: 1005, height: 20 });
  const unregister = collapseOffscreen([above], () => fold(above, 140, () => {}));
  const before = shown.getBoundingClientRect().top;

  await settle();
  flushFrames();
  assert.equal(Math.round(scroller.scrollTop), 860, "the scroll follows the content out of the document");
  assert.equal(Math.round(shown.getBoundingClientRect().top), before, "the row the reader was reading has not moved");
  unregister();
});

test("a scroll of someone else's — the reader's, or the live follow — ends the correction", async () => {
  const { scroller, add } = transcript(1000);
  const above = add({ contentTop: 850, height: 150 });
  add({ contentTop: 1000, height: 120 });
  probe = add({ contentTop: 1005, height: 20 });
  const unregister = collapseOffscreen([above], () => fold(above, 140, () => {}));

  await settle();
  flushFrame();
  scroller.scrollTop += 300;
  flushFrames();
  assert.equal(scroller.scrollTop, 1160, "the reader's own scroll is not corrected away");
  unregister();
});

test("a card in a row whose layout is skipped is judged by that row, and a partly shown row keeps it", async () => {
  const { add } = transcript(1000);
  const goneRow = add({ contentTop: 200, height: 400 });
  const shownRow = add({ contentTop: 950, height: 400 });
  const skipped = (row) => {
    const card = new FakeElement(null, { height: 0, width: 0 });
    card.scroller = { scrollTop: 1000 };
    row.append(card);
    return card;
  };
  const gone = skipped(goneRow);
  const shown = skipped(shownRow);
  probe = shownRow;
  const folded = [];
  const unregister = [
    collapseOffscreen([gone], () => folded.push("gone")),
    collapseOffscreen([shown], () => folded.push("shown")),
  ];
  await settle();
  assert.deepEqual(folded, ["gone"]);
  flushFrames();
  unregister.forEach((fn) => fn());
});

test("a row spread over a header and its calls folds only when both are gone", async () => {
  const { add } = transcript(1000);
  const header = add({ contentTop: 700, height: 40 });
  const calls = add({ contentTop: 740, height: 400 });
  probe = add({ contentTop: 1010, height: 20 });
  const folded = [];
  const unregister = collapseOffscreen([header, calls], () => folded.push("run"));
  await settle();
  assert.deepEqual(folded, [], "its calls are still on screen, so the row is not gone");
  unregister();
});

test("a row whose every part has gone out past the top folds", async () => {
  const { add } = transcript(1000);
  const header = add({ contentTop: 300, height: 40 });
  const calls = add({ contentTop: 340, height: 300 });
  probe = add({ contentTop: 1010, height: 20 });
  const folded = [];
  const unregister = collapseOffscreen([header, calls], () => folded.push("run"));
  await settle();
  assert.deepEqual(folded, ["run"]);
  unregister();
});

test("a row whose parts all lie below the reader does not fold", async () => {
  const { add } = transcript(1000);
  const header = add({ contentTop: 1600, height: 40 });
  const calls = add({ contentTop: 1640, height: 300 });
  probe = add({ contentTop: 1010, height: 20 });
  const folded = [];
  const unregister = collapseOffscreen([header, calls], () => folded.push("run"));
  await settle();
  assert.deepEqual(folded, [], "the reader has not read past it");
  unregister();
});
