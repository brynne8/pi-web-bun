import assert from "node:assert/strict";

/**
 * Rows far off screen skip their layout, held by a placeholder of the room they take
 * in the flow. A placeholder that is not that room moves the rows under it: the
 * transcript the reader is in jumps up and down while they scroll
 * (hooks/useSkipOffscreenRows.ts). So park in the middle of a long session, roll the
 * fold boundary over the rows around the parked one and come back to it, and require
 * the screen to be the screen it was: the same rows in view, in the same order.
 *
 * The scroll offset is not what is asserted. A placeholder can be off by the margin two
 * neighbouring rows share as one gap, and the reader's screen is then kept still while
 * the document's height is corrected outside the viewport. Which rows are in front of
 * the reader is the property; the offset in a 15000px document is means to it.
 */
export async function checkFoldingRowsLeavesTheViewStill(page) {
  const fold = await page.evaluate(async () => {
    const settled = () => new Promise((resolve) => setTimeout(resolve, 1200));
    const first = document.querySelector("[data-entry-id]");
    const rows = first?.parentElement;
    const scroller = (() => {
      for (let el = rows?.parentElement ?? null; el; el = el.parentElement) {
        const overflow = getComputedStyle(el).overflowY;
        if (overflow === "auto" || overflow === "scroll") return el;
      }
      return null;
    })();
    if (!rows || !scroller || !CSS.supports("content-visibility", "auto")) {
      return { supported: false, rows: 0, folded: 0, parked: null, moved: [], collapsed: false, scrollHeight: 0, clientHeight: 0 };
    }
    const name = (el) => el.dataset.entryId || "text:" + (el.textContent || "").replace(/\s+/g, " ").slice(0, 40);
    const read = () => {
      const box = scroller.getBoundingClientRect();
      const list = Array.from(rows.children);
      // The row the reader's scroll position is kept by: the one at the top of the
      // viewport, which the hook puts back after every batch it folds.
      const top = list.find((el) => el.getBoundingClientRect().bottom > box.top);
      // The rows in the strip the reader is looking at, not the ones a few pixels of
      // scroll offset would add or take away at the viewport's edge.
      const strip = { top: box.top + box.height * 0.25, bottom: box.top + box.height * 0.75 };
      const inStrip = list
        .filter((el) => {
          const rect = el.getBoundingClientRect();
          return rect.bottom > strip.top && rect.top < strip.bottom;
        })
        .map((el) => name(el));
      return { scrollTop: scroller.scrollTop, top: top ? name(top) : null, inStrip };
    };

    // Park where rows fold on both sides of the screen: folding above the viewport
    // moves what is under it, and folding below moves the scroll height.
    // The room has to be there first. `hooks/useSkipOffscreenRows.ts` holds a skipped row's
    // height from a size it measured, and until it has measured any, the whole list is no
    // taller than the viewport: parking then lands one row from the top of a collapsed
    // document, where every round below pulls earlier messages in under the reader and each
    // screen differs for a reason this check does not measure. So wait for the height to
    // stop changing. A page that never grows past its own viewport is not waited away — it
    // is reported, since a fold that leaves no room for what it skipped is the one thing
    // this check exists to catch.
    let lastHeight = -1;
    let grown = false;
    for (let attempt = 0; attempt < 8 && !grown; attempt++) {
      const height = scroller.scrollHeight;
      grown = height === lastHeight && height > 2 * scroller.clientHeight;
      lastHeight = height;
      if (!grown) await settled();
    }
    const room = { scrollHeight: lastHeight, clientHeight: scroller.clientHeight, collapsed: !grown };
    scroller.scrollTop = Math.round(scroller.scrollHeight / 2);
    await settled();
    const parked = read();
    const moved = [];
    // Roll the boundary over the parked rows and back, several times: each crossing
    // folds rows away and brings them back, which is what a reader scrolling does.
    for (let round = 0; round < 6; round++) {
      scroller.scrollTop = parked.scrollTop + (round % 2 === 0 ? -260 : 260);
      await settled();
      scroller.scrollTop = parked.scrollTop;
      await settled();
      const now = read();
      if (now.top !== parked.top || now.inStrip.join() !== parked.inStrip.join()) {
        moved.push({ round, top: now.top, rowsInStrip: now.inStrip.length });
      }
    }
    const folded = Array.from(rows.children).filter((el) => el.style.contentVisibility === "auto").length;
    return { supported: true, rows: rows.children.length, folded, parked, moved, ...room };
  });

  assert.equal(fold.supported, true, "This check measures a fold the engine has to perform");
  assert.ok(fold.folded > 20, `Folding must be happening for this check to mean anything, saw ${fold.folded} folded rows of ${fold.rows}`);
  assert.equal(fold.collapsed, false,
    `The transcript never grew past the viewport it is read in (${fold.scrollHeight}px of scroll height in a ${fold.clientHeight}px scroller, of ${fold.rows} rows): the rows folded away held no room for themselves, which is the property below rather than a screen that moved.`);
  assert.deepEqual(fold.moved.slice(0, 3), [],
    `Coming back to a place in the transcript must show the screen it showed (of 6 returns, ${fold.moved.length} differed; parked at scrollTop ${fold.parked.scrollTop} on row ${fold.parked.top} with ${fold.parked.inStrip.length} rows in the strip)`);
}
