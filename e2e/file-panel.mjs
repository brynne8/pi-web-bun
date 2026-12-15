import assert from "node:assert/strict";
import { showSidebarFiles } from "./sidebar.mjs";

export const filePanelFixture = `<!doctype html><html><head><script>
localStorage.setItem("number", 42);
sessionStorage.setItem("flag", true);
localStorage.setItem("remove", "gone");
localStorage.removeItem("remove");
localStorage.named = "property value";
const named = localStorage.getItem("named");
delete localStorage.named;
let parentDenied = false;
try { window.parent.document.body; } catch (error) { parentDenied = error.name === "SecurityError"; }
document.documentElement.setAttribute("data-storage-result", JSON.stringify({
  local: localStorage.getItem("number"),
  session: sessionStorage.getItem("flag"),
  separate: sessionStorage.getItem("number"),
  removed: localStorage.getItem("remove"),
  length: localStorage.length,
  key: localStorage.key(0),
  named,
  parentDenied,
  origin: self.origin
}));
</script></head><body style="margin:20px;min-height:2400px">
<label>Notes <input id="notes"></label>
<label>Filter <select id="filter"><option>All</option><option>Pending</option></select></label>
<p>HTML preview state must survive layout changes.</p>
<script>window.previewInstance = Math.random();</script></body></html>`;

// Over 256 KB so the preview must use the full-file download rather than the
// source view's first chunk. The first script precedes any explicit head.
export const largeStorageFixture = `<!doctype html><!-- <head> in a comment --><html lang="en">
<script>
localStorage.setItem("large", "ready");
sessionStorage.named = "separate";
document.documentElement.dataset.largeStorage = JSON.stringify({
  value: localStorage.getItem("large"),
  session: sessionStorage.getItem("named"),
  mode: document.compatMode
});
</script><body><p>Large HTML preview ready</p><!--${"x".repeat(300 * 1024)}--></body></html>`;

async function sidebarFile(page, filePath) {
  const showSidebar = page.getByRole("button", { name: "Show sidebar", exact: true });
  if (await showSidebar.isVisible()) await showSidebar.click();
  await showSidebarFiles(page);
  // Match the explorer's normalized Windows paths and click the row at its centre.
  const path = filePath.replace(/\\/g, "/");
  return page.locator("#session-sidebar-panel-files").getByTitle(path, { exact: true });
}

export async function checkCoreFile(page, filePath) {
  const row = await sidebarFile(page, filePath);
  await row.click();
  const panel = page.locator("#file-panel.right-panel-open");
  const content = panel.locator(".file-viewer-content:visible");
  if (page.viewportSize().width <= 640) {
    // The desktop pass may already have saved the shared fixture.
    await content.filter({ hasText: /(?:original|edited) note/ }).waitFor();
    await panel.getByRole("button", { name: "Hide side panel", exact: true }).click();
    await page.locator(".chat-input-textarea").click({ trial: true });
  } else {
    await panel.getByRole("button", { name: "Edit", exact: true }).click();
    const editor = panel.locator(".file-text-editor");
    assert.equal(await editor.inputValue(), "original note\n");
    await editor.fill("edited note\n");
    await panel.getByRole("button", { name: "Save", exact: true }).click();
    await editor.waitFor({ state: "detached" });
    const close = panel.locator(".file-viewer-close:visible");
    await close.click();
    await page.locator("#file-panel .file-viewer-content").waitFor({ state: "detached" });
    await row.click();
    await content.filter({ hasText: "edited note" }).waitFor();
    await close.click();
  }
  console.log(`PASS: core file at ${page.viewportSize().width}px`);
}

export async function checkFilePanel(page, filePath) {
  const path = filePath.replace(/\\/g, "/");
  const row = await sidebarFile(page, filePath);
  await row.click();
  const panel = page.locator("#file-panel");
  const iframe = panel.locator("iframe:visible");
  await iframe.waitFor();
  const picker = panel.locator(".file-picker-trigger:visible");
  assert.equal(await picker.getAttribute("data-file-hint"), path);
  if (await page.evaluate(() => matchMedia("(hover: hover)").matches)) {
    const close = panel.locator(".file-viewer-close:visible");
    const hint = page.locator(".file-action-hint");
    const collapse = panel.getByRole("button", { name: "Hide side panel", exact: true });
    await collapse.hover();
    await hint.waitFor();
    assert.equal(await hint.textContent(), "Hide side panel");
    assert.ok(await close.evaluate(button => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }), "The rail hint leaves Close clickable");
    await close.hover();
    await hint.waitFor();
    assert.equal(await hint.textContent(), await close.getAttribute("aria-label"));
    await page.keyboard.press("Escape");
    await hint.waitFor({ state: "hidden" });
    await picker.hover();
    await hint.waitFor();
    assert.equal(await hint.textContent(), path);
  }
  assert.equal(await panel.getByRole("tablist").count(), 0);
  await picker.press("ArrowDown");
  const current = page.locator('.file-picker-row [aria-current="true"]');
  await current.waitFor();
  assert.equal(await current.getAttribute("title"), path);
  assert.ok(await current.evaluate(el => el === document.activeElement));
  if (page.viewportSize().width > 640) {
    const menu = await page.locator(".sidebar-menu:has(.file-picker-list)").boundingBox();
    const anchor = await picker.boundingBox();
    assert.ok(menu.y >= anchor.y + anchor.height - 1, "the file list opens below the picker");
  }
  await page.keyboard.press("Escape");
  await current.waitFor({ state: "hidden" });
  assert.ok(await picker.evaluate(el => el === document.activeElement));
  const toolbar = panel.locator(".file-viewer-toolbar:visible");
  assert.equal(await toolbar.evaluate(el => el.firstElementChild.className), "file-viewer-controls");
  await toolbar.getByRole("button", { name: "More actions" }).click();
  const menuPath = page.locator(".file-menu-path");
  await menuPath.waitFor();
  assert.equal(await menuPath.textContent(), path);
  assert.ok(await menuPath.evaluate(el => el.scrollWidth <= el.clientWidth), "long paths wrap without hover");
  await page.keyboard.press("Escape");
  await menuPath.waitFor({ state: "hidden" });
  let frame = await (await iframe.elementHandle()).contentFrame();
  await frame.locator("#notes").waitFor();
  assert.equal(await iframe.getAttribute("sandbox"), "allow-scripts");
  // What only a real sandbox shows: an opaque origin, a denied parent, and a first script that
  // writes without an exception. The shim's own semantics are `lib/html-sandbox-polyfill.test.mjs`.
  const storage = JSON.parse(await frame.locator("html").getAttribute("data-storage-result"));
  assert.deepEqual({ local: storage.local, parentDenied: storage.parentDenied, origin: storage.origin },
    { local: "42", parentDenied: true, origin: "null" },
    "the preview's first script must use both isolated storage objects without reaching its parent");
  await frame.evaluate(() => localStorage.setItem("ephemeral", "preview only"));
  await toolbar.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitemradio", { name: "Source", exact: true }).click();
  const source = await panel.locator(".file-viewer-content:visible").innerText();
  assert.ok(source.includes('localStorage.setItem("number", 42)'));
  assert.ok(!source.includes("data-pi-web-polyfill"), "the source view must remain unchanged");
  await toolbar.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitemradio", { name: "Preview", exact: true }).click();
  await iframe.waitFor();
  frame = await (await iframe.elementHandle()).contentFrame();
  await frame.locator("#notes").waitFor();
  assert.equal(await frame.evaluate(() => localStorage.getItem("ephemeral")), null, "a remounted preview gets fresh in-memory storage");
  await frame.locator("#notes").fill("Keep this note");
  await frame.locator("#filter").selectOption({ label: "Pending" });
  await frame.evaluate(() => scrollTo(0, 120));
  const instance = await frame.evaluate(() => window.previewInstance);
  const width = () => panel.evaluate(async el => {
    await new Promise(requestAnimationFrame);
    await Promise.all(el.getAnimations().map(animation => animation.finished.catch(() => {})));
    return el.getBoundingClientRect().width;
  });
  const storedWidths = () => page.evaluate(() => [
    localStorage.getItem("pi-sidebar-width"), localStorage.getItem("pi-right-panel-width"),
  ]);
  const toggle = panel.getByRole("button", { name: "Expand file panel", exact: true });
  if (page.viewportSize().width <= 640) {
    assert.equal(await toggle.isVisible(), false, "Mobile already uses full width");
  } else {
    // Include a manually resized split in the round trip.
    const separator = page.locator('[data-resize-handle="right-panel"]');
    if (await separator.isVisible()) await separator.press("ArrowLeft");
    const originalWidth = await width();
    const originalStored = await storedWidths();
    const sessionInfo = page.getByRole("button", { name: "Session info", exact: true });
    const sessionPopover = page.locator(".session-info-popover");
    for (let i = 0; i < 2; i++) {
      await sessionInfo.click();
      await sessionPopover.waitFor();
      await toggle.click();
      assert.equal(await sessionPopover.count(), 0, "Full-width mode dismisses inert top-bar menus");
      assert.equal(await panel.getByRole("button", { name: "Restore file panel width", exact: true }).getAttribute("aria-pressed"), "true");
      assert.equal(Math.round(await width()), page.viewportSize().width);
      assert.equal(await page.locator("#session-sidebar").evaluate(el => el.inert), true);
      assert.equal(await frame.evaluate(() => window.previewInstance), instance);
      assert.equal(await frame.evaluate(() => scrollY), 120);
      assert.equal(await frame.locator("#notes").inputValue(), "Keep this note");
      assert.equal(await frame.locator("#filter").inputValue(), "Pending");
      await panel.getByRole("button", { name: "Restore file panel width", exact: true }).press("Enter");
      assert.equal(await width(), originalWidth);
      assert.deepEqual(await storedWidths(), originalStored);
      assert.equal(await page.locator("#session-sidebar").evaluate(el => el.inert), false);
    }
    await toggle.click();
    await panel.getByRole("button", { name: "Hide side panel", exact: true }).click();
    await page.locator(".chat-activity-toggle").click();
    await panel.getByRole("button", { name: "File preview", exact: true }).click();
    assert.equal(await toggle.getAttribute("aria-pressed"), "false", "Reopening returns to the split layout");
    assert.equal(await width(), originalWidth);
    assert.equal(await frame.evaluate(() => window.previewInstance), instance);
  }
  await panel.getByRole("button", { name: "Hide side panel", exact: true }).click();
  console.log(`PASS: file panel width and preview state at ${page.viewportSize().width}px`);
}

export async function checkLargeHtmlStorage(page, filePath) {
  const row = await sidebarFile(page, filePath);
  const download = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname.endsWith("/large-storage.html") && url.searchParams.get("type") === "download";
  });
  await row.click();
  assert.equal((await download).status(), 200);
  const panel = page.locator("#file-panel");
  const iframe = panel.locator('iframe[sandbox="allow-scripts"]:visible');
  await iframe.waitFor();
  const frame = await (await iframe.elementHandle()).contentFrame();
  await frame.getByText("Large HTML preview ready", { exact: true }).waitFor();
  assert.deepEqual(JSON.parse(await frame.locator("html").getAttribute("data-large-storage")), {
    value: "ready", session: "separate", mode: "CSS1Compat",
  });
  await panel.getByRole("button", { name: "Hide side panel", exact: true }).click();
  console.log(`PASS: full-file sandboxed HTML storage preview at ${page.viewportSize().width}px`);
}
