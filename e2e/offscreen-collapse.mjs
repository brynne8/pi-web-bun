import assert from "node:assert/strict";

/**
 * A card the reader opened is folded once the whole card has left the scroll
 * container — what folding it takes away is taken out of the transcript above
 * the reader, so the row they are on must not move (hooks/useOffscreenCollapse.ts).
 * A card a part of which still shows keeps its state. Both are read off the tool
 * cards of a session whose one turn is eight bash calls with tall results.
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
    // waking that wait up puts the next fold safely past the reads below: what is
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
    for (const card of cards) card.querySelector("button")?.click();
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
          above: rect.bottom <= box.top,
          below: rect.top >= box.bottom,
        };
      });
      return {
        scrollHeight: scroller.scrollHeight,
        placed,
        inStrip: placed.filter((card) => card.bottom > box.height * 0.25 && card.top < box.height * 0.75).map((card) => card.id),
        // The card the reader's top edge cuts through, and where it cuts it.
        cut: placed.find((card) => card.bottom > 0) ?? null,
      };
    };

    // Park so that one card is cut by the top edge — half of it out of sight — with
    // cards above it and cards below it.
    const box = scroller.getBoundingClientRect();
    const straddle = cards[Math.floor(cards.length / 2)];
    const rect = straddle.getBoundingClientRect();
    scroller.scrollTop = Math.max(0, rect.top - box.top + scroller.scrollTop - rect.height / 2);
    hold();
    const before = read();

    let after = null;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await pause(50);
      if (expandedIds().length < cards.length) {
        after = read();
        break;
      }
    }
    if (!after) return { supported: true, opened: true, folded: false, before };
    // A skipped row's own layout lands a frame or two after the fold; the view is
    // held still through that too.
    await pause(200);
    hold();
    return { supported: true, opened: true, folded: true, before, after, settled: read(), expanded: expandedIds() };
  });

  assert.equal(result.supported, true, `The check needs a transcript to fold in: ${JSON.stringify(result)}`);
  assert.equal(result.opened, true, `The tool cards have to be open for anything to fold: ${JSON.stringify(result)}`);
  assert.equal(result.folded, true, `A card out of sight must fold once the scroll settles: ${JSON.stringify(result.before?.placed)}`);

  const before = result.before;
  const cut = before.cut;
  assert.ok(cut, "The parked scroll has to cut through a card");
  const showing = before.placed.filter((card) => !(card.above || card.below)).map((card) => card.id);
  assert.ok(showing.includes(cut.id), "The card the top edge cuts has to be one of the cards showing");
  assert.deepEqual([...result.expanded].sort(), [...showing].sort(),
    `Only the cards the reader can still see stay open (showing: ${showing.join()}, open: ${result.expanded.join()})`);

  // The row the reader is on stays where it is, in the same order: a fold that
  // moves the screen is the bug this exists for.
  assert.equal(result.settled.cut.id, cut.id, "The top edge still cuts the same card");
  assert.equal(Math.round(result.settled.cut.top), Math.round(cut.top), "The card the top edge cuts has not moved");
  assert.deepEqual(result.settled.inStrip, before.inStrip, "The same cards are in front of the reader");
  assert.ok(result.settled.scrollHeight < before.scrollHeight, "The folded cards left the transcript shorter");
}
