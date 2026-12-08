import assert from "node:assert/strict";

/**
 * A card the reader opened is folded once they have scrolled the whole of it out
 * past the top of the scroll container — and folding it takes that height out of
 * the transcript above them, so their screen must not move
 * (hooks/useOffscreenCollapse.ts). A card a part of which still shows keeps its
 * state, and so does one still below them. All three are measured on the tool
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
    // Park from the measured layout, so each state a fold answers for is present
    // by construction rather than by luck: the card a few pixels below the top
    // edge is the hard case of the rule that a card the reader can still see keeps
    // its state, the cards above it are the fold's subjects, and the cards below
    // are the ones the fold must not touch. A view that is not held exactly still
    // moves by whatever a fold above left uncorrected, and three cards' worth of
    // height is something to see.
    const sliver = 12;
    const subject = cards[3];
    const edge = scroller.getBoundingClientRect();
    scroller.scrollTop += subject.getBoundingClientRect().bottom - edge.top - sliver;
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
  assert.equal(result.folded, true, `A card the reader read past must fold once the scroll settles: ${JSON.stringify(result.before?.showing)}`);

  const before = result.before;
  assert.ok(before.showing.length >= 2, `the parked scroll has to leave cards in front of the reader and cards behind it: ${JSON.stringify(before.showing)}`);
  // The card the top edge cuts is left only a sliver, which is where a fold with
  // any tolerance at all would take it away.
  const viewport = before.viewportHeight;
  const cutCard = before.placed.find((card) => card.top < 0 && card.bottom > 0);
  assert.ok(cutCard, `the parked scroll leaves a card cut by the top edge: ${JSON.stringify(before.placed)}`);
  assert.ok(cutCard.bottom <= 30,
    `the card the top edge cuts shows a sliver, not half of it (${Math.round(cutCard.bottom)}px showing)`);
  assert.ok(before.placed.some((card) => card.top >= 0 && card.bottom <= viewport),
    `one card is wholly in view, which is what the no-movement assertion reads: ${JSON.stringify(before.showing)}`);
  assert.ok(before.showing.every((card) => card.open), "every card showing is open before the fold");

  // What the reader has read past folded: every card the scroll container left
  // behind at its top edge. A card is only folded once the whole of it is gone,
  // and this is the geometry the rest of the check measures, so it is pinned here.
  const above = before.placed.filter((card) => card.bottom <= 0 && card.open);
  assert.ok(above.length >= 2, `the parked scroll has to leave open cards above the reader: ${JSON.stringify(before.placed)}`);
  const stillOpen = above.filter((card) => result.settled.placed.find((p) => p.id === card.id)?.open);
  assert.deepEqual(stillOpen.map((card) => card.id), [],
    `every card the reader has read past folds (still open: ${stillOpen.map((card) => card.id).join()})`);

  // And what lies ahead of them did not. Folding below the viewport would take
  // height out of the transcript the reader has not reached and shorten the
  // scrollbar on its own, so a card down there is left open however long it is.
  const ahead = before.placed.filter((card) => card.top >= viewport && card.open);
  assert.ok(ahead.length >= 1, `the parked scroll has to leave open cards below the reader: ${JSON.stringify(before.placed)}`);
  const foldedAhead = ahead.filter((card) => result.settled.placed.find((p) => p.id === card.id) && !result.settled.placed.find((p) => p.id === card.id)?.open);
  assert.deepEqual(foldedAhead.map((card) => card.id), [],
    `a card ahead of the reader is left open (folded: ${foldedAhead.map((card) => card.id).join()})`);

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
