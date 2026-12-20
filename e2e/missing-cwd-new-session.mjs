// #1875: New and Ctrl+Alt+N open the workplace chooser. A removed worktree
// continues at its repository (#1880); a missing plain project offers another
// project or browsing. Its group + opens the standalone picker directly.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { newTestContext, noteBrowserError } from "./browser.mjs";
import { showSidebarSessions } from "./sidebar.mjs";

function writeSession(sessionDir, timestamp, id, cwd, prompt, answer) {
  const entries = [
    { type: "session", version: 3, id, timestamp, cwd },
    { type: "message", id: `${id}-user`, parentId: null, timestamp, message: { role: "user", content: prompt } },
    { type: "message", id: `${id}-answer`, parentId: `${id}-user`, timestamp, message: { role: "assistant", content: answer } },
  ];
  writeFileSync(join(sessionDir, `2026-08-23T00-00-00-000Z_${id}.jsonl`), entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}

/**
 * Seed before the server starts: a session in a plain project folder that is
 * then removed, one in a removed `<repo>-worktrees/` worktree, and an
 * existing folder to choose in the picker.
 */
export function createMissingCwdNewSessionFixtures({ agentDir, sessionDir, timestamp }) {
  const base = realpathSync(agentDir);
  const plain = join(base, "removed-plain-project");
  const chosen = join(base, "chosen for new session");
  const repo = join(base, "new-session-repo");
  const worktree = join(base, "new-session-repo-worktrees", "removed");
  const hooks = join(base, "new-session-hooks");
  const gitConfig = join(base, "new-session.gitconfig");
  for (const path of [plain, chosen, repo, hooks]) mkdirSync(path, { recursive: true });
  writeFileSync(gitConfig, "");
  const git = (...args) => execFileSync("git", [
    "-C", repo, "-c", `core.hooksPath=${hooks}`, "-c", "commit.gpgsign=false",
    "-c", "user.name=Pi Web E2E", "-c", "user.email=pi-web-test@example.invalid", ...args,
  ], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: gitConfig }, timeout: 10_000, stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("commit", "--allow-empty", "-qm", "fixture");
  git("worktree", "add", "-q", "-b", "removed", worktree);
  const plainId = "e2e-removed-plain-project";
  const worktreeId = "e2e-removed-worktree";
  writeSession(sessionDir, timestamp, plainId, plain, "E2E session in a removed project", "E2E answer before the project went");
  writeSession(sessionDir, timestamp, worktreeId, worktree, "E2E session in a removed worktree", "E2E answer before the worktree went");
  rmSync(plain, { recursive: true });
  git("worktree", "remove", worktree);
  return {
    plain: { id: plainId, cwd: plain, answer: "E2E answer before the project went" },
    worktree: { id: worktreeId, cwd: worktree, root: repo, answer: "E2E answer before the worktree went" },
    chosen,
    ids: [plainId, worktreeId],
  };
}

export async function checkMissingCwdNewSession({ browser, base, artifacts, fixture, api }) {
  const initialIds = (await api("/api/sessions")).sessions.map((session) => session.id).sort();
  for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
    const mobile = viewport.width < 500;
    const context = await newTestContext(browser, { viewport, locale: "en-US", hasTouch: mobile, isMobile: mobile });
    await context.addInitScript(() => { if (window === window.top) localStorage.setItem("pi-web:sidebar-list-mode-v2", "projects"); });
    const errors = [];
    const created = [];
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on("pageerror", (error) => noteBrowserError(errors, error.message));
    page.on("response", (response) => {
      if (response.url().startsWith(base) && response.status() >= 500) errors.push(`${response.status()} ${response.url()}`);
    });
    // Dev's StrictMode browses twice on open: type once both have answered,
    // so the list shows the folder the steps expect.
    const isBrowse = (request) => new URL(request.url()).pathname === "/api/cwd/browse";
    let browsing = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/agent/new") created.push(request.url());
      if (isBrowse(request)) browsing += 1;
    });
    for (const event of ["requestfinished", "requestfailed"]) {
      page.on(event, (request) => { if (isBrowse(request)) browsing -= 1; });
    }
    const nextFrames = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // With full keyboard access off, macOS WebKit uses Option+Tab to include buttons.
    await page.setContent("<input><button>Next</button><input>");
    await page.locator("input").first().press("Tab");
    const tabToButton = await page.locator("button:focus").count() ? "Tab" : "Alt+Tab";
    const newButton = page.locator(".sidebar-new-button");
    const chooser = page.locator(".sidebar-workplace");
    const picker = page.getByRole("dialog", { name: "Select directory" });
    const openWorkplace = async (cwd) => {
      await newButton.click();
      await chooser.waitFor();
      // The worktree response can arrive before the sidebar applies the missing cwd.
      if (cwd) await chooser.getByRole("button", { name: /^Continue in / }).getByText(cwd, { exact: true }).waitFor();
      else await chooser.getByRole("button", { name: /^Last used · / }).waitFor();
    };
    const tiles = chooser.locator("button.sidebar-workplace-tile");
    const scratch = chooser.locator("button.sidebar-workplace-scratch");
    const choose = chooser.getByRole("button", { name: "Find or create a project", exact: true });
    const browse = chooser.getByRole("button", { name: "Browse or create a folder…", exact: true });
    const search = chooser.getByRole("searchbox");
    // Simulate a keyboard that pans and shrinks only the visual viewport.
    const keyboard = async (open) => {
      if (!mobile) return;
      await page.evaluate((open) => {
        const viewport = window.visualViewport;
        for (const [key, value] of Object.entries({ height: 248, offsetTop: 32 })) {
          if (open) Object.defineProperty(viewport, key, { configurable: true, value });
          else delete viewport[key];
        }
        viewport.dispatchEvent(new Event("resize"));
      }, open);
      await page.waitForFunction((open) => document.documentElement.hasAttribute("data-keyboard-open") === open, open);
    };
    const aboveKeyboard = async (locator) => {
      const box = await locator.boundingBox();
      assert.ok(box && box.height > 0 && box.y >= 32 && box.y + box.height <= 280, `${locator} above keyboard: ${JSON.stringify(box)}`);
      return box.y;
    };
    const browseFromWorkplace = async () => {
      await choose.click();
      await browse.click();
      await picker.waitFor();
    };
    const selectedId = () => page.evaluate(() =>
      document.querySelector("#session-sidebar-panel-sessions .session-tree-main[aria-current='true']")?.getAttribute("data-session-id") ?? null);
    const showSessions = async () => {
      const show = page.getByRole("button", { name: "Show sidebar", exact: true });
      if (await show.isVisible()) await show.click();
      await showSidebarSessions(page);
    };
    // The sidebar learns that a folder is gone from its worktree listing.
    const open = async (session) => {
      const listing = page.waitForResponse((response) => {
        const url = new URL(response.url());
        return url.pathname === "/api/worktrees" && url.searchParams.get("cwd") === session.cwd;
      }, { timeout: 90_000 });
      await Promise.all([
        listing,
        page.goto(`${base}/?session=${session.id}`, { waitUntil: "domcontentloaded" })
          .then(() => page.getByText(session.answer, { exact: true }).waitFor()),
      ]);
      await showSessions();
      await page.locator(`#session-sidebar-panel-sessions .session-tree-main[data-session-id="${session.id}"][aria-current="true"]`).waitFor();
    };
    const group = (root) => page.locator(`[data-row-key=${JSON.stringify(`group:${root}`)}]`);
    const groupNew = async (root) => {
      await group(root).hover();
      const button = group(root).getByRole("button", { name: /^New session in / });
      await button.click();
      return button;
    };
    const pickerSettled = async () => {
      await picker.waitFor();
      await picker.getByText("Loading directories…").waitFor({ state: "detached" });
      for (const deadline = Date.now() + 10_000; browsing > 0;) {
        assert.ok(Date.now() < deadline, "the picker's browse requests finish");
        await nextFrames();
      }
      await nextFrames();
    };
    const expectFocus = locator => locator.and(page.locator(":focus")).waitFor();
    // Cancel (its button, or Escape): the dialog goes, the session stays
    // selected, and focus goes back to `opener` (on a desktop: a phone's
    // sidebar may close over it).
    const cancelKeeps = async (session, opener, { key = false } = {}) => {
      const url = page.url();
      await pickerSettled();
      if (key) await page.keyboard.press("Escape");
      else await picker.getByRole("button", { name: "Cancel", exact: true }).click();
      await picker.waitFor({ state: "detached" });
      assert.equal(page.url(), url, "Cancel leaves the open session alone");
      await page.getByText(session.answer, { exact: true }).waitFor();
      assert.equal(await selectedId(), session.id);
      if (!mobile && opener) {
        await opener.and(page.locator(":focus")).waitFor();
      }
      assert.equal(await page.locator(".new-session-hero").count(), 0);
    };
    try {
      // A removed worktree whose repository is known: Continue offers the root.
      await open(fixture.worktree);
      await openWorkplace(fixture.worktree.root);
      const primary = chooser.getByRole("button", { name: /^Continue in / });
      await expectFocus(primary);
      await tiles.nth(3).waitFor();
      const roots = await tiles.evaluateAll(items => items.map(item => item.title));
      assert.equal(roots.length, 4);
      const [a, b, c, d] = await tiles.evaluateAll(items => items.map(item => item.getBoundingClientRect()));
      assert.ok(a.right <= b.left && a.bottom <= c.top && a.top === b.top && c.top === d.top && a.left === c.left && b.left === d.left);
      assert.equal(await scratch.innerText(), "Work outside a project");
      assert.match(await scratch.getAttribute("title"), /Files are saved separately and kept until deleted/);
      await chooser.screenshot({ path: join(artifacts, `workplace-${viewport.width}.png`) });
      for (const [key, target] of [
        ["ArrowDown", tiles.nth(0)], ["ArrowRight", tiles.nth(1)], ["ArrowDown", tiles.nth(3)],
        ["ArrowLeft", tiles.nth(2)], ["ArrowDown", choose],
      ]) {
        await page.keyboard.press(key);
        await expectFocus(target);
      }
      await page.keyboard.press("Enter");
      await search.waitFor();
      await expectFocus(search);
      const recent = await chooser.locator(".sidebar-workplace-projects button small").allTextContents();
      assert.deepEqual(roots, recent.slice(0, 4), "shortcuts follow the full list's recent project order");
      const repo = chooser.getByText(fixture.worktree.root, { exact: true });
      assert.equal(await repo.count(), 0, "the primary project is omitted from recents");
      await keyboard(true);
      const searchTop = mobile && await aboveKeyboard(search);
      await search.fill(fixture.worktree.root);
      await repo.waitFor();
      if (mobile) {
        assert.equal(await aboveKeyboard(search), searchTop);
        await aboveKeyboard(repo.locator(".."));
        await keyboard(false);
        assert.ok((await browse.boundingBox()).y > (await search.boundingBox()).y, "Browse returns below search");
      }
      await page.keyboard.press("ArrowDown");
      await expectFocus(repo.locator(".."));
      await page.keyboard.press("Escape");
      await search.and(page.locator(":placeholder-shown")).waitFor();
      await expectFocus(search);
      await page.keyboard.press("Escape");
      await expectFocus(choose);
      for (const target of [tiles.nth(3), tiles.nth(1), primary]) {
        await page.keyboard.press("ArrowUp");
        await expectFocus(target);
      }
      await page.keyboard.press("Enter");
      await page.waitForURL((url) => url.searchParams.get("cwd") === fixture.worktree.root);
      await page.locator(".new-session-hero").waitFor({ state: "visible" });
      assert.equal(await picker.count(), 0);

      // A removed plain project folder: New asks for a folder instead.
      await open(fixture.plain);
      await openWorkplace();
      await choose.click();
      await search.fill("no matching project here");
      await keyboard(true);
      if (mobile) await aboveKeyboard(chooser.locator('.sidebar-workplace-projects [role="status"]'));
      await search.press(tabToButton);
      await expectFocus(browse);
      await page.keyboard.press("Enter");
      await pickerSettled();
      const newDirectory = picker.getByRole("button", { name: "New directory", exact: true });
      if (mobile) {
        await keyboard(true);
        await aboveKeyboard(picker.locator("input.directory-picker-path"));
        await aboveKeyboard(newDirectory);
        await aboveKeyboard(picker.locator(".directory-picker-list"));
        await aboveKeyboard(picker.getByRole("button", { name: "Select this folder" }));
      }
      await newDirectory.click();
      const create = picker.getByRole("dialog", { name: "Create directory" });
      await create.waitFor();
      if (mobile) {
        await keyboard(true);
        await aboveKeyboard(create.getByRole("textbox"));
        await aboveKeyboard(create.getByRole("button", { name: "Create", exact: true }));
        await aboveKeyboard(create.getByRole("button", { name: "Cancel" }));
        await keyboard(false);
      }
      await page.keyboard.press("Escape");
      await picker.getByRole("dialog", { name: "Create directory" }).waitFor({ state: "detached" });
      await page.screenshot({ path: join(artifacts, `missing-cwd-new-session-${viewport.width}.png`) });
      await cancelKeeps(fixture.plain, browse);
      assert.equal(await search.inputValue(), "no matching project here");
      await page.keyboard.press("Escape");
      await search.and(page.locator(":placeholder-shown")).waitFor();
      await page.keyboard.press("Escape");
      await expectFocus(choose);
      await page.keyboard.press("Escape");
      await chooser.waitFor({ state: "hidden" });

      // The project's "+" in its group header does the same. Once the
      // pointer has left the group its "+" is hidden, so a click's Cancel
      // gives focus to the group's toggle, as the group's menu does.
      await showSessions();
      await groupNew(fixture.plain.cwd);
      await cancelKeeps(fixture.plain, mobile ? null : group(fixture.plain.cwd).locator("button.session-tree-group-toggle"));

      if (!mobile) {
        // Ctrl+Alt+N from the composer: focus comes back to it.
        const input = page.locator(".chat-input-textarea");
        await input.focus();
        await page.keyboard.press("Control+Alt+n");
        await chooser.waitFor();
        await page.keyboard.press("Escape");
        await chooser.waitFor({ state: "hidden" });
        await expectFocus(input);
      }

      // Another project's "+" starts in that project's root at once.
      await showSessions();
      await groupNew(fixture.worktree.root);
      await page.waitForURL((url) => url.searchParams.get("cwd") === fixture.worktree.root);
      await page.locator(".new-session-hero").waitFor({ state: "visible" });
      assert.equal(await picker.count(), 0);

      // A chosen folder gets the new session, in that folder's project.
      await open(fixture.plain);
      await openWorkplace();
      await browseFromWorkplace();
      await pickerSettled();
      await picker.locator("input.directory-picker-path").fill(fixture.chosen);
      await picker.getByRole("button", { name: "Select this folder", exact: true }).click();
      await picker.waitFor({ state: "detached" });
      await page.waitForURL((url) => url.searchParams.get("cwd") === fixture.chosen);
      await page.locator(".new-session-hero").waitFor({ state: "visible" });
      await page.locator(".new-session-context").getByText("chosen for new session").first().waitFor();
      assert.equal(await page.getByRole("alert").filter({ hasText: "Project folder not found" }).count(), 0);
      // The hero and URL already match. Continue closes the chooser only after validation.
      await showSessions();
      await openWorkplace(fixture.chosen);
      await chooser.getByRole("button", { name: /^Continue in / }).click();
      await chooser.waitFor({ state: "hidden" });
      await page.locator(".new-session-hero").waitFor({ state: "visible" });
      assert.equal(await picker.count(), 0);
      assert.equal(new URL(page.url()).searchParams.get("cwd"), fixture.chosen);

      // Some recent roots in this fixture have deliberately been removed.
      await showSessions();
      await openWorkplace(fixture.chosen);
      const root = (await tiles.evaluateAll(items => items.map(item => item.title))).find(path => existsSync(path));
      assert.ok(root, "a recent project exists on disk");
      await tiles.and(page.getByTitle(root, { exact: true })).click();
      await chooser.waitFor({ state: "hidden" });
      await page.waitForURL(url => url.searchParams.get("cwd") === root);
      await page.locator(".new-session-hero").waitFor();

      await showSessions();
      await openWorkplace(root);
      const workspace = page.waitForResponse(response =>
        new URL(response.url()).pathname === "/api/default-cwd" && response.request().method() === "POST");
      await scratch.click();
      const { cwd } = await (await workspace).json();
      assert.match(cwd, /workspaces[/\\]pi-web-[\da-f]{8}$/);
      await chooser.waitFor({ state: "hidden" });
      await page.waitForFunction(expected => {
        const open = JSON.parse(sessionStorage.getItem("pi-web:tab-open-session") || "null");
        return open?.kind === "new" && open.cwd === expected && !location.search;
      }, cwd);
      await page.locator(".new-session-hero").waitFor();

      await showSessions();
      await openWorkplace(cwd);
      await expectFocus(primary);
      assert.equal(await primary.locator("strong").innerText(), "Continue in the current temporary directory");
      assert.equal(await scratch.innerText(), "Create a new temporary directory");
      await primary.click();
      await chooser.waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => JSON.parse(sessionStorage.getItem("pi-web:tab-open-session")).cwd), cwd);

      assert.deepEqual(created, [], "no session was created");
      assert.deepEqual((await api("/api/sessions")).sessions.map((session) => session.id).sort(), initialIds);
      assert.deepEqual(errors, [], `Browser errors at width ${viewport.width}`);
      console.log(`PASS: ${viewport.width}px a new session asks for a folder when its folder is gone and no repository is known`);
    } catch (error) {
      await page.screenshot({ path: join(artifacts, `missing-cwd-new-session-${viewport.width}-failure.png`) }).catch(() => {});
      throw error;
    } finally {
      await context.close();
    }
  }
}
