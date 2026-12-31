// Adapted from @Nuctori's script-style CI/E2E fixtures in PR #617 (issue #599).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { selectE2ePlan } from "./suites.mjs";
import { launchBrowser, newTestContext, noteBrowserError } from "./browser.mjs";
import { checkCoreFile, checkFilePanel, checkLargeHtmlStorage, filePanelFixture, largeStorageFixture } from "./file-panel.mjs";
import { checkFileRowMenu, checkFileRowRevert, checkFileRowRevertDelete, checkFileRowRevertFolder } from "./file-row-menu.mjs";
import { checkExtensionDialogSizing, checkExtensionDialogs, extensionSource, cardModuleSource } from "./extension-dialog.mjs";
import { suggestionExtensionSource } from "./editor-suggestion.mjs";
import { checkCoreAppearance, checkChatAppearance } from "./chat-appearance.mjs";
import { checkComposerFastTyping, checkComposerFocus } from "./composer-focus.mjs";
import { checkCodeBackground } from "./code-background.mjs";
import { checkStreamingMetrics } from "./streaming-metrics.mjs";
import { checkToolRunIndentation } from "./tool-run.mjs";
import { checkTurnChanges } from "./turn-file-changes.mjs";
import { checkPreviewSelectAll } from "./preview-select-all.mjs";
import { checkModelDiscovery } from "./model-discovery.mjs";
import { checkSkillSearchKeyboard } from "./skill-search-keyboard.mjs";
import { checkModelOrder } from "./model-order.mjs";
import { checkModelContext } from "./model-context.mjs";
import { checkModelSelector } from "./model-selector.mjs";
import { checkFilesPlacement, showSidebarSessions } from "./sidebar.mjs";
import { checkCoreNavigation, checkSessionNavigation } from "./session-navigation.mjs";
import { checkFoldingRowsLeavesTheViewStill } from "./offscreen-rows.mjs";
import { checkOffscreenCollapse } from "./offscreen-collapse.mjs";
import { checkProjectNavigation, createProjectNavigationFixtures } from "./project-navigation.mjs";
import { checkDirectoryPicker, createDirectoryPickerFixtures } from "./directory-picker.mjs";
import { checkMissingCwdFork, createMissingCwdForkFixtures } from "./missing-cwd-fork.mjs";
import { checkMissingCwdLink, createMissingCwdLinkFixtures } from "./missing-cwd-link.mjs";
import { checkMissingCwdNewSession, createMissingCwdNewSessionFixtures } from "./missing-cwd-new-session.mjs";
import { checkCopyToProject } from "./copy-to-project.mjs";
import { checkToolbar, toolbarUsage } from "./toolbar.mjs";

async function checkHeadingActions(page) {
  const heading = page.locator(".chat-heading");
  const menu = heading.locator('.chat-heading-popover[role="menu"]');
  const branches = menu.getByRole("menuitem", { name: "Branches", exact: true });
  await heading.locator(".chat-session-info").waitFor();
  const more = heading.locator(".chat-heading-actions > button, [data-mobile-toolbar-more]");
  const buttons = heading.locator(".chat-heading-actions > button, [data-top-bar-group] > button, [data-mobile-toolbar] > button");
  const positions = () => buttons.evaluateAll(nodes => nodes.map(node => {
    const { x, y } = node.getBoundingClientRect();
    return [x, y, getComputedStyle(node).visibility];
  }));
  const closed = await positions();
  assert.equal(closed.length, 3, "More, session usage and Activity are all available on desktop and phone");
  for (const expanded of [true, false]) {
    await more.click();
    assert.equal(await more.getAttribute("aria-expanded"), String(expanded));
    await menu.waitFor({ state: expanded ? "visible" : "hidden" });
    if (expanded) await branches.waitFor();
    assert.deepEqual(await positions(), closed, "More, session usage and Activity stay in place");
  }
  await more.click();
  await branches.click();
  await heading.getByText("Inactive branch answer", { exact: true }).waitFor();
}

async function clickSessionRow(page, title) {
  await showSidebarSessions(page);
  const row = page.locator("#session-sidebar-panel-sessions .session-tree-session").filter({
    has: page.getByText(title, { exact: true }),
  });
  await row.locator(".session-tree-main").click();
}

async function checkReadingPosition(page) {
  const selectSession = async (title, entryId) => {
    await clickSessionRow(page, title);
    await page.locator(`[data-entry-id="${entryId}"]:not([data-message-role])`).waitFor({ state: "visible" });
  };
  const readingOffset = (target) => target.evaluate((element) => (
    element.getBoundingClientRect().top - element.closest(".overflow-y-auto").getBoundingClientRect().top
  ));
  // The offsets below are pixels, so a comparison between two of them only means
  // something against a window that has stopped growing. The session this reads is
  // sized so one gesture to the sentinel loads all of it: ChatWindow renders the
  // sentinel while rows are hidden or the server has older entries, so "the sentinel is
  // gone" says the rows are final — a state, not a layout that happens to have gone
  // quiet, which is what measuring this against the long session could not establish.
  const positionForReading = async (target) => {
    await target.evaluate((element) => {
      const scroll = element.closest(".overflow-y-auto");
      // A quarter down from the scroller's top: far enough that the row is not clipped by
      // the header, and taken from the box rather than from a number.
      scroll.scrollTop += element.getBoundingClientRect().top - scroll.getBoundingClientRect().top
        - scroll.clientHeight / 4;
    });
    return readingOffset(target);
  };
  await selectSession(restoreText(0), "s98");
  const loadEarlier = page.getByText("Scroll up to load earlier messages", { exact: true });
  await loadEarlier.evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
  await loadEarlier.waitFor({ state: "detached" });
  await page.evaluate(() => document.fonts.ready);
  const olderMessage = page.locator("[data-entry-id='s80']");
  const olderOffset = await positionForReading(olderMessage);
  await selectSession("Render **E2E markdown**", "user");
  await selectSession(restoreText(0), "s80");
  const back = await readingOffset(olderMessage);
  // Within one row of where it was: the anchor's own height is the tolerance, so a row that
  // grows with its text does not make this fail for being taller.
  const rowHeight = await olderMessage.evaluate((element) => element.getBoundingClientRect().height);
  assert.ok(Math.abs(back - olderOffset) < rowHeight,
    `Returning to older history must restore its reading offset (${Math.round(back)}px from the top, was ${Math.round(olderOffset)}px)`);
}

async function checkToolDisclosure(page) {
  const details = page.getByRole("button", { name: /^Process details/ });
  await details.first().waitFor();
  for (const group of await details.all()) await group.click();
  const command = page.getByRole("button", { name: "echo E2E tool output", exact: true });
  const output = page.getByText("E2E tool output", { exact: true });
  await command.click();
  await output.waitFor();
  await command.click();
  await output.waitFor({ state: "hidden" });
}

async function checkLiveStop(page) {
  const input = page.locator(".chat-input-textarea");
  await input.fill("!bash stream.sh");
  await input.press("Control+Enter");
  await page.locator(".chat-content pre").getByText("live output", { exact: true }).waitFor();
  const stop = page.getByRole("button", { name: "Stop agent", exact: true });
  await stop.click();
  await stop.waitFor({ state: "hidden" });
  await page.locator('[data-tool-state="error"]').filter({ hasText: "stream.sh" }).waitFor();
  assert.equal(await input.inputValue(), "");
}

const started = performance.now();
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const { findVinextCli } = require("../bin/vinext-cli.cjs");
const mode = process.env.E2E_SERVER_MODE || "dev";
const plan = selectE2ePlan({ suite: process.env.E2E_SUITE, viewport: process.env.E2E_VIEWPORT });
const core = plan.suites.has("core");
const interactions = plan.suites.has("interactions");
assert.ok(mode === "dev" || mode === "start", "E2E_SERVER_MODE must be dev or start");
assert.ok(mode !== "dev" || !existsSync(join(root, ".vinext/dev/lock.json")), "Use a checkout without an active dev server");
const artifacts = join(root, "test-results/e2e");
// Emptied first. A CI runner's workspace can carry the previous job's files, and then the
// `e2e-failure` artifact uploaded on a failure is the other run's: on 2026-10-20 the bundle of
// run 39385062975 held a `server.log`, a `trace.zip` and screenshots from a server on another
// port whose browser had gone quiet five minutes before that job even started, while the
// timeout it was collected for named the port this run chose. A failure has to carry its own
// evidence, so nothing older than this process may sit in the directory the artifact uploads.
rmSync(artifacts, { recursive: true, force: true });
mkdirSync(artifacts, { recursive: true });
const agentDir = mkdtempSync(join(tmpdir(), "pi-web-e2e-"));
const project = join(agentDir, "project");
const sessionDir = join(agentDir, "sessions", "e2e");
mkdirSync(project);
const previewFile = join(project, "preview.html");
const coreFile = join(project, "core.txt");
if (core) writeFileSync(coreFile, "original note\n");
writeFileSync(previewFile, filePanelFixture);
// A directory of its own for the file-row menu (e2e/file-row-menu.mjs): a folder row has
// nothing to download, and the fixture project would otherwise hold one file and no folders.
const nestedDir = join(project, "nested");
mkdirSync(nestedDir, { recursive: true });
// Put the nested file below a full viewport, without requiring empty tree space to create a sibling.
if (plan.suites.has("interactions")) {
  for (let i = 0; i < 20; i++) writeFileSync(join(nestedDir, `entry-${i}.txt`), "");
}
writeFileSync(join(nestedDir, "inner.html"), "<!doctype html><html><body>nested</body></html>\n");
// A repository of its own for the row's Revert (e2e/file-row-menu.mjs): one commit, then one
// tracked file left modified. Deliberately not `project` — a repository there would put a
// Revert item on every row, and the menu above counts the rows that have none.
const gitProject = join(agentDir, "git-project");
const trackedFile = join(gitProject, "tracked.txt");
const committedText = "committed by the fixture\n";
mkdirSync(gitProject, { recursive: true });
writeFileSync(trackedFile, committedText);
const fixtureGit = (...args) => execFileSync("git", ["-C", gitProject, ...args], { stdio: "ignore" });
fixtureGit("init", "-q");
for (const [key, value] of [
  ["user.name", "e2e"],
  ["user.email", "e2e@example.invalid"],
  ["core.autocrlf", "false"],
]) fixtureGit("config", "--local", key, value);
fixtureGit("add", "--", "tracked.txt");
fixtureGit("commit", "-qm", "seed");
const editedText = "edited in the working tree, never committed\n";
writeFileSync(trackedFile, editedText);
// A folder of its own for the folder row's undo: one tracked file left modified and
// one untracked file, so the folder's question has both kinds to count. And a file
// Git never held, for the row's delete: one untracked, one staged for the first time.
const bundleDir = join(gitProject, "bundle");
const bundleFile = join(bundleDir, "kept.txt");
const bundleFresh = join(bundleDir, "fresh.txt");
const bundleCommitted = "committed under the fixture folder\n";
const scratchFile = join(gitProject, "scratch.txt");
const stagedNewFile = join(gitProject, "staged-new.txt");
mkdirSync(bundleDir, { recursive: true });
writeFileSync(bundleFile, bundleCommitted);
fixtureGit("add", "--", "bundle/kept.txt");
fixtureGit("commit", "-qm", "folder");
writeFileSync(bundleFile, `${bundleCommitted}edited under the folder\n`);
writeFileSync(bundleFresh, "never committed\n");
writeFileSync(scratchFile, "not tracked by Git\n");
writeFileSync(stagedNewFile, "staged but never committed\n");
fixtureGit("add", "--", "staged-new.txt");
const largeStorageFile = join(project, "large-storage.html");
writeFileSync(largeStorageFile, largeStorageFixture);
mkdirSync(sessionDir, { recursive: true });
const timestamp = "2026-08-23T00:00:00.000Z";
const LONG = "e2e-long-session";
const BRANCH = "e2e-branch-session";
const RICH = "e2e-rich-session";
const COMPACTED = "e2e-compacted-session";
const REVERT = "e2e-git-revert-session";
const TURN_CHANGES = "e2e-turn-changes-session";
const READ_SESSION = "e2e-read-snapshot-session";
const CODE_BACKGROUND = "e2e-code-background";
const NAVIGATION_A = "e2e-navigation-a";
const NAVIGATION_B = "e2e-navigation-b";
const RESTORE = "e2e-scroll-restore-session";
const text = (i) => `E2E message ${String(i).padStart(4, "0")}`;
const restoreText = (i) => `E2E scroll restore ${String(i).padStart(4, "0")}`;

function message(id, parentId, role, content) {
  return { type: "message", id, parentId, timestamp, message: { role, content } };
}

function writeSession(id, entries, cwd = project) {
  const header = { type: "session", version: 3, id, timestamp, cwd };
  writeFileSync(join(sessionDir, `2026-08-23T00-00-00-000Z_${id}.jsonl`),
    [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
}

let server;
let serverExited;
let browser;
let page;
let context;
let serverError;
const serverLog = createWriteStream(join(artifacts, "server.log"));
const interrupt = () => {
  process.exitCode = 1;
  server?.kill("SIGTERM");
  void browser?.close().catch(() => {});
};
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);

try {
  // Seed before startup so the first catalogue scan sees every fixture.
  // One available model, as a user who has signed in has: with none, a fresh
  // composer gives way to the provider list (`ModelOnboarding`). No check sends a
  // prompt to it, and its URL answers nothing.
  writeFileSync(join(agentDir, "models.json"), JSON.stringify({
    providers: {
      e2e: { baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "e2e", models: [{ id: "e2e-model", name: "E2E Model" }] },
    },
  }));
  mkdirSync(join(agentDir, "extensions"));
  writeFileSync(join(agentDir, "extensions", "e2e-dialog.js"), extensionSource);
  writeFileSync(join(agentDir, "extensions", "e2e-suggestion.js"), suggestionExtensionSource);
  mkdirSync(join(agentDir, "extensions", "e2e-web"));
  writeFileSync(join(agentDir, "extensions", "e2e-web", "card.js"), cardModuleSource);
  // Eight calls in one turn, no two of the same family in a row (so none of them
  // merges into a `bash ×N` run) with tall results: every card of the process
  // details folds away once it leaves the screen (e2e/offscreen-collapse.mjs).
  // A folder of its own, for the same reason as the folders above: a project group
  // lists six of its sessions and hides the rest behind "Show more", so a seventh
  // one here would take the scroll-restore row below out of the page, where the
  // check that clicks a row by its title could never reach it.
  const COLLAPSE = "e2e-offscreen-collapse-session";
  const collapseDir = join(agentDir, "collapse");
  mkdirSync(collapseDir, { recursive: true });
  const collapseEntries = [message("root", null, "user", "E2E offscreen collapse")];
  for (let i = 0; i < 8; i++) {
    const shell = i % 2 === 0;
    const call = message(`call${i}`, collapseEntries.at(-1).id, "assistant", [{
      type: "toolCall",
      id: `c${i}`,
      name: shell ? "bash" : "grep",
      arguments: shell ? { command: `echo step${i}` } : { pattern: `step${i}` },
    }]);
    collapseEntries.push(call);
    const result = message(`result${i}`, `call${i}`, "toolResult", [{
      type: "text",
      text: Array.from({ length: 14 }, (_, line) => `step${i} output line ${line}`).join("\n"),
    }]);
    Object.assign(result.message, { toolCallId: `c${i}`, toolName: shell ? "bash" : "grep", isError: false });
    collapseEntries.push(result);
  }
  collapseEntries.push(message("answer", "result7", "assistant", "E2E offscreen collapse answer"));
  writeSession(COLLAPSE, collapseEntries, collapseDir);
  const longEntries = Array.from({ length: 5000 }, (_, i) =>
    message(`e${i}`, i ? `e${i - 1}` : null, i % 2 ? "assistant" : "user", text(i)));
  longEntries.splice(1, 0, message("alternate", "e0", "user", "E2E alternate history branch"));
  writeSession(LONG, longEntries);
  const branchEntries = [
    message("root", null, "user", "Branch root"),
    message("old", "root", "assistant", "Inactive branch answer"),
    message("new", "root", "assistant", "Active branch answer"),
  ];
  const toolbarEntries = structuredClone(branchEntries);
  toolbarEntries.at(-1).message.usage = toolbarUsage;
  writeSession(BRANCH, toolbarEntries);
  const toolResult = message("result", "call", "toolResult", [{ type: "text", text: "E2E tool output" }]);
  Object.assign(toolResult.message, { toolCallId: "t1", toolName: "bash", isError: false });
  const richEntries = [
    message("user", null, "user", "Render **E2E markdown**"),
    message("call", "user", "assistant", [
      { type: "thinking", thinking: "" },
      { type: "thinking", thinking: "E2E intermediate reasoning\nIntermediate thinking details." },
      { type: "text", text: "E2E process paragraph.\n\n".repeat(20) },
      { type: "toolCall", id: "t1", name: "bash", arguments: { command: "echo E2E tool output" } },
    ]),
    toolResult,
    message("answer", "result", "assistant", [
      { type: "thinking", thinking: "" },
      { type: "thinking", thinking: "E2E follow-up reasoning\nFollow-up thinking details." },
      { type: "text", text: "E2E process note" },
      { type: "thinking", thinking: "E2E final reasoning\nFinal thinking details." },
      { type: "text", text:
        "E2E final answer\n```js\nconsole.log('E2E code');\n```\n\n"
        + "| Kind | " + "Long headings should wrap without stretching the table. ".repeat(8) + " |\n| --- | --- |\n"
        + "| Text | " + "Long sentences should wrap while wide tables keep their natural column widths. ".repeat(8) + " |\n"
        + "| 中文 | " + "表格中的长句应该自然换行，多列表格仍然可以横向滚动。".repeat(12) + " |\n"
        + "| URL | https://example.invalid/" + "long-path-segment".repeat(24) + " |\n"
        + "| Code | `" + "long_identifier_".repeat(24) + "` |\n\n"
        + "| " + Array.from({ length: 8 }, (_, i) => `Column ${i + 1}`).join(" | ") + " |\n"
        + "| " + Array(8).fill("---").join(" | ") + " |\n"
        + "| " + Array.from({ length: 8 }, (_, i) => `release-20260901-${String(i + 1).padStart(6, "0")}`).join(" | ") + " |\n\n"
        + "E2E answer paragraph.\n\n".repeat(20)
        + "## E2E reading position\n\n"
        + "E2E answer paragraph.\n\n".repeat(20),
      },
    ]),
  ];
  Object.assign(richEntries.at(-1).message, { provider: "test", model: "E2E Model" });
  writeSession(RICH, richEntries);
  // Running an extension starts a resident agent and appends messages. Never let a
  // later viewport inherit its model state or match the previous dialog's result.
  const extensionIds = [];
  if (core || interactions) {
    const dir = join(agentDir, "extension-dialogs");
    mkdirSync(dir);
    // A local producer stays alive until Stop. The time limit only bounds a broken run.
    if (core) writeFileSync(join(dir, "stream.sh"), "echo 'live output'\nexec sleep 30\n");
    for (const { width } of plan.viewports) {
      const id = `e2e-extension-${width}`;
      extensionIds.push(id);
      const ready = message("ready", "user", "assistant", "Ready for extension commands");
      Object.assign(ready.message, { provider: "test", model: "E2E Model" });
      writeSession(id, [message("user", null, "user", `Extension dialogs at ${width}px`), ready], dir);
    }
  }
  const codeBackgroundEntries = [
    message("user", null, "user", "E2E code background"),
    message("answer", "user", "assistant", [{ type: "text", text:
      "```js\nconst x = 1;\n```\n\n```mermaid\ngraph TD\n A --> B\n```",
    }]),
  ];
  writeSession(CODE_BACKGROUND, codeBackgroundEntries);
  // Switching between two rows must not depend on which other fixture sessions
  // fit inside a project's six-row collapsed list.
  const navigationDir = join(agentDir, "navigation");
  mkdirSync(navigationDir);
  writeSession(NAVIGATION_A, branchEntries, navigationDir);
  writeSession(NAVIGATION_B, codeBackgroundEntries, navigationDir);
  // The default page is 50 *visible* messages (user / assistant / compaction).
  // toolResults ride along free after #810, so 48 tool-call assistants + the
  // final answer + the divider fill that window; the user prompt is the 51st
  // visible entry and must stay outside the first page.
  const compactedEntries = [
    message("user", null, "user", "E2E prompt outside the compacted page"),
    { type: "compaction", id: "compact", parentId: "user", timestamp, summary: "E2E compaction anchor", firstKeptEntryId: "user", tokensBefore: 100 },
  ];
  for (let i = 0; i < 48; i++) {
    compactedEntries.push(message(`call${i}`, compactedEntries.at(-1).id, "assistant", [
      { type: "toolCall", id: `t${i}`, name: "bash", arguments: { command: i === 0 ? "echo step0 | cat" : `echo step${i}` } },
    ]));
    const result = message(`result${i}`, `call${i}`, "toolResult", [{ type: "text", text: `step${i}` }]);
    Object.assign(result.message, { toolCallId: `t${i}`, toolName: "bash", isError: false });
    compactedEntries.push(result);
  }
  compactedEntries.push(message("answer", "result47", "assistant", [{ type: "text", text:
    "E2E compacted answer paragraph.\n\n".repeat(20)
    + "## E2E compacted heading\n\n"
    + "E2E compacted answer paragraph.\n\n".repeat(20),
  }]));
  // pi writes usage on every assistant message, and reads it for the context use
  // after a compaction once the session has a model.
  for (const entry of compactedEntries) {
    if (entry.message?.role !== "assistant") continue;
    entry.message.usage = {
      input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
  }
  writeSession(COMPACTED, compactedEntries);
  // Sized for the reading-position check below: the window opens with the last 50 messages
  // and the page above them is 49 more, so the single gesture that check makes loads the
  // whole session and the sentinel goes away. The pixel offsets it compares are only
  // meaningful once nothing is left to hide or to fetch, and this is the session that
  // reaches that state from one gesture.
  writeSession(RESTORE, Array.from({ length: 99 }, (_, i) =>
    message(`s${i}`, i ? `s${i - 1}` : null, i % 2 ? "assistant" : "user", restoreText(i))));
  // A session whose cwd is the repository above, so the sidebar's files are that working tree.
  writeSession(REVERT, [
    message("root", null, "user", "E2E revert root"),
    message("reply", "root", "assistant", "E2E revert reply"),
  ], gitProject);
  // The turn's own change, as its edit call reported it. The file on disk holds a
  // later line no turn wrote, so a panel showing the file instead of the diff is
  // caught by what is on screen (e2e/turn-file-changes.mjs).
  const turnChangesFile = join(project, "turn-changes.txt");
  writeFileSync(turnChangesFile, "E2E first line\nE2E turn line\nE2E last line\n");
  const turnChangesCall = message("edit", "root", "assistant", [
    { type: "toolCall", id: "t1", name: "edit", arguments: { file_path: turnChangesFile, old_string: "E2E last line", new_string: "E2E turn line" } },
  ]);
  const turnChangesResult = message("edit-result", "edit", "toolResult", [{ type: "text", text: "Successfully replaced 1 block(s)" }]);
  Object.assign(turnChangesResult.message, { toolCallId: "t1", toolName: "edit", isError: false });
  turnChangesResult.message.details = { patch: [
    "--- turn-changes.txt",
    "+++ turn-changes.txt",
    "@@ -1,3 +1,3 @@",
    " E2E first line",
    "-E2E last line",
    "+E2E turn line",
    " E2E last line",
  ""].join("\n") };
  writeSession(TURN_CHANGES, [
    message("root", null, "user", "E2E turn changes root"),
    turnChangesCall,
    turnChangesResult,
    message("answer", "edit-result", "assistant", "E2E turn changes answer"),
  ]);
  writeFileSync(turnChangesFile, "E2E first line\nE2E turn line\nE2E last line\na line no turn here wrote\n");
  // A second turn of the same session, whose `write` rewrote another file whole:
  // no diff can be drawn for it, so the panel shows the file the turn wrote.
  const turnWriteFile = join(project, "turn-written.txt");
  writeFileSync(turnWriteFile, "a line no turn here wrote\n");
  const turnWriteCall = message("write", "root2", "assistant", [
    { type: "toolCall", id: "t2", name: "write", arguments: { path: turnWriteFile, content: "E2E written head\nE2E written tail\n" } },
  ]);
  const turnWriteResult = message("write-result", "write", "toolResult", [{ type: "text", text: "Successfully wrote to turn-written.txt" }]);
  Object.assign(turnWriteResult.message, { toolCallId: "t2", toolName: "write", isError: false });
  writeSession(TURN_CHANGES, [
    message("root", null, "user", "E2E turn changes root"),
    turnChangesCall,
    turnChangesResult,
    message("answer", "edit-result", "assistant", "E2E turn changes answer"),
    message("root2", "answer", "user", "E2E turn changes second prompt"),
    turnWriteCall,
    turnWriteResult,
    message("answer2", "write-result", "assistant", "E2E turn changes second answer"),
  ]);
  writeFileSync(turnWriteFile, "E2E written head\nE2E written tail\na line no turn here wrote\n");
  // One read call whose result opens in the preview panel as its snapshot.
  const readSampleFile = join(project, "read-sample.txt");
  writeFileSync(readSampleFile, "E2E read alpha\nE2E read beta\nE2E read gamma\n");
  const readCall = message("read", "root", "assistant", [
    { type: "toolCall", id: "r1", name: "read", arguments: { path: readSampleFile } },
  ]);
  const readResult = message("read-result", "read", "toolResult", [{ type: "text", text: "E2E read alpha\nE2E read beta\nE2E read gamma" }]);
  Object.assign(readResult.message, { toolCallId: "r1", toolName: "read", isError: false });
  writeSession(READ_SESSION, [
    message("root", null, "user", "E2E read snapshot root"),
    readCall,
    readResult,
    message("answer", "read-result", "assistant", "E2E read snapshot answer"),
  ]);

  const projectNavigation = createProjectNavigationFixtures({ agentDir, sessionDir, timestamp });
  const directoryPicker = createDirectoryPickerFixtures(agentDir);
  const missingCwdFork = createMissingCwdForkFixtures({ agentDir, sessionDir, timestamp });
  const missingCwdLink = createMissingCwdLinkFixtures({ agentDir, sessionDir, timestamp });
  const missingCwdNewSession = createMissingCwdNewSessionFixtures({ agentDir, sessionDir, timestamp });

  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  const base = `http://127.0.0.1:${port}`;
  const vinextCli = findVinextCli(root);
  assert.ok(vinextCli, "vinext is not installed in this checkout");
  // `vinext dev` proxies to the project's Vite CLI, whose flags differ from
  // `vinext start`'s. Both are spawned through the vinext entry rather than a
  // .bin symlink, which may not exist when installed from a tarball.
  const serverArgs = mode === "dev"
    ? ["dev", "--host", "127.0.0.1", "--port", String(port)]
    : ["start", "-H", "127.0.0.1", "-p", String(port)];
  server = spawn(process.execPath, [vinextCli, ...serverArgs], {
    cwd: root,
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_WEB_PASSWORD: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.once("error", (error) => { serverError = error; });
  serverExited = once(server, "exit");
  server.stdout.pipe(serverLog, { end: false });
  server.stderr.pipe(serverLog, { end: false });

  async function api(path, status = 200) {
    const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(30_000) });
    assert.equal(response.status, status, path);
    return response.json();
  }

  async function deleteSession(id) {
    const response = await fetch(`${base}/api/sessions/${encodeURIComponent(id)}`, { method: "DELETE", signal: AbortSignal.timeout(30_000) });
    assert.ok(response.ok, `DELETE session ${id} -> ${response.status}`);
  }

  async function post(path, body) {
    const response = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    assert.ok(response.ok, `POST ${path} -> ${response.status}`);
    return response.json();
  }

  const deadline = Date.now() + 120_000;
  while (true) {
    if (serverError) throw serverError;
    assert.equal(server.exitCode, null, "Server exited before readiness; see server.log");
    const response = await fetch(`${base}/api/sessions`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
    if (response?.ok) {
      const { sessions } = await response.json();
      assert.deepEqual(sessions.map((session) => session.id).sort(), [...extensionIds, LONG, BRANCH, RICH, COMPACTED, CODE_BACKGROUND, NAVIGATION_A, NAVIGATION_B, REVERT, RESTORE, TURN_CHANGES, READ_SESSION, COLLAPSE, projectNavigation.id, missingCwdFork.id, missingCwdFork.worktreeId, missingCwdFork.repoChatId, ...missingCwdLink.ids, ...missingCwdNewSession.ids].sort());
      break;
    }
    assert.ok(Date.now() < deadline, "Server readiness timed out; see server.log");
    await delay(250);
  }

  browser = await launchBrowser();
  for (const viewport of plan.viewports) {
    // acceptDownloads for the file row's Download item (e2e/file-row-menu.mjs); nothing else
    // in the suite downloads, so accepting is inert for every other check.
    context = await newTestContext(browser, { viewport, locale: "en-US", acceptDownloads: true });
    // The newest minimap node's index, read once the minimap has measured itself. Only the
    // first page's checks hover it; a phone viewport never reads one, so it stays 0 there.
    let lastMinimapNode = 0;
    await context.tracing.start({ screenshots: true, snapshots: true });
    page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const errors = [];
    const olderResponses = [];
    // Errors the harness itself causes are one predicate in e2e/browser.mjs, not a list here:
    // every module asserts its own error list, so a pattern that lives in one collector leaves
    // the next module to fail on the same browser line (noteBrowserError's comment there).
    const noteError = (text) => noteBrowserError(errors, text);
    page.on("pageerror", (error) => noteError(error.message));
    page.on("console", (event) => { if (event.type() === "error") noteError(event.text()); });
    page.on("response", (response) => {
      if (response.url().startsWith(base) && response.status() >= 500) errors.push(`${response.status()} ${response.url()}`);
      const url = new URL(response.url());
      if (url.pathname === `/api/sessions/${LONG}/context` && url.searchParams.has("before")) olderResponses.push(response);
    });
    if (plan.suites.has("transcript")) {
      const stateReady = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/sessions/${LONG}/state`);
      await page.goto(`${base}/?session=${LONG}`, { waitUntil: "domcontentloaded" });
      assert.equal((await stateReady).status(), 200);
      await page.getByText(text(4999), { exact: true }).waitFor();
      const latestUser = await page.getByText(text(4998), { exact: true }).elementHandle();
      assert.ok(latestUser, "Latest user message must be mounted before pagination");
      const sentinel = page.getByText("Scroll up to load earlier messages", { exact: true });
      await sentinel.waitFor({ state: "attached" });
      assert.equal(await page.getByText(text(4949), { exact: true }).count(), 0);
      // The minimap numbers turns from the session's first, not the loaded page's (#791):
      // e0..e4949 hold 2475 user messages, so the turn asking text(4998) is 2500.
      const readMinimapPreview = async ({ nodeIndex, rowText, screenshot }) => {
        const node = page.locator(`[data-minimap-node-index='${nodeIndex}']`);
        await node.waitFor();
        const rect = await node.boundingBox();
        assert.ok(rect);
        await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
        const preview = page.locator("[data-minimap-preview-box]");
        const read = async () => ({
          number: rowText === undefined ? null
            : await preview.locator("[data-minimap-preview-index]").filter({ hasText: rowText })
              .locator("span[aria-hidden='true']").first().textContent(),
          earlier: await preview.locator("[data-minimap-preview-earlier]").textContent(),
        });
        const result = await read();
        await page.screenshot({ path: join(artifacts, screenshot) });
        await page.mouse.move(0, 0);
        await preview.waitFor({ state: "detached" });
        return result;
      };
      if (viewport.width > 600) {
        // The preview lists the hovered turn and a fixed window of its neighbours, so each number
        // is read on a turn whose window holds it: the unloaded count on the oldest loaded turn,
        // the numbered row on the newest.
        // The nodes exist a tick after the sentinel does: the minimap draws nothing until its own
        // scroll state has been measured, so a count taken straight from the DOM reads zero turns.
        await page.locator("[data-minimap-node-index]").first().waitFor();
        lastMinimapNode = await page.evaluate(() => Math.max(
          ...[...document.querySelectorAll("[data-minimap-node-index]")]
            .map((element) => Number(element.dataset.minimapNodeIndex)),
        ));
        assert.ok(lastMinimapNode > 0, "The minimap must show more than one loaded turn");
        const oldest = await readMinimapPreview({ nodeIndex: 0, screenshot: "minimap-earlier-first-page.png" });
        assert.equal(oldest.earlier, "Earlier turns not loaded: 2475. Click to load");
        const newest = await readMinimapPreview({ nodeIndex: lastMinimapNode, rowText: text(4998), screenshot: "minimap-turns-first-page.png" });
        assert.equal(newest.number, "2500");
      }

      // The row at the viewport top before a page lands must keep its place:
      // the page is inserted above it, and the restore has to run in the same
      // frame as the insert. A passive effect painted the new page at the top
      // first and then moved this row down by the page's height.
      const startAnchorRowSampling = () => page.evaluate(() => {
        const read = () => {
          const container = document.querySelector(".transcript-rows")?.closest(".scrollbar-subtle");
          if (!container) return null;
          const anchor = window.__anchorRowId
            ? container.querySelector(`.transcript-rows > [data-entry-id="${CSS.escape(window.__anchorRowId)}"]`)
            : null;
          return {
            time: performance.now(),
            offset: anchor ? Math.round(anchor.getBoundingClientRect().top - container.getBoundingClientRect().top) : null,
            scrollTop: Math.round(container.scrollTop),
          };
        };
        window.__anchorRowId = null;
        window.__anchorRowSamples = [];
        window.__anchorRowSampling = true;
        const tick = () => {
          if (!window.__anchorRowSampling) return;
          const sample = read();
          if (sample) window.__anchorRowSamples.push(sample);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const stopAnchorRowSampling = () => page.evaluate(() => {
        window.__anchorRowSampling = false;
        return window.__anchorRowSamples;
      });

      // Exercise the real IntersectionObserver and prepend path, twice.
      for (let turn = 0; turn < 2; turn++) {
        const responsesBefore = olderResponses.length;
        await startAnchorRowSampling();
        const responsePromise = page.waitForResponse((response) => {
          const url = new URL(response.url());
          return url.pathname === `/api/sessions/${LONG}/context` && url.searchParams.has("before");
        });
        // Read in the same synchronous step as the scroll: a response that lands
        // before the next evaluate would otherwise have moved the top row already.
        const before = await sentinel.evaluate((element) => {
          element.scrollIntoView({ block: "start", behavior: "instant" });
          const container = document.querySelector(".transcript-rows").closest(".scrollbar-subtle");
          const top = container.getBoundingClientRect().top;
          const row = Array.from(container.querySelectorAll(".transcript-rows > [data-entry-id]"))
            .find((candidate) => candidate.getBoundingClientRect().bottom > top + 1);
          window.__anchorRowId = row?.dataset.entryId ?? null;
          return {
            time: performance.now(),
            entryId: row?.dataset.entryId ?? null,
            offset: row ? Math.round(row.getBoundingClientRect().top - top) : null,
          };
        });
        assert.ok(before.entryId, "A transcript row must sit at the top when the sentinel shows");
        const response = await responsePromise;
        const older = (await response.json()).context;
        const firstMessage = older.messages.find((message) => message.role === "user")?.content;
        assert.equal(typeof firstMessage, "string", "Older page must contain user messages");
        await page.getByText(firstMessage, { exact: true }).waitFor({ state: "attached" });
        await page.waitForTimeout(300);
        const samples = (await stopAnchorRowSampling())
          .filter((sample) => sample.time > before.time && sample.offset !== null);
        assert.ok(samples.length > 0, "The transcript must paint a frame with the anchored row after the sentinel shows");
        const moved = samples.find((sample) => Math.abs(sample.offset - before.offset) > 2);
        assert.equal(moved, undefined,
          `A page landing at the top moved ${before.entryId} from ${before.offset}px to ${moved?.offset}px (scrollTop ${moved?.scrollTop})`);
        assert.equal(olderResponses.length, responsesBefore + 1,
          "A page landing at the top must not fetch the next one without a scroll");
        await page.getByText(text(4999), { exact: true }).evaluate((element) => element.scrollIntoView({ block: "end", behavior: "instant" }));
      }

      // The other half of the fix: hold the page's response, keep scrolling while
      // it is in flight, and the landing must keep the row the reader is on. The
      // sampled check above never scrolls during the request, so it passes
      // without re-capturing the distance.
      {
        let releaseHistory;
        const historyGate = new Promise((resolve) => { releaseHistory = resolve; });
        const contextRoute = `**/api/sessions/${LONG}/context?*`;
        await page.route(contextRoute, async (route) => {
          if (new URL(route.request().url()).searchParams.has("before")) await historyGate;
          await route.continue().catch(() => {});
        });
        try {
          const responsesBefore = olderResponses.length;
          const pendingHistory = page.waitForRequest((request) => {
            const url = new URL(request.url());
            return url.pathname === `/api/sessions/${LONG}/context` && url.searchParams.has("before");
          });
          await sentinel.evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
          await pendingHistory;
          // Resolve on the scroll event itself: the re-capture runs in the same
          // dispatch, ahead of this listener, while the gate still holds the page.
          const anchor = await page.evaluate(() => new Promise((resolve) => {
            const container = document.querySelector(".transcript-rows").closest(".scrollbar-subtle");
            const read = () => {
              const top = container.getBoundingClientRect().top;
              const row = Array.from(container.querySelectorAll(".transcript-rows > [data-entry-id]"))
                .find((candidate) => candidate.getBoundingClientRect().bottom > top + 1);
              return {
                entryId: row?.dataset.entryId ?? null,
                offset: row ? Math.round(row.getBoundingClientRect().top - top) : null,
              };
            };
            container.addEventListener("scroll", () => resolve(read()), { once: true });
            container.scrollTop += 600;
          }));
          assert.ok(anchor.entryId, "A row must sit at the viewport top while the page is in flight");
          const responsePromise = page.waitForResponse((response) => {
            const url = new URL(response.url());
            return url.pathname === `/api/sessions/${LONG}/context` && url.searchParams.has("before");
          });
          releaseHistory();
          const response = await responsePromise;
          const older = (await response.json()).context;
          const firstMessage = older.messages.find((message) => message.role === "user")?.content;
          assert.equal(typeof firstMessage, "string", "The delayed page must contain user messages");
          await page.getByText(firstMessage, { exact: true }).waitFor({ state: "attached" });
          await page.evaluate(() => new Promise(requestAnimationFrame));
          const landedOffset = await page.evaluate((entryId) => {
            const container = document.querySelector(".transcript-rows").closest(".scrollbar-subtle");
            const top = container.getBoundingClientRect().top;
            const row = container.querySelector(`.transcript-rows > [data-entry-id="${CSS.escape(entryId)}"]`);
            return row ? Math.round(row.getBoundingClientRect().top - top) : null;
          }, anchor.entryId);
          assert.ok(Math.abs(landedOffset - anchor.offset) <= 2,
            `A page landing must keep ${anchor.entryId} at ${anchor.offset}px after the reader scrolled during the request, not move it to ${landedOffset}px`);
          assert.equal(olderResponses.length, responsesBefore + 1,
            "The delayed page must not fetch the next one without a scroll");
        } finally {
          releaseHistory();
          await page.unroute(contextRoute);
        }
      }
      assert.deepEqual(await latestUser.evaluate((element) => ({
        connected: element.isConnected,
        text: element.textContent,
      })), { connected: true, text: text(4998) }, "Prepending history must preserve existing message nodes");
      await latestUser.dispose();
      assert.ok(olderResponses.length >= 2, "Scrolling must fetch consecutive older pages");
      let oldest = Number(new URL(olderResponses[0].url()).searchParams.get("before")?.slice(1));
      assert.ok(Number.isInteger(oldest), "Older page must include a numeric before cursor");
      for (const response of olderResponses) {
        assert.equal(response.status(), 200);
        // Consecutive, because the client asked for the page above the one it had; what a page
        // holds is `app/api/sessions/[id]/context-route.test.mjs`'s answer to give.
        assert.equal(new URL(response.url()).searchParams.get("before"), `e${oldest}`);
        oldest -= 50;
      }
      const rendered = await page.getByText(/^E2E message \d{4}$/).allTextContents();
      // The sidebar also displays the first message as the session title.
      assert.deepEqual(rendered.filter((value) => value !== text(0)),
        Array.from({ length: 5000 - oldest }, (_, i) => text(oldest + i)), "Missing, reordered, or duplicate chat messages");
      // Rows folded away for layout must not move the screen: a placeholder that is not
      // the room the row takes in the flow makes the transcript jump while the reader
      // scrolls (hooks/useSkipOffscreenRows.ts).
      await checkFoldingRowsLeavesTheViewStill(page);
      await page.screenshot({ path: join(artifacts, `history-${viewport.width}.png`) });
      // A card the reader opened is folded once it leaves the screen; folding it must
      // not move the row they are on (hooks/useOffscreenCollapse.ts).
      await checkOffscreenCollapse(page, `${base}/?session=${COLLAPSE}`);

      await page.goto(`${base}/?session=${BRANCH}`, { waitUntil: "domcontentloaded" });
      await page.getByText("Active branch answer", { exact: true }).waitFor();
      assert.equal(await page.getByText("Inactive branch answer", { exact: true }).count(), 0);
      await checkHeadingActions(page);
      await page.goto(`${base}/?session=${RICH}`, { waitUntil: "domcontentloaded" });
      await page.locator("strong").filter({ hasText: "E2E markdown" }).waitFor();
      await page.locator("pre").filter({ hasText: "console.log('E2E code');" }).waitFor();
      await page.getByText("E2E final answer", { exact: true }).waitFor();
      const thinking = page.getByRole("button", { name: /^Thinking/ });
      // How many groups a turn has is this fork's own design (one per run of thinking and tool
      // calls, where upstream keeps one per turn), so it is not asserted here. What is asserted
      // is that thinking never stands on its own outside a fold.
      assert.equal(await thinking.count(), 0, "All thinking stays inside process details");
      const finalMessage = page.locator("[data-entry-id='answer']");
      const tables = finalMessage.last().locator(".markdown-table-wrap");
      assert.equal(await tables.count(), 2);
      await tables.first().scrollIntoViewIfNeeded();
      await page.evaluate(() => document.fonts.ready);
      const tableLayout = await tables.evaluateAll(([prose, wide]) => {
        const wraps = (cell) => {
          const range = document.createRange();
          range.selectNodeContents(cell);
          return range.getBoundingClientRect().height > parseFloat(getComputedStyle(cell).lineHeight);
        };
        return {
          proseFits: prose.scrollWidth <= prose.clientWidth + 1,
          longCellsWrap: [...prose.querySelectorAll("tr > :last-child")].every(wraps),
          wideScrolls: wide.scrollWidth > wide.clientWidth + 1,
          wideCellsStayOnOneLine: [...wide.querySelectorAll("tbody td")].every((cell) => !wraps(cell)),
        };
      });
      assert.ok(tableLayout.proseFits, "Long table cells must not stretch a two-column table beyond the chat");
      assert.ok(tableLayout.longCellsWrap, "Long headings, sentences, URLs, and inline code must wrap");
      assert.ok(tableLayout.wideScrolls, "Wide tables must retain horizontal scrolling");
      assert.ok(tableLayout.wideCellsStayOnOneLine, "Wide tables must not squeeze ordinary values into narrow columns");
      await page.screenshot({ path: join(artifacts, `markdown-tables-${viewport.width}.png`) });
      console.log(`PASS: ${viewport.width}px wrapping long table cells and scrolling wide tables`);
      assert.equal(await finalMessage.getByRole("button", { name: /^Thinking/ }).count(), 0);
      assert.equal(await finalMessage.getByText("test/E2E Model", { exact: true }).count(), 1);
      await checkToolDisclosure(page);
      await page.goto(`${base}/?session=${COMPACTED}`, { waitUntil: "domcontentloaded" });
      const heading = page.getByRole("heading", { name: "E2E compacted heading", exact: true });
      await heading.waitFor({ state: "attached" });
      if (viewport.width > 600) {
        const node = page.locator("[data-minimap-node-index='0']");
        await node.waitFor();
        const rect = await node.boundingBox();
        assert.ok(rect);
        await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
        const preview = page.locator("[data-minimap-preview-box]");
        await preview.getByRole("button", { name: "E2E compaction anchor", exact: true }).click();
        // The turn it names is what the click has to reach: in the scroller's view and in its
        // upper half. Where exactly is a design choice, not something a check fixes.
        await page.waitForFunction(() => {
          const anchor = document.querySelector("[data-entry-id='compact']");
          const scroll = anchor?.closest(".overflow-y-auto");
          if (!anchor || !scroll) return false;
          const offset = anchor.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
          return offset >= 0 && offset < scroll.clientHeight / 2;
        });
        await page.screenshot({ path: join(artifacts, "compaction-minimap.png") });

        await checkReadingPosition(page);

        // Hold pagination until a different branch has loaded, exercising effect cancellation.
        let releaseHistory;
        const historyGate = new Promise((resolve) => { releaseHistory = resolve; });
        const contextRoute = `**/api/sessions/${LONG}/context?*`;
        await page.route(contextRoute, async (route) => {
          if (new URL(route.request().url()).searchParams.has("before")) await historyGate;
          await route.continue().catch(() => {});
        });
        // Context loading is real; avoid starting an agent just to persist the test branch.
        const agentRoute = `**/api/agent/${LONG}`;
        await page.route(agentRoute, (route) => route.fulfill({ json: {} }));
        try {
          // The cached view restores the paged-in window without a page read; drop
          // it, as its expiry or eviction would, so the remount pages history again.
          await page.evaluate((id) => globalThis.__piSessionViewCache?.delete(id), LONG);
          const pendingHistory = page.waitForRequest((request) => request.url().includes(`/api/sessions/${LONG}/context?`) && new URL(request.url()).searchParams.has("before"));
          await clickSessionRow(page, text(0));
          // The sentinel already exists during restoration, when it ignores scrolls. The minimap
          // returns only once the saved position has landed in this conversation.
          await page.getByText(text(4999), { exact: true }).waitFor();
          await page.locator("[data-minimap-node-index='0']").waitFor();
          // Older history is asked for the way a user asks for it: the sentinel scrolling into
          // view. Re-opening the session no longer fetches on its own, because the window now
          // shows every message that is loaded, so the content is already tall enough to restore
          // the reading position into — the extra page this used to wait for was the window bug
          // asking for content it had just cut off the top.
          await page.getByText("Scroll up to load earlier messages", { exact: true })
            .evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }));
          await pendingHistory;
          await page.locator(".chat-heading").getByRole("button", { name: "More actions", exact: true }).click();
          await page.locator(".chat-heading .chat-heading-popover").getByRole("menuitem", { name: "Branches", exact: true }).click();
          await page.getByText("E2E alternate history branch", { exact: true }).click();
          await page.locator("[data-entry-id='alternate']:not([data-message-role])").waitFor({ state: "visible" });
          await page.screenshot({ path: join(artifacts, "scroll-restore-branch.png") });
        } finally {
          releaseHistory();
          await page.unroute(contextRoute);
          await page.unroute(agentRoute);
        }
        console.log("PASS: session reading offsets and cancelled branch restoration");
        await page.goto(`${base}/?session=${COMPACTED}`, { waitUntil: "domcontentloaded" });
        await heading.waitFor({ state: "visible" });
      }
    }
    const desktop = viewport.width > 640;
    if (core || interactions || (!desktop && plan.suites.has("settings"))) {
      await page.goto(`${base}/?session=${RICH}`, { waitUntil: "domcontentloaded" });
      await page.locator(".markdown-code-block pre").waitFor();
    }
    if (core && desktop) {
      if (!plan.suites.has("transcript")) await checkToolDisclosure(page);
      if (!plan.suites.has("settings")) await checkCoreAppearance(page);
      if (!plan.suites.has("transcript")) await checkReadingPosition(page);
    }
    if (core) {
      await checkCoreFile(page, coreFile);
      if (!desktop) {
        const input = page.locator(".chat-input-textarea");
        await input.pressSequentially("mobile draft");
        assert.equal(await input.inputValue(), "mobile draft");
        await input.fill("");
      }
    }
    if (interactions) {
      await checkFilePanel(page, previewFile);
      await checkLargeHtmlStorage(page, largeStorageFile);
    }
    if (interactions || (core && desktop)) {
      // The resident agent may have no model even when the last assistant entry names one.
      // Supply only the picker catalog; the real extension handles the submitted commands.
      const catalog = /\/api\/models(?:\?|$)/;
      const extensionModels = (route) => route.fulfill({ json: {
        models: { "test:E2E Model": "E2E Model" },
        modelList: [{ provider: "test", id: "E2E Model", name: "E2E Model" }],
      } });
      await page.route(catalog, extensionModels);
      try {
        await page.goto(`${base}/?session=e2e-extension-${viewport.width}`, { waitUntil: "domcontentloaded" });
        await page.getByText("Ready for extension commands", { exact: true }).waitFor();
        await checkExtensionDialogs(page, { extended: interactions });
        if (interactions) await checkExtensionDialogSizing(page, viewport.width);
        if (core && desktop) await checkLiveStop(page);
      } finally {
        await page.unroute(catalog, extensionModels);
      }
    }
    if (core && desktop) {
      await checkCoreNavigation(page, { base, a: NAVIGATION_A, b: NAVIGATION_B, fixture: projectNavigation });
    }
    if (interactions) {
      await checkComposerFocus(page, { base, sessionId: RICH });
      if (viewport.width <= 600) await checkComposerFastTyping(page, { base, sessionId: RICH });
      if (viewport.width > 600) {
        // A row's actions, on the desktop leg only: at 390px the same menu is the
        // sidebar's bottom sheet, and a phone has no right-click to open it with.
        await checkFileRowMenu(page, previewFile, "preview.html", filePanelFixture);
        // The undo, on the repository fixture: it asks first, and Shift is the way past the question.
        await page.goto(`${base}/?session=${REVERT}`, { waitUntil: "domcontentloaded" });
        // The dock exists before the sidebar restores its persisted drawer state.
        await page.getByText("E2E revert reply", { exact: true }).waitFor();
        await checkFileRowRevert(page, trackedFile, "tracked.txt", committedText, editedText);
        // The delete half of the same item: a file Git never held goes away, asked first.
        await checkFileRowRevertDelete(page, scratchFile, "scratch.txt");
        await checkFileRowRevertDelete(page, stagedNewFile, "staged-new.txt");
        // A folder row's undo covers every changed file under it, each with its own action.
        await checkFileRowRevertFolder(page, bundleDir, "bundle", bundleFile, bundleCommitted, bundleFresh);
      }
    }
    if (plan.suites.has("settings")) {
      if (viewport.width > 600) {
        await page.goto(`${base}/?session=${RICH}`, { waitUntil: "domcontentloaded" });
        await page.locator(".markdown-code-block pre").waitFor();
        await checkChatAppearance(page);
        await page.setViewportSize(viewport);
        // Leaving the phone overlay restores the prior desktop choice without a reload or another click.
        await page.locator("#session-sidebar .sidebar-close-drawer").waitFor({ state: "detached" });
        await page.locator(".chat-heading").getByRole("button", { name: "Hide sidebar", exact: true }).waitFor();
        await page.locator("#session-sidebar.sidebar-open").waitFor();
        await checkFilesPlacement(page);
        console.log("PASS: file drawer, separate tabs and back preserve the search");
        await checkModelDiscovery(page);
      }
      await checkModelContext(page);
      await checkModelOrder(page);
      if (!desktop) await checkSkillSearchKeyboard({ browser, base, project });
    }
    if (plan.suites.has("transcript")) {
      await page.goto(`${base}/?session=${CODE_BACKGROUND}`, { waitUntil: "domcontentloaded" });
      await page.locator(".markdown-code-block pre").waitFor();
      await checkCodeBackground(page);
      await checkStreamingMetrics(page);
      await checkModelSelector(page, { base, project, artifacts });
      // Last on this session: the merged run row this measures is the compacted session's, whose
      // 48 shell calls are the longest run the suite holds, and whose own checks are done above.
      await page.goto(`${base}/?session=${COMPACTED}`, { waitUntil: "domcontentloaded" });
      await checkToolRunIndentation(page);
      await checkTurnChanges(page, base, TURN_CHANGES, {
        fileName: "turn-changes.txt",
        expect: ["E2E turn line", "E2E last line", "turn-changes.txt"],
        avoid: ["a line no turn here wrote"],
      });
      await checkTurnChanges(page, base, TURN_CHANGES, {
        fileName: "turn-written.txt",
        expect: ["E2E written head", "E2E written tail", "Whole file written"],
        avoid: ["a line no turn here wrote"],
      });
      // The interactions suite reverts this file to HEAD before the desktop Diff check.
      if (viewport.width > 600) writeFileSync(trackedFile, editedText);
      await checkPreviewSelectAll(page, base, { turnSession: TURN_CHANGES, readSession: READ_SESSION, gitSession: REVERT, gitFile: trackedFile.replace(/\\/g, "/") });
      if (viewport.width > 600) await checkComposerFastTyping(page, { base, sessionId: RICH });
    }
    // Last in this context: the toolbar exercises persisted desktop rail sizes.
    if (plan.suites.has("interactions") && viewport.width > 640) {
      await checkToolbar(page, base, BRANCH);
    }
    assert.deepEqual(errors, [], `Browser errors at width ${viewport.width}`);
    console.log(`PASS: ${viewport.width}px E2E suites: ${[...plan.suites].filter((suite) => !["sessions", "projects"].includes(suite)).join(", ")}`);
    await context.tracing.stop();
    await context.close();
    context = undefined;
    page = undefined;
  }
  // Last, in its own context and tabs, so the checks above run as before. It
  // restores the sidebar state (pins, archive) and deletes the fork it makes.
  if (plan.suites.has("sessions")) {
    await checkSessionNavigation({
      browser,
      base,
      artifacts,
      a: { id: NAVIGATION_A, entry: "new", text: "Active branch answer" },
      b: { id: NAVIGATION_B, entry: "answer", text: "const x = 1;" },
      api,
      deleteSession,
    });
  }
  if (plan.suites.has("projects")) {
    await checkProjectNavigation({ browser, base, artifacts, fixture: projectNavigation, otherSessionId: BRANCH, api, post });
    await checkDirectoryPicker({ browser, base, fixture: directoryPicker });
    await checkMissingCwdFork({ browser, base, artifacts, fixture: missingCwdFork, api, deleteSession });
    await checkCopyToProject({ browser, base, artifacts, source: missingCwdFork.repoChatId, sourceCwd: missingCwdFork.repo, project, target: missingCwdFork.moved, api, deleteSession });
    await checkMissingCwdLink({ browser, base, artifacts, fixture: missingCwdLink });
    await checkMissingCwdNewSession({ browser, base, artifacts, fixture: missingCwdNewSession, api });
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
  if (page) await page.screenshot({ path: join(artifacts, "failure.png") }).catch(() => {});
  if (context) await context.tracing.stop({ path: join(artifacts, "trace.zip") }).catch(() => {});
} finally {
  await browser?.close().catch(() => {});
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill("SIGTERM");
    const forceKill = setTimeout(() => server.kill("SIGKILL"), 10_000);
    await serverExited;
    clearTimeout(forceKill);
  }
  serverLog.end();
  rmSync(agentDir, { recursive: true, force: true });
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
  console.log(`WebKit ${[...plan.suites].join(",")} (${mode}): ${((performance.now() - started) / 1000).toFixed(1)}s`);
}
