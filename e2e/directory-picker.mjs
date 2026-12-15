// The picker's path field selects what it holds: a typed folder is selected
// with "Select this folder" and no Go first, browsed on the way so the choice is
// the folder's real path, as Go + Select gives. Enter/Go still only browses.
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join, sep } from "node:path";
import { showSidebarFiles } from "./sidebar.mjs";
import { newTestContext, noteBrowserError } from "./browser.mjs";

/** Two sibling folders with distinct children, outside every session's cwd. */
export function createDirectoryPickerFixtures(agentDir) {
  const root = join(agentDir, "picker");
  const alpha = join(root, "alpha");
  const beta = join(root, "beta");
  for (const path of [join(alpha, "alpha-one"), join(alpha, "alpha-two"), join(beta, "beta-only")]) {
    mkdirSync(path, { recursive: true });
  }
  symlinkSync(alpha, join(root, "alpha-link"), "junction");
  return {
    root,
    // As the browse route lists them: what Select picks, however it was typed.
    alpha: realpathSync(alpha),
    beta: realpathSync(beta),
    // A `..`, a link and a trailing slash (and on macOS a linked temp dir).
    typedAlpha: [root, "beta", "..", "alpha-link", ""].join(sep),
  };
}

/**
 * Its own context: the refused path's 404 is a console error the main pages
 * count. `newTestContext` blocks service workers: once `/sw.js` claims the
 * page, its requests never reach `page.route()`, so the browse a step below
 * holds would answer anyway and Select would commit before Cancel is clicked.
 */
export async function checkDirectoryPicker({ browser, base, fixture }) {
  const context = await newTestContext(browser, { viewport: { width: 1280, height: 800 }, locale: "en-US" });
  const errors = [];
  context.on("page", (page) => {
    page.on("pageerror", (error) => noteBrowserError(errors, error.message));
    page.on("response", (response) => {
      if (response.url().startsWith(base) && response.status() >= 500) errors.push(`${response.status()} ${response.url()}`);
    });
  });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    // Dev's StrictMode browses twice on open: the steps below start once both
    // have answered, so the list shows the folder they expect.
    const isBrowse = (request) => new URL(request.url()).pathname === "/api/cwd/browse";
    // One predicate for route and unroute: unroute matches it by identity.
    const browseUrl = (url) => url.pathname === "/api/cwd/browse";
    let browsing = 0;
    const validates = [];
    page.on("request", (request) => {
      if (isBrowse(request)) browsing += 1;
      if (new URL(request.url()).pathname === "/api/cwd/validate") validates.push(request.postData());
    });
    for (const event of ["requestfinished", "requestfailed"]) {
      page.on(event, (request) => { if (isBrowse(request)) browsing -= 1; });
    }
    const nextFrames = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    // Wait for the initial project, not response headers or the empty pre-hydration button.
    const files = page.locator("#session-sidebar-panel-files");
    const project = files.locator(".project-picker-button.is-project:not(.is-empty)");
    await project.waitFor({ state: "attached" });
    await showSidebarFiles(page);

    const openPicker = async () => {
      await project.click();
      const menu = page.getByRole("menu");
      await menu.waitFor();
      await menu.getByRole("menuitem", { name: /^(Open another project…|Custom path…)$/ }).click();
      const panel = page.locator(".directory-picker-panel");
      await panel.waitFor({ state: "visible" });
      await panel.getByText("Loading directories…").waitFor({ state: "detached" });
      for (const deadline = Date.now() + 10_000; browsing > 0;) {
        assert.ok(Date.now() < deadline, "the picker's browse requests finish");
        await nextFrames();
      }
      await nextFrames();
      return {
        panel,
        input: panel.locator("input.directory-picker-path").first(),
        entries: panel.locator(".directory-picker-entry"),
        select: panel.getByRole("button", { name: "Select this folder", exact: true }),
        cancel: panel.getByRole("button", { name: "Cancel", exact: true }),
        create: panel.getByRole("button", { name: "New directory", exact: true }),
      };
    };
    const projectIs = (path) => page.waitForFunction(
      (expected) => document.querySelector("#session-sidebar-panel-files .project-picker-button.is-project")?.getAttribute("title") === expected,
      path,
    );

    let picker = await openPicker();
    await picker.input.fill(fixture.typedAlpha);
    assert.equal(await picker.select.isDisabled(), false, "a typed folder needs no Go before Select");
    assert.equal(await picker.create.isDisabled(), true, "New directory still waits for the list to be that folder");
    await picker.select.click();
    await picker.panel.waitFor({ state: "detached" });
    await projectIs(fixture.alpha);

    picker = await openPicker();
    await picker.entries.filter({ hasText: "alpha-one" }).first().waitFor();
    assert.equal(await picker.input.inputValue(), fixture.alpha, "reopening lands on the chosen folder");
    await picker.input.fill(join(fixture.root, "missing"));
    await picker.select.click();
    await picker.panel.getByText("Directory does not exist", { exact: true }).waitFor();
    // The refusal renders before the effect that restores keyboard focus.
    await picker.panel.locator("input.directory-picker-path:focus").waitFor();
    await page.keyboard.press("Escape");
    await picker.panel.waitFor({ state: "detached" });
    await projectIs(fixture.alpha);

    // Cancelled while Select still browses: nothing is selected.
    picker = await openPicker();
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const holdBrowse = async (route) => { await held; await route.continue(); };
    const browseBeta = (url) => browseUrl(url) && url.searchParams.get("path") === fixture.beta;
    await page.route(browseBeta, holdBrowse);
    const validateCount = validates.length;
    await picker.input.fill(fixture.beta);
    let request;
    try {
      [request] = await Promise.all([
        page.waitForRequest((request) => browseBeta(new URL(request.url()))),
        picker.select.click(),
      ]);
      await picker.panel.getByText("Loading directories…").waitFor();
      await picker.cancel.click();
      await picker.panel.waitFor({ state: "detached" });
    } finally {
      release();
    }
    const response = await request.response();
    assert.ok(response?.ok(), "the held request completed after Cancel");
    assert.equal((await response.json()).path, fixture.beta, "the cancelled browse actually succeeded");
    await page.unroute(browseBeta, holdBrowse);
    await nextFrames();
    assert.equal(validates.length, validateCount, "a cancelled Select validates nothing");
    await projectIs(fixture.alpha);

    picker = await openPicker();
    await picker.entries.filter({ hasText: "alpha-one" }).first().waitFor();
    await picker.input.fill(fixture.beta);
    await picker.input.press("Enter");
    await picker.entries.filter({ hasText: "beta-only" }).first().waitFor();
    assert.equal(await picker.entries.filter({ hasText: "alpha-one" }).count(), 0, "Enter browses the typed folder");
    assert.equal(await picker.create.isDisabled(), false);
    await page.keyboard.press("Escape");
    await picker.panel.waitFor({ state: "detached" });
    await projectIs(fixture.alpha);

    // Typed while the opening listing still loads: its late answer lists the
    // folder but keeps the typed text, and Select picks what was typed.
    const heldOpen = [];
    let releasedOpen = false;
    const holdOpen = async (route) => {
      if (!releasedOpen) await new Promise((resolve) => heldOpen.push(resolve));
      await route.continue();
    };
    await page.route(browseUrl, holdOpen);
    await project.click();
    await page.getByRole("menu").getByRole("menuitem", { name: /^(Open another project…|Custom path…)$/ }).click();
    const panel = page.locator(".directory-picker-panel");
    await panel.waitFor({ state: "visible" });
    for (const deadline = Date.now() + 10_000; heldOpen.length === 0;) {
      assert.ok(Date.now() < deadline, "the picker's opening listing is held");
      await nextFrames();
    }
    const input = panel.locator("input.directory-picker-path").first();
    await input.fill(fixture.beta);
    releasedOpen = true;
    for (const resolve of heldOpen.splice(0)) resolve();
    await panel.getByText("Loading directories…").waitFor({ state: "detached" });
    for (const deadline = Date.now() + 10_000; browsing > 0;) {
      assert.ok(Date.now() < deadline, "the picker's browse requests finish");
      await nextFrames();
    }
    await page.unroute(browseUrl, holdOpen);
    await panel.locator(".directory-picker-entry").filter({ hasText: "alpha-one" }).waitFor();
    assert.equal(await input.inputValue(), fixture.beta, "a late listing keeps the typed path");
    await panel.getByRole("button", { name: "Select this folder", exact: true }).click();
    await panel.waitFor({ state: "detached" });
    await projectIs(fixture.beta);
    assert.deepEqual(errors, [], "Browser errors in the directory picker check");
    console.log("PASS: directory picker selects a typed path's real folder without Go, keeps it over a late listing, and shows a refused one's error");
  } finally {
    await context.close();
  }
}
