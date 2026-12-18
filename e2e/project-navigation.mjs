// #1207: a project group's menu opens its fresh composer in another browser
// tab, using the same directory as + and leaving this tab's work alone.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { showSidebarFiles, showSidebarSessions } from "./sidebar.mjs";
import { filePanelFixture } from "./file-panel.mjs";
import { newTestContext, noteBrowserError } from "./browser.mjs";

/** Seed before the server starts: a real linked worktree and an empty project. */
export function createProjectNavigationFixtures({ agentDir, sessionDir, timestamp }) {
  const root = join(realpathSync(agentDir), "project-tabs");
  const worktree = join(realpathSync(agentDir), "project-tabs-worktrees", "tab #1 & 中文");
  const empty = join(realpathSync(agentDir), "empty project");
  const hooks = join(agentDir, "empty-hooks");
  const gitConfig = join(agentDir, "empty.gitconfig");
  for (const path of [root, empty, hooks]) mkdirSync(path, { recursive: true });
  writeFileSync(gitConfig, "");
  const git = (...args) => execFileSync("git", [
    "-C", root, "-c", `core.hooksPath=${hooks}`, "-c", "commit.gpgsign=false",
    "-c", "user.name=Pi Web E2E", "-c", "user.email=pi-web-test@example.invalid", ...args,
  ], { env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: gitConfig }, timeout: 10_000, stdio: "pipe" });
  git("init", "-q");
  git("commit", "--allow-empty", "-qm", "fixture");
  git("worktree", "add", "-b", "test/project-tab", worktree);
  const note = join(worktree, "project-note.html");
  writeFileSync(note, filePanelFixture);
  const id = "e2e-project-navigation";
  const entries = [
    { type: "session", version: 3, id, timestamp, cwd: worktree },
    { type: "message", id: "project-user", parentId: null, timestamp, message: { role: "user", content: "E2E project navigation" } },
    { type: "message", id: "project-answer", parentId: "project-user", timestamp, message: { role: "assistant", content: "E2E linked-worktree answer" } },
  ];
  writeFileSync(join(sessionDir, `2026-08-23T00-00-00-000Z_${id}.jsonl`), entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return { id, root, worktree, empty, note };
}

const projectGroup = (page, key) => page.locator(`[data-row-key=${JSON.stringify(`group:${key}`)}]`);

export async function showNavigationSessions(page) {
  const show = page.getByRole("button", { name: "Show sidebar", exact: true });
  if (await show.isVisible()) await show.click();
  await showSidebarSessions(page);
}

async function clickProjectNew(page, key) {
  const group = projectGroup(page, key);
  await group.hover();
  await group.getByRole("button", { name: /^New session in / }).click();
}

async function expectNewComposer(tab, cwd) {
  await tab.locator(".new-session-hero").waitFor({ state: "visible" });
  await tab.waitForFunction((expected) => {
    const open = JSON.parse(sessionStorage.getItem("pi-web:tab-open-session") || "null");
    return open?.kind === "new" && open.cwd === expected && new URLSearchParams(location.search).get("cwd") === expected;
  }, cwd);
  const url = new URL(tab.url());
  assert.deepEqual([...url.searchParams.entries()], [["cwd", cwd]]);
  assert.equal(url.hash, "");
  assert.equal(await tab.locator("#session-sidebar-panel-sessions .session-tree-main[aria-current='true']").count(), 0, "no remembered session selected");
  assert.equal(await tab.locator("textarea.chat-input-textarea").inputValue(), "");
}

export async function checkCoreProjectNavigation(page, fixture) {
  await page.locator(".sidebar-list-mode-select").selectOption("projects");
  // From another project, + targets the main checkout, not the seeded worktree.
  await clickProjectNew(page, fixture.root);
  await expectNewComposer(page, fixture.root);
  await page.waitForFunction((key) => document.querySelector('[data-row-key^="group:"]')?.dataset.rowKey === "group:" + key, fixture.root);
}

async function checkProjectFilter(page, fixture, other, mobile) {
  const files = page.locator("#session-sidebar-panel-files");
  const sessions = page.locator("#session-sidebar-panel-sessions");
  const filter = sessions.locator(".sidebar-search button.sidebar-project-filter");
  const search = sessions.locator("#session-search-input");
  const picker = files.locator(".project-picker-button.is-project");
  const checkout = (cwd) => files.getByTitle(`Worktree: ${cwd}`, { exact: true });
  const choose = (cwd) => page.getByRole("menuitemradio").and(page.getByTitle(cwd, { exact: true })).click();
  const pickProject = async (root) => {
    await showSidebarFiles(page);
    await picker.click();
    await choose(root);
    await picker.and(files.getByTitle(root, { exact: true })).waitFor();
    await showSidebarSessions(page);
    await filter.waitFor();
    assert.equal(await filter.getAttribute("aria-label"), `Clear project filter: ${basename(root)}`);
  };

  await showNavigationSessions(page);
  const original = projectGroup(page, other.projectKey);
  await original.waitFor();
  assert.equal(await filter.count(), 0, "following the initial session is not a project pick");
  const url = page.url();
  await pickProject(fixture.empty);
  await original.waitFor({ state: "hidden" });
  assert.equal(await sessions.locator(".session-tree-main").count(), 0);
  await sessions.getByRole("button", { name: "Show all sessions", exact: true }).click();
  await filter.waitFor({ state: "hidden" });
  await original.waitFor();

  await pickProject(fixture.root);
  const linked = sessions.locator(`.session-tree-main[data-session-id="${fixture.id}"]`);
  await linked.waitFor();
  assert.equal(await original.count(), 0, "only the picked project, including its linked worktree");
  await filter.click();
  await original.waitFor();
  assert.ok(await search.evaluate(input => document.activeElement === input));
  await showSidebarFiles(page);
  await checkout(fixture.root).click(); // Clearing the filter left Files on this project.
  await choose(fixture.worktree);
  await checkout(fixture.worktree).waitFor();
  await showSidebarSessions(page);
  assert.equal(await filter.count(), 0, "a worktree switch stays within the project");
  await original.waitFor();
  await showSidebarFiles(page);
  await files.locator(".sidebar-session-project").click();
  await picker.and(files.getByTitle(other.projectRoot, { exact: true })).waitFor();
  await showSidebarSessions(page);
  assert.equal(await filter.count(), 0, "returning to the chat's project does not filter sessions");

  const hit = sessions.getByRole("button").filter({ hasText: "E2E project navigation" });
  const outside = sessions.getByRole("button").filter({ hasText: "E2E offscreen collapse" });
  await search.fill("E2E");
  await outside.waitFor();
  await hit.waitFor();
  await pickProject(fixture.root);
  assert.equal(await search.inputValue(), "E2E");
  await hit.waitFor();
  await outside.waitFor({ state: "hidden" });
  await filter.click();
  await outside.waitFor();
  assert.equal(await search.inputValue(), "E2E");
  assert.equal(page.url(), url, "browsing projects did not change the chat");
  await pickProject(fixture.empty);
  await hit.waitFor({ state: "hidden" });
  await pickProject(fixture.root);
  await hit.click();
  await page.getByText("E2E linked-worktree answer", { exact: true }).waitFor();
  await showNavigationSessions(page);
  await outside.waitFor();
  assert.equal(await filter.count(), 0);
  assert.equal(await search.inputValue(), "E2E");

  // Recent mode uses individual rows rather than project groups. Reopening
  // the current session must clear the filter even without a URL change.
  await search.fill("");
  await sessions.locator(".sidebar-list-mode-select").selectOption("recent");
  await pickProject(fixture.empty);
  await pickProject(fixture.root);
  await linked.waitFor();
  assert.equal(await sessions.locator(".session-tree-main").count(), 1);
  await linked.click();
  await showNavigationSessions(page);
  await filter.waitFor({ state: "hidden" });
  await sessions.locator(".session-tree-main").nth(1).waitFor();
  await sessions.locator(".sidebar-list-mode-select").selectOption("projects");
  console.log(`PASS: ${mobile ? "mobile" : "desktop"} Files project filter, empty state, worktrees, follow, clear and open with search preserved`);
}

export async function checkProjectNavigation({ browser, base, artifacts, fixture, otherSessionId, api, post }) {
  const initialSessions = (await api("/api/sessions")).sessions;
  const initialIds = initialSessions.map((session) => session.id).sort();
  const current = initialSessions.find((session) => session.id === fixture.id);
  const other = initialSessions.find((session) => session.id === otherSessionId);
  assert.ok(current?.projectKey && other?.projectKey, "both projects have their server identity");
  assert.equal(current.projectRoot, fixture.root, "the linked worktree belongs to its main project");
  const empty = await post("/api/cwd/validate", { cwd: fixture.empty });
  const pin = { action: "pin-project", projectKey: empty.projectKey, root: empty.projectRoot };
  await post("/api/sessions/ui-state", { ...pin, pinned: true });
  try {
    for (const mobile of [false, true]) {
      const context = await newTestContext(browser, {
        viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
        locale: "en-US", hasTouch: mobile, isMobile: mobile,
      });
      await context.addInitScript(() => { if (window === window.top) localStorage.setItem("pi-web:sidebar-list-mode-v2", "projects"); });
      await context.tracing.start({ screenshots: true, snapshots: true });
      const errors = [];
      const forbidden = [];
      const forbiddenCommands = new Set(["prompt", "steer", "follow_up", "fork", "fork_branch", "clone", "new_session", "abort", "abort_bash"]);
      context.on("page", (page) => {
        page.on("pageerror", (error) => noteBrowserError(errors, error.message));
        page.on("response", (response) => {
          if (response.url().startsWith(base) && response.status() >= 500) errors.push(`${response.status()} ${response.url()}`);
        });
      });
      context.on("request", (request) => {
        const url = new URL(request.url());
        if (!url.href.startsWith(base)) return;
        if (url.pathname === "/api/agent/new" || /^\/api\/sessions\/[^/]+\/fork$/.test(url.pathname)) {
          forbidden.push(`${request.method()} ${url.pathname}`);
        } else if (request.method() === "POST" && /^\/api\/agent\/[^/]+$/.test(url.pathname)) {
          const type = request.postDataJSON()?.type;
          if (forbiddenCommands.has(type)) forbidden.push(type);
        }
      });
      const page = await context.newPage();
      page.setDefaultTimeout(30_000);
      const input = page.locator("textarea.chat-input-textarea");
      const group = (key) => projectGroup(page, key);
      const selected = (target) => target.locator("#session-sidebar-panel-sessions .session-tree-main[aria-current='true']");
      const showSessions = () => showNavigationSessions(page);
      const openMenu = async (key) => {
        await showSessions();
        const row = group(key);
        await row.hover();
        await row.locator("button[aria-haspopup='menu']").click();
        const menu = page.getByRole("menu");
        await menu.waitFor();
        const names = await menu.getByRole("menuitem").locator(".composer-popup-row-label").allTextContents();
        const at = names.indexOf("Open in new tab");
        assert.ok(at > 0, "the action is not the first item");
        assert.equal(names[at - 1], "Open in Files");
        return menu;
      };
      const openTab = async (key, keyboard = false) => {
        const menu = await openMenu(key);
        const [tab] = await Promise.all([
          context.waitForEvent("page", { timeout: 60_000 }),
          keyboard ? page.keyboard.press("t") : menu.getByRole("menuitem", { name: /^Open in new tab/ }).click(),
        ]);
        tab.setDefaultTimeout(30_000);
        await tab.waitForURL((url) => url.href !== "about:blank", { waitUntil: "domcontentloaded" });
        return tab;
      };
      const expectComposer = async (tab, cwd) => {
        await expectNewComposer(tab, cwd);
        assert.equal(await tab.evaluate(() => window.opener), null);
      };
      try {
        // Remember another project's session, then this project's. Neither
        // memory may override the new tab's explicit cwd (including reload).
        await page.goto(`${base}/?session=${otherSessionId}`, { waitUntil: "domcontentloaded" });
        await page.waitForFunction((id) => JSON.parse(sessionStorage.getItem("pi-web:tab-open-session") || "null")?.sessionId === id, otherSessionId);
        await checkProjectFilter(page, fixture, other, mobile);
        await page.goto(`${base}/?session=${fixture.id}`, { waitUntil: "domcontentloaded" });
        await page.getByText("E2E linked-worktree answer", { exact: true }).waitFor();
        await input.fill("Keep this source-tab draft");
        await showSessions();
        const expectOrder = async (...keys) => {
          await page.waitForFunction(expected => {
            const visible = Array.from(document.querySelectorAll('[data-row-key^="group:"]'), row => row.dataset.rowKey.slice(6));
            return expected.every((key, i) => visible[i] === key);
          }, keys);
        };
        await expectOrder(empty.projectKey, current.projectKey, other.projectKey);
        const sourceUrl = page.url();
        // New opens the workplace chooser. The Files switcher names the actual checkout,
        // and stays mounted even when the drawer or the mobile Files tab is hidden.
        const checkout = page.locator("#session-sidebar-panel-files").getByTitle(`Worktree: ${current.cwd}`, { exact: true });
        await checkout.waitFor({ state: "attached" });
        let fileFrame;
        let fileInstance;
        if (!mobile) {
          await showSidebarFiles(page);
          await page.getByTitle(fixture.note.replace(/\\/g, "/"), { exact: true }).click();
          const iframe = page.locator("#file-panel iframe:visible");
          await iframe.waitFor();
          fileFrame = await (await iframe.elementHandle()).contentFrame();
          await fileFrame.locator("#notes").fill("Keep this file preview");
          fileInstance = await fileFrame.evaluate(() => window.previewInstance);
          await showSessions();
        }
        for (const [key, cwd, label] of [
          [current.projectKey, current.cwd, "current worktree"],
          [other.projectKey, other.projectRoot, "other project"],
          [empty.projectKey, empty.cwd, "pinned project without sessions"],
        ]) {
          const expanded = await group(key).locator(".session-tree-group-toggle").getAttribute("aria-expanded");
          const tab = await openTab(key, !mobile && key === current.projectKey);
          await expectComposer(tab, cwd);
          await tab.reload({ waitUntil: "domcontentloaded" });
          await expectComposer(tab, cwd);
          await tab.close();
          await page.bringToFront();
          assert.equal(page.url(), sourceUrl);
          assert.equal(await selected(page).getAttribute("data-session-id"), fixture.id);
          assert.equal(await input.inputValue(), "Keep this source-tab draft");
          assert.equal(await checkout.count(), 1, "the source tab still uses its linked worktree");
          assert.equal(await group(key).locator(".session-tree-group-toggle").getAttribute("aria-expanded"), expanded);
          if (!mobile) {
            await page.locator("#file-panel.right-panel-open iframe:visible").waitFor();
            assert.equal(await fileFrame.evaluate(() => window.previewInstance), fileInstance, "the file preview was not remounted");
            assert.equal(await fileFrame.locator("#notes").inputValue(), "Keep this file preview");
          }
          console.log(`PASS: ${mobile ? "mobile" : "desktop"} project Open in new tab: ${label}, reload, source context preserved`);
        }
        if (mobile) {
          // A gone directory stays an explicit failed destination; it must
          // not turn into another project/session or recreate the directory.
          // Named once, then forgotten: the address drops its `cwd` so a
          // reload does not ask again (#1879).
          rmSync(fixture.empty, { recursive: true });
          const tab = await openTab(empty.projectKey);
          await tab.getByText(`Directory does not exist: ${empty.cwd}`, { exact: true }).waitFor();
          await tab.waitForURL((url) => !url.searchParams.has("cwd"));
          assert.equal(await selected(tab).count(), 0);
          await tab.close();
          console.log("PASS: an unavailable project's new tab shows the validation error once, not another session");
        }
        // + still means New here, not another tab, and chooses the same worktree.
        await showSessions();
        await clickProjectNew(page, current.projectKey);
        await page.locator(".new-session-hero").waitFor({ state: "visible" });
        await page.waitForURL((url) => url.searchParams.get("cwd") === current.cwd);
        if (!mobile) {
          const toggle = group(other.projectKey).locator(".session-tree-group-toggle");
          if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
          await expectOrder(empty.projectKey, current.projectKey, other.projectKey);
          const previous = page.locator(`button.session-tree-main[data-session-id="${otherSessionId}"]`);
          const more = page.locator(`[data-row-key=${JSON.stringify(`more:${other.projectKey}`)}] [data-more-action="more"]`);
          await previous.or(more).first().waitFor();
          if (!await previous.isVisible()) await more.click();
          await previous.click();
          await expectOrder(empty.projectKey, other.projectKey, current.projectKey);
          assert.equal(await selected(page).getAttribute("data-session-id"), otherSessionId);
          assert.ok(await previous.evaluate(button => {
            const rect = button.getBoundingClientRect();
            return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
          }), "the reordered session stays in view without scrolling the test to it");
          await page.reload({ waitUntil: "domcontentloaded" });
          await expectOrder(empty.projectKey, other.projectKey, current.projectKey);
        }
        assert.equal(context.pages().length, 1);
        assert.deepEqual(forbidden, [], "no session created, copied, prompted or stopped");
        assert.deepEqual((await api("/api/sessions")).sessions.map((session) => session.id).sort(), initialIds);
        assert.deepEqual(errors, []);
        console.log(`PASS: ${mobile ? "mobile" : "desktop"} project + stays in this tab; no session mutation while opening projects`);
        await context.tracing.stop();
      } catch (error) {
        await page.screenshot({ path: join(artifacts, `project-navigation-${mobile ? "mobile" : "desktop"}-failure.png`) }).catch(() => {});
        await context.tracing.stop({ path: join(artifacts, "project-navigation-trace.zip") }).catch(() => {});
        throw error;
      } finally {
        await context.close();
      }
    }
  } finally {
    await post("/api/sessions/ui-state", { ...pin, pinned: false });
  }
}
