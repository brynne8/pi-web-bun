import assert from "node:assert/strict";

/** Read the selected turn's patch or whole-file write, not a later version on disk. */
export async function checkTurnChanges(page, base, sessionId, { fileName, expect, avoid }) {
  await page.goto(`${base}/?session=${sessionId}`, { waitUntil: "domcontentloaded" });
  await page.locator('[aria-label="Files changed"]').getByRole("button", { name: `Open ${fileName}`, exact: true }).click();
  const panel = page.locator("#file-panel");
  // A turn's changes open in the file preview's own header, without a strip of its
  // own: the picker names the file and the view, and the close button is the shared one.
  await panel.locator(".file-picker-trigger").waitFor();
  assert.equal(await panel.getByRole("tablist").count(), 0, "the turn preview has no tab strip of its own");
  assert.match(await panel.locator(".file-picker-trigger small").innerText(), /This turn's change/);
  await panel.getByRole("button", { name: "Close current file", exact: true }).waitFor();
  // The tab mounts before its lazy viewer. Syntax highlighting can split a line across spans.
  await panel.getByRole("button", { name: "Open file", exact: true }).waitFor();
  await page.waitForFunction(lines => {
    const text = document.querySelector("#file-panel")?.innerText;
    return lines.every(line => text?.includes(line));
  }, expect);
  const text = await panel.innerText();
  for (const line of avoid) assert.ok(!text.includes(line), `${fileName} must not include the later edit: ${line}`);
  const scrollTop = await panel.evaluate((root, line) => {
    const viewer = [...root.querySelectorAll("div")].find(el =>
      getComputedStyle(el).overflowY === "auto" && el.innerText.includes(line));
    return viewer?.scrollTop;
  }, expect[0]);
  assert.equal(scrollTop, 0, `the viewer for ${fileName} opens at the top`);
  console.log(`PASS: a footer chip opens what this turn did to ${fileName}`);
}
