import assert from "node:assert/strict";
import { showSidebarFiles } from "./sidebar.mjs";

const clipModifier = process.platform === "darwin" ? "Meta" : "Control";

async function focusContent(page) {
  const panel = page.locator("#file-panel");
  const content = panel.locator(".file-viewer-content:visible");
  await content.waitFor();
  await content.click({ position: { x: 100, y: 16 } });
  assert.equal(await page.evaluate(() => document.activeElement?.className), "file-viewer-content",
    "a click inside the preview focuses the preview, not the page");
  return panel;
}

async function copyByKeyboard(page) {
  await page.evaluate(() => {
    window.__previewCopy = null;
    if (!window.__previewCopySpy) {
      // Bubble phase: the app writes the clipboard in its capture listener first.
      window.__previewCopySpy = (event) => {
        window.__previewCopy = {
          prevented: event.defaultPrevented,
          text: event.clipboardData ? event.clipboardData.getData("text/plain") : "",
        };
      };
      window.addEventListener("copy", window.__previewCopySpy);
    }
  });
  await page.keyboard.press(`${clipModifier}+c`);
  const copied = await page.evaluate(() => window.__previewCopy);
  assert.ok(copied, "the browser fired a copy event");
  return copied;
}
/** Cmd/Ctrl+A in the right-panel previews selects their content and copies clean text. */
export async function checkPreviewSelectAll(page, base, { turnSession, readSession, gitSession, gitFile }) {
  await page.goto(`${base}/?session=${turnSession}`, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Open turn-changes.txt", exact: true }).click();
  let panel = page.locator("#file-panel");
  await panel.getByRole("button", { name: "Open file", exact: true }).waitFor();

  // A turn's diff: select-all stops at the panel's content, not the chat.
  await focusContent(page);
  await page.keyboard.press(`${clipModifier}+a`);
  const diffSelected = await page.evaluate(() => String(window.getSelection()));
  assert.ok(diffSelected.includes("E2E turn line"), "the diff's lines are selected");
  assert.ok(!diffSelected.includes("E2E turn changes root"), "chat text stays out of the selection");
  assert.ok(!diffSelected.includes("Open file"), "the preview's toolbar stays out of the selection");
  // Copy takes the diff once per line, signs attached, without gutter numbers or gaps.
  let copied = await copyByKeyboard(page);
  assert.equal(copied.prevented, true, "the turn diff supplies the copied text");
  assert.equal(copied.text, "E2E first line\n-E2E last line\n+E2E turn line\nE2E last line");

  // The live file preview: select-all selects the file and Copy takes its raw text,
  // without line numbers or anything from the page around it.
  await panel.getByRole("button", { name: "Open file", exact: true }).click();
  await panel.locator(".file-source-view").waitFor();
  await focusContent(page);
  await page.keyboard.press(`${clipModifier}+a`);
  const fileSelected = await page.evaluate(() => String(window.getSelection()));
  assert.ok(fileSelected.includes("E2E first line"));
  assert.ok(!fileSelected.includes("E2E turn changes root"), "file preview select-all stays in the panel");
  copied = await copyByKeyboard(page);
  assert.equal(copied.prevented, true, "the source preview supplies the copied text");
  assert.equal(copied.text, "E2E first line\nE2E turn line\nE2E last line\na line no turn here wrote\n");

  // A field inside the preview keeps its own select-all: the find box.
  await panel.getByRole("button", { name: "Find in file", exact: true }).click();
  const findInput = panel.locator(".file-find-input");
  await findInput.waitFor();
  await findInput.fill("E2E");
  await page.keyboard.press(`${clipModifier}+a`);
  assert.deepEqual(
    await page.evaluate(() => {
      const field = document.activeElement;
      return [field.className, field.value.slice(field.selectionStart, field.selectionEnd)];
    }),
    ["file-find-input", "E2E"],
  );
  await page.keyboard.press("Escape");
  await findInput.waitFor({ state: "detached" });
  if (page.viewportSize().width > 640) {
    // The composer keeps its native select-all too.
    const composer = page.locator(".chat-input-textarea");
    await composer.click();
    await composer.fill("alpha beta");
    await page.keyboard.press(`${clipModifier}+a`);
    assert.deepEqual(
      await page.evaluate(() => {
        const field = document.activeElement;
        return [field.tagName, field.value.slice(field.selectionStart, field.selectionEnd)];
      }),
      ["TEXTAREA", "alpha beta"],
    );
  }

  // A write that rewrote a file whole copies the written text.
  if (page.viewportSize().width <= 640) {
    await page.getByRole("button", { name: "Hide side panel", exact: true }).click();
  }
  await page.getByRole("button", { name: "Open turn-written.txt", exact: true }).click();
  await panel.getByRole("button", { name: "Open file", exact: true }).waitFor();
  await focusContent(page);
  await page.keyboard.press(`${clipModifier}+a`);
  copied = await copyByKeyboard(page);
  assert.equal(copied.prevented, true);
  assert.equal(copied.text, "E2E written head\nE2E written tail\n");

  // A read snapshot selects and copies its own returned slice only.
  await page.goto(`${base}/?session=${readSession}`, { waitUntil: "domcontentloaded" });
  const details = page.getByRole("button", { name: /^Process details/ });
  await details.first().waitFor();
  for (const group of await details.all()) await group.click();
  const readCard = page.getByTitle("Open this read result in the panel", { exact: true });
  await readCard.waitFor();
  await readCard.click();
  await panel.locator(".file-source-view").waitFor();
  await focusContent(page);
  await page.keyboard.press(`${clipModifier}+a`);
  const snapshotSelected = await page.evaluate(() => String(window.getSelection()));
  assert.ok(snapshotSelected.includes("E2E read beta"));
  assert.ok(!snapshotSelected.includes("E2E read snapshot root"), "read select-all stays in the panel");
  copied = await copyByKeyboard(page);
  assert.equal(copied.prevented, true);
  assert.equal(copied.text, "E2E read alpha\nE2E read beta\nE2E read gamma");

  // The live file's Diff mode takes the same clean diff text as a turn's diff.
  if (page.viewportSize().width > 640) {
    await page.goto(`${base}/?session=${gitSession}`, { waitUntil: "domcontentloaded" });
    await page.getByText("E2E revert reply", { exact: true }).waitFor();
    const showSidebar = page.getByRole("button", { name: "Show sidebar", exact: true });
    if (await showSidebar.isVisible()) await showSidebar.click();
    await showSidebarFiles(page);
    const fileRow = page.locator("#session-sidebar-panel-files").getByTitle(gitFile, { exact: true });
    await fileRow.waitFor();
    await fileRow.click();
    await panel.locator(".file-source-view").waitFor();
    await panel.getByRole("button", { name: "More actions", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Diff", exact: true }).click();
    await panel.locator(".file-diff-view").waitFor();
    await focusContent(page);
    await page.keyboard.press(`${clipModifier}+a`);
    copied = await copyByKeyboard(page);
    assert.equal(copied.prevented, true, "the diff view without a source supplies clean diff text");
    assert.equal(copied.text, "-committed by the fixture\n+edited in the working tree, never committed");
  }

  console.log(`PASS: select all and copy stay inside the right-panel previews at ${page.viewportSize().width}px`);
}
