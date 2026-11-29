// A chip in a turn's footer has to answer what the turn changed, not what the file
// looks like now: clicking one opens that turn's own diff for that file, drawn from
// the patch its tool call reported, so the same chip reads the same before and after
// a commit and never carries an earlier turn's work. A `write`, which has no old
// content to diff against, shows the whole file it wrote. Upstream opens the plain
// file in both cases.
import assert from "node:assert/strict";

/** The turn footer's own row: its label is the chat's, and only the chips sit in it. */
const CHIPS_ROW = 'div[aria-label="Files changed"]';

/** A chip names the file it opens, so the row is where the file's own button is found. */
const chipFor = (fileName) => `${CHIPS_ROW} button[aria-label="Open ${fileName}"]`;

/** The panel's own scroller: the viewer's content box, found by the style it is given. */
const PANEL_SCROLLER = '#file-panel div[style*="overflow: auto"]';

/** The panel is this file's tab: its label is the file's name, as a file tab's is. */
const tabFor = (fileName) => `[role="tab"][aria-label="${fileName}"]`;

/**
 * One round in the page: click the chip while the panel holds no tab for that file,
 * then read that tab's scroller. The viewer is a lazily loaded chunk, so a round
 * right after the click can find the tab and no content yet — that round waits
 * rather than measuring an empty panel.
 */
const step = ({ rowSelector, chipSelector, tabSelector, scrollerSelector, expect, avoid }) => {
  if (!document.querySelector(rowSelector)) return { state: "no footer yet" };
  // A chip names its file, so it is found by name across the turn's footers:
  // a session holds one row per turn, and this file's chip is in its own.
  const chip = document.querySelector(chipSelector);
  if (!chip) return { state: "no chip yet" };
  if (!document.querySelector(tabSelector)) {
    chip.click();
    return { state: "clicked the chip" };
  }
  const scroller = document.querySelector(scrollerSelector);
  const panel = document.querySelector("#file-panel");
  const panelText = panel?.innerText ?? "";
  if (!panelText.trim()) return { state: "waiting for the panel" };
  return {
    state: "measured",
    tabs: [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.getAttribute("aria-label") ?? ""),
    shown: expect.map((text) => panelText.includes(text)),
    // What belongs to the file as it stands now, not to this turn.
    current: avoid.map((text) => panelText.includes(text)),
    scrolled: Math.round(scroller.scrollTop),
  };
};

/**
 * Open one file's turn diff from its footer, then assert the panel holds what this
 * turn did to that file — and not the file's current content, which is a later line
 * no turn here wrote, sitting in the same file.
 */
export async function checkTurnChanges(page, base, sessionId, fixture) {
  await page.goto(`${base}/?session=${sessionId}`, { waitUntil: "domcontentloaded" });
  const args = {
    rowSelector: CHIPS_ROW,
    chipSelector: chipFor(fixture.fileName),
    tabSelector: tabFor(fixture.fileName),
    scrollerSelector: PANEL_SCROLLER,
    expect: fixture.expect,
    avoid: fixture.avoid,
  };
  let result = { state: "starting" };
  for (let round = 0; round < 60 && result.state !== "measured"; round++) {
    result = await page.evaluate(step, args);
    // A click needs React's commit, and the panel's chunk, before the next round
    // reads the same tab; clicking the chip twice would open it twice.
    await page.waitForTimeout(result.state.startsWith("clicked") ? 500 : 200);
  }
  assert.equal(result.state, "measured", `the chip opens the turn's diff: ${JSON.stringify(result)}`);
  assert.ok(result.tabs.includes(fixture.fileName),
    `the panel opens a tab of this file's own turn: ${JSON.stringify(result.tabs)}`);
  assert.deepEqual(result.shown, fixture.expect.map(() => true),
    `the panel holds what this turn did to ${fixture.fileName}: ${JSON.stringify(result)}`);
  assert.deepEqual(result.current, fixture.avoid.map(() => false),
    `the panel is this turn's change, not the file as it stands now: ${JSON.stringify(result)}`);
  assert.equal(result.scrolled, 0, `the panel opens at the top: ${JSON.stringify(result)}`);
  console.log(`PASS: a footer chip opens what this turn did to ${fixture.fileName}`);
}
