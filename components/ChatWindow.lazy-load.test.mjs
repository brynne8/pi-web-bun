import assert from "node:assert/strict";
import test from "node:test";

import {
  VISIBLE_PAGE_SIZE,
  captureScrollDistance,
  forgetRequestedCursor,
  getNextVisibleCount,
  loadOlderHistoryPage,
  messagesAddedAbove,
  nextRequestedCursor,
  nextVisibleCountForHead,
  olderPageRequest,
  onHistorySentinel,
} from "../lib/chat-lazy-load.ts";

// The sentinel at the top of the message list asks for the older page when it comes into
// view, and the window grows by the page that landed above it — never to the whole
// loaded history, which kept every row mounted and layout went with it.

/** What the sentinel coming into view asks for. */
function sentinelRequest(input) {
  return olderPageRequest({
    pendingScrollRestore: null,
    loadingOlder: false,
    hasEarlierMessages: true,
    historyCursor: "older",
    requestedCursor: null,
    sessionId: "a",
    ...input,
  });
}

test("a reading position that has not landed yet outranks the sentinel", async () => {
  // The restore fetches its own pages, so a page fetched here would be prepended with
  // this callback's own distance-from-bottom restore and shove the viewport back to the
  // top of what is loaded — where the sentinel still shows and it asks again.
  for (const hasEarlierMessages of [true, false]) {
    assert.deepEqual(sentinelRequest({ pendingScrollRestore: { anchorEntryId: "e1" }, hasEarlierMessages }), { kind: "none" });
  }
});

test("with every message loaded, reaching the top widens the window over rows still hidden", async () => {
  // The messages render as more rows than the window holds (an answer and its thinking
  // are two), so the sentinel shows while rows are still hidden: the window grows.
  assert.deepEqual(sentinelRequest({ hasEarlierMessages: false }), { kind: "widen" });
  assert.equal(getNextVisibleCount(50), 100);
  assert.equal(captureScrollDistance(4000, 0), 4000, "the distance is captured to restore the viewport after the widen");
});

test("with older history on the server, reaching the top fetches the previous page", async () => {
  assert.deepEqual(sentinelRequest({}), { kind: "fetch", sessionId: "a", before: "older" });
});

test("a report before the next cursor renders does not fetch the landed page again", async () => {
  const requested = nextRequestedCursor({ before: "older", landed: {}, requestedCursor: "older" });
  assert.deepEqual(sentinelRequest({ requestedCursor: requested }), { kind: "none" });
  // The next cursor renders, so the page it names may be asked for.
  assert.deepEqual(nextRequestedCursor({ before: "oldest", landed: {}, requestedCursor: "oldest" }), "oldest");
  assert.deepEqual(sentinelRequest({ historyCursor: "oldest", requestedCursor: "oldest" }), { kind: "none" });
});

// Mounts the observer effect with the given history state; `reachTop()` is the
// sentinel coming into view, `render(cursor)` the next cursor rendering.
function mount({ hasEarlierMessages, landed = true }) {
  const calls = { visibleCount: 50, loads: [], anchors: 0 };
  const context = {
    loadingOlderRef: { current: false }, requestedCursorRef: { current: null },
    hasEarlierMessages, historyCursor: "older", session: { id: "a" }, sessionIdRef: { current: "a" }, activeLeafId: "leaf",
    setVisibleCount: (update) => { calls.visibleCount = update(calls.visibleCount); },
    loadContext: (...args) => { calls.loads.push(args); return Promise.resolve(landed ? { oldestEntryId: "oldest" } : undefined); },
  };
  // ChatWindow's loadOlderPage and its sentinel observer, with this render's values.
  context.loadOlderPage = (sid, before, options) => loadOlderHistoryPage(
    context.requestedCursorRef, before, () => context.loadContext(sid, context.activeLeafId, before, options),
  );
  let observed = null;
  const run = () => {
    const { historyCursor } = context;
    observed = (entries) => onHistorySentinel(entries, {
      loadingOlderRef: context.loadingOlderRef,
      captureScrollAnchor: () => { calls.anchors += 1; },
      requestedCursorRef: context.requestedCursorRef,
      hasEarlierMessages: context.hasEarlierMessages,
      historyCursor,
      sessionId: () => context.session?.id ?? context.sessionIdRef.current,
      setVisibleCount: context.setVisibleCount,
      loadOlderPage: context.loadOlderPage,
    });
  };
  run();
  return {
    calls,
    context,
    reachTop: async (reports = [true]) => {
      observed(reports.map((isIntersecting) => ({ isIntersecting })));
      await new Promise((resolve) => setImmediate(resolve));
    },
    render: (cursor) => {
      context.historyCursor = cursor;
      forgetRequestedCursor(context.requestedCursorRef, cursor);
      run();
    },
  };
}

async function reachTop(state) {
  const { calls, reachTop: report } = mount(state);
  await report();
  return calls;
}

const cursors = (calls) => calls.loads.map((args) => args[2]);


test("only an older page put above the same messages counts as added above", () => {
  const history = (...ids) => ({ messages: ids.map((id) => messages[id]), entryIds: ids });
  const messages = Object.fromEntries(["a", "b", "c", "d", "e"].map((id) => [id, { id }]));
  const shown = history("c", "d");
  assert.equal(messagesAddedAbove(shown, history("a", "b", "c", "d")), 2);
  assert.equal(messagesAddedAbove(shown, shown), 0);
  assert.equal(messagesAddedAbove(shown, history("a", "b", "c", "d", "e")), 0, "a new message below lands at once");
  assert.equal(messagesAddedAbove(shown, history("a", "b", "c", "e")), 0, "another branch");
  assert.equal(messagesAddedAbove(shown, history("a", "b")), 0, "none of them left");
  assert.equal(messagesAddedAbove(shown, { ...history("a", "c", "d"), messages: [messages.a, messages.c, { id: "d" }] }), 0, "read again");
  assert.equal(messagesAddedAbove(history(), history("a", "b")), 0, "the first messages");
});

test("a callback with several reports acts on the last, where the sentinel is now", async () => {
  // A page landed and pushed the sentinel out, and the reader went back to the top at once.
  const back = mount({ hasEarlierMessages: true });
  await back.reachTop([false, true]);
  assert.deepEqual(cursors(back.calls), ["older"]);

  const gone = mount({ hasEarlierMessages: true });
  await gone.reachTop([true, false]);
  assert.deepEqual(cursors(gone.calls), []);
});

test("the observer widens the window when every message is loaded", async () => {
  assert.deepEqual(await reachTop({ hasEarlierMessages: false }), { visibleCount: 100, loads: [], anchors: 1 });
});

test("the observer fetches the previous page when older history is on the server", async () => {
  const { visibleCount, loads, anchors } = await reachTop({ hasEarlierMessages: true });
  assert.equal(visibleCount, 50);
  assert.equal(anchors, 1);
  assert.deepEqual(loads.map((args) => [...args]), [["a", "leaf", "older", undefined]]);
});

test("the observer does not fetch the landed page again before the next cursor renders", async () => {
  const chat = mount({ hasEarlierMessages: true });
  await chat.reachTop();
  await chat.reachTop();
  assert.deepEqual(cursors(chat.calls), ["older"]);
  assert.equal(chat.calls.anchors, 1);
  chat.render("oldest");
  await chat.reachTop();
  assert.deepEqual(cursors(chat.calls), ["older", "oldest"]);
});

test("a page that did not land is asked for again, and a cursor set meanwhile stands", async () => {
  // Nothing landed, so the same page may be asked for again.
  assert.equal(nextRequestedCursor({ before: "older", landed: undefined, requestedCursor: "older" }), null);
  assert.deepEqual(sentinelRequest({ requestedCursor: null }), { kind: "fetch", sessionId: "a", before: "older" });
  // Another call moved the cursor on while this page was in flight: its own stands.
  assert.equal(nextRequestedCursor({ before: "older", landed: {}, requestedCursor: "newest" }), "newest");
});

test("a page already loading is not asked for twice", async () => {
  assert.deepEqual(sentinelRequest({ loadingOlder: true }), { kind: "none" });
});

test("a session that has no id yet is not asked for a page", async () => {
  assert.deepEqual(sentinelRequest({ sessionId: null }), { kind: "none" });
});

test("a page that did not land, or a cursor a reload brought back, is fetched again", async () => {
  const failed = mount({ hasEarlierMessages: true, landed: false });
  await failed.reachTop();
  await failed.reachTop();
  assert.deepEqual(cursors(failed.calls), ["older", "older"]);

  const reloaded = mount({ hasEarlierMessages: true });
  await reloaded.reachTop();
  reloaded.render("oldest");
  reloaded.render("older");
  await reloaded.reachTop();
  assert.deepEqual(cursors(reloaded.calls), ["older", "older"]);
});

/** The window after one history landed: `render(ids, length)` is the next one. */
function windowState({ visibleCount = 50 } = {}) {
  let previousHead = null;
  let previousLength = 0;
  return {
    render: (ids, length) => {
      const head = `${ids[0] ?? ""}|${ids[0] ?? ""}`;
      const next = nextVisibleCountForHead({
        previousHead, head, previousLength, length, currentVisibleCount: visibleCount, pageSize: VISIBLE_PAGE_SIZE,
      });
      previousHead = head;
      previousLength = length;
      visibleCount = next;
      return next;
    },
  };
}

test("the first page fills the window without widening it", () => {
  const chat = windowState();
  const ids = Array.from({ length: 50 }, (_, index) => `e${index}`);
  assert.equal(chat.render(ids, ids.length), 50);
});

test("a page prepended above the window widens it by that page", () => {
  const chat = windowState();
  const loaded = Array.from({ length: 50 }, (_, index) => `e${index + 20}`);
  chat.render(loaded, loaded.length);

  const older = Array.from({ length: 20 }, (_, index) => `e${index}`);
  assert.equal(chat.render([...older, ...loaded], 70), 100);
});

test("a run's own messages leave the window alone", () => {
  // The window ends at the tail, so an appended turn is inside it already.
  const chat = windowState();
  const loaded = Array.from({ length: 50 }, (_, index) => `e${index}`);
  chat.render(loaded, loaded.length);

  assert.equal(chat.render(loaded, 53), 50);
});

test("a shorter history leaves the window alone", () => {
  // A branch switch loads fewer messages; widening would keep rows of the old
  // branch mounted.
  const chat = windowState();
  const loaded = Array.from({ length: 50 }, (_, index) => `e${index}`);
  chat.render(loaded, loaded.length);

  const branch = Array.from({ length: 12 }, (_, index) => `b${index}`);
  assert.equal(chat.render(branch, branch.length), 50);
});
