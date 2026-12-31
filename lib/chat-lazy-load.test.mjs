import test from "node:test";
import assert from "node:assert/strict";

async function loadSubject() {
  return import("./chat-lazy-load.ts");
}

test("shows only the last visible render items", async () => {
  const { getVisibleRenderWindow } = await loadSubject();
  assert.deepEqual(getVisibleRenderWindow(200, 50), { startIndex: 150, hasMore: true });
});

test("shows all render items when the visible count reaches the total", async () => {
  const { getVisibleRenderWindow } = await loadSubject();
  assert.deepEqual(getVisibleRenderWindow(30, 50), { startIndex: 0, hasMore: false });
  assert.deepEqual(getVisibleRenderWindow(50, 50), { startIndex: 0, hasMore: false });
  assert.deepEqual(getVisibleRenderWindow(0, 50), { startIndex: 0, hasMore: false });
});

test("the window counts messages, not the entries a turn renders as", async () => {
  // A turn is several entries for one message: its words, each group of workings, its footer.
  // Slicing by entry count cut a prepended page's own messages off the top while every loaded
  // message was still inside the window, which is what the e2e pagination test watched happen.
  const { getVisibleEntryStart } = await loadSubject();
  const entries = [
    { messageIdx: 0 },
    { messageIdx: 0 },
    { messageIdx: 1 },
    { messageIdx: 1 },
    { messageIdx: 2 },
  ];
  assert.equal(getVisibleEntryStart(entries, 3, 3), 0, "a window covering every message keeps every entry");
  assert.equal(getVisibleEntryStart(entries, 3, 1), 4, "the window's first message keeps that message's entries");
  assert.equal(getVisibleEntryStart([], 0, 50), 0);
  assert.equal(getVisibleEntryStart(entries, 3, 0), entries.length, "an empty window keeps nothing");
  // A window that starts inside a turn keeps the turn from its first entry, so a group is never
  // rendered with its heading cut off.
  const grouped = [
    { messageIdx: 0 },
    { messageIdx: 1 },
    { messageIdx: 1 },
    { messageIdx: 2 },
  ];
  assert.equal(getVisibleEntryStart(grouped, 3, 2), 1);
});

test("a revealed entry brings a page of history above it", async () => {
  const { getAnchorRevealVisibleCount } = await loadSubject();
  // A saved reading position, a search hit or a minimap jump lands with the page
  // above it inside the window, rather than at the window's very top edge.
  assert.equal(getAnchorRevealVisibleCount(200, 150), 100);
  assert.equal(getAnchorRevealVisibleCount(200, 199), 51);
  assert.equal(getAnchorRevealVisibleCount(200, 0), 200, "an anchor at the top reveals everything");
  assert.equal(getAnchorRevealVisibleCount(30, 20), 30, "never more than what is loaded");
  assert.equal(getAnchorRevealVisibleCount(0, 0), 0);
  assert.equal(getAnchorRevealVisibleCount(200, -1), 200, "an entry that is not loaded reveals everything loaded");
});

test("continues paging when render items outnumber source messages", async () => {
  const { getNextVisibleCount, getVisibleRenderWindow } = await loadSubject();
  let visibleCount = 50;

  visibleCount = getNextVisibleCount(visibleCount);
  assert.deepEqual(getVisibleRenderWindow(120, visibleCount), { startIndex: 20, hasMore: true });

  visibleCount = getNextVisibleCount(visibleCount);
  assert.deepEqual(getVisibleRenderWindow(120, visibleCount), { startIndex: 0, hasMore: false });
});

test("restores the viewport after prepending content", async () => {
  const { captureScrollDistance, restoreScrollTop } = await loadSubject();
  const savedDistance = captureScrollDistance(2000, 500);

  assert.equal(savedDistance, 1500);
  assert.equal(restoreScrollTop(2500, savedDistance), 1000);
});

test("restores top and bottom boundary positions", async () => {
  const { captureScrollDistance, restoreScrollTop } = await loadSubject();
  assert.equal(restoreScrollTop(3000, captureScrollDistance(2000, 0)), 1000);
  assert.equal(restoreScrollTop(3000, captureScrollDistance(2000, 2000)), 3000);
});

test("treats only the real message tail as live-follow attached", async () => {
  const {
    CHAT_SCROLL_REATTACH_TOLERANCE,
    CHAT_SCROLL_TAIL_TOLERANCE,
    getLiveFollowAttached,
    isScrollAtTail,
  } = await loadSubject();

  assert.equal(CHAT_SCROLL_TAIL_TOLERANCE, 8);
  assert.equal(CHAT_SCROLL_REATTACH_TOLERANCE, 96);
  assert.deepEqual(
    [392, 391.99, 400].map((scrollTop) => isScrollAtTail(scrollTop, 600, 1000)),
    [true, false, true],
  );
  assert.equal(isScrollAtTail(0, 600, 400), true);

  // Layout growth alone must not detach a view that was already following.
  assert.equal(getLiveFollowAttached(true, 400, 400, 600, 1040), true);
  // Any upward movement outside the strict tail tolerance detaches, even inside
  // the wider downward-only reattach window.
  assert.equal(getLiveFollowAttached(true, 400, 380, 600, 1000), false);
  assert.equal(getLiveFollowAttached(false, 380, 370, 600, 1000), false);
  // A detached view stays detached until downward movement enters the reattach window.
  assert.equal(getLiveFollowAttached(false, 280, 303, 600, 1000), false);
  assert.equal(getLiveFollowAttached(false, 303, 304, 600, 1000), true);
  // Reaching the old tail still reattaches after one to four new rendered lines.
  for (const lines of [1, 2, 3, 4]) {
    assert.equal(getLiveFollowAttached(false, 380, 400, 600, 1000 + lines * 24), true);
  }
  assert.equal(getLiveFollowAttached(false, 380, 400, 600, 1120), false);
  // Streaming growth without downward user movement must not reattach.
  assert.equal(getLiveFollowAttached(false, 400, 400, 600, 1096), false);
  assert.equal(getLiveFollowAttached(false, 391, 392, 600, 1000), true);
});

test("shows the scroll-to-latest affordance only when the tail is out of reach", async () => {
  const { shouldShowScrollToLatest } = await loadSubject();

  // A view already at, or within the tail tolerance of, the live edge has
  // nothing to jump to.
  assert.equal(shouldShowScrollToLatest(400, 600, 1000), false);
  assert.equal(shouldShowScrollToLatest(392, 600, 1000), false);
  assert.equal(shouldShowScrollToLatest(391.99, 600, 1000), true);

  // No overflow means there is no tail to return to.
  assert.equal(shouldShowScrollToLatest(0, 600, 600), false);
  assert.equal(shouldShowScrollToLatest(0, 600, 400), false);

  // Scrolled up anywhere above the tolerance shows the button.
  assert.equal(shouldShowScrollToLatest(0, 600, 1000), true);
  assert.equal(shouldShowScrollToLatest(300, 600, 4000), true);
});

test("the live follow closes the gap to the tail a frame at a time", async () => {
  const {
    CHAT_TAIL_FOLLOW_EASE,
    CHAT_TAIL_FOLLOW_FRAME_MS,
    getTailFollowScrollTop,
  } = await loadSubject();

  assert.equal(CHAT_TAIL_FOLLOW_EASE, 0.3);
  assert.equal(CHAT_TAIL_FOLLOW_FRAME_MS, 1000 / 60);

  const step = (scrollTop, targetTop, frameMs = CHAT_TAIL_FOLLOW_FRAME_MS) =>
    getTailFollowScrollTop(scrollTop, targetTop, 600, frameMs);

  // One frame closes the tuned share of what is left of the gap.
  assert.equal(step(400, 1000), 400 + 600 * CHAT_TAIL_FOLLOW_EASE);
  // A longer frame covers more, so the slide runs at one speed on a 120 Hz display and
  // on a frame that took twice as long: two frames' worth of time is two frames' distance.
  assert.ok(step(400, 1000, 32) > step(400, 1000, 16));
  const twoFrames = step(step(400, 1000), 1000);
  assert.ok(Math.abs(twoFrames - step(400, 1000, 2 * CHAT_TAIL_FOLLOW_FRAME_MS)) < 1e-9);
  // A stalled frame (a hidden page, a breakpoint) is not a fast frame.
  assert.equal(step(400, 1000, 5000), step(400, 1000, 50));

  // The last pixel is the tail already: a chase that stopped short would schedule frames
  // forever, and a browser that rounds scrollTop would never report that it arrived.
  assert.equal(step(999.4, 1000), 1000);
  assert.equal(step(1000, 1000), 1000);
  // Content that shrank puts the follow where the tail is rather than sliding up to it.
  assert.equal(step(1200, 1000), 1000);

  // A gap past the viewport is a move, not a slide: a session read that landed many
  // messages has no end the reader could see, so the follow goes straight there.
  assert.equal(step(0, 1400), 1400);

  // The chase converges: never past the tail, never back down, and it arrives.
  let top = 40;
  for (let frame = 0; frame < 60; frame++) {
    const next = step(top, 640);
    assert.ok(next <= 640, `frame ${frame} passed the tail`);
    assert.ok(next >= top, `frame ${frame} moved away from the tail`);
    top = next;
  }
  assert.equal(top, 640);
});

test("prompt anchor spacer uses the rendered content end", async () => {
  const { getPromptAnchorSpacerHeight } = await loadSubject();
  const initial = getPromptAnchorSpacerHeight(400, 700, 600);
  const afterRender = getPromptAnchorSpacerHeight(400, 700, 600);

  assert.equal(initial, 300);
  assert.equal(afterRender, initial);
});

test("prompt anchor spacer includes the viewport deficit for short conversations", async () => {
  const { getPromptAnchorSpacerHeight } = await loadSubject();
  const targetTop = 168;
  const clientHeight = 579;

  let contentHeight = 411;
  let spacerHeight = getPromptAnchorSpacerHeight(targetTop, contentHeight, clientHeight);
  assert.equal(spacerHeight, 336);
  assert.equal(contentHeight + spacerHeight - clientHeight, targetTop);

  contentHeight += 24;
  spacerHeight = getPromptAnchorSpacerHeight(targetTop, contentHeight, clientHeight);
  assert.equal(spacerHeight, 312);
  assert.equal(contentHeight + spacerHeight - clientHeight, targetTop);
});

test("prompt anchor spacer clamps at zero once content can reach the target", async () => {
  const { getPromptAnchorSpacerHeight } = await loadSubject();
  assert.equal(getPromptAnchorSpacerHeight(100, 750, 600), 0);
  assert.equal(getPromptAnchorSpacerHeight(-20, 200, 600), 0);
});

test("prompt anchor spacer rounds fractional layout measurements up", async () => {
  const { getPromptAnchorSpacerHeight } = await loadSubject();
  assert.equal(getPromptAnchorSpacerHeight(400.25, 700, 600), 301);
});

test("streaming content consumes the prompt anchor before advancing the tail", async () => {
  const { getPromptAnchorSpacerHeight } = await loadSubject();
  const targetTop = 400;
  const clientHeight = 600;

  let contentHeight = 700;
  let spacerHeight = getPromptAnchorSpacerHeight(targetTop, contentHeight, clientHeight);
  assert.equal(spacerHeight, 300);
  assert.equal(contentHeight + spacerHeight - clientHeight, targetTop);

  contentHeight += 120;
  spacerHeight = getPromptAnchorSpacerHeight(targetTop, contentHeight, clientHeight);
  assert.equal(spacerHeight, 180);
  assert.equal(contentHeight + spacerHeight - clientHeight, targetTop);

  contentHeight += 180;
  spacerHeight = getPromptAnchorSpacerHeight(targetTop, contentHeight, clientHeight);
  assert.equal(spacerHeight, 0);
  assert.equal(contentHeight - clientHeight, targetTop);

  contentHeight += 40;
  spacerHeight = getPromptAnchorSpacerHeight(targetTop, contentHeight, clientHeight);
  assert.equal(spacerHeight, 0);
  assert.equal(contentHeight - clientHeight, targetTop + 40);
});

// A transcript whose rows are laid out at the given viewport positions.
function transcript({ scrollTop = 500, clientHeight = 600, scrollHeight = 4000, viewportTop = 100, rows }) {
  const container = {
    scrollTop,
    clientHeight,
    scrollHeight,
    getBoundingClientRect: () => ({ top: viewportTop }),
  };
  // A row given `steps` is a stretch of a running turn's steps, with rows of its own.
  const measured = [];
  const element = ({ entryId, rect, steps }) => ({
    dataset: { entryId },
    classList: { contains: (name) => Boolean(steps) && name === "transcript-steps" },
    children: (steps ?? []).map(element),
    getBoundingClientRect: () => { measured.push(entryId); return rect; },
  });
  return { container, rows: { children: rows.map(element) }, measured };
}

test("anchors the first entry row reaching into the view, skipping a leading group", async () => {
  const { captureScrollAnchor } = await loadSubject();
  const { container, rows } = transcript({
    rows: [
      { entryId: undefined, rect: { top: 20, bottom: 80 } },
      { entryId: "answer", rect: { top: 80, bottom: 200 } },
      { entryId: "next", rect: { top: 200, bottom: 400 } },
    ],
  });

  const anchor = captureScrollAnchor(container, rows);
  assert.equal(anchor.entryId, "answer");
  assert.equal(anchor.offset, -20);
});

test("keeps the reader's entry row in place when rows land above it, even as a rebuilt node", async () => {
  const { captureScrollAnchor, restoreScrollAnchor } = await loadSubject();
  const { container, rows } = transcript({
    rows: [
      { entryId: "group", rect: { top: 40, bottom: 80 } },
      { entryId: "answer", rect: { top: 80, bottom: 400 } },
    ],
  });
  const anchor = captureScrollAnchor(container, rows);
  assert.equal(anchor.entryId, "answer");

  // The landing rebuilds the row's element (a leading turn merged with its
  // anchor) and inserts 2000px of older rows above: the entry id finds the new
  // element, and the extra 600px below the reader must not move them either.
  const landed = transcript({
    scrollHeight: 6600,
    rows: [
      { entryId: "older", rect: { top: -2080, bottom: 20 } },
      { entryId: "answer", rect: { top: 2080, bottom: 2400 } },
      { entryId: "below", rect: { top: 2400, bottom: 2600 } },
    ],
  });
  restoreScrollAnchor(landed.container, landed.rows, anchor);

  assert.equal(landed.container.scrollTop, 2500);
});

test("reads and restores a place inside a running turn's steps, measuring none of those above the view", async () => {
  const { captureScrollAnchor, restoreScrollAnchor, transcriptEntryRow, transcriptScrollCandidates } = await loadSubject();
  const above = { rect: { top: -900, bottom: 60 }, steps: [{ entryId: "s1", rect: { top: -900, bottom: 0 } }, { entryId: "s2", rect: { top: 0, bottom: 60 } }] };
  const inView = { rect: { top: 60, bottom: 900 }, steps: [{ entryId: "s3", rect: { top: 60, bottom: 90 } }, { entryId: "s4", rect: { top: 90, bottom: 300 } }, { entryId: "s5", rect: { top: 300, bottom: 900 } }] };
  const { container, rows, measured } = transcript({ rows: [above, inView] });
  const anchor = captureScrollAnchor(container, rows);
  assert.deepEqual([anchor.entryId, anchor.offset], ["s4", -10]);
  assert.deepEqual(transcriptScrollCandidates(rows, 100).map(({ entryId }) => entryId), ["s3", "s4", "s5"]);
  assert.ok(!measured.includes("s1") && !measured.includes("s2"), "a stretch skipped off screen stays skipped");
  assert.equal(transcriptEntryRow(rows, "s2").dataset.entryId, "s2");
  assert.equal(transcriptEntryRow(rows, "gone"), undefined);

  const landed = transcript({ rows: [{ entryId: "older", rect: { top: 0, bottom: 500 } }, { rect: { top: 500, bottom: 1400 }, steps: [{ entryId: "s4", rect: { top: 590, bottom: 800 } }] }] });
  restoreScrollAnchor(landed.container, landed.rows, anchor);
  assert.equal(landed.container.scrollTop, 1000);
});

test("falls back to the distance from the bottom when the anchored entry is gone", async () => {
  const { captureScrollAnchor, restoreScrollAnchor } = await loadSubject();
  const { container, rows } = transcript({
    rows: [{ entryId: "answer", rect: { top: 80, bottom: 400 } }],
  });
  const anchor = captureScrollAnchor(container, rows);

  const landed = transcript({
    scrollHeight: 6600,
    rows: [{ entryId: "other", rect: { top: 2080, bottom: 2400 } }],
  });
  restoreScrollAnchor(landed.container, landed.rows, anchor);

  assert.equal(landed.container.scrollTop, 3100);
});

test("holds a reader at the tail by the distance from the bottom", async () => {
  const { captureScrollAnchor, restoreScrollAnchor } = await loadSubject();
  const { container, rows } = transcript({
    scrollTop: 3400,
    rows: [{ entryId: "answer", rect: { top: 80, bottom: 400 } }],
  });
  const anchor = captureScrollAnchor(container, rows);
  assert.equal(anchor.entryId, null);

  const landed = transcript({
    scrollHeight: 6600,
    rows: [{ entryId: "answer", rect: { top: 2080, bottom: 2400 } }],
  });
  restoreScrollAnchor(landed.container, landed.rows, anchor);

  assert.equal(landed.container.scrollTop, 6000);
});

test("a read under loaded history starts where that starts, whatever window it came with", async () => {
  const { fromLoadedStart } = await loadSubject();
  const window = (ids, above) => ({ messages: ids.map((id) => `message ${id}`), entryIds: ids, ...above });
  const paged = window(["e3", "e4", "e5", "e6"], { oldestEntryId: "e3", hasMore: true, turnsBefore: 1 });
  const ids = (read, loaded = paged) => {
    const { messages, entryIds, oldestEntryId, hasMore, turnsBefore } = fromLoadedStart(read, loaded);
    assert.deepEqual(messages, entryIds.map((id) => `message ${id}`), "messages and ids stay in step");
    return [entryIds.join(" "), oldestEntryId, hasMore, turnsBefore];
  };

  // The usual one: a page from the end, below what the reader loaded.
  assert.deepEqual(ids(window(["e5", "e6", "e7"], { oldestEntryId: "e5", hasMore: true, turnsBefore: 2 })), ["e3 e4 e5 e6 e7", "e3", true, 1]);
  // One that reaches further up than what is loaded.
  assert.deepEqual(ids(window(["e1", "e2", "e3", "e4", "e5", "e6", "e7"], { oldestEntryId: "e1", hasMore: false, turnsBefore: 0 })), ["e3 e4 e5 e6 e7", "e3", true, 1]);
  // A run's own messages have no id yet: the read has them.
  const live = { ...paged, messages: [...paged.messages, "message e7", "message e8"] };
  assert.deepEqual(ids(window(["e6", "e7", "e8"], { oldestEntryId: "e6", hasMore: true, turnsBefore: 2 }), live), ["e3 e4 e5 e6 e7 e8", "e3", true, 1]);
  // Nothing in common: another branch, or a gap between the two.
  const apart = window(["e9", "e10"], { oldestEntryId: "e9", hasMore: true, turnsBefore: 4 });
  assert.equal(fromLoadedStart(apart, paged), apart);
  const none = window([], { oldestEntryId: null, hasMore: false, turnsBefore: 0 });
  assert.equal(fromLoadedStart(apart, none), apart);
  assert.equal(fromLoadedStart(none, paged), none);
});
