import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";
import { settle } from "../lib/__fixtures__/async-wait.mjs";
import ts from "typescript";
import vm from "node:vm";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { SessionSidebar, nearestEnabledKey, handOffDisabledKeyFocus, sameIdsOr } = await jiti.import("./SessionSidebar.tsx");
const { buildSessionTree, getRowOffsets, getVisibleRowIndices, locateSessionRow } = await jiti.import("@/lib/session-tree.ts");
const { SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH } = await jiti.import("@/lib/panel-layout.ts");

const source = await readFile(new URL("./SessionSidebar.tsx", import.meta.url), "utf8");
const globalStyles = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
const sidebarStyles = await readFile(new URL("../app/sidebar.css", import.meta.url), "utf8");
const explorerSource = await readFile(new URL("./FileExplorer.tsx", import.meta.url), "utf8");

const h = React.createElement;
const noop = () => {};
const BASE = Date.parse("2026-10-01T00:00:00.000Z");

function between(startAnchor, endAnchor) {
  const start = source.indexOf(startAnchor);
  const end = source.indexOf(endAnchor, start + startAnchor.length);
  assert.notEqual(start, -1, `${startAnchor} not found`);
  assert.notEqual(end, -1, `${endAnchor} not found after ${startAnchor}`);
  return source.slice(start, end);
}

/** A sidebar callback's body: from its declaration to the next `const` of the component. */
function callbackBody(name) {
  return between(`const ${name} = `, "\n  const ");
}

/**
 * A sidebar callback, as a function to call: the arrow its `useCallback` wraps,
 * with the sandbox standing in for the component's state and helpers.
 */
function callbackOf(name, sandbox) {
  const code = ts.transpileModule(callbackBody(name).replace(/^const \w+ = /, ""), {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;
  return vm.runInNewContext(code, { useCallback: (fn) => fn, ...sandbox });
}

/**
 * One of the component's effects, as code that opens with this line: what runs
 * on mount, with its dependency list left off (a test calls it as often as it
 * needs to see what a re-run does with the state the previous run left).
 */
function effectCode(firstLine) {
  const opening = `useEffect(() => {\n    ${firstLine}`;
  const start = source.indexOf(opening);
  assert.notEqual(start, -1, `no effect opens with ${firstLine}`);
  const end = source.indexOf("\n  }, [", start);
  assert.notEqual(end, -1, `the effect opening with ${firstLine} never closes`);
  return ts.transpileModule(`(() => {${source.slice(start + "useEffect(() => {".length, end)}})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;
}

/**
 * What a callback reported from its vm: that realm's objects and arrays carry
 * that realm's prototypes, which deepEqual will not accept beside this realm's,
 * so they are copied over (a function, such as a reveal's focus rule, stays itself).
 */
function copied(value) {
  // Array.from, not .map: a sandbox array's own methods hand back a sandbox array.
  if (Array.isArray(value)) return Array.from(value, copied);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copied(item)]));
  }
  return value;
}

/** An effect, run once with the sandbox standing in for the component's state; its cleanup is the return value. */
function runEffect(firstLine, sandbox) {
  return vm.runInNewContext(effectCode(firstLine), sandbox)();
}

/** Whether the main tree is the tree on the page, from the state the sidebar is in. */
function mainTreeIsShown(state) {
  const declaration = "const mainTreeShown = ";
  const expression = between(declaration, "\n  // The selection still to reveal")
    .slice(declaration.length)
    .replace(/;\s*$/, "");
  const code = ts.transpileModule(`(${expression})`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  return vm.runInNewContext(code, state);
}

/** A reveal's timestamp, so what the tree is asked for can be asserted whole. */
const REVEAL_AT = Date.parse("2026-10-02T00:00:00.000Z");

/**
 * The open session's reveal effect, run against real rows: what it asks the
 * tree for, and what it saves. Its refs are kept, so one harness shows what a
 * re-run does with what the previous run left (React runs it again for a new
 * list, a new ui state or a fold the reader changed).
 */
function revealHarness(over = {}) {
  const asked = { reveal: [], pinned: [], pinnedSaved: [], recent: [], recentSaved: [], groupChoices: [] };
  const sandbox = {
    // What React keeps between renders.
    openRevealRef: { current: null },
    openRevealSessionIdRef: { current: null },
    openRevealFocusRef: { current: null },
    treeRevealIdRef: { current: 0 },
    // The rows are the tree's own, so the row key and the folds come from them.
    locateSessionRow,
    Date: { now: () => REVEAL_AT },
    allSessions: [session("main")],
    uiState: treeInput().uiState,
    runningSessionIds: new Set(),
    shownGroupExpansion: {},
    groupExpansion: {},
    pinnedCollapsed: false,
    listMode: "projects",
    recentList: null,
    recentCollapsed: [],
    // The list, the ui state, the folds and the tree: ready unless a case says otherwise.
    loading: false,
    uiStateLoaded: true,
    sidebarPrefsRestored: true,
    mainTreeShown: true,
    selectedSessionId: null,
    setPinnedCollapsed: (value) => { asked.pinned.push(value); },
    savePinnedCollapsed: (value) => { asked.pinnedSaved.push(value); },
    setRecentCollapsed: (value) => { asked.recent.push(value); },
    saveRecentCollapsed: (value) => { asked.recentSaved.push(value); },
    saveGroupChoices: (choices, keys) => { asked.groupChoices.push([choices, keys]); },
    setTreeReveal: (reveal) => { asked.reveal.push(reveal); },
    ...over,
  };
  const look = vm.runInNewContext(effectCode("if (selectedSessionId !== openRevealSessionIdRef.current) {"), sandbox);
  return {
    asked,
    sandbox,
    /** One look at the sidebar's state: an effect run, or a re-run after a change. */
    look(patch = {}) {
      Object.assign(sandbox, patch);
      look();
      return asked;
    },
  };
}

function session(id, { project = "/work/alpha", modified = BASE, ...rest } = {}) {
  const time = new Date(modified).toISOString();
  return {
    path: `${project}/${id}.jsonl`,
    id,
    cwd: project,
    projectRoot: project,
    projectKey: project,
    created: time,
    modified: time,
    messageCount: 1,
    firstMessage: id,
    ...rest,
  };
}

function treeInput(overrides = {}) {
  return {
    sessions: [],
    uiState: { version: 1, revision: 0, sessions: {}, projects: {} },
    runningIds: new Set(),
    unreadIds: new Set(),
    selectedSessionId: null,
    currentProject: null,
    groupExpansion: {},
    moreShown: {},
    pinnedCollapsed: false,
    ...overrides,
  };
}

function render(props = {}) {
  return renderToStaticMarkup(h(I18nProvider, null, h(SessionSidebar, {
    selectedSessionId: null,
    onSelectSession: noop,
    ...props,
  })));
}

/** The opening tag of the element with this id. */
function openingTag(html, id) {
  const match = html.match(new RegExp(`<[a-z]+ [^>]*id="${id}"[^>]*>`));
  assert.ok(match, `#${id} not rendered`);
  return match[0];
}

test("scrolling keeps the focused session and the viewport mounted without expanding the whole tree", () => {
  const sessions = Array.from({ length: 2000 }, (_, index) => session(`s${index}`, { modified: BASE - index * 60_000 }));
  const { rows } = buildSessionTree(treeInput({ sessions, currentProject: { key: "/work/alpha", root: "/work/alpha" }, moreShown: { "/work/alpha": 5000 } }));
  const offsets = getRowOffsets(rows, "desktop");
  const lastSessionIndex = rows.findLastIndex((row) => row.kind === "session");
  for (const [scrollTop, focusedIndex] of [[0, lastSessionIndex], [30000, 1]]) {
    const indices = getVisibleRowIndices(offsets, scrollTop, 335, 240, [focusedIndex]);
    for (let index = 0; index < rows.length; index++) {
      const intersects = offsets[index + 1] > scrollTop && offsets[index] < scrollTop + 335;
      if (intersects) assert.ok(indices.includes(index), `row ${index} in the viewport is mounted`);
    }
    assert.ok(indices.includes(focusedIndex), "an inline rename survives scrolling");
    assert.ok(indices.length < 60, "only a window of the tree is mounted");
    assert.equal(new Set(indices).size, indices.length);
    assert.deepEqual(indices, [...indices].sort((a, b) => a - b));
  }
});

test("subagents fold into their main session row, which carries their running, unread and selected state", () => {
  const child = session("child", { relation: { kind: "subagent", parentSessionId: "main", profile: "explore", description: "", status: "running" } });
  const { rows } = buildSessionTree(treeInput({
    sessions: [session("main"), child],
    runningIds: new Set(["child"]),
    unreadIds: new Set(["child"]),
    selectedSessionId: "child",
    currentProject: { key: "/work/alpha", root: "/work/alpha" },
  }));
  const sessionRows = rows.filter((row) => row.kind === "session");
  assert.deepEqual(sessionRows.map((row) => row.family.root.id), ["main"]);
  assert.deepEqual(sessionRows[0].status, { running: true, awaiting: false, unread: true, selected: true, transient: false });
});

test("a deleted family's stored drafts go with it, only once the server deleted it", async () => {
  const code = ts.transpileModule(`(${callbackBody("performDelete").replace(/^const performDelete = /, "").replace(/;\s*$/, "")})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  for (const ok of [true, false]) {
    const cleared = [];
    const deleted = [];
    const performDelete = vm.runInNewContext(code, {
      useCallback: (callback) => callback,
      encodeURIComponent,
      fetch: async () => ({ ok }),
      clearDraft: (id) => cleared.push(id),
      onSessionDeleted: (id) => deleted.push(id),
      setConfirmDeleteRootId() {},
      loadSessions: async () => {},
    });
    await performDelete({ root: session("main"), subagents: [session("side"), session("worker")] });
    assert.deepEqual(cleared, ok ? ["main", "side", "worker"] : []);
    assert.deepEqual(deleted, ["main"]);
  }
});

test("a project's Delete all sessions clears the drafts of what the server says it deleted", async () => {
  const { deleteProjectSessions } = await jiti.import("@/lib/sidebar-actions.ts");

  /** One run of the project's delete against a server answering with this outcome. */
  const deleteRun = ({ deleted, running = [], error = null }) => {
    const cleared = [];
    const told = [];
    const toasts = [];
    const settled = [];
    const run = callbackOf("deleteFamilyIds", {
      deleteProjectSessions,
      fetch: async (url, request) => {
        // The server is asked about one part of the ids at a time and answers
        // for that part: two went, one it kept back.
        assert.equal(url, "/api/sessions/delete");
        const ids = JSON.parse(request.body).ids;
        return {
          ok: error === null,
          status: error === null ? 200 : 500,
          json: async () => (error === null
            ? {
              deleted: ids.filter((id) => deleted.includes(id)),
              running: ids.filter((id) => running.includes(id)),
            }
            : { error }),
        };
      },
      setMenu: () => {},
      deletingRunsRef: { current: new Set() },
      showToast: (message) => toasts.push(message),
      t: (key, vars) => (vars ? `${key} ${JSON.stringify(vars)}` : key),
      clearDraft: (id) => cleared.push(id),
      onSessionDeleted: (id) => told.push(id),
      loadSessions: async () => { settled.push("reload"); },
      focusAfterCommit: () => { settled.push("focus"); },
    });
    return { run, cleared, told, toasts, settled };
  };

  // Two of the three go: only those two drafts follow the server's answer, and
  // the toast says what was kept back.
  const part = deleteRun({ deleted: ["main", "side"], running: ["busy"] });
  await part.run("project:/work/alpha", ["main", "side", "busy"], () => null);
  // The reload's follow-up (focus moving on) is queued, not awaited by the delete.
  await settle();
  assert.deepEqual(part.cleared, ["main", "side"], "a session the server kept back keeps its draft");
  assert.deepEqual(part.told, ["main", "side"]);
  assert.deepEqual(part.settled, ["reload", "focus"]);
  assert.deepEqual(part.toasts, [
    "sidebar.deletingSessions",
    "sidebar.deletedManyToast {\"count\":2} · sidebar.keptRunningToast {\"count\":1}",
  ]);

  // Nothing went: no draft is cleared, whatever the confirmation counted at.
  const refused = deleteRun({ deleted: [], error: "server said no" });
  await refused.run("project:/work/alpha", ["main", "side"], () => null);
  await settle();
  assert.deepEqual(refused.cleared, []);
  assert.deepEqual(refused.told, []);
  assert.deepEqual(refused.toasts, ["sidebar.deletingSessions", "sidebar.deleteFailed {\"error\":\"server said no\"}"]);
});

test("only Shift skips the session deletion confirmation", () => {
  const deleted = [];
  const asking = [];
  const renaming = [];
  const requestDelete = callbackOf("requestDelete", {
    performDelete: async (family) => { deleted.push(family.root.id); },
    setRenamingRootId: (id) => renaming.push(id),
    setConfirmDeleteRootId: (id) => asking.push(id),
  });
  const family = { root: session("main"), subagents: [session("worker")] };

  // Shift+click, Shift+Enter or Shift+D in the menu: the family goes at once.
  requestDelete(family, true);
  assert.deepEqual(deleted, ["main"]);
  assert.deepEqual(asking, [], "no confirmation asked for");
  assert.deepEqual(renaming, []);

  // The same click without Shift asks first and deletes nothing.
  requestDelete(family, false);
  assert.deepEqual(deleted, ["main"], "nothing deleted behind the question");
  assert.deepEqual(asking, ["main"]);
  assert.deepEqual(renaming, [null], "an inline rename is closed first");
});

test("on a desktop the files sit below the sessions by default, both in view", () => {
  // The server renders the default placement on a desktop (useFilesPlacement
  // and useIsMobile's server snapshots): the stacked layout.
  const html = render({ selectedCwd: "/work/alpha", onOpenTerminal: noop });
  assert.match(html, /^<div class="session-sidebar is-files-below" style="--sidebar-files-height:320px">/);
  // No tabs: the brand (its name says the versions a click shows), then New
  // and the sessions' search. No view options.
  assert.match(html, /<div class="sidebar-header"><button type="button" class="sidebar-brand" aria-label="Pi Web, versions: web [^",]+, pi [^",]+">Pi Web<\/button><span class="sidebar-header-spacer"><\/span><button type="button" class="sidebar-new-button"/);
  assert.doesNotMatch(html, /role="tablist"|role="tab"|role="tabpanel"|View options|sidebar-title/);
  assert.match(html, /<span class="sidebar-new-label">New<\/span><\/button><button type="button" title="Search conversations" aria-label="Search conversations" aria-expanded="false" aria-controls="session-search-input" class="sidebar-search-toggle">/);
  // Two regions, both shown: the sessions, the separator, the files.
  const sessions = openingTag(html, "session-sidebar-panel-sessions");
  const files = openingTag(html, "session-sidebar-panel-files");
  assert.equal(sessions, '<div id="session-sidebar-panel-sessions" role="region" aria-label="Sessions" class="sidebar-panel sidebar-sessions-panel">');
  assert.equal(files, '<div id="session-sidebar-panel-files" role="region" aria-label="Files" class="sidebar-panel sidebar-files-panel">');
  const separator = html.slice(html.indexOf('role="separator"') - 200, html.indexOf(files));
  assert.ok(html.indexOf(sessions) < html.indexOf('role="separator"') && html.indexOf('role="separator"') < html.indexOf(files), "sessions, separator, files");
  assert.match(separator, /<div aria-label="Resize file browser" aria-orientation="horizontal" aria-valuemax="2000" aria-valuemin="220" aria-valuenow="320" aria-valuetext="320 px" role="separator" tabindex="0" aria-controls="session-sidebar-panel-files" class="panel-resize-handle sidebar-files-resize-handle" data-resize-handle="sidebar-files" title="Resize file browser: Drag to resize\. Double-click or press Enter to reset\."><\/div>$/);
  // The files section: one header row (folds it; the files' keys at its
  // end in the files tab's order, the file search last), then its body: the
  // picker's one row and the tree. No row of keys under the picker; nothing
  // changed, so no count after the label.
  const filesPanel = html.slice(html.indexOf(files) + files.length);
  assert.match(filesPanel, /^<div class="sidebar-files-section"><button type="button" class="sidebar-files-section-toggle" aria-expanded="true" aria-controls="session-sidebar-files-body"><svg width="12" height="12"[^>]*stroke-width="3"[^>]*class="session-tree-chevron is-open"[^>]*>[\s\S]*?<\/svg><span class="sidebar-files-section-label">Files<\/span><\/button><div class="sidebar-files-keys" role="group" aria-label="File actions"><button type="button" title="Open workspace terminal" aria-label="Open workspace terminal" class="sidebar-tool-button">/);
  assert.match(filesPanel, /<div id="session-sidebar-files-body" class="sidebar-files-body"><div class="sidebar-files-head"><div class="project-picker is-row" role="group"/);
  assert.match(filesPanel, /<div class="sidebar-files-scroll scrollbar-subtle">/);
  assert.doesNotMatch(filesPanel, /sidebar-files-toolbar|sidebar-files-title|sidebar-files-actions|sidebar-files-section-search|sidebar-files-changes/);
  assert.doesNotMatch(filesPanel, /sidebar-files-section-count/);
  // Pins and archive not loaded yet: the tree waits instead of flashing archived rows.
  assert.match(html, /<div class="session-tree-message">Loading\.\.\.<\/div>/);
  // Without a folder the files' search has nothing to search.
  assert.match(render(), /<button type="button" disabled="" title="Search files" aria-label="Search files" aria-expanded="false" aria-controls="file-search-input" class="sidebar-tool-button">/);
});

test("the fold's and the archive view's motions in the CSS last as long as the hook's phase", async () => {
  const { SIDEBAR_MOTION_MS } = await jiti.import("@/hooks/useSidebarMotion.ts");
  // A phase ends on its element's own end event, else a little after
  // SIDEBAR_MOTION_MS (hooks/useSidebarMotion.ts): every motion it waits for
  // lasts that long.
  for (const [selector, property] of [
    [".session-sidebar.is-files-below.is-files-folding .sidebar-files-panel", "transition"],
    [".session-sidebar.is-files-below.is-files-folding .sidebar-toast-region", "transition"],
    [".sidebar-archive-view.is-entering", "animation"],
    [".sidebar-archive-view.is-leaving", "animation"],
  ]) {
    assert.match(sidebarRule(selector), new RegExp(`(?:^|\\s)${property}: [\\w-]+ ${SIDEBAR_MOTION_MS}ms `), selector);
  }
});

test("still, the sidebar renders as it did before it moved: nothing inert, no fold under way, no archive view", () => {
  const html = render({ selectedCwd: "/work/alpha" });
  assert.doesNotMatch(html, / inert[ =>]|is-files-folding|sidebar-archive-view|is-entering|is-leaving/);
  assert.match(html, /<div class="sidebar-sessions-views"><div class="sidebar-sessions-view">/);
  assert.equal(openingTag(html, "session-sidebar-files-body"), '<div id="session-sidebar-files-body" class="sidebar-files-body">');
  assert.match(html, /role="separator"/, "the open section's separator");
});

/** The files section header row's keys group, as rendered below the sessions. */
function sectionKeys(html) {
  const row = html.slice(html.indexOf('<div class="sidebar-files-section">'), html.indexOf('<div id="session-sidebar-files-body"'));
  return row.slice(row.indexOf('<div class="sidebar-files-keys"'));
}

/** Each key's name and state, in order. */
function keyLabels(markup) {
  return [...markup.matchAll(/<button type="button"( disabled="")? title="([^"]+)" aria-label="\2"( aria-pressed="(true|false)")?( aria-expanded="(true|false)")?( aria-controls="[^"]+")?( aria-haspopup="menu")? class="[^"]+"/g)]
    .map((match) => `${match[2]}${match[1] ? " (disabled)" : ""}${match[4] ? ` pressed=${match[4]}` : ""}${match[6] ? ` expanded=${match[6]}` : ""}${match[8] ? " menu" : ""}`);
}

/** A rule's declarations in app/sidebar.css (its first rule for the selector). */
function sidebarRule(selector) {
  const start = sidebarStyles.indexOf(`\n${selector} {`);
  assert.notEqual(start, -1, `${selector} not found`);
  return sidebarStyles.slice(sidebarStyles.indexOf("{", start) + 1, sidebarStyles.indexOf("}", start));
}

function px(rule, property) {
  const match = rule.match(new RegExp(`(?:^|\\s)${property}: ([^;]+);`));
  assert.ok(match, `${property} not set`);
  return match[1].split(/\s+/).map((value) => Number.parseFloat(value));
}

/**
 * The files' right inset below the sessions (where the header row's keys and
 * the picker's boxes end) beside a session tree scrollbar this wide.
 */
function filesInsetRight(scrollbar) {
  const match = sidebarRule(".session-sidebar.is-files-below").match(/(?:^|\s)--sidebar-files-inset-right: max\((\d+)px, calc\(var\(--session-tree-scrollbar, 0px\) \+ (\d+)px\)\);/);
  assert.ok(match, "the files' right inset follows the session tree's scrollbar");
  return Math.max(Number(match[1]), scrollbar + Number(match[2]));
}

test("below the sessions the section's header row holds the files' keys in the files tab's order, the search last", () => {
  const html = render({ selectedCwd: "/work/alpha", onOpenTerminal: noop });
  const keys = sectionKeys(html);
  // A group of their own (the picker's names only the project and
  // worktree), in the files tab's order: the folder's actions, then the
  // tree's two views (what it lists, its changes), then the file search,
  // which the files tab leaves to the toolbar row. The search is the
  // files' (the toolbar row's is the sessions'), an expandable control,
  // not a toggle. Seven keys always there, so none ever moves.
  assert.match(keys, /^<div class="sidebar-files-keys" role="group" aria-label="File actions">/);
  assert.deepEqual(keyLabels(keys), [
    "Open workspace terminal",
    "Upload to project root expanded=false menu",
    "New folder",
    "Refresh file list",
    "Show ignored files pressed=false",
    "0 changed files (disabled) pressed=false",
    "Search files expanded=false",
  ]);
  assert.equal((keys.match(/<button /g) ?? []).length, 7);
  // Their icons are 13px, a size under the files tab's 14px, in the sidebar
  // icons' one stroke (the files tab's keys keep 14px:
  // SessionSidebar.tabs.test.mjs).
  assert.deepEqual([...keys.matchAll(/<svg width="(\d+)" height="(\d+)"[^>]*stroke-width="(\d+)"/g)].map((match) => match.slice(1).join(",")), Array(7).fill("13,13,2"));
  // The head under the row is the picker alone: no second row of keys, no
  // search in the toolbar row's place.
  const head = html.slice(html.indexOf('<div class="sidebar-files-head">'), html.indexOf('<div class="sidebar-files-scroll'));
  assert.doesNotMatch(head, /sidebar-tool-button|sidebar-files-actions/);
  // Without a folder they wait, disabled, in the same places; so does the
  // terminal without a handler, where the files tab leaves it out.
  assert.deepEqual(keyLabels(sectionKeys(render())), [
    "Open workspace terminal (disabled)",
    "Upload to project root (disabled) expanded=false menu",
    "New folder (disabled)",
    "Refresh file list (disabled)",
    "Show ignored files (disabled) pressed=false",
    "0 changed files (disabled) pressed=false",
    "Search files (disabled) expanded=false",
  ]);
  assert.deepEqual(keyLabels(sectionKeys(render({ selectedCwd: "/work/alpha" }))).slice(0, 2), [
    "Open workspace terminal (disabled)",
    "Upload to project root expanded=false menu",
  ]);

  // The keys share their group's width alike, 18 to 26px each. The group
  // never shrinks under its seven keys' minimum nor grows past their
  // maximum, and its grow factor, far above the toggle's (1), gives it the
  // room the toggle's content leaves before the toggle takes any.
  const KEY_COUNT = 7;
  const keyRule = sidebarRule(".sidebar-files-keys .sidebar-tool-button");
  assert.match(keyRule, /(?:^|\s)flex: 1 1 0;/);
  const [keyMin] = px(keyRule, "min-width");
  const [keyMax] = px(keyRule, "max-width");
  const keysGroup = sidebarRule(".sidebar-files-keys").match(/(?:^|\s)flex: (\d+) 0 calc\((\d+) \* (\d+)px\);[\s\S]*?max-width: calc\((\d+) \* (\d+)px\);/);
  assert.ok(keysGroup, "the keys' group: a grow factor, no shrink, its keys' minimum and maximum");
  const [, groupGrow, minCount, groupKeyMin, maxCount, groupKeyMax] = keysGroup.map(Number);
  assert.ok(groupGrow >= 1000, "the toggle gets a fraction of a pixel until the keys are at their widest");
  assert.equal(keyLabels(sectionKeys(render({ selectedCwd: "/work/alpha" }))).length, KEY_COUNT, "one key per slot");
  assert.deepEqual([minCount, groupKeyMin, maxCount, groupKeyMax], [KEY_COUNT, keyMin, KEY_COUNT, keyMax]);
  assert.match(sidebarRule(".sidebar-files-section-toggle"), /(?:^|\s)flex: 1 1 auto;/);

  // The fit, added up from the CSS: the sidebar's width less its line, the
  // row's padding (on the right the files' inset beside the session tree's
  // classic scrollbar, Chromium's 10px) and the gap before the keys; the
  // toggle's content in Chromium's 11px system font (its 5px on either
  // side, the 12px chevron, a 3px gap, the label, then a 3px gap and the
  // count): "Files" 34px, "文件" 24px, "· 123" 26px, "· 2" 14px.
  const [scrollbar] = px(globalStyles.slice(globalStyles.indexOf("::-webkit-scrollbar {")), "width");
  const right = filesInsetRight(scrollbar);
  const [, , , left] = px(sidebarRule(".sidebar-files-section"), "padding");
  const [gap] = px(sidebarRule(".sidebar-files-section"), "gap");
  const [toggleMin] = px(sidebarRule(".sidebar-files-section-toggle"), "min-width");
  const [, toggleInset] = px(sidebarRule(".sidebar-files-section-toggle"), "padding");
  assert.equal(toggleMin, toggleInset + 12, "the toggle keeps its chevron");
  const content = (label, count = 0) => 2 * toggleInset + 12 + 3 + label + (count ? 3 + count : 0);
  const fit = (width, toggleContent) => {
    const room = width - 1 - left - right - gap;
    const key = Math.min(keyMax, Math.max(keyMin, (room - toggleContent) / KEY_COUNT));
    return { key, toggle: room - KEY_COUNT * key };
  };
  // At the default 260px the toggle keeps all of its content, the keys
  // wider than at their minimum: about 21px beside "Files · 123", 24px
  // beside "文件 · 2".
  const filesCount = fit(SIDEBAR_DEFAULT_WIDTH, content(34, 26));
  assert.ok(filesCount.key > keyMin && filesCount.toggle >= content(34, 26), `"Files · 123" leaves ${filesCount.key}px keys`);
  assert.ok(fit(SIDEBAR_DEFAULT_WIDTH, content(24, 14)).key >= 24);
  // From 300px they are square, at their widest, whatever the label and count.
  assert.equal(fit(300, content(34, 26)).key, keyMax);
  // At the sidebar's 180px minimum they are at their narrowest and nothing
  // overflows: the toggle keeps more than its chevron (what does not fit
  // in it wraps out of view, whole).
  const narrowest = fit(SIDEBAR_MIN_WIDTH, content(34, 26));
  assert.equal(narrowest.key, keyMin);
  assert.ok(narrowest.toggle >= toggleMin, `${toggleMin} + ${gap} + ${KEY_COUNT} × ${keyMin} fits ${SIDEBAR_MIN_WIDTH - 1 - left - right}`);
});

test("a key disabled under the focus hands it to the nearest key still enabled, the next one first", () => {
  const keys = ["terminal", "files", "changes", "search"].map((name) => ({ name, tagName: "BUTTON", disabled: false }));
  keys.forEach((key, index) => {
    key.previousElementSibling = keys[index - 1] ?? null;
    key.nextElementSibling = keys[index + 1] ?? null;
  });
  keys[2].disabled = true;
  assert.equal(nearestEnabledKey(keys[2]).name, "search");
  keys[3].disabled = true;
  assert.equal(nearestEnabledKey(keys[2]).name, "files", "the file search disabled too: the one before");
  keys[1].disabled = true;
  keys[0].disabled = true;
  assert.equal(nearestEnabledKey(keys[2]), null, "none left: the caller falls back to the toolbar row's search");
  // Only buttons count.
  keys[3].disabled = false;
  keys[3].tagName = "DIV";
  assert.equal(nearestEnabledKey(keys[2]), null);
});

test("a key just disabled hands its focus on while the focus is still on it, or fell to the page, and never takes the user's", () => {
  const focused = [];
  const key = (name) => ({ name, tagName: "BUTTON", disabled: false, focus: (options) => focused.push([name, options]) });
  const keys = ["ignored", "changes", "search"].map(key);
  keys.forEach((item, index) => {
    item.previousElementSibling = keys[index - 1] ?? null;
    item.nextElementSibling = keys[index + 1] ?? null;
  });
  const [, changes] = keys;
  const fallback = key("toolbar search");
  const body = { name: "body" };
  changes.disabled = true;

  // Current Chromium: the disabled key keeps the focus until the next
  // rendering update, after the layout effect. That counts as lost.
  assert.equal(handOffDisabledKeyFocus({ activeElement: changes, body }, changes, fallback), true);
  assert.deepEqual(focused.splice(0), [["search", { preventScroll: true }]]);
  // A browser that blurred it at once: the focus fell to the page (or nowhere).
  assert.equal(handOffDisabledKeyFocus({ activeElement: body, body }, changes, fallback), true);
  assert.equal(handOffDisabledKeyFocus({ activeElement: null, body }, changes, fallback), true);
  assert.deepEqual(focused.splice(0).map(([name]) => name), ["search", "search"]);
  // Focus the user put elsewhere stays.
  const elsewhere = { name: "a session row" };
  assert.equal(handOffDisabledKeyFocus({ activeElement: elsewhere, body }, changes, fallback), false);
  assert.deepEqual(focused, []);
  // No key left enabled: the fallback, still on the key or from the page.
  keys.forEach((item) => { item.disabled = true; });
  assert.equal(handOffDisabledKeyFocus({ activeElement: changes, body }, changes, fallback), true);
  assert.equal(handOffDisabledKeyFocus({ activeElement: body, body }, changes, fallback), true);
  assert.deepEqual(focused.splice(0).map(([name]) => name), ["toolbar search", "toolbar search"]);
  // Nothing to hand it to: nothing moves.
  assert.equal(handOffDisabledKeyFocus({ activeElement: changes, body }, changes, null), false);
  assert.deepEqual(focused, []);
});

test("below the sessions the picker is one row under the header row, lined up with it and with the session rows", () => {
  // The tree's first row 4px under the boxes: the head's 2px, none in the
  // scroll box, the tree's own 2px (FileExplorer's list).
  const belowHead = sidebarRule(".session-sidebar.is-files-below .sidebar-files-head");
  const [, , headBottom, headLeft] = px(belowHead, "padding");
  const [scrollTop] = px(sidebarRule(".session-sidebar.is-files-below .sidebar-files-scroll"), "padding-top");
  const treeTop = Number(explorerSource.match(/\(changesCollapsed \|\| gitFiles\.length === 0\) && \(!fileSearchOpen \|\| !hasSearchQuery\) && \(\s*<div style=\{\{ padding: "(\d+)px \d+px" \}\}>/)[1]);
  assert.equal(headBottom + scrollTop + treeTop, 4, "the tree's first row 4px under the boxes");
  // The paths start in the text column (the chevron column's 6px + 5px, the
  // 12px chevron, a 3px gap), after the box's 1px line and 10px padding.
  const [boxLine] = px(globalStyles.slice(globalStyles.indexOf("\n.project-picker-button {")), "border");
  const [, boxPadding] = px(globalStyles.slice(globalStyles.indexOf("\n.project-picker-button {")), "padding");
  const textColumn = 6 + 5 + 12 + 3;
  assert.equal(headLeft + boxLine + boxPadding, textColumn, "the paths in the text column");
  // The boxes end where the keys end and where a session row's time does,
  // whatever room the session tree's scrollbar takes (none for an overlay
  // one, 6px on a coarse pointer, 10px in Chromium, more elsewhere): a row
  // ends 6px in or on the scrollbar's gutter, its time 4px inside it.
  const treeInset = Number(sidebarStyles.match(/--session-tree-inset-right: max\(0px, calc\((\d+)px - var\(--session-tree-scrollbar, 0px\)\)\);/)[1]);
  const [, sessionRight] = px(sidebarRule(".session-tree-session"), "padding");
  for (const scrollbar of [0, 6, 10, 17]) {
    assert.equal(filesInsetRight(scrollbar), Math.max(treeInset, scrollbar) + sessionRight, `beside a ${scrollbar}px scrollbar`);
  }
});

test("the layout, the tab and the fold chosen last never change the first render, which matches the server's", () => {
  const serverHtml = render();
  const saved = {
    "pi-web:sidebar-files-placement": "tab",
    "pi-web:sidebar-tab": "files",
    "pi-web:sidebar-files-collapsed": "true",
    "pi-web:sidebar-groups-v2": JSON.stringify({ "/work/alpha": false }),
    "pi-web:sidebar-pins-collapsed": "true",
    "pi-web:sidebar-files-show-ignored": "true",
  };
  const previous = globalThis.window;
  globalThis.window = {
    localStorage: { getItem: (key) => saved[key] ?? null, setItem() {}, removeItem() {} },
  };
  let clientHtml;
  try {
    clientHtml = render();
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
  // The hydrating render must match the server's HTML: the files open below
  // the sessions, whatever the browser saved.
  assert.equal(clientHtml, serverHtml);
  assert.match(clientHtml, /^<div class="session-sidebar is-files-below" style="--sidebar-files-height:320px">/);
  assert.doesNotMatch(openingTag(clientHtml, "session-sidebar-panel-files"), /hidden/);
  assert.equal(openingTag(clientHtml, "session-sidebar-files-body"), '<div id="session-sidebar-files-body" class="sidebar-files-body">');
  assert.doesNotMatch(clientHtml, /role="tablist"/);
});

test("the files show the composer bar's picker in one row below the sessions, asking for a project until it has one", () => {
  const html = render({ selectedCwd: "/work/alpha" });
  const filesPanel = html.slice(html.indexOf('id="session-sidebar-panel-files"'));
  // Before the sidebar has a cwd: the project box asks for one.
  assert.match(filesPanel, /<div class="project-picker is-row" role="group" aria-label="Project and worktree"><button type="button" class="project-picker-button is-project is-empty" title="" aria-haspopup="menu" aria-expanded="false">/);
  assert.match(filesPanel, /<span class="project-picker-label">Select project…<\/span>/);
});

/** The first load's hydration scheduling, from the effect that owns it. */
function hydrationSnippet() {
  return between("const scheduleHydration = () => {", "\n    } else {");
}

/** The running poll's version guard, from the in-flight check to the `if`'s closing brace. */
function runningPollGuardSnippet() {
  const start = source.indexOf("const summaryStartedAt = initialSummaryStartedAtRef.current");
  assert.notEqual(start, -1, "the running poll's version guard not found");
  const end = source.indexOf("\n        }", start);
  assert.notEqual(end, -1, "the running poll's version guard has no closing brace");
  return source.slice(start, end + "\n        }".length);
}

test("a hydration whose details have not landed asks again, and stops once they have", async () => {
  const code = ts.transpileModule(`let attempts = 0;\n${hydrationSnippet()}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const timers = [];
  const forced = [];
  const stillPending = [true, true, false];
  const sandbox = {
    isFirst: true,
    active: true,
    loadSessions: async (_showLoading, force) => {
      if (!force) return true;
      forced.push(1);
      return stillPending[forced.length - 1] ?? false;
    },
    detailsHydrationTimerRef: { current: null },
    initialSummaryStartedAtRef: { current: Date.now() },
    setTimeout: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimeout: () => {},
    SESSION_DETAILS_HYDRATION_DELAY_MS: 750,
    SESSION_DETAILS_HYDRATION_ATTEMPTS: 8,
  };
  vm.runInNewContext(code, sandbox);
  const settled = () => new Promise((resolve) => setImmediate(resolve));

  // Until its answer lands, the summary is what the running poll must not supersede.
  assert.notEqual(sandbox.initialSummaryStartedAtRef.current, null);

  // The summary paint owes its details, so one hydration is scheduled for it.
  await settled();
  assert.equal(sandbox.initialSummaryStartedAtRef.current, null);
  assert.equal(forced.length, 0);
  assert.equal(timers.length, 1);

  // The hydration read answers with the previous scan while its rebuild runs in
  // the background, so the sidebar asks again instead of leaving rows pending.
  for (let round = 0; round < 2; round += 1) {
    timers.shift()();
    await settled();
    assert.equal(forced.length, round + 1);
    assert.equal(timers.length, 1);
  }

  // The details landed: no further hydration is asked for.
  timers.shift()();
  await settled();
  assert.equal(forced.length, 3);
  assert.equal(timers.length, 0);
});

test("the hydration retries stop rather than polling for details forever", async () => {
  const code = ts.transpileModule(`let attempts = 0;\n${hydrationSnippet()}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const timers = [];
  let forced = 0;
  const sandbox = {
    isFirst: true,
    active: true,
    loadSessions: async (_showLoading, force) => {
      if (force) forced += 1;
      return true;
    },
    detailsHydrationTimerRef: { current: null },
    initialSummaryStartedAtRef: { current: Date.now() },
    setTimeout: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimeout: () => {},
    SESSION_DETAILS_HYDRATION_DELAY_MS: 750,
    SESSION_DETAILS_HYDRATION_ATTEMPTS: 8,
  };
  vm.runInNewContext(code, sandbox);
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  await settled();
  for (let round = 0; round < 12 && timers.length > 0; round += 1) {
    timers.shift()();
    await settled();
  }
  assert.equal(forced, 8);
  assert.equal(timers.length, 0);
  assert.equal(sandbox.initialSummaryStartedAtRef.current, null);
});

test("a running poll cannot supersede a summary that has not answered yet", async () => {
  const code = ts.transpileModule(`(async (initialSummaryStartedAtRef, data, sessionListVersionRef, loadSessions) => {\n${runningPollGuardSnippet()}\n})`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const decide = vm.runInNewContext(code, { Date, INITIAL_SUMMARY_WAIT_MS: 15_000, applyRunning: () => {} });
  let loads = 0;
  const loadSessions = async () => { loads += 1; };
  const sessionListVersionRef = { current: 5 };
  const initialSummaryStartedAtRef = { current: Date.now() };
  const data = { sessionListVersion: 7 };

  // The list's version is unknown while the first summary is in flight, so a
  // different number says nothing and a full scan would only replace that summary.
  await decide(initialSummaryStartedAtRef, data, sessionListVersionRef, loadSessions);
  assert.equal(loads, 0);

  // Once the summary settled, the same answer is a real invalidation.
  initialSummaryStartedAtRef.current = null;
  await decide(initialSummaryStartedAtRef, data, sessionListVersionRef, loadSessions);
  assert.equal(loads, 1);

  // A poll that agrees with the list reloads nothing.
  sessionListVersionRef.current = 7;
  await decide(initialSummaryStartedAtRef, data, sessionListVersionRef, loadSessions);
  assert.equal(loads, 1);
});

test("the running poll keeps the same Set while the running ids stay the same", () => {
  const previous = new Set(["a", "b"]);
  assert.equal(sameIdsOr(previous, ["b", "a"]), previous);
  assert.equal(sameIdsOr(previous, ["a", "b", "b"]), previous);
  assert.deepEqual([...sameIdsOr(previous, ["a"])], ["a"]);
  assert.deepEqual([...sameIdsOr(previous, ["a", "c"])], ["a", "c"]);
  const empty = new Set();
  assert.equal(sameIdsOr(empty, []), empty);
});

test("a read or a mark in another tab reaches this one: the storage handler adopts that tab's write", async () => {
  const { parseUnreadMarks, sameMarksOr } = await jiti.import("@/lib/unread-markers.ts");
  const updaters = [];
  const added = [];
  const removed = [];
  const cleanup = runEffect("const onStorage = (event: StorageEvent) => {", {
    UNREAD_SESSIONS_STORAGE_KEY: "pi-web:unread-session-ids",
    parseUnreadMarks,
    sameMarksOr,
    setUnreadMarks: (updater) => updaters.push(updater),
    window: {
      addEventListener: (type, handler) => added.push([type, handler]),
      removeEventListener: (type, handler) => removed.push([type, handler]),
    },
  });
  // The listener is on the storage event, which the browser fires only in the
  // tabs that did not write, and there is exactly one of it.
  assert.deepEqual(added.map(([type]) => type), ["storage"]);
  const onStorage = added[0][1];
  const marks = (entries) => new Map(entries);

  // Another key's write never touches the unread markers.
  onStorage({ key: "pi-web:terminal-theme", newValue: '{"a":1}' });
  assert.equal(updaters.length, 0);

  // The other tab read the session: the key (or all of storage) went away.
  onStorage({ key: "pi-web:unread-session-ids", newValue: null });
  assert.deepEqual([...updaters.pop()(marks([["a", 1], ["b", 2]]))], []);

  // The other tab wrote a newer set; it replaces this tab's, stale markers and all.
  onStorage({ key: "pi-web:unread-session-ids", newValue: '{"a":1,"b":2,"c":3}' });
  assert.deepEqual([...updaters.pop()(marks([["a", 1], ["d", 4]]))], [["a", 1], ["b", 2], ["c", 3]]);

  // The same markers keep the same Map: no re-render, so no echo of the write back.
  onStorage({ key: "pi-web:unread-session-ids", newValue: '{"a":1}' });
  const unchanged = marks([["a", 1]]);
  assert.equal(updaters.pop()(unchanged), unchanged);
  // A marker's time is part of it: a later mark of the same session is adopted.
  onStorage({ key: "pi-web:unread-session-ids", newValue: '{"a":5}' });
  assert.deepEqual([...updaters.pop()(unchanged)], [["a", 5]]);

  // A malformed write means no markers, not a crash.
  onStorage({ key: "pi-web:unread-session-ids", newValue: "{not json" });
  assert.deepEqual([...updaters.pop()(marks([["a", 1]]))], []);

  // The listener is registered for the storage event and taken off again, so a
  // remounted sidebar has one handler and not two.
  cleanup();
  assert.deepEqual(removed, added);
});

test("the favicon counts sessions that finished while the tab was hidden (#1484)", async () => {
  const { countFaviconUnread } = await jiti.import("@/lib/favicon-badge.ts");

  /** What the sidebar hands the tab's icon for one set of rows. */
  const badge = (unread, hidden) => {
    const synced = [];
    runEffect("syncFaviconBadge({", {
      syncFaviconBadge: (counts) => synced.push(counts),
      countFaviconUnread,
      awaitingInputSessionIds: new Set(["waiting"]),
      unreadSessionIds: new Set(unread),
      hiddenFinishedSessionIds: hidden,
    });
    assert.equal(synced.length, 1, "one badge per state change");
    return copied(synced[0]);
  };

  // The rows exclude the selected session ("already looking"), which is false
  // while hidden, so those ids are counted beside the unread ones.
  assert.deepEqual(badge(["read"], new Set(["read", "hidden"])), { awaiting: 1, unread: 2 });
  // Nothing finished unseen: the unread rows alone are the badge, and a sidebar
  // whose owner never reports hidden finishes (the prop is absent) is the same.
  assert.deepEqual(badge(["read"], new Set()), { awaiting: 1, unread: 1 });
  assert.deepEqual(badge(["read", "other"], undefined), { awaiting: 1, unread: 2 });
});

test("every way of opening a session reveals its row through one effect keyed on the selected id (#1595)", () => {
  // The list is still loading: the selection waits, it is not dropped.
  const waiting = revealHarness();
  waiting.look({ selectedSessionId: "main", loading: true });
  assert.deepEqual(waiting.asked.reveal, []);
  assert.equal(waiting.sandbox.openRevealRef.current, "main", "the row is still owed");

  // The list landed: the row is asked for, and scrolled only as far as needed.
  waiting.look({ loading: false });
  assert.deepEqual(copied(waiting.asked.reveal), [{ id: 1, at: REVEAL_AT, rowKey: "session:group:main", block: "nearest" }]);

  // The same selection again — a run, the running poll, a list reload, another
  // tab's change — moves nothing: the row was revealed once.
  waiting.look({ allSessions: [session("main"), session("later", { modified: BASE + 60_000 })] });
  assert.equal(waiting.asked.reveal.length, 1, "one reveal per selection");
  assert.equal(waiting.sandbox.openRevealRef.current, null);

  // A new selection is noted and revealed at once, and its row is the tree's own.
  waiting.look({ selectedSessionId: "later" });
  assert.deepEqual(copied(waiting.asked.reveal[1]), { id: 2, at: REVEAL_AT, rowKey: "session:group:later", block: "nearest" });

  // The ui state is not read yet, or the browser's folds are not back: the row
  // would be looked for in a tree that is not the one the reader is shown.
  for (const gate of [{ uiStateLoaded: false }, { sidebarPrefsRestored: false }]) {
    const held = revealHarness();
    held.look({ selectedSessionId: "main", ...gate });
    assert.deepEqual(held.asked.reveal, [], JSON.stringify(gate));
    assert.equal(held.sandbox.openRevealRef.current, "main", "still owed once the gate opens");
    held.look({ uiStateLoaded: true, sidebarPrefsRestored: true });
    assert.equal(held.asked.reveal.length, 1);
  }

  // A session the rows do not hold (deleted meanwhile, or archived) asks for nothing.
  const missing = revealHarness();
  missing.look({ selectedSessionId: "gone" });
  assert.deepEqual(missing.asked.reveal, []);
  assert.deepEqual(missing.asked.pinnedSaved, []);
});

test("the row is revealed only while the main tree is the tree on the page", () => {
  const onSessionsTab = { stacked: false, sidebarTab: "sessions", archiveView: false, sessionSearchOpen: false, sessionSearchQuery: "" };
  assert.equal(mainTreeIsShown(onSessionsTab), true);
  // No tabs at all (the files under the sessions): the tree is always there.
  assert.equal(mainTreeIsShown({ ...onSessionsTab, stacked: true, sidebarTab: "files" }), true);
  // The files tab in its place.
  assert.equal(mainTreeIsShown({ ...onSessionsTab, sidebarTab: "files" }), false);
  // The archive view, or search results laid over the tree.
  assert.equal(mainTreeIsShown({ ...onSessionsTab, archiveView: true }), false);
  assert.equal(mainTreeIsShown({ ...onSessionsTab, sessionSearchOpen: true, sessionSearchQuery: "note" }), false);
  // The field is open but holds nothing: those are still the tree's rows.
  assert.equal(mainTreeIsShown({ ...onSessionsTab, sessionSearchOpen: true, sessionSearchQuery: "   " }), true);

  // A selection waiting behind that gate is revealed when the reader comes back.
  const away = revealHarness();
  away.look({ selectedSessionId: "main", mainTreeShown: false });
  assert.deepEqual(away.asked.reveal, []);
  away.look({ mainTreeShown: true });
  assert.equal(away.asked.reveal.length, 1);
});

test("a fold over the row is opened the way the reader's own choice would open it", () => {
  const pinned = { version: 1, revision: 0, sessions: { main: { pinnedAt: BASE } }, projects: {} };
  const foldedPinned = revealHarness({ uiState: pinned, pinnedCollapsed: true });
  foldedPinned.look({ selectedSessionId: "main" });
  assert.deepEqual(foldedPinned.asked.pinned, [false]);
  assert.deepEqual(foldedPinned.asked.pinnedSaved, [false], "the choice is saved, not only applied for this reveal");
  assert.deepEqual(copied(foldedPinned.asked.reveal), [{ id: 1, at: REVEAL_AT, rowKey: "session:pinned:main", block: "nearest" }]);
  // The section open already: nothing is written, the row is only scrolled to.
  const openPinned = revealHarness({ uiState: pinned, pinnedCollapsed: false });
  openPinned.look({ selectedSessionId: "main" });
  assert.deepEqual(openPinned.asked.pinnedSaved, []);
  assert.equal(openPinned.asked.reveal.length, 1);

  // A group folded on purpose is opened, and counts as the newest choice.
  const folded = revealHarness({
    allSessions: [session("main"), session("other", { project: "/work/other" })],
    groupExpansion: { "/work/alpha": false, "/work/other": true },
    shownGroupExpansion: { "/work/alpha": false, "/work/other": true },
  });
  folded.look({ selectedSessionId: "main" });
  assert.equal(folded.asked.groupChoices.length, 1);
  const [choices, keys] = folded.asked.groupChoices[0];
  assert.deepEqual(copied(keys), ["/work/alpha"]);
  assert.equal(choices["/work/alpha"], true);
  assert.deepEqual(Object.keys(choices), ["/work/other", "/work/alpha"], "the opened group is re-inserted, so it is the newest choice");
  assert.deepEqual(copied(folded.asked.reveal), [{ id: 1, at: REVEAL_AT, rowKey: "session:group:main", block: "nearest" }]);

  // The recent list's folded section holds the row: it opens, and the other
  // folds the reader set stay folded.
  const recent = revealHarness({
    allSessions: [session("old", { modified: BASE - 30 * 86_400_000 })],
    listMode: "recent",
    recentList: { today: BASE, collapsed: new Set(["earlier", "yesterday"]) },
    recentCollapsed: ["earlier", "yesterday"],
  });
  recent.look({ selectedSessionId: "old" });
  assert.deepEqual(copied(recent.asked.recent), [["yesterday"]]);
  assert.deepEqual(copied(recent.asked.recentSaved), [["yesterday"]]);
  assert.deepEqual(copied(recent.asked.reveal), [{ id: 1, at: REVEAL_AT, rowKey: "session:recent:old", block: "nearest" }]);
});

test("the folds are back before the reveal is let go: the restore raises its flag last", () => {
  const order = [];
  const note = (what) => () => { order.push(what); };
  runEffect("const tab = loadSidebarTab();", {
    loadSidebarTab: () => "sessions",
    loadGroupExpansion: () => ({ "/work/alpha": false }),
    loadPinnedCollapsed: () => true,
    loadListMode: () => "recent",
    loadRecentCollapsed: () => ["yesterday"],
    loadArchiveCollapsed: () => ["/work/alpha"],
    loadFilesCollapsed: () => true,
    loadShowIgnoredFiles: () => true,
    forgetRetiredSidebarKeys: note("retired keys"),
    setSidebarTab: note("tab"),
    setGroupExpansion: note("groups"),
    setPinnedCollapsed: note("pinned section"),
    setListMode: note("list mode"),
    setRecentCollapsed: note("recent folds"),
    setArchiveCollapsed: note("archive folds"),
    setFilesCollapsed: note("files section"),
    setShowIgnoredFiles: note("ignored files"),
    setSidebarPrefsRestored: note("prefs restored"),
  });
  // Every fold the reveal may have to open is restored in this one batch, and
  // the flag the reveal waits on is raised after them (a group that reads as
  // open and then folds comes back over the row). The tab the server rendered
  // is never re-applied.
  assert.deepEqual(order, [
    "groups", "pinned section", "list mode", "recent folds", "archive folds", "files section", "ignored files",
    "prefs restored", "retired keys",
  ]);
});

test("a fork hands its focus rule to the open session's reveal and scrolls nothing itself", () => {
  /** A fork, run: the sandbox is the component's state, the arrays its reports. */
  const forkRun = ({ archiveView = false, panel = null } = {}) => {
    const asked = { reveal: [], groupChoices: [], selected: [], views: [], loads: 0 };
    const refs = {
      archiveCloseFocusRef: { current: null },
      openRevealFocusRef: { current: null },
      panelScrollTopsRef: { current: new Map() },
    };
    if (panel) refs.panelScrollTopsRef.current.set(panel, 120);
    const open = callbackOf("openForked", {
      ...refs,
      archiveView,
      sessionsPanelRef: { current: { querySelector: () => panel } },
      CSS: { escape: (value) => value },
      setArchiveView: (value) => { asked.views.push(value); },
      handleSelectSessionFromList: (info, _select, _reveal, options) => { asked.selected.push([info.id, options]); },
      loadSessions: async () => { asked.loads += 1; },
      // What the fork must not do: the open session's effect owns the reveal.
      setTreeReveal: (reveal) => { asked.reveal.push(reveal); },
      saveGroupChoices: (choices, keys) => { asked.groupChoices.push([choices, keys]); },
    });
    return { open, asked, refs };
  };

  /** An element the focus is on, answering `closest` for the rows it sits in. */
  const inside = (rows) => ({
    closest: (selector) => {
      const key = rows.find((name) => selector.includes(name));
      return key === undefined ? null : { name: key };
    },
  });

  const copy = session("copy");
  const fromRow = forkRun({ archiveView: true, panel: { name: "the main tree's scroller" } });
  fromRow.open(copy, "session:group:main");
  // Nothing is asked of the tree, and no fold choice is written: the reveal does both.
  assert.deepEqual(fromRow.asked.reveal, [], "the fork reveals no row of its own");
  assert.deepEqual(fromRow.asked.groupChoices, []);
  // The archive view goes back (the copy has no pin or archive flag), with the
  // main tree's saved scroll, which would be put back over the reveal.
  assert.deepEqual(fromRow.asked.views, [false]);
  assert.equal(fromRow.refs.panelScrollTopsRef.current.size, 0);
  // The copy opens as a row click opens it, and the drawer stays out of the way.
  assert.deepEqual(copied(fromRow.asked.selected), [["copy", { keepSidebarOpen: true }]]);
  assert.equal(fromRow.asked.loads, 1, "the route invalidated the list, so the next load has the copy");

  // Focus may move only from the row its Fork was clicked on, or the archive's Close.
  const focus = fromRow.refs.openRevealFocusRef.current;
  assert.equal(focus.sessionId, "copy");
  assert.equal(focus.takeFocusFrom(inside(["session:group:main"])), true);
  assert.equal(focus.takeFocusFrom(inside(["session:group:other"])), false);
  const archiveClose = { ...inside([]), name: "the archive's Back" };
  fromRow.refs.archiveCloseFocusRef.current = archiveClose;
  assert.equal(focus.takeFocusFrom(archiveClose), true, "the focus that fell to the archive's Close");
  assert.equal(focus.takeFocusFrom(inside(["session:group:copy"])), false, "anywhere else it stays put");

  // The toast's Open opens the copy as a row click does: no row may lose its focus.
  const fromToast = forkRun();
  fromToast.open(copy, null);
  assert.deepEqual(copied(fromToast.asked.selected), [["copy", { keepSidebarOpen: false }]]);
  assert.equal(fromToast.refs.openRevealFocusRef.current.takeFocusFrom(inside(["session:group:main"])), false);

  // The reveal carries that rule to the tree, for the copy's own session only.
  const takeFocusFrom = () => true;
  const carried = revealHarness({
    allSessions: [session("main"), copy],
    openRevealFocusRef: { current: { sessionId: "copy", takeFocusFrom } },
  });
  carried.look({ selectedSessionId: "copy" });
  assert.deepEqual(copied(carried.asked.reveal), [{ id: 1, at: REVEAL_AT, rowKey: "session:group:copy", block: "nearest", takeFocusFrom }]);

  // A rule left over for another session is dropped, not carried to this one.
  const notYours = revealHarness({
    allSessions: [session("main"), copy],
    openRevealFocusRef: { current: { sessionId: "main", takeFocusFrom } },
  });
  notYours.look({ selectedSessionId: "copy" });
  assert.deepEqual(copied(notYours.asked.reveal), [{ id: 1, at: REVEAL_AT, rowKey: "session:group:copy", block: "nearest" }]);
  assert.equal(notYours.sandbox.openRevealFocusRef.current, null, "the rule is used or dropped, never kept");
});
