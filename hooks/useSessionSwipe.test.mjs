import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const React = await jiti.import("react");
const { createRoot } = await jiti.import("react-dom/client");
const { useSessionSwipe } = await jiti.import("./useSessionSwipe.ts");

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

class FakeElement {
  constructor({ parent = null, scrollRoot = null, control = false, overflowX = "visible", scrollWidth = 0, clientWidth = 0 } = {}) {
    this.parentElement = parent;
    this.scrollRoot = scrollRoot;
    this.control = control;
    this.overflowX = overflowX;
    this.scrollWidth = scrollWidth;
    this.clientWidth = clientWidth;
  }
  closest(selector) {
    return selector.includes("[data-chat-scroll]") ? this.scrollRoot : (this.control ? this : null);
  }
  contains() {
    return true;
  }
}

function fakeBrowser({
  portrait = true, keyboard = false, zoomed = false, scale = 1, selection = true,
  dialog = false, width = 390,
} = {}) {
  const noop = () => {};
  const document = {
    nodeType: 9,
    activeElement: null,
    addEventListener: noop,
    removeEventListener: noop,
    documentElement: {
      matches: (selector) => (keyboard && selector.includes("[data-keyboard-open]")) || (zoomed && selector.includes("[data-zoomed]")),
    },
    getSelection: () => ({ isCollapsed: selection }),
    querySelector: (selector) => (dialog && selector.includes("dialog") ? {} : null),
  };
  const window = {
    innerWidth: width,
    document,
    HTMLIFrameElement: class {},
    matchMedia: (query) => ({ matches: query === "(orientation: portrait)" ? portrait : false }),
    visualViewport: { scale },
  };
  document.defaultView = window;
  const container = {
    nodeType: 1, nodeName: "DIV", tagName: "DIV", namespaceURI: "http://www.w3.org/1999/xhtml",
    ownerDocument: document, addEventListener: noop, removeEventListener: noop,
    contains: () => true,
  };
  globalThis.window = window;
  globalThis.document = document;
  globalThis.Element = FakeElement;
  globalThis.getComputedStyle = (node) => ({ overflowX: node.overflowX });
  return { container };
}

function transcriptTarget({ control = false, horizontalScroll = false } = {}) {
  const scroll = new FakeElement({ scrollWidth: 390, clientWidth: 390 });
  scroll.scrollRoot = scroll;
  const parent = new FakeElement({
    parent: scroll,
    scrollRoot: scroll,
    overflowX: horizontalScroll ? "auto" : "visible",
    scrollWidth: horizontalScroll ? 500 : 390,
    clientWidth: 390,
  });
  return { scroll, target: new FakeElement({ parent, scrollRoot: scroll, control }) };
}

async function mount(enabled = true, browserOptions = {}) {
  const opened = [];
  let handlers;
  function Harness() {
    handlers = useSessionSwipe(enabled, () => opened.push(true));
    return null;
  }
  const root = createRoot(fakeBrowser(browserOptions).container);
  await React.act(async () => root.render(React.createElement(Harness)));
  return { opened, handlers, root };
}

function touchEvent(type, clientX, clientY, timeStamp = 0) {
  const point = { clientX, clientY };
  return type === "touchend"
    ? { type, touches: [], changedTouches: [point], timeStamp }
    : { type, touches: [point], changedTouches: [point], timeStamp };
}

function swipe(handlers, { target, scroll }, { startX = 110, startY = 400, dx = 120, dy = 0, duration = 160, pointerType = "touch" } = {}) {
  handlers.onPointerDownCapture({ pointerType, isPrimary: true, clientX: startX, clientY: startY, timeStamp: 0, target, currentTarget: scroll });
  if (pointerType !== "touch") return;
  handlers.onTouchStartCapture(touchEvent("touchstart", startX, startY, 0));
  handlers.onTouchMoveCapture(touchEvent("touchmove", startX + dx, startY + dy, duration / 2));
  handlers.onTouchEndCapture(touchEvent("touchend", startX + dx, startY + dy, duration));
}

test("a right swipe in the transcript opens Sessions once it passes the threshold", async () => {
  fakeBrowser();
  const { opened, handlers, root } = await mount();
  swipe(handlers, transcriptTarget());
  assert.equal(opened.length, 1);
  await React.act(async () => root.unmount());
});

test("short, leftward, downward or slow gestures do not open Sessions", async () => {
  fakeBrowser();
  const { opened, handlers, root } = await mount();
  const elements = transcriptTarget();
  swipe(handlers, elements, { dx: 40 });
  swipe(handlers, elements, { dx: -120 });
  swipe(handlers, elements, { dx: 120, dy: 120 });
  swipe(handlers, elements, { dx: 120, duration: 900 });
  assert.equal(opened.length, 0);
  await React.act(async () => root.unmount());
});

test("an edge start, a control, horizontal scrolling and mouse drags are skipped", async () => {
  for (const [label, attempt] of [
    ["left edge", { startX: 10 }],
    ["right edge", { startX: 380 }],
    ["control", { target: transcriptTarget({ control: true }) }],
    ["sideways scroller", { target: transcriptTarget({ horizontalScroll: true }) }],
    ["mouse", { pointerType: "mouse" }],
  ]) {
    const { opened, handlers, root } = await mount();
    const elements = attempt.target ?? transcriptTarget();
    swipe(handlers, elements, { ...attempt, target: elements.target });
    assert.equal(opened.length, 0, label);
    await React.act(async () => root.unmount());
  }
});

test("disabled, landscape, keyboard, zoom, dialog and text selection block the gesture", async () => {
  for (const attempt of [
    { browser: {}, enabled: false },
    { browser: { portrait: false } },
    { browser: { keyboard: true } },
    { browser: { zoomed: true } },
    { browser: { scale: 1.2 } },
    { browser: { dialog: true } },
    { browser: { selection: false } },
  ]) {
    const { opened, handlers, root } = await mount(attempt.enabled ?? true, attempt.browser);
    swipe(handlers, transcriptTarget());
    assert.equal(opened.length, 0, JSON.stringify({ ...attempt.browser, enabled: attempt.enabled }));
    await React.act(async () => root.unmount());
  }
});
