import assert from "node:assert/strict";

/*
 * The sidebar's sessions and files in either layout: on a desktop the files
 * open in a drawer over the sessions, while phones and Settings › General › File browser
 * "Separate tab" show one tab at a time. Both panels keep their ids in both.
 */

/** Shows the explorer: the Files tab, or the files section opened. */
export async function showSidebarFiles(page) {
  const files = page.locator("#session-sidebar-panel-files");
  const tab = page.getByRole("tab", { name: "Files", exact: true });
  const toggle = files.locator(".sidebar-files-section-toggle");
  await tab.or(toggle).first().waitFor();
  if (await tab.count()) {
    if (await tab.getAttribute("aria-selected") !== "true") await tab.click();
  } else if (await toggle.getAttribute("aria-expanded") !== "true") {
    await toggle.click();
  }
  await files.locator(".sidebar-files-body").waitFor({ state: "visible" });
}

/** Give the session list the full sidebar height in either layout. */
export async function showSidebarSessions(page) {
  const tab = page.getByRole("tab", { name: "Sessions", exact: true });
  const dock = page.locator(".sidebar-files-section-toggle");
  await tab.or(dock).first().waitFor();
  if (await tab.count()) {
    if (await tab.getAttribute("aria-selected") !== "true") await tab.click();
  } else if (await dock.getAttribute("aria-expanded") === "true") {
    await dock.click();
    await page.locator("#session-sidebar-files-body").waitFor({ state: "hidden" });
  }
  await page.locator("#session-sidebar-panel-sessions:not([inert])").waitFor({ state: "visible" });
}

/** A resize sets the starting size for fresh tabs, not for a reload of another tab (#2111). */
export async function checkPanelSizes({ browser, base, project }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-US" });
  const handle = (page, name) => page.locator(`[data-resize-handle="${name}"]`);
  const sizes = (page) => Promise.all(["sidebar-files", "sidebar", "right-panel"].map(
    (name) => handle(page, name).getAttribute("aria-valuenow"),
  ));
  const load = async (page) => {
    if (page) await page.reload({ waitUntil: "domcontentloaded" });
    else {
      page = await context.newPage();
      await page.goto(`${base}/?cwd=${encodeURIComponent(project)}`, { waitUntil: "domcontentloaded" });
    }
    // Let the project open before toggling the right panel: a project switch can close it.
    await page.locator(".new-session-hero").waitFor();
    await page.getByRole("button", { name: "Show file panel", exact: true }).click();
    return page;
  };
  try {
    const a = await load();
    const b = await load();
    const initial = await sizes(b);
    await handle(a, "sidebar-files").press("ArrowUp");
    await handle(a, "sidebar").press("ArrowRight");
    await handle(a, "right-panel").press("ArrowLeft");
    const resized = await sizes(a);
    resized.forEach((size, i) => assert.notEqual(size, initial[i]));
    await load(b);
    assert.deepEqual(await sizes(b), initial, "even an untouched tab keeps its sizes on reload");
    const fresh = await load();
    assert.deepEqual(await sizes(fresh), resized, "a fresh tab inherits the last explicit sizes");
    await handle(b, "sidebar-files").press("Enter");
    await load(a);
    assert.deepEqual(await sizes(a), resized, "a reset in another tab does not undo the resize");

    // A closed panel stays off screen even on the first frame of a layout change.
    const panel = a.locator("#file-panel");
    await panel.getByRole("button", { name: "Hide file panel", exact: true }).click();
    await panel.waitFor({ state: "hidden" });
    for (const width of [959, 960]) {
      await a.setViewportSize({ width, height: 800 });
      assert.equal(await panel.evaluate(el => el.getBoundingClientRect().left), width, `closed panel at ${width}px`);
    }
  } finally {
    await context.close();
  }
}

/**
 * The desktop drawer opens over the sessions; "Separate tab" brings the tabs
 * back and "Below sessions" returns, the file tree mounted throughout: its
 * own root stays on the page and its file search keeps its query, which a
 * remount would lose (open folders would come back from the per-folder
 * memory, so they prove nothing).
 */
export async function checkFilesPlacement(page) {
  const showSidebar = page.getByRole("button", { name: "Show sidebar", exact: true });
  if (await showSidebar.isVisible()) await showSidebar.click();
  const sessions = page.getByRole("region", { name: "Sessions", exact: true });
  const files = page.getByRole("region", { name: "Files", exact: true });
  const tablist = page.getByRole("tablist", { name: "Sidebar view", exact: true });
  await sessions.waitFor();
  await files.waitFor();
  assert.equal(await tablist.count(), 0, "Drawer mode needs no tab strip");
  await showSidebarFiles(page);
  await sessions.locator("#session-search-input").click();
  const draft = page.locator(".chat-input-textarea");
  const chat = page.url();
  await draft.fill("unsent while browsing files");
  await files.locator(".workspace-project-dock .is-project").click();
  await page.getByRole("menuitemradio", { name: "git-project", exact: true }).click();
  await files.locator('[data-file-row-path$="/tracked.txt"]').first().waitFor();
  await files.locator(".sidebar-session-project").click();
  await files.locator(".sidebar-session-project").waitFor({ state: "detached" });
  assert.equal(page.url(), chat);
  assert.equal(await draft.inputValue(), "unsent while browsing files");
  await draft.fill("");
  const fileSearch = page.getByRole("button", { name: "Search files", exact: true });
  const fileQuery = page.locator("#file-search-input");
  const scroll = files.locator(".sidebar-files-scroll");
  const beforeSearch = await scroll.boundingBox();
  await fileSearch.click();
  assert.deepEqual(await scroll.boundingBox(), beforeSearch);
  await fileQuery.fill("e2e-placement");
  await fileQuery.press("Enter");
  await fileQuery.waitFor({ state: "detached" });
  await fileSearch.click();
  assert.equal(await fileQuery.inputValue(), "e2e-placement");
  // FileExplorer's root, not the scroll box the sidebar always renders around it.
  const tree = await page.locator("#session-sidebar-panel-files .sidebar-files-scroll > *").first().elementHandle();
  const choose = async (label) => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.locator(".settings-section-tabs").getByRole("button", { name: "General", exact: true }).click();
    const radio = page.getByRole("radio", { name: label, exact: true });
    await radio.locator("..").click();
    assert.equal(await radio.isChecked(), true);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: "Settings", exact: true }).waitFor({ state: "hidden" });
  };

  await choose("Separate tab");
  await tablist.waitFor();
  assert.equal(await tablist.getByRole("tab").count(), 2);
  assert.equal(await tablist.getByRole("tab", { name: "Files", exact: true }).count(), 1);
  assert.equal(await sessions.count() + await files.count(), 0, "The panels are the tabs' again");
  assert.equal(await page.locator(".sidebar-files-section").count(), 0);
  await showSidebarFiles(page);
  await page.getByRole("tabpanel", { name: "Files", exact: true }).waitFor();
  if (!await fileQuery.isVisible()) await fileSearch.click();
  assert.equal(await fileQuery.inputValue(), "e2e-placement");
  await fileSearch.click();
  await fileQuery.waitFor({ state: "detached" });

  await choose("Below sessions");
  await files.waitFor();
  await showSidebarFiles(page);
  assert.equal(await tablist.count(), 0);
  assert.equal(await tree.evaluate((element) => element.isConnected), true, "Switching layouts keeps the file tree mounted");
  await fileSearch.click();
  assert.equal(await fileQuery.inputValue(), "e2e-placement", "and its file search");
  await tree.dispose();
  await fileQuery.press("Escape");
  assert.equal(await fileQuery.inputValue(), "", "Escape clears the drawer's floating search");
  await fileQuery.press("Escape");
  await fileQuery.waitFor({ state: "detached" });
  assert.ok(await fileSearch.evaluate(button => document.activeElement === button));
  await showSidebarSessions(page);
}
