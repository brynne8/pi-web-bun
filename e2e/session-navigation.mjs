// Issue #1167: a sidebar session opens in a new browser tab (middle-click,
// Ctrl/Cmd-click, the row menu's "Open in new tab") while a plain click or
// Enter keeps selecting it in this tab. Desktop WebKit; one browser context,
// so the tabs share localStorage (workspace memory) as real tabs do.
import assert from "node:assert/strict";
import { join } from "node:path";
import { newTestContext, noteBrowserError } from "./browser.mjs";
import { checkCoreProjectNavigation, showNavigationSessions } from "./project-navigation.mjs";

const FORBIDDEN_COMMANDS = new Set(["prompt", "steer", "follow_up", "fork", "fork_branch", "clone", "new_session"]);

const panel = (target) => target.locator("#session-sidebar-panel-sessions");
const row = (target, id, where = "recent") => panel(target).locator(`[data-row-key="session:${where}:${id}"]`);
const control = (target, id, where = "recent") => row(target, id, where).locator("button.session-tree-main");

async function expectSelected(target, id) {
  await panel(target).locator(`[data-row-key$=":${id}"] button.session-tree-main[aria-current="true"]`).waitFor();
  assert.equal(await panel(target).locator('.session-tree-main[aria-current="true"]').count(), 1, "one selected row");
}

export async function checkCoreNavigation(page, { base, a, b, fixture }) {
  await page.goto(`${base}/?session=${encodeURIComponent(a)}`, { waitUntil: "domcontentloaded" });
  await page.locator("textarea.chat-input-textarea").waitFor();
  await showNavigationSessions(page);
  await page.locator(".sidebar-list-mode-select").selectOption("recent");
  const expectOpen = async (id) => {
    await page.waitForFunction((expected) => {
      const open = JSON.parse(sessionStorage.getItem("pi-web:tab-open-session") || "null");
      return open?.sessionId === expected && new URLSearchParams(location.search).get("session") === expected;
    }, id);
    await expectSelected(page, id);
  };
  await expectOpen(a);
  // The fixed-date fixtures can be in a collapsed Earlier section.
  const earlier = panel(page).locator('[data-row-key="recent:earlier"] button[aria-expanded="false"]');
  if (await earlier.isVisible()) await earlier.click();
  await panel(page).locator(`button.session-tree-main[data-session-id="${b}"]`).click();
  await expectOpen(b);
  await checkCoreProjectNavigation(page, fixture);
}

export async function checkSearchKeys(page, a, b, sessions) {
  const input = page.locator("#session-search-input");
  const hits = page.locator("#session-search-results button");
  const route = "**/api/sessions/search?*";
  // Selecting a hit also loads its project. Keep the real catalogue rows for
  // both selectable fixtures; only pad the list to exercise scrolling.
  const first = sessions.find((session) => session.id === a.id);
  const second = sessions.find((session) => session.id === b.id);
  assert.ok(first && second, "both navigation fixtures are listed");
  const rows = Array.from({ length: 30 }, (_, index) => ({
    session: index === 0 ? first : index === 1 ? second : { ...first, id: `extra-${index}`, name: `Match ${index}` },
    before: "before ", match: "needle", after: " after", blockIndex: 0,
  }));
  const reply = (request) => request.fulfill({ json: { results: rows, truncated: true } });
  await page.route(route, reply);
  try {
    await input.fill("needle");
    await hits.last().waitFor();
    const focused = (locator) => locator.evaluate((el) => document.activeElement === el);
    assert.ok(await focused(input), "results must not steal focus");
    await input.dispatchEvent("keydown", { key: "ArrowDown", isComposing: true });
    await input.press("Shift+ArrowUp");
    assert.ok(await focused(input), "composition and selection stay in the field");
    await input.press("ArrowDown");
    assert.ok(await focused(hits.first()));
    await page.keyboard.press("End");
    assert.ok(await focused(hits.last()));
    assert.ok(await hits.last().evaluate((el) => el.getBoundingClientRect().bottom <= el.parentElement.getBoundingClientRect().bottom + 1));
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowUp");
    assert.ok(await focused(input));
    await input.press("ArrowUp");
    assert.ok(await focused(hits.last()));
    await page.keyboard.press("Escape");
    assert.ok(await focused(input));
    assert.equal(await input.inputValue(), "needle");
    await input.press("Escape");
    assert.equal(await input.inputValue(), "");
    // The same query shows its old rows for a moment before it is searched again.
    const searched = page.waitForResponse(route);
    await input.fill("needle");
    await searched;
    await hits.first().waitFor();
    await input.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    assert.ok(await focused(hits.nth(1)));
    await page.keyboard.press("Enter");
    await page.waitForFunction((id) => new URLSearchParams(location.search).get("session") === id, b.id);
  } finally {
    await page.unroute(route, reply);
  }
}

export async function checkSessionNavigation({ browser, base, artifacts, a, b, api, deleteSession }) {
  const context = await newTestContext(browser, { viewport: { width: 1280, height: 800 }, locale: "en-US" });
  // The fixtures have fixed dates. Keep older sections open even when A moves to
  // current work, so that B is still available for an ordinary click.
  await context.addInitScript(() => {
    if (window === window.top) localStorage.setItem("pi-web:sidebar-recent-collapsed-v2", "[]");
  });
  await context.tracing.start({ screenshots: true, snapshots: true });
  const errors = [];
  const watch = (target) => {
    target.on("pageerror", (error) => noteBrowserError(errors, error.message));
    target.on("console", (event) => { if (event.type() === "error") noteBrowserError(errors, event.text()); });
    target.on("response", (response) => {
      if (response.url().startsWith(base) && response.status() >= 500) errors.push(`${response.status()} ${response.url()}`);
    });
  };
  // Nothing on these paths may create, copy or prompt a session: opening one
  // in a tab only loads it (and resumes its wrapper, as any open does).
  const forbidden = [];
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (!url.href.startsWith(base)) return;
    if (url.pathname === "/api/agent/new" || /^\/api\/sessions\/[^/]+\/fork$/.test(url.pathname)) {
      forbidden.push(`${request.method()} ${url.pathname}`);
      return;
    }
    if (request.method() === "POST" && /^\/api\/agent\/[^/]+$/.test(url.pathname)) {
      const type = request.postDataJSON()?.type;
      if (FORBIDDEN_COMMANDS.has(type)) forbidden.push(`POST ${url.pathname} ${type}`);
    }
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  watch(page);
  const sessionIds = async () => (await api("/api/sessions")).sessions.map((session) => session.id).sort();
  const { sessions } = await api("/api/sessions");
  const initialIds = sessions.map((session) => session.id).sort();

  // The archive footer is virtualized too. More fixture sessions can put it
  // outside the mounted window even after the archive request completes.
  const archiveFooter = async target => {
    const tree = panel(target).locator(".session-tree-scroll");
    await tree.evaluate(el => { el.scrollTop = el.scrollHeight; });
    const footer = tree.locator('[data-row-key="footer-archived"] button');
    await footer.waitFor();
    return footer;
  };
  const content = {
    [a.id]: (target) => target.locator(`[data-entry-id="${a.entry}"]:not([data-message-role])`).filter({ hasText: a.text }),
    [b.id]: (target) => target.locator(`[data-entry-id="${b.entry}"]:not([data-message-role])`).filter({ hasText: b.text }),
  };
  // A tab shows `id`: its URL, the one selected row, and that session's own
  // message. An archived session has no row in the main tree (the archive
  // view is closed in a new tab), so only its URL and message are checked.
  const expectShows = async (target, id, { archived = false } = {}) => {
    await target.waitForFunction((expected) => new URLSearchParams(location.search).get("session") === expected, id);
    if (!archived) await expectSelected(target, id);
    await content[id](target).waitFor({ state: "visible" });
  };
  const newTab = async (open) => {
    // Upstream finds the tab the browser opens (`91e1e174`) by watching CDP targets and opening a
    // page of its own at the URL the target reported. That needs `newBrowserCDPSession`, which
    // exists for Chromium only, and this branch drives Apple WebKit (`e2e/browser.mjs`) — so the
    // Playwright `page` event is what this harness has, and it asserts the tab the browser itself
    // opened rather than a substitute page at the same URL. See `docs/agents/tests.md`.
    // An explicit timeout: a BrowserContext wait keeps the context's own 30 s default, which
    // `page.setDefaultTimeout` does not reach. The new tab is created by the browser's own
    // process on the modifier click, and on a loaded runner that is not a 30 s promise — the
    // trace of run 39379800169 shows the click landing, the page polling on normally for the
    // whole half minute after it, and no `page` event arriving in time.
    const [tab] = await Promise.all([context.waitForEvent("page", { timeout: 60_000 }), open()]);
    watch(tab);
    // A cold tab under the dev server may wait on a compile.
    tab.setDefaultTimeout(60_000);
    // A new tab starts on about:blank before it navigates to the link.
    await tab.waitForURL((url) => url.href !== "about:blank", { waitUntil: "domcontentloaded" });
    return tab;
  };
  const markDocument = (target) => target.evaluate(() => { window.__piNavMarker = "kept"; });
  const documentKept = (target) => target.evaluate(() => window.__piNavMarker === "kept");

  try {
    await page.goto(`${base}/?session=${a.id}`, { waitUntil: "domcontentloaded" });
    await expectShows(page, a.id);
    await checkSearchKeys(page, a, b, sessions);
    await expectShows(page, b.id);
    await link(page, a.id).click();
    await expectShows(page, a.id);
    for (const id of [a.id, b.id]) {
      assert.equal(await control(page, id).getAttribute("href"), null);
      assert.equal(await control(page, id).getAttribute("target"), null);
    }

    // A plain click selects in this tab, in place: no new tab, no page load.
    await markDocument(page);
    await control(page, b.id).click();
    await expectShows(page, b.id);
    assert.ok(await documentKept(page), "a plain click must not reload the page");
    assert.equal(context.pages().length, 1);
    // Enter on the focused button does the same.
    await control(page, a.id).focus();
    await page.keyboard.press("Enter");
    await expectShows(page, a.id);
    assert.ok(await documentKept(page), "Enter must not reload the page");
    assert.equal(context.pages().length, 1);
    console.log("PASS: plain click and Enter select a session in the same tab without a page load");

    // Cmd-click opens B in another tab; this one stays on A. (Middle-click is left to
    // the browser: the WebKit test shell has no tab UI for that gesture.)
    // ControlOrMeta: on macOS Ctrl-click is a secondary click (the row menu), Cmd opens tabs.
    for (const [label, open] of [
      ["Ctrl/Cmd+click", () => control(page, b.id).click({ modifiers: ["ControlOrMeta"] })],
    ]) {
      const tab = await newTab(open);
      assert.equal(new URL(tab.url()).searchParams.get("session"), b.id, label);
      await expectShows(tab, b.id);
      await expectShows(page, a.id);
      assert.ok(await documentKept(page), `${label} must not reload the original tab`);
      await tab.close();
    }
    console.log("PASS: Ctrl/Cmd+click opens the session in a new tab; the original tab keeps its session");

    // The built-in right-click menu offers it and opens the row it was opened on.
    await row(page, b.id).click({ button: "right" });
    const menu = page.getByRole("menu", { name: "Session actions" });
    await menu.waitFor();
    const items = await menu.getByRole("menuitem").locator(".composer-popup-row-label").allTextContents();
    // After the actions that manage the session, beside Insert into chat (which
    // only adds a chip), just before Delete; never first (it would take the focus).
    assert.deepEqual(items.slice(-3), ["Insert into chat", "Open in new tab", "Delete…"], `menu items: ${items.join(" | ")}`);
    assert.equal(items[items.length - 4], "Archive", `menu items: ${items.join(" | ")}`);
    let tab = await newTab(() => menu.getByRole("menuitem", { name: /^Open in new tab/ }).click());
    await expectShows(tab, b.id);
    await expectShows(page, a.id);
    await tab.close();
    // ⋯ has the same item; T is its shortcut.
    await row(page, b.id).hover();
    await row(page, b.id).getByRole("button", { name: "More actions" }).click();
    await menu.waitFor();
    tab = await newTab(() => page.keyboard.press("t"));
    await expectShows(tab, b.id);
    await expectShows(page, a.id);
    console.log("PASS: right-click and ⋯ menus open the clicked row's session in a new tab (click and T)");

    await page.bringToFront();
    // Dismissal, focus and keyboard handling, checked on this menu: Escape closes it
    // without reaching the window-level shortcut, focus returns to the trigger, arrow keys
    // and Home/End move through the items, the menu fits the viewport, and Tab leaves it.
    const trigger = row(page, b.id).getByRole("button", { name: "More actions" });
    await page.evaluate(() => {
      window.__escapeReachedWindow = false;
      window.addEventListener("keydown", (event) => { if (event.key === "Escape") window.__escapeReachedWindow = true; });
    });
    await row(page, b.id).hover();
    await trigger.click();
    await menu.waitFor();
    const menuBox = await menu.boundingBox();
    assert.ok(menuBox && menuBox.x >= 0 && menuBox.x + menuBox.width <= (page.viewportSize()?.width ?? 0), "the menu fits the viewport");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.__escapeReachedWindow), false, "Escape must not reach the window-level shortcut");
    assert.equal(await trigger.evaluate((el) => el === document.activeElement), true, "focus returns to the trigger");
    await trigger.click();
    await menu.waitFor();
    // This menu focuses its first item as it opens, then roves through the items.
    const activeItem = () => menu.locator('[role="menuitem"]:focus .composer-popup-row-label').textContent();
    assert.equal(await activeItem(), items[0], "opening the menu focuses its first item");
    await page.keyboard.press("ArrowDown");
    assert.equal(await activeItem(), items[1], "ArrowDown moves to the next item");
    await page.keyboard.press("End");
    assert.equal(await activeItem(), items.at(-1), "End moves to the last item");
    await page.keyboard.press("Home");
    assert.equal(await activeItem(), items[0], "Home moves to the first item");
    await page.keyboard.press("ArrowUp");
    assert.equal(await activeItem(), items.at(-1), "ArrowUp wraps from the first item to the last");
    await page.keyboard.press("Tab");
    await menu.waitFor({ state: "detached" });
    console.log("PASS: the row menu fits the viewport, roves with arrow keys and Home/End, and closes on Escape and Tab with focus back on its trigger");

    // Each tab keeps its own session through a reload, and an explicit
    // ?session= wins over the other tab's memory. The original tab reloads
    // last, so the shared workspace memory names A; the new tab's own memory
    // still brings B back on a bare URL.
    await tab.reload({ waitUntil: "domcontentloaded" });
    await expectShows(tab, b.id);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expectShows(page, a.id);
    await tab.goto(`${base}/`, { waitUntil: "domcontentloaded" });
    await expectShows(tab, b.id);
    await expectShows(page, a.id);
    await tab.close();
    console.log("PASS: two tabs keep their own sessions through reloads; tab memory and ?session= are not crossed");

    // Pinned and archived rows behave the same way; pin, archive and restore never navigate.
    // (The reload above replaced the document: mark the new one.)
    await markDocument(page);
    await row(page, b.id).click({ button: "right" });
    // The source tree updates optimistically. A new tab reads the persisted flags.
    const setFlag = async (button, flag, value) => {
      const [response] = await Promise.all([
        page.waitForResponse((response) => {
          const request = response.request();
          if (request.method() !== "POST" || new URL(request.url()).pathname !== "/api/sessions/ui-state") return false;
          const update = request.postDataJSON();
          return update.action === "set" && update.ids.includes(b.id) && update[flag] === value;
        }),
        button.click(),
      ]);
      assert.ok(response.ok(), `persist ${flag}=${value}: HTTP ${response.status()}`);
    };
    await setFlag(menu.getByRole("menuitem", { name: /^Pin/ }), "pinned", true);
    await control(page, b.id, "pinned").waitFor();
    assert.equal(await control(page, b.id, "pinned").getAttribute("href"), null);
    await expectShows(page, a.id);
    tab = await newTab(() => control(page, b.id, "pinned").click({ modifiers: ["ControlOrMeta"] }));
    await expectShows(tab, b.id);
    await control(tab, b.id, "pinned").waitFor();
    await tab.close();
    await row(page, b.id, "pinned").click({ button: "right" });
    await setFlag(menu.getByRole("menuitem", { name: /^Unpin/ }), "pinned", false);
    await control(page, b.id).waitFor();

    await row(page, b.id).hover();
    await setFlag(row(page, b.id).getByRole("button", { name: "Archive", exact: true }), "archived", true);
    await row(page, b.id).waitFor({ state: "detached" });
    await expectShows(page, a.id);
    await (await archiveFooter(page)).click();
    await control(page, b.id, "archive").waitFor();
    assert.equal(await control(page, b.id, "archive").getAttribute("href"), null);
    tab = await newTab(() => control(page, b.id, "archive").click({ modifiers: ["ControlOrMeta"] }));
    await expectShows(tab, b.id, { archived: true });
    await archiveFooter(tab);
    assert.equal(await control(tab, b.id).count(), 0, "the archived chat is not in recents");
    await tab.close();
    await row(page, b.id, "archive").hover();
    await setFlag(row(page, b.id, "archive").getByRole("button", { name: "Restore", exact: true }), "archived", false);
    await page.locator(".sidebar-archive-back").click();
    await control(page, b.id).waitFor();
    await expectShows(page, a.id);
    assert.ok(await documentKept(page), "pin, archive and restore must not reload the page");
    console.log("PASS: pinned and archived rows behave and open in new tabs; pin, archive and restore do not navigate");

    assert.deepEqual(forbidden, [], "opening sessions in tabs must not create, copy or prompt any");
    assert.deepEqual(await sessionIds(), initialIds, "no session was created");
    console.log("PASS: no session created, copied or prompted while opening tabs");

    // A missing explicit link reports the loss instead of picking another session.
    const freshContext = await newTestContext(browser, { viewport: { width: 1280, height: 800 }, locale: "en-US" });
    try {
      const missing = await freshContext.newPage();
      // Uncaught errors only: a refused read is logged as a console error by design.
      missing.on("pageerror", (error) => noteBrowserError(errors, error.message));
      await missing.goto(`${base}/?session=e2e-does-not-exist`, { waitUntil: "domcontentloaded" });
      await missing.getByText("This session no longer exists", { exact: true }).waitFor();
      // A fresh profile may have only folded date sections, with no session rows.
      await panel(missing).locator('[data-row-key^="recent:"]').first().waitFor();
      await missing.waitForFunction(() => !new URL(location.href).searchParams.get("session"));
      assert.equal(await panel(missing).locator('.session-tree-main[aria-current="true"]').count(), 0, "no row selected for a missing session");
      const shown = new URL(missing.url()).searchParams.get("session");
      assert.equal(shown, null, "a missing link's id leaves the URL");
      for (const id of [a.id, b.id]) assert.equal(await content[id](missing).count(), 0, `missing link shows ${id}`);
    } finally {
      await freshContext.close();
    }
    console.log("PASS: a link to a missing session selects and shows no other session (fresh profile)");

    // Keyboard Fork: the copy's row takes focus on its button (the row's first
    // control), not on its archive button. The copy is deleted afterwards.
    // The menu from ⋯, as above: Shift+F10 opens no context menu in Chrome on
    // macOS. F is still the key that forks.
    await row(page, b.id).hover();
    await row(page, b.id).getByRole("button", { name: "More actions" }).click();
    await menu.waitFor();
    const [forked] = await Promise.all([
      page.waitForResponse((response) => response.url() === `${base}/api/sessions/${b.id}/fork` && response.request().method() === "POST"),
      page.keyboard.press("f"),
    ]);
    assert.equal(forked.status(), 200);
    const copyId = (await forked.json()).session.id;
    try {
      await page.waitForFunction((key) => document.activeElement?.matches(`[data-row-key="${key}"] button.session-tree-main`) === true, `session:recent:${copyId}`);
      assert.equal(await control(page, copyId).getAttribute("href"), null);
      console.log("PASS: after a keyboard Fork, focus lands on the copy row's button");
    } finally {
      // Closing the tab, not navigating it somewhere first: the copy's page holds
      // its stream open, and a page that is gone asks the server for nothing, so
      // the delete below cannot log a 404. A document navigation here would race
      // the app's own navigation to the copy.
      await page.close();
      await deleteSession(copyId);
    }
    assert.deepEqual(await sessionIds(), initialIds, "the fork's copy is gone");

    assert.deepEqual(errors, [], "browser errors while opening sessions in tabs");
    await context.tracing.stop();
  } catch (error) {
    await page.screenshot({ path: join(artifacts, "session-navigation-failure.png") }).catch(() => {});
    await context.tracing.stop({ path: join(artifacts, "session-navigation-trace.zip") }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}
