import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";
import ts from "typescript";
import vm from "node:vm";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { SessionSidebar, projectMoveMenuItems, nearestEnabledKey, handOffDisabledKeyFocus, sameIdsOr } = await jiti.import("./SessionSidebar.tsx");
const { buildSessionTree, getRowOffsets, getVisibleRowIndices } = await jiti.import("@/lib/session-tree.ts");

const { UNASSIGNED } = await jiti.import("@/lib/project-groups.ts");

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

test("project menus offer moves only for pins, disabling the outer directions", () => {
  const projects = [
    { key: "/a", pinned: true }, { key: "/b", pinned: true },
    { key: "/c", pinned: false }, { key: "/d", pinned: false }, { key: UNASSIGNED, pinned: false },
  ];
  const moves = [];
  const menus = projects.map((project) => projectMoveMenuItems(projects, project, (key) => key, (...move) => moves.push(move)));
  assert.deepEqual(menus.map((items) => items.map(({ id, disabled }) => [id, disabled])), [
    [["move-up", true], ["move-down", false]],
    [["move-up", false], ["move-down", true]],
    [], [], [],
  ]);
  for (const item of menus.flat()) item.onSelect();
  assert.deepEqual(moves, [["/a", "/b", "after"], ["/b", "/a", "before"]]);
});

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
    const toasts = [];
    const performDelete = vm.runInNewContext(code, {
      useCallback: (callback) => callback,
      encodeURIComponent,
      fetch: async () => ({ ok }),
      clearDraft: (id) => cleared.push(id),
      onSessionDeleted: (id) => deleted.push(id),
      setConfirmDeleteRootId() {},
      loadSessions: async () => {},
      showToast: (msg, actions) => toasts.push({ msg, actions }),
    });
    await performDelete({ root: session("main"), subagents: [session("side"), session("worker")] });
    assert.deepEqual(cleared, ok ? ["main", "side", "worker"] : []);
    assert.deepEqual(deleted, ok ? ["main"] : []);
    assert.equal(toasts.length, ok ? 0 : 1);
  }
  // A project's Delete all sessions clears what the server says it deleted.
  assert.match(callbackBody("deleteFamilyIds"), /for \(const id of outcome\.deleted\) \{\s*clearDraft\(id\);/);
});

test("only Shift skips the session deletion confirmation", () => {
  assert.match(
    callbackBody("requestDelete"),
    /if \(shiftKey\) \{\s*void performDelete\(family\);\s*\} else \{[\s\S]*?setConfirmDeleteRootId\(family\.root\.id\);/,
  );
});

test("the default desktop sidebar opens on sessions with a closed files drawer", () => {
  const html = render({ selectedCwd: "/work/alpha", onOpenTerminal: noop });
  assert.match(html, /^<div class="session-sidebar is-files-below is-files-collapsed">/);
  assert.match(html, /aria-expanded="false" aria-controls="session-sidebar-files-body"/);
  assert.match(openingTag(html, "session-sidebar-files-body"), /hidden=""/);
  assert.match(html, /<select class="sidebar-list-mode-select"[^>]*><option value="recent" selected="">By date<\/option>/);
  assert.match(html, /<dialog class="sidebar-workplace" aria-labelledby="sidebar-workplace-title" aria-modal="true">/);
});

test("New without a project puts Choose or create first and temporary work last", () => {
  const dialog = render().match(/<dialog class="sidebar-workplace".*?<\/dialog>/s)?.[0];
  assert.ok(dialog);
  assert.deepEqual([...dialog.matchAll(/<strong>(.*?)<\/strong>/g)].map(match => match[1]), [
    "Choose or create a project", "Work outside a project",
  ]);
  assert.match(dialog, /class="sidebar-workplace-door is-next is-primary"/);
});

test("the fold's and the archive view's motions in the CSS last as long as the hook's phase", async () => {
  const { SIDEBAR_MOTION_MS } = await jiti.import("@/hooks/useSidebarMotion.ts");
  // A phase ends on its element's own end event, else a little after
  // SIDEBAR_MOTION_MS (hooks/useSidebarMotion.ts): every motion it waits for
  // lasts that long.
  for (const [selector, property] of [
    [".session-sidebar.is-files-folding .sidebar-files-body", "animation"],
    [".session-sidebar.is-files-folding.is-files-collapsed .sidebar-files-body", "animation"],
    [".sidebar-archive-view.is-entering", "animation"],
    [".sidebar-archive-view.is-leaving", "animation"],
  ]) {
    assert.match(sidebarRule(selector), new RegExp(`(?:^|\\s)${property}: [\\w-]+ ${SIDEBAR_MOTION_MS}ms `), selector);
  }
});

/** Actions are only usable inside the open drawer. */
function sectionKeys(html) {
  const start = html.indexOf('<div class="sidebar-drawer-actions"');
  return html.slice(start, html.indexOf("</div>", start));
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

test("the drawer has a persistent file search instead of a toolbar toggle", () => {
  assert.match(source, /fileSearchOpen=\{stacked \|\| fileSearchOpen\}\s+persistentSearch=\{stacked\}/);
  assert.match(explorerSource, /if \(fileSearchOpen && !persistentSearch\) searchInputRef.current/);
  const keys = sectionKeys(render({ selectedCwd: "/work/alpha", onOpenTerminal: noop }));
  assert.deepEqual(keyLabels(keys), [
    "Open workspace terminal",
    "Upload to project root expanded=false menu",
    "New folder",
    "Refresh file list",
    "Show ignored files pressed=false",
    "0 changed files (disabled) pressed=false",
  ]);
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
  assert.equal(clientHtml, serverHtml);
  assert.match(clientHtml, /^<div class="session-sidebar is-files-below is-files-collapsed">/);
  assert.match(openingTag(clientHtml, "session-sidebar-files-body"), /hidden=""/);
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
  const handler = between("const onStorage = (event: StorageEvent) => {", '\n    window.addEventListener("storage", onStorage);');
  const code = ts.transpileModule(handler, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const updaters = [];
  const onStorage = vm.runInNewContext(`${code}\nonStorage`, {
    UNREAD_SESSIONS_STORAGE_KEY: "pi-web:unread-session-ids",
    parseUnreadMarks,
    sameMarksOr,
    setUnreadMarks: (updater) => updaters.push(updater),
  });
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

  // The listener is registered for the storage event and taken off again.
  assert.match(source, /window\.addEventListener\("storage", onStorage\);/);
  assert.match(source, /window\.removeEventListener\("storage", onStorage\);/);
});

test("the favicon counts sessions that finished while the tab was hidden (#1484)", () => {
  // The rows exclude the selected session ("already looking"), which is false
  // while hidden: the badge takes those ids as a separate prop instead.
  assert.match(source, /hiddenFinishedSessionIds\?: Set<string>;/);
  assert.match(source, /countFaviconUnread\(unreadSessionIds, hiddenFinishedSessionIds\)/);
  assert.match(
    source,
    /\}, \[awaitingInputSessionIds, unreadSessionIds, hiddenFinishedSessionIds\]\);/,
  );
});

test("every way of opening a session reveals its row through one effect keyed on the selected id (#1595)", () => {
  const effect = between("const mainTreeShown = ", "\n  // Fork (the row menu's F)");
  // The tree is on the page: its tab (or no tabs), no archive view and no search results over it.
  assert.match(effect, /\(stacked \? filesCollapsed : sidebarTab === "sessions"\)\s+&& !archiveView\s+&& !sessionSearchQuery\.trim\(\)/);
  // A new selection is noted once, and revealed once when the tree can show it.
  assert.match(effect, /if \(selectedSessionId !== openRevealSessionIdRef\.current\) \{/);
  assert.match(effect, /if \(!sessionId \|\| loading \|\| !uiStateLoaded \|\| !sidebarPrefsRestored \|\| !mainTreeShown\) return;\n    openRevealRef\.current = null;/);
  assert.match(effect, /locateSessionRow\(\{/);
  // The folds are back first: the restore sets this flag in the same batch.
  assert.match(source, /if \(loadShowIgnoredFiles\(\)\) setShowIgnoredFiles\(true\);\n    setSidebarPrefsRestored\(true\);/);
  // It scrolls only as far as needed and moves focus only where a fork allows it.
  assert.match(effect, /block: "nearest",/);
  assert.match(effect, /focus\?\.sessionId === sessionId \? \{ takeFocusFrom: focus\.takeFocusFrom \} : \{\}/);
  // A fold over the row is opened as the user's own choice would be.
  assert.match(effect, /savePinnedCollapsed\(false\);/);
  assert.match(effect, /saveGroupChoices\(next, \[location\.projectKey\]\);/);

  // The fork has no reveal of its own any more: it hands its focus rule to the effect.
  const fork = callbackBody("openForked");
  assert.doesNotMatch(fork, /setTreeReveal/);
  assert.doesNotMatch(fork, /saveGroupChoices/);
  assert.match(fork, /openRevealFocusRef\.current = \{\s+sessionId: forked\.id,/);
  // Only the open session's effect and a moved group ask the main tree for a row.
  assert.equal(source.match(/\bsetTreeReveal\(\{/g)?.length, 2);
});
