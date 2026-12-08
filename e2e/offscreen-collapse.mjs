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

    // Found by its own attribute, not by its label: the words are translated, and
    // a browser whose language is not English renders another string here.
    const fold = rows.querySelector("button[data-process-group]");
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

    // Open them all first, in one turn: the fold each expansion registers waits
    // for the scroll to settle, and nothing here scrolls or yields while the loop
    // runs, so no fold can land between one card opening and the next.
    for (const card of cards) header(card)?.click();
    // React takes the click on in a task of its own; yielding once lets it land.
    // The fold each opening registers waits 200 ms after the last scroll, and this
    // yields far less than that, so no card has folded by the park below.
    await pause(0);
    if (expandedIds().length !== cards.length) {
      return { supported: true, opened: false, expanded: expandedIds(), cards: cards.length };
    }
    // Park only now, with the opened heights measured: the last card sits fully in
    // view at the bottom, and every card above the fold line is open and out of
    // sight, so the fold that follows takes a screen's worth of height out of the
    // document above the reader. A view that is not held exactly still moves by
    // whatever was left uncorrected, and there is something to see.
    const last = cards[cards.length - 1];
    const edge = scroller.getBoundingClientRect();
    scroller.scrollTop += last.getBoundingClientRect().bottom - edge.bottom + 8;
    // Nudge until a card is cut by the top edge, which is the state a fold must
    // not touch: parked on a boundary, the check would assert nothing about it.
    const cut = () => {
      const top = scroller.getBoundingClientRect().top;
      return cards.some((card) => {
        const rect = card.getBoundingClientRect();
        return rect.top < top && rect.bottom > top;
      });
    };
    for (let nudge = 0; nudge < 12 && !cut(); nudge += 1) scroller.scrollTop += 3;
    hold();
    const before = read();
    // Every frame from here on is measured, not just the last one: a view that is
    // put right two frames later still flashed in front of the reader, and a
    // correction that converges on the right place from half away would otherwise
    // read as still. The frame samples are what says the fold was invisible.
    const frameIds = before.showing.map((card) => card.id);
    const frames = [];
    let measuring = true;
    const measureFrames = () => {
      if (!measuring) return;
      const top = scroller.getBoundingClientRect().top;
      frames.push(frameIds.map((id) => {
        const card = cards.find((entry) => entry.dataset.toolCallId === id);
        return card ? Math.round(card.getBoundingClientRect().top - top) : null;
      }));
      requestAnimationFrame(measureFrames);
    };
    requestAnimationFrame(measureFrames);

    let folded = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await pause(50);
      if (expandedIds().length < cards.length) {
        folded = true;
        break;
      }
    }
    if (!folded) {
      measuring = false;
      return { supported: true, opened: true, folded: false, before };
    }
    // A skipped row's own layout lands a frame or two after the fold; the view is
    // held still through that too.
    await pause(300);
    measuring = false;
    hold();
    return { supported: true, opened: true, folded: true, before, frames, settled: read() };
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
  // And they were folded away ABOVE the reader: a fold below them takes height out
  // of the document where the screen cannot move, so the assertions below are
  // about nothing. This is the geometry the check is for, so it is pinned here.
  const above = before.placed.filter((card) => card.bottom <= 0 && card.open);
  assert.ok(above.length >= 2, `the parked scroll has to leave open cards above the reader: ${JSON.stringify(before.placed)}`);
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
  // document, not out of the screen. The frames say it, not just the end — a view
  // put right a frame late still jumped where the reader was looking.
  const moved = before.showing.flatMap((card) => {
    const now = result.settled.showing.find((p) => p.id === card.id);
    if (!now) return [{ id: card.id, gone: true }];
    return Math.abs(now.top - card.top) > 1 ? [{ id: card.id, before: card.top, after: now.top }] : [];
  });
  assert.deepEqual(moved, [], `nothing in front of the reader moves when cards fold (moved: ${JSON.stringify(moved)})`);
  const still = result.before.showing.map((card) => card.top);
  const shaken = [];
  (result.frames ?? []).forEach((frame, index) => {
    frame.forEach((top, slot) => {
      if (top === null || Math.abs(top - still[slot]) > 1) shaken.push({ frame: index, card: still[slot], top });
    });
  });
  assert.deepEqual(shaken.slice(0, 8), [],
    `no frame of the fold moves what the reader is looking at (${shaken.length} frames off, first: ${JSON.stringify(shaken.slice(0, 3))})`);
  assert.ok(result.settled.scrollHeight < before.scrollHeight,
    `the folded cards left the transcript shorter (before ${before.scrollHeight}, after ${result.settled.scrollHeight})`);
}
