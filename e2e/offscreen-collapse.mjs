import assert from "node:assert/strict";

/**
 * A card the reader opened is folded once the whole card has left the scroll
 * container — and folding it takes that height out of the transcript above the
 * reader, so their screen must not move (hooks/useOffscreenCollapse.ts). A card
 * a part of which still shows keeps its state. Both are measured on the tool
 * cards of a session whose one turn is eight calls with tall results.
 */
export async function checkOffscreenCollapse(page, url) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  const result = await page.evaluate(async () => {
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const rows = await (async () => {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const element = document.querySelector(".transcript-rows");
        if (element && element.children.length > 0) return element;
        await pause(100);
      }
      return null;
    })();
    const scroller = (() => {
      for (let element = rows?.parentElement ?? null; element; element = element.parentElement) {
        const overflow = getComputedStyle(element).overflowY;
        if (overflow === "auto" || overflow === "scroll") return element;
      }
      return null;
    })();
    if (!rows || !scroller) return { supported: false };
    // The fold waits for a scroll to settle (200 ms) after every scroll event, so
    // waking that wait up keeps the next fold past the reads below: what is
    // measured here and what the fold does can never be one gesture.
    const hold = () => scroller.dispatchEvent(new Event("scroll"));

    const fold = rows.querySelector('button[aria-label^="Process details"]');
    if (!fold) return { supported: false, reason: "no process details to open" };
    fold.click();
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (rows.querySelector("[data-tool-call-id]")) break;
      await pause(50);
    }
    const cards = [...rows.querySelectorAll("[data-tool-call-id]")];
    if (cards.length < 5) return { supported: false, reason: `only ${cards.length} tool cards` };
    const header = (card) => card.querySelector("button[aria-expanded]");
    const expandedIds = () => cards
      .filter((card) => header(card)?.getAttribute("aria-expanded") === "true")
      .map((card) => card.dataset.toolCallId);

    // Expanding them registers the fold, which is why the wait is pushed out again
    // once the commit has landed and before anything is read.
    for (const card of cards) header(card)?.click();
    hold();
    await pause(0);
    hold();
    if (expandedIds().length !== cards.length) {
      return { supported: true, opened: false, expanded: expandedIds(), cards: cards.length };
    }

    const read = () => {
      const box = scroller.getBoundingClientRect();
      const placed = cards.map((card) => {
        const rect = card.getBoundingClientRect();
        return {
          id: card.dataset.toolCallId,
          top: rect.top - box.top,
          bottom: rect.bottom - box.top,
          open: header(card)?.getAttribute("aria-expanded") === "true",
          connected: card.isConnected,
        };
      });
      // What the reader has in front of them: every card a part of which shows.
      const showing = placed
        .filter((card) => card.bottom > 0 && card.top < box.height)
        .map((card) => ({ id: card.id, top: Math.round(card.top), open: card.open }));
      return { scrollHeight: scroller.scrollHeight, viewportHeight: box.height, placed, showing };
    };

    // Park at the last card, so every card above it is out of sight and still
    // open: the fold the check measures then takes seven tall results out of the
    // document above the reader, and a view that is not held exactly still moves
    // by whatever was left uncorrected. One card is cut by the top edge, half of
    // it out of sight, which is the state a fold must not touch.
    const box = scroller.getBoundingClientRect();
    const last = cards[cards.length - 1];
    const rect = last.getBoundingClientRect();
    scroller.scrollTop += rect.bottom - box.top - box.height * 0.85;
    hold();
    const before = read();

    let folded = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await pause(50);
      if (expandedIds().length < cards.length) {
        folded = true;
        break;
      }
    }
    if (!folded) return { supported: true, opened: true, folded: false, before };
    // A skipped row's own layout lands a frame or two after the fold; the view is
    // held still through that too.
    await pause(300);
    hold();
    return { supported: true, opened: true, folded: true, before, settled: read() };
  });

  assert.equal(result.supported, true, `The check needs a transcript to fold in: ${JSON.stringify(result)}`);
  assert.equal(result.opened, true, `The tool cards have to be open for anything to fold: ${JSON.stringify(result)}`);
  assert.equal(result.folded, true, `A card out of sight must fold once the scroll settles: ${JSON.stringify(result.before?.showing)}`);

  const before = result.before;
  assert.ok(before.showing.length >= 2, `the parked scroll has to leave cards in front of the reader and cards behind it: ${JSON.stringify(before.showing)}`);
  assert.ok(before.showing.some((card) => card.top < 0), "one card is cut by the top edge, half of it out of sight");
  assert.ok(before.showing.every((card) => card.open), "every card showing is open before the fold");

  // What the reader has no part of folded.
  const viewport = before.viewportHeight;
  const gone = before.placed.filter((card) => (card.bottom <= 0 || card.top >= viewport) && card.open);
  assert.ok(gone.length >= 2, `the parked scroll leaves open cards out of sight: ${JSON.stringify(before.placed)}`);
  const stillOpen = gone.filter((card) => result.settled.placed.find((p) => p.id === card.id)?.open);
  assert.deepEqual(stillOpen.map((card) => card.id), [],
    `every card the reader has no part of folds (still open: ${stillOpen.map((card) => card.id).join()})`);

  // The fold is of cards, not of the group holding them: what the reader is
  // looking at is still there, not taken away by a fold of something around it.
  const detached = before.showing.filter((card) => !result.settled.placed.find((p) => p.id === card.id)?.connected);
  assert.deepEqual(detached.map((card) => card.id), [],
    `the group the reader is inside stays open (gone from the page: ${detached.map((card) => card.id).join()})`);

  // A card the reader can still see, wholly or in part, keeps its state.
  const closed = before.showing.filter((card) => !result.settled.placed.find((p) => p.id === card.id)?.open);
  assert.deepEqual(closed.map((card) => card.id), [],
    `a card only partly out of sight is left as the reader left it (folded anyway: ${closed.map((card) => card.id).join()})`);
  // And what they can see has not moved: the fold above is taken out of the
  // document, not out of the screen.
  const moved = before.showing.flatMap((card) => {
    const now = result.settled.showing.find((p) => p.id === card.id);
    if (!now) return [{ id: card.id, gone: true }];
    return Math.abs(now.top - card.top) > 1 ? [{ id: card.id, before: card.top, after: now.top }] : [];
  });
  assert.deepEqual(moved, [], `nothing in front of the reader moves when cards fold (moved: ${JSON.stringify(moved)})`);
  assert.ok(result.settled.scrollHeight < before.scrollHeight,
    `the folded cards left the transcript shorter (before ${before.scrollHeight}, after ${result.settled.scrollHeight})`);
}
