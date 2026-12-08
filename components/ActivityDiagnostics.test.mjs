import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import test, { after, mock } from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { createJiti } from "jiti";
import { runStripped } from "../lib/__fixtures__/strip-types.mjs";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true, tryNative: false,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const {
  DIAGNOSTICS_CSS,
  DiagnosticsNumbers,
  DiagnosticsSessions,
  IssueList,
  debugFaults,
  debugTitleOf,
} = await jiti.import("./ActivityDiagnostics.tsx");
const { ActivityPanel } = await jiti.import("./ActivityPanel.tsx");
const { DEBUG_POLL_MS, DEBUG_TICK_MS, EMPTY_DEBUG_SERVER_READING } = await jiti.import("./debug-panel-state.ts");
const { enLocale } = await jiti.import("@/lib/i18n/messages/en.ts");
const { zhCNLocale } = await jiti.import("@/lib/i18n/messages/zh-CN.ts");
const { interpolateMessage } = await jiti.import("@/lib/i18n/format.ts");
const panelSource = await readFile(new URL("./ActivityDiagnostics.tsx", import.meta.url), "utf8");
const shellSource = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const sidebarSource = await readFile(new URL("./SessionSidebar.tsx", import.meta.url), "utf8");
const activitySource = await readFile(new URL("./ActivityPanel.tsx", import.meta.url), "utf8");

const h = React.createElement;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const t = (key, params) => {
  assert.equal(typeof enLocale.messages[key], "string", `missing translation ${key}`);
  return interpolateMessage(enLocale.messages[key], params);
};

function decode(html) {
  return html.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

/** Every aria-label, in order. */
function ariaLabels(html) {
  return [...html.matchAll(/aria-label="([^"]*)"/g)].map((match) => match[1]);
}

/** Every title attribute, in order. */
function titles(html) {
  return [...html.matchAll(/ title="([^"]*)"/g)].map((match) => match[1]);
}

/** What a sighted reader sees: the text between tags, the stylesheet left out. */
function visibleText(html) {
  return html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

/** Where a section's title starts: its class, since a title such as "SSE" is also a badge's word. */
function sectionTitleAt(html, key, from = 0) {
  const match = new RegExp(`class="debug-section-title[^"]*">${t(`debug.section.${key}`)}<`).exec(html.slice(from));
  return match ? from + match.index : -1;
}

/** The part of the markup from one section's title to the next one's. */
function section(html, key, nextKey) {
  const from = sectionTitleAt(html, key);
  assert.notEqual(from, -1, key);
  const to = nextKey ? sectionTitleAt(html, nextKey, from) : html.length;
  return html.slice(from, to);
}

/** The server column's head: its totals. */
function serverHead(html) {
  const column = section(html, "server");
  return column.slice(0, column.indexOf("</div>") + "</div>".length);
}

/** The connected pages, between the server's head and its sessions. */
function pageList(html) {
  const from = html.indexOf('<div class="debug-pages">');
  assert.notEqual(from, -1);
  return html.slice(from, html.indexOf('<div class="debug-list">', from));
}

/** The server's sessions, below its head and above any stylesheet the page brings. */
function sessionList(html) {
  const from = html.indexOf('<div class="debug-list">');
  assert.notEqual(from, -1);
  const style = html.indexOf("<style>", from);
  return html.slice(from, style === -1 ? html.length : style);
}

/** The chat's details under its row, up to the next row. */
function detailOf(html) {
  const from = html.indexOf('<div class="debug-detail">');
  assert.notEqual(from, -1);
  const to = html.indexOf('<div class="debug-row', from);
  return html.slice(from, to === -1 ? html.length : to);
}

/** One measure of the page's table, from its name to the next one's. */
function measure(html, key) {
  const from = html.indexOf(`<span class="debug-label">${t(`debug.section.${key}`)}</span>`);
  assert.notEqual(from, -1, key);
  const next = html.indexOf('<span class="debug-measure-name"', from);
  return html.slice(from, next === -1 ? html.indexOf("debug-col-server", from) : next);
}

/** The session list as lines: "# group", then rows "[sub ]name[ · this chat]" ("this chat": the row with the sidebar's bar). */
function sessionLines(html) {
  const list = sessionList(html);
  const lines = [];
  for (const match of list.matchAll(/class="debug-group-name">([^<]*)<|class="(debug-row(?: [a-z-]+)*)"|class="debug-row-name">([^<]*)<|class="debug-row-subagents"[^>]*>([^<]*)</g)) {
    if (match[1] !== undefined) lines.push(`# ${match[1]}`);
    else if (match[2] !== undefined) {
      if (!match[2].includes("debug-list-head")) lines.push({ classes: match[2] });
    }
    else if (match[3] !== undefined) lines[lines.length - 1].name = match[3];
    else lines[lines.length - 1].subagents = match[4] ?? "";
  }
  return lines.map((line) => (typeof line === "string"
    ? line
    : `${line.name}${line.subagents ?? ""}${line.classes.includes("is-current") ? " · this chat" : ""}`));
}

// The browser's clock is far from the server's: only the time since the answer counts.
const LOCAL = 50_000;
const SERVER = 9_000_000;

function client(extra = {}) {
  return {
    pageId: "page-mine-123",
    sessionId: "s1",
    selectedSessionId: "s1",
    mounted: true,
    wantsStream: true,
    connection: {
      sessionId: "s1",
      state: "connected",
      readyState: 1,
      openedAt: LOCAL - 5 * MINUTE,
      connectedAt: LOCAL - 5 * MINUTE + 200,
      lastSeenAt: LOCAL - 3 * SECOND,
      lastHeartbeatAt: LOCAL - 3 * SECOND,
      events: 12,
      opens: 1,
      retries: 0,
      retryDueAt: null,
      watchdogArmed: true,
      staleAfterMs: 45 * SECOND,
      lastError: null,
      lastClose: null,
    },
    released: { active: false, count: 0, lastAt: null },
    reattached: { count: 0, lastAt: null, lastReason: null },
    hiddenReleaseDueAt: null,
    hiddenGraceMs: 60 * SECOND,
    graceDueAt: null,
    run: { agentRunning: false, bashRunning: false, compacting: false, dialogs: 0 },
    lease: {
      renewIntervalMs: 15 * SECOND,
      renewStartedAt: LOCAL - 20 * SECOND,
      inFlightSince: null,
      requests: 2,
      unanswered: 0,
      errors: 0,
      last: { at: LOCAL - 5 * SECOND, durationMs: 18, outcome: "reply", httpStatus: 200, reply: { running: false, awaitingInput: false, subagentsActive: false } },
    },
    ...extra,
  };
}

function page(extra = {}) {
  return {
    at: LOCAL,
    client: client(),
    clientFailed: false,
    sources: [
      { id: 1, kind: "agent", label: "s1", state: "open", createdAt: LOCAL - 5 * MINUTE, opens: 1, errors: 0, lastOpenAt: LOCAL - 5 * MINUTE, lastErrorAt: null },
      { id: 2, kind: "file-watch", label: "/work/app/a.ts", state: "open", createdAt: LOCAL - MINUTE, opens: 1, errors: 0, lastOpenAt: LOCAL - MINUTE, lastErrorAt: null },
    ],
    visibility: { state: "visible", trackingSince: LOCAL - 10 * MINUTE, lastHiddenAt: LOCAL - 2 * MINUTE, lastVisibleAt: LOCAL - MINUTE, hiddenCount: 1 },
    protocol: "http/1.1",
    runningPoll: { count: 40, failures: 1, last: { at: LOCAL - SECOND, durationMs: 12, outcome: "ok", httpStatus: 200 } },
    pollInFlightSince: null,
    ...extra,
  };
}

function summary(sessionId, extra = {}) {
  return {
    sessionId, state: "alive", running: false, awaitingInput: false, subagent: false,
    eventStreams: 0, providers: 0, nextIdleCheckAt: null, forcedByStop: false, starts: 1, ...extra,
  };
}

function wrapper(extra = {}) {
  return {
    sessionId: "s1", state: "alive", stale: false, subagent: false, chatOnly: false,
    createdAt: SERVER - 6 * MINUTE, startedAt: SERVER - 6 * MINUTE, closingAt: null, extensions: "bound",
    run: { running: false, streaming: false, promptRunning: false, pendingPrompts: 0, bashRunning: false, compacting: false, retrying: false, queuedMessages: 0, waitingForMcp: false, runningTools: 0, mutatingCommands: 0, replacement: null },
    idle: { timeoutMs: 10 * MINUTE, nextCheckAt: SERVER + 8 * MINUTE + 30 * SECOND, lastResetAt: SERVER - 90 * SECOND, forcedByStop: false },
    awaitingInput: false, pendingUiRequests: 0, customUis: 0, eventListeners: 2,
    lastEvent: { type: "agent_end", at: SERVER - 90 * SECOND }, lastCommand: { type: "prompt", at: SERVER - 2 * MINUTE },
    ...extra,
  };
}

function reply() {
  return {
    now: SERVER,
    server: {
      startedAt: SERVER - 2 * 60 * MINUTE,
      idleTimeoutMs: 10 * MINUTE,
      heartbeatMs: 15 * SECOND,
      wrappers: { alive: 3, closing: 1, starting: 0 },
      eventStreams: { total: 3 },
      sseTotal: 5,
      pages: [
        { holder: "page-other-456", address: "192.168.1.20", client: "Safari · iOS", agent: 2, terminal: 1, fileWatch: 0 },
        { holder: "page-mine-123", address: "127.0.0.1", client: "Chrome · macOS", agent: 1, terminal: 0, fileWatch: 1 },
      ],
      fileWatches: 1,
      terminals: { count: 1, listeners: 1, detached: 0, exited: 0, nextCleanupAt: null },
    },
    sessions: [
      summary("other-session", { state: "closing" }),
      summary("notes-1", { awaitingInput: true, eventStreams: 1, nextIdleCheckAt: SERVER + 3 * MINUTE }),
      summary("s1", { eventStreams: 2, providers: 1, nextIdleCheckAt: SERVER + 8 * MINUTE + 30 * SECOND, starts: 2 }),
      summary("sub-xyz-789", { subagent: true, running: true, eventStreams: 1 }),
    ],
    session: {
      sessionId: "s1",
      wrapper: wrapper(),
      lifecycle: { starts: 2, firstStartedAt: SERVER - 30 * MINUTE, lastStartedAt: SERVER - 6 * MINUTE, lastClosedAt: SERVER - 7 * MINUTE },
      starting: false,
      providers: [{ name: "keepalive-ext", active: true, byFile: true }],
      eventStreams: [
        { holder: "page-other-456", address: "192.168.1.20", client: "Safari · iOS", openedAt: SERVER - 6 * MINUTE, connectedAt: SERVER - 6 * MINUTE, lastWriteAt: SERVER - 3 * SECOND, droppedEvents: 0, queuedBytes: 0 },
        { holder: "page-mine-123", address: "127.0.0.1", client: "Chrome · macOS", openedAt: SERVER - 5 * MINUTE, connectedAt: SERVER - 5 * MINUTE, lastWriteAt: SERVER - 3 * SECOND, droppedEvents: 0, queuedBytes: 0 },
      ],
      subagents: { active: false, runs: [], notifications: [] },
      pendingReports: [],
      mcp: null,
    },
  };
}

function server(extra = {}) {
  // Received 10 s (on the browser's clock) before the page was read.
  return { ...EMPTY_DEBUG_SERVER_READING, sessionId: "s1", reply: reply(), receivedAt: LOCAL - 10 * SECOND, roundTripMs: 42, requests: 5, ...extra };
}

function withDetail(extra) {
  const answer = reply();
  answer.session = { ...answer.session, ...extra };
  return server({ reply: answer });
}

const catalog = [
  { id: "s1", name: "Current chat", path: "", cwd: "/work/app", projectRoot: "/work/app", created: "", modified: "2026-10-01T00:00:00Z", messageCount: 2, firstMessage: "" },
  { id: "sub-xyz-789", name: "", path: "", cwd: "/work/app", projectRoot: "/work/app", created: "", modified: "2026-10-02T00:00:00Z", messageCount: 1, firstMessage: "explore the repo", relation: { kind: "subagent", parentSessionId: "s1", profile: "explore", description: "", status: "running" } },
  { id: "notes-1", name: "Weekly plan", path: "", cwd: "/work/notes", projectRoot: "/work/notes", created: "", modified: "2026-10-09T00:00:00Z", messageCount: 3, firstMessage: "" },
];

/** What the activity view shows from these readings, in the order its sections place them. */
function render(props = {}) {
  const view = {
    page: page(),
    server: server(),
    selectedSessionId: "s1",
    sessions: catalog,
    t,
    ...props,
  };
  const issues = debugFaults({
    page: view.page,
    server: view.server,
    selectedSessionId: view.selectedSessionId,
    titleOf: debugTitleOf(new Map(view.sessions.map((session) => [session.id, session]))),
    t,
  });
  return decode(renderToStaticMarkup(h(I18nProvider, null,
    issues.length > 0 ? h(IssueList, { issues }) : null,
    h(DiagnosticsSessions, view),
    h(DiagnosticsNumbers, view))));
}

/**
 * The rail's activity view as one panel, the read-out inside its sections. The page's own
 * reading comes from an effect, so a static render is the panel before its first tick: the
 * fold's numbers are empty here, and the faults a reading would raise are not raised.
 */
function renderPanel(extra = {}) {
  return decode(renderToStaticMarkup(h(I18nProvider, null, h(ActivityPanel, {
    tasks: [],
    sessionTitles: new Map(),
    onOpenTask: () => {},
    onRefresh: () => {},
    readerRef: { current: null },
    selectedSessionId: "s1",
    sessions: catalog,
    agents: {
      rootSession: catalog[0],
      subagents: [catalog[1]],
      selectedSessionId: "s1",
      runningSessionIds: new Set(["sub-xyz-789"]),
      onSelectSession: () => {},
      openSubagentTabIds: new Set(),
      onToggleSubagentTab: () => {},
    },
    notifications: [],
    onOpenNotification: () => {},
    ...extra,
  }))));
}

/** The panel's section titles, in the order a reader meets them. */
function panelSections(html) {
  return [...html.matchAll(/class="activity-section-title">([^<]*)</g)].map((match) => match[1]);
}

// ── The read-out's own clocks, run as the hook they are ──
// components/debug-readout.ts sets its 1 s tick, its poll and the listener that holds a tooltip
// still inside effects, which no static render runs. The hook shim this suite already uses for
// hooks — React aliased to it in a jiti graph of its own — runs one hook without a renderer.
const shimPath = fileURLToPath(new URL("../hooks/__fixtures__/react-hook-shim.mjs", import.meta.url));
// tryNative: false, because Bun imports a .ts natively and answers its `react` import out of its
// own registry, where the alias never applies and every hook call is invalid. The suite is one
// process with one module registry, so the copy another file loaded with the real React is dropped
// before this file loads its own, and that shim-backed copy again in after().
const nodeRequire = createRequire(import.meta.url);
function dropReadoutCopy() {
  const file = realpathSync(fileURLToPath(new URL("./debug-readout.ts", import.meta.url)));
  delete nodeRequire.cache[file];
  delete nodeRequire.cache[file.replaceAll("\\", "/")];
}
dropReadoutCopy();
after(dropReadoutCopy);
const hookJiti = createJiti(import.meta.url, { tsconfigPaths: true, tryNative: false, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useDebugReadout } = await hookJiti.import("./debug-readout.ts");

const settle = async () => {
  for (let index = 0; index < 10; index++) await new Promise((resolve) => setImmediate(resolve));
};

/** A server answer the poller accepts; which session it describes is not what these read. */
const SNAPSHOT = {
  now: 1_000,
  server: { startedAt: 0, wrappers: {}, eventStreams: { total: 0 }, sseTotal: 0, pages: [], terminals: {} },
  sessions: [],
  session: null,
};

/** An element with a tooltip, as a pointer event names it. `outside` ones the panel does not hold. */
class TitledElement {
  constructor(outside = false) { this.outside = outside; }
  closest(selector) { return selector === "[title]" ? this : null; }
}
class UntitledElement extends TitledElement {
  closest() { return null; }
}

/** The read-out's element: the pointer events it is given, and which of its rows are under it. */
function readoutElement() {
  const handlers = {};
  return {
    listening: () => Object.keys(handlers).filter((type) => handlers[type].length > 0),
    fire(type, event) {
      for (const handler of handlers[type] ?? []) handler(event);
    },
    addEventListener(type, handler) { (handlers[type] ??= []).push(handler); },
    removeEventListener(type, handler) { handlers[type] = (handlers[type] ?? []).filter((other) => other !== handler); },
    contains(node) { return node?.outside !== true; },
  };
}

/**
 * The read-out with the page and the network a browser would give it: a page that can be hidden,
 * a server that answers, a reader whose every call is one more reading. The clock is a mock's, so
 * a tick is exactly the milliseconds the test says.
 */
async function startReadout({ pollingMs = DEBUG_POLL_MS } = {}) {
  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    Element: globalThis.Element,
    fetch: globalThis.fetch,
    EventSource: globalThis.EventSource,
  };
  const listened = [];
  const page = Object.assign(new EventTarget(), {
    visibilityState: "visible",
    addEventListener(type, handler) {
      listened.push(type);
      EventTarget.prototype.addEventListener.call(this, type, handler);
    },
  });
  globalThis.document = page;
  // The hook sets its tick through window.setInterval; one object keeps the mock's timers in reach.
  globalThis.window = globalThis;
  globalThis.Element = TitledElement;
  const asked = [];
  const streams = [];
  globalThis.fetch = async (url, init = {}) => {
    asked.push({ url, method: init.method ?? "GET" });
    return { ok: true, status: 200, json: async () => SNAPSHOT };
  };
  // An event stream would be the read-out reconnecting to the chat, or keeping it open.
  globalThis.EventSource = class {
    constructor(url) { streams.push(url); }
    close() {}
  };
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const element = readoutElement();
  let readings = 0;
  const readerRef = { current: () => ({ pageId: "p1", sessionId: "s1", lease: { requests: (readings += 1) } }) };
  const hook = renderHook((props) => {
    const readout = useDebugReadout(props);
    // A commit hands the element to the ref before the effects run; the shim runs them as the
    // render returns, so handing it over here is the order the browser sees.
    readout.panelRef.current = props.element;
    return readout;
  }, { readerRef, selectedSessionId: "s1", pollingMs, element });

  const view = {
    detach: () => hook.unmount(),
    element,
    asked: () => asked.length,
    requested: () => asked.slice(),
    askedUrl: () => asked[asked.length - 1].url,
    streams: () => streams.slice(),
    listened: () => listened.slice(),
    reading: () => hook.result.page,
    shown: () => hook.result.shown.page,
    async tick(ms) {
      mock.timers.tick(ms);
      await settle();
      hook.flush();
    },
    async hide() {
      page.visibilityState = "hidden";
      page.dispatchEvent(new Event("visibilitychange"));
      await settle();
      hook.flush();
    },
    async show() {
      page.visibilityState = "visible";
      page.dispatchEvent(new Event("visibilitychange"));
      await settle();
      hook.flush();
    },
    async pointer(type, event) {
      element.fire(type, event);
      await settle();
      hook.flush();
    },
    async close() {
      hook.unmount();
      mock.timers.reset();
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete globalThis[key];
        else globalThis[key] = value;
      }
    },
  };
  await view.tick(0);
  return view;
}

test("a quiet page: no issue list, the meter's scale in its label, every section", () => {
  const html = render();
  assert.doesNotMatch(html, /<ul/, "no issues, no list");
  // The meter's name says what its slots count: the slots' own titles are not read inside an image.
  assert.ok(ariaLabels(html).includes("http/1.1 · six connections per origin, shared by all tabs · 2/6 · Agent 1 · File watch 1"), ariaLabels(html).join("\n"));
  for (const key of ["page", "stream", "lease", "server"]) {
    assert.ok(html.includes(`>${t(`debug.section.${key}`)}<`), key);
  }
  // Constants are scales and tooltips, never rows: the sentence is not on screen.
  const text = visibleText(html);
  assert.doesNotMatch(text, /six connections|every 15s|timeout 10m|stale after/);
  assert.doesNotMatch(html, /<dl|<dt|debug-panel-footer/);
  // The read-out has no header of its own: the rail titles it, offers the copy and counts the faults.
  assert.doesNotMatch(html, /debug-panel-header|debug-panel-copy|debug-panel-heading/);
  // No live region: a screen reader would read every change out.
  assert.doesNotMatch(html, /role="status"|aria-live/);
});

test("the meter names what it holds on h2 and with no protocol known, not a bare code and number", () => {
  const terminal = { id: 3, kind: "terminal", label: "/work/app", state: "open", createdAt: LOCAL - 30 * SECOND, opens: 1, errors: 0, lastOpenAt: null, lastErrorAt: null };
  const h2 = render({ page: page({ protocol: "h2", sources: [...page().sources, terminal] }) });
  assert.ok(ariaLabels(h2).includes("This page · Agent 1 · File watch 1 · Terminal 1 · h2"), ariaLabels(h2).join("\n"));
  assert.match(h2, /<span class="debug-chip is-dim">h2<\/span>/);
  const unknown = render({ page: page({ protocol: null }) });
  assert.ok(ariaLabels(unknown).includes("This page · Agent 1 · File watch 1 · unknown"));
  assert.doesNotMatch(unknown, /<span class="debug-chip is-dim">/);
});

test("a timeout: its sentence is written once, above the read-out", () => {
  const html = render({ server: server({ failure: { kind: "timeout", status: null, at: LOCAL - SECOND } }) });
  // The tone's mark and the sentence: no mark for what it is about, the sentence names it.
  assert.match(html, /<ul class="debug-issues"><li class="debug-issue is-warning"><svg[^>]*>(?:<path [^>]*><\/path>)+<\/svg><span class="debug-issue-text">/);
  const sentence = `${t("debug.poll.timeout", { seconds: 30 })} · 1s ago`;
  assert.ok(html.includes(`<span class="debug-issue-text">${sentence}</span>`));
  assert.equal(html.split(t("debug.poll.timeout", { seconds: 30 })).length - 1, 1, "once, in the issues");
});

test("server countdowns run on the server's clock plus the time since its answer", () => {
  const html = render();
  const text = visibleText(html);
  // 8m 30s left when the server answered, 10 s ago: 8m 20s, whatever the browser's clock says. The
  // chat's row shows minutes like every row; its tooltip has the seconds and what moves them.
  const all = titles(html);
  assert.ok(all.includes(`Reap countdown 8m 20s · timeout 10m 00s · reset 1m 40s ago · ${t("debug.server.idleHint")}`), all.join("\n"));
  assert.ok(all.includes("started 2× · last 6m 10s ago · closed 7m 10s ago"), "the chat's ↻ says when");
  assert.ok(text.includes("Uptime 2h 00m"));
  assert.ok(text.includes("↻2"));
  // The browser's own times run on its own clock: next renewal 10 s after the 30 s mark.
  assert.ok(all.includes("Next renewal in 10s · every 15s · 2 sent · 0 unanswered · 0 failed · this page page-min"));
  assert.ok(text.includes("Lease renews in 10s Last renewal answered · 18 ms · 5s ago"), text);
  // Both bars fill as time passes: the stream's toward its watchdog, the lease's toward its renewal
  // (5 s of 15 gone).
  assert.match(measure(html, "lease"), /<span class="debug-bar-fill" style="width:33\.33[0-9]*%">/);
  assert.match(measure(html, "stream"), /<span class="debug-bar-fill" style="width:6\.66[0-9]*%">/);
  // Their times in whole seconds, never ms: an age rounds down, a countdown up. A round trip keeps its ms.
  const fresh = render({
    page: page({ client: client({
      connection: { ...client().connection, lastSeenAt: LOCAL - 400, lastHeartbeatAt: LOCAL - 400 },
      lease: { ...client().lease, renewStartedAt: LOCAL - 29_700, last: { ...client().lease.last, at: LOCAL - 300 } },
    }) }),
  });
  assert.match(measure(fresh, "stream"), /<span class="debug-value is-[a-z]+" title="[^"]*">data 0s ago<\/span>/);
  assert.match(measure(fresh, "lease"), /<span class="debug-value is-muted" title="[^"]*">renews in 1s<\/span>/);
  assert.ok(visibleText(measure(fresh, "lease")).includes("Last renewal answered · 18 ms · 0s ago"));
});

test("one boxed word per stream and provider: this page's first and filled, other pages' outlined", () => {
  const html = render();
  // The chat's badges sit in its row of the list, where every other session's are.
  const list = sessionList(html);
  const card = list.slice(list.indexOf("debug-row is-current"), list.indexOf("debug-detail"));
  assert.doesNotMatch(detailOf(html), /debug-badge/, "none in the details under it");
  const labels = ariaLabels(card);
  assert.ok(labels.includes("SSE: 2 (this page 1, other page 1)"), labels.join("\n"));
  assert.ok(!labels.some((label) => label.startsWith("Lease")), "the server keeps no leases to show");
  assert.ok(labels.includes("Liveness providers: 1"));
  // The badges say what they are: no "SSE" label before them, no icon in them; their titles say
  // which page, its browser and system, and its address.
  assert.doesNotMatch(card, /debug-client/);
  assert.match(card, /<span class="debug-row-badges"><span class="debug-run" title="SSE: 2 [^"]*" role="img" aria-label="SSE: 2 [^"]*"><span class="debug-badge is-accent is-filled" title="this page page-min · Chrome · macOS · 127.0.0.1 · connected 5m 10s ago · last write 13s ago">SSE<\/span><span class="debug-badge is-muted" title="other page page-oth · Safari · iOS · 192.168.1.20 · connected 6m 10s ago · last write 13s ago">SSE<\/span><\/span><span class="debug-run"/);
  assert.doesNotMatch(card, /debug-mini-label/);
  assert.doesNotMatch(card, />Lease</);
  // A provider's badge is its name.
  assert.match(card, /<span class="debug-badge is-name is-muted" title="keepalive-ext · active · by file">keepalive-ext<\/span>/);

  // The pages holding the server's streams, one row each, this page first on the current tint:
  // marks, browser and system, address, page, count; the server's total in the head.
  const pages = pageList(html);
  const icons = /<span class="debug-client" aria-hidden="true">(<svg [^>]*>.*?<\/svg>)+<\/span>/g;
  const rows = [...pages.replace(icons, "<icons>").matchAll(/<div class="(debug-page-row[^"]*)"[^>]*>(.*?)<\/div>/g)]
    .map((match) => `${match[1]}: ${visibleText(match[2])}`);
  assert.deepEqual(rows, [
    "debug-page-row debug-list-head: Connected pages 2 SSE 5 total",
    "debug-page-row is-current: Chrome · macOS 127.0.0.1 this page 2",
    "debug-page-row: Safari · iOS 192.168.1.20 page-oth 3",
  ]);
  // Every SSE kind counts, each a connection of the browser's pool; the title says which.
  assert.equal(pages.match(icons)?.length, 2, "two marks each, hidden from screen readers");
  assert.ok(titles(pages).includes("other page page-oth · Safari · iOS · 192.168.1.20 · SSE 3 · Agent 2 · Terminal 1"), titles(pages).join("\n"));
  assert.ok(titles(pages).includes("this page page-min · Chrome · macOS · 127.0.0.1 · SSE 2 · Agent 1 · File watch 1"));
  // A page opened without a page id or a known browser still gets its row.
  const bare = reply();
  bare.server.sseTotal = 1;
  bare.server.pages = [{ holder: null, address: null, client: null, agent: 1, terminal: 0, fileWatch: 0 }];
  const bareRow = pageList(render({ server: server({ reply: bare }) }));
  assert.match(bareRow, /<span class="debug-page-icons"><\/span><span class="debug-page-client is-dim">unknown browser<\/span><span class="debug-page-address">—<\/span><span class="debug-page-holder">no page id<\/span>/);
  const strip = serverHead(html);
  assert.doesNotMatch(strip, />SSE</, "the head no longer lists streams");
  assert.doesNotMatch(html, /debug-divider/);
  assert.doesNotMatch(visibleText(section(html, "page", "server")), /\d\/6/);
  assert.match(strip, /aria-label="File watches: 1"><span class="debug-badge is-muted" title="File watches: 1">File<\/span><\/span>/);
  assert.match(strip, /aria-label="Terminals: 1 [^"]*"><span class="debug-badge is-muted" title="Terminals: 1 [^"]*">Term<\/span><\/span>/);
  assert.ok(titles(strip).some((title) => title.startsWith("Timers: idle 10m 00s · heartbeat 15s\n3 alive · 1 closing · 0 starting")));
});

test("a starting stream is dashed amber, one dropping events amber; past the cap the rest is a count", () => {
  const stream = (holder, at, extra = {}) => ({ holder, openedAt: at, connectedAt: at, lastWriteAt: null, droppedEvents: 0, queuedBytes: 0, ...extra });
  const eventStreams = [
    stream("page-mine-123", SERVER - 5 * MINUTE, { connectedAt: null }),
    stream("page-other-456", SERVER - 6 * MINUTE, { droppedEvents: 2 }),
    ...[5, 4, 3, 2, 1, 0].map((index) => stream(`page-x-${index}`, SERVER - index * SECOND)),
  ];
  const list = sessionList(render({ server: withDetail({ eventStreams }) }));
  const from = list.indexOf('<span class="debug-run" title="SSE: 8 (this page 1, other page 7)"');
  assert.notEqual(from, -1);
  const run = list.slice(from, list.indexOf('<span class="debug-run"', from + 1));
  assert.equal(run.match(/>SSE<\/span>/g).length, 3, "three badges, a row's cap");
  assert.match(run, /<span class="debug-run-more">\+5<\/span><\/span>$/);
  // This page's own still starting: filled, amber and dashed; another page's that dropped events: amber, solid.
  assert.match(run, /^[^>]*><span class="debug-badge is-warning is-filled is-dashed" title="this page page-min · starting the session">SSE<\/span>/);
  assert.match(run, /<span class="debug-badge is-warning" title="other page page-oth · connected 6m 10s ago · 2 dropped">SSE<\/span>/);
  assert.equal(run.match(/is-filled/g).length, 1, "only this page's is filled");
});

test("a session row: up to three SSE and one Provider badge, then counts; this page's streams filled", () => {
  const answer = reply();
  answer.sessions = answer.sessions.map((entry) => (entry.sessionId === "notes-1" ? { ...entry, eventStreams: 5, providers: 2 } : entry));
  const grace = { id: 3, kind: "agent", label: "notes-1", state: "open", createdAt: LOCAL - MINUTE, opens: 1, errors: 0, lastOpenAt: null, lastErrorAt: null };
  const list = sessionList(render({ page: page({ sources: [...page().sources, grace] }), server: server({ reply: answer }) }));
  const from = list.indexOf('<div class="debug-row" title="notes-1');
  const row = list.slice(from, list.indexOf("</div>", from));
  const badges = row.slice(row.indexOf('<span class="debug-row-badges">'), row.indexOf('<span class="debug-row-idle'));
  assert.equal(badges, [
    '<span class="debug-row-badges">',
    '<span class="debug-run" title="5 event streams" role="img" aria-label="5 event streams">',
    '<span class="debug-badge is-accent is-filled" title="5 event streams">SSE</span>',
    '<span class="debug-badge is-muted" title="5 event streams">SSE</span>',
    '<span class="debug-badge is-muted" title="5 event streams">SSE</span>',
    '<span class="debug-run-more">+2</span></span>',
    '<span class="debug-run" title="2 liveness providers" role="img" aria-label="2 liveness providers">',
    '<span class="debug-badge is-muted" title="2 liveness providers">Provider</span>',
    '<span class="debug-run-more">+1</span></span>',
    "</span>",
  ].join(""));
  // A wide panel's two columns leave the list narrow: the title keeps room, the badges wrap.
  const wide = panelSource.slice(0, panelSource.indexOf("@container debug-panel (max-width: 520px)"));
  assert.match(wide, /\.debug-row \{[^}]*grid-template-columns: 14px minmax\(96px, 1fr\) auto 104px;/);
  assert.match(wide, /\.debug-row-badges \{[^}]*flex-wrap: wrap;\s*justify-content: flex-end;/);
  // A narrow panel puts them on a line of their own under the title, which keeps its width.
  const narrow = panelSource.slice(panelSource.indexOf("@container debug-panel (max-width: 520px)"));
  assert.match(narrow, /\.debug-row \{\s*grid-template-columns: 14px minmax\(0, 1fr\) 64px;/);
  assert.match(narrow, /\.debug-row-badges \{\s*grid-column: 2 \/ -1;\s*grid-row: 2;\s*flex-wrap: wrap;/);
});

test("the meter's slots say what holds them: SSE, File, Term; a connecting one dashed amber, empty ones dotted", () => {
  const extra = (id, kind, label, createdAt, state = "open") => ({ id, kind, label, state, createdAt, opens: 1, errors: 0, lastOpenAt: null, lastErrorAt: null });
  const [chat, watch] = page().sources;
  const sources = [chat, extra(3, "agent", "notes-1", LOCAL - 4 * MINUTE), watch, extra(4, "terminal", "/work/app", LOCAL - 30 * SECOND, "connecting")];
  const html = render({ page: page({ sources }) });
  const tile = section(html, "page", "server");
  const meterFrom = tile.indexOf('<span class="debug-meter"');
  const meter = tile.slice(meterFrom, tile.indexOf("</div>", meterFrom));
  const slots = [...meter.matchAll(/<span class="(debug-(?:badge|slot)[^"]*)"[^>]*>([^<]*)<\/span>/g)].map((match) => `${match[1]}: ${match[2]}`);
  assert.deepEqual(slots, [
    "debug-badge debug-slot is-accent is-filled: SSE",
    "debug-badge debug-slot is-muted: SSE",
    "debug-badge debug-slot is-muted: File",
    "debug-badge debug-slot is-warning is-dashed: Term",
    "debug-slot is-empty: ",
    "debug-slot is-empty: ",
  ]);
  assert.match(meter, /title="Terminal · app · connecting · opened 1× · 0 errors · 30s ago">Term</);
  // Source text, on purpose: a dotted border is a declaration; a render gives class names, and no
  // browser check on this branch paints this panel.
  assert.match(panelSource, /\.debug-slot\.is-empty \{\s*border: 1px dotted var\(--border\);/);
  // The words follow the language; "SSE" stays as it is.
  const zh = (key, params) => interpolateMessage(zhCNLocale.messages[key], params);
  const zhHtml = render({ page: page({ sources }), t: zh });
  const zhFrom = zhHtml.indexOf('<span class="debug-meter"');
  const zhMeter = zhHtml.slice(zhFrom, zhHtml.indexOf("</div>", zhFrom));
  assert.deepEqual([...zhMeter.matchAll(/class="debug-badge[^"]*"[^>]*>([^<]*)</g)].map((match) => match[1]), ["SSE", "SSE", "文件", "终端"]);
});

test("sessions on the server: grouped by project, the chat's first, and a subagent none of them", () => {
  // A subagent is listed once, in the rail's Agents section. Its family's row says how many the
  // family holds; a row of its own here was the same child said twice, inches apart.
  assert.deepEqual(sessionLines(render()), [
    "# app",
    "Current chat+1 · this chat",
    "# notes",
    "Weekly plan",
    "# Not in the session list",
    "other-se",
  ]);
  const list = sessionList(render());
  assert.match(list, /class="debug-row is-current has-detail" title="this chat · s1 · alive · 2 event streams · 1 liveness providers · reap countdown 8m · started 2×">/);
  // The chat's row: the sidebar's short bar beside its status, its badges with their holders, its
  // details below it on the same tint.
  const current = list.slice(list.indexOf("debug-row is-current"));
  assert.match(current, /<span class="debug-row-status"><span class="debug-status" role="img" aria-label="alive"/);
  assert.match(current, /aria-label="SSE: 2 \(this page 1, other page 1\)"/);
  assert.match(current, /<\/div><div class="debug-detail"><div class="debug-detail-line"><span class="debug-detail-id">s1<\/span>/);
  // Source text, on purpose: the radius that squares a row's bottom edge and the pseudo-element's
  // bar are painted, not rendered — the markup beside these carries only the class names.
  assert.match(panelSource, /\.debug-row\.has-detail \{\s*border-radius: 4px 4px 0 0;/);
  assert.match(panelSource, /\.debug-row\.is-current::before \{\s*content: "";\s*position: absolute;\s*top: 5px;\s*left: 0;\s*width: 3px;\s*height: 14px;/);
  assert.match(list, /<span class="session-tree-awaiting" role="img" aria-label="awaiting input" title="awaiting input"><\/span>/, "the sidebar's awaiting dot");
  // A subagent's running spinner belonged to its own row, and that row is gone: what a family
  // says now is how many subagents it holds.
  assert.match(list, /<span class="debug-row-subagents" title="1 subagent sessions, listed in Agents">\+1<\/span>/);
  assert.match(list, /<span class="debug-status-ring is-closing"><\/span>/);
  assert.match(list, /title="1 event streams" role="img" aria-label="1 event streams"><span class="debug-badge is-muted" title="1 event streams">SSE<\/span><\/span>/);
  // 3 min left when the server answered, 10 s ago.
  assert.match(list, /<span class="debug-row-idle-text">2m 50s<\/span>/, "to the second");
  // A head says what the columns are, above the first group.
  assert.match(list, /^<div class="debug-list"><div class="debug-row debug-list-head" aria-hidden="true"><span><\/span><span>Session<\/span><span class="debug-list-head-holders">Held by<\/span><span class="debug-list-head-idle">Reap countdown<\/span><\/div><div class="debug-group">/);
});

test("a chat that moved on waits for its own answer", () => {
  // The chat moved to s2: the answer about s1 still on screen is not s2's.
  const moved = render({ page: page({ client: client({ sessionId: "s2" }) }), selectedSessionId: "s2" });
  const list = sessionList(moved);
  assert.ok(list.startsWith(`<div class="debug-list"><div class="debug-empty">${t("debug.poll.waiting")}</div>`));
  assert.doesNotMatch(list, /debug-detail/);
});

test("a hidden page reads nothing and asks nothing; coming back does both at once", async () => {
  const view = await startReadout();
  try {
    const opened = view.reading();
    assert.ok(opened, "the page is read as the read-out opens");
    assert.equal(view.asked(), 1, "and the server asked once");

    // Four of the page's own ticks and two of the server's beats, all of them spent hidden.
    await view.hide();
    await view.tick(2 * DEBUG_POLL_MS);
    assert.equal(view.reading(), opened, "a page that shows nothing is not read or drawn each second");
    assert.equal(view.asked(), 1, "and its beat on the server asks nothing while it stays hidden");

    await view.show();
    assert.notEqual(view.reading(), opened, "the page's return reads at once");
    assert.equal(view.asked(), 2, "and asks now, not at the next beat");
    const returned = view.reading();

    await view.tick(DEBUG_TICK_MS);
    assert.notEqual(view.reading(), returned, "a visible page is read on every tick");

    // A visibilitychange that leaves the page hidden (a tab switched away and back, another window
    // taking focus) is not a return, and reads or asks nothing.
    const still = view.reading();
    const asked = view.asked();
    await view.hide();
    assert.equal(view.reading(), still, "still hidden: nothing read");
    assert.equal(view.asked(), asked, "nothing asked");
  } finally {
    await view.close();
  }
});

test("the read-out only reads: no stream of its own, no lease, nothing it writes", async () => {
  // "Read-only: nothing here starts, keeps alive or reconnects" is what the fold's tooltip promises.
  // The read-out's effects run here, so every request it ever made is one this test can name.
  const view = await startReadout();
  try {
    await view.hide();
    await view.tick(4 * DEBUG_POLL_MS);
    await view.show();
    await view.tick(DEBUG_POLL_MS);
    assert.ok(view.asked() >= 3, "it asked the server more than once over the run");
    assert.deepEqual([...new Set(view.requested().map((request) => request.url))], ["/api/agent/debug?session=s1"], JSON.stringify(view.requested()));
    assert.deepEqual([...new Set(view.requested().map((request) => request.method))], ["GET"], "no POST, and no DELETE to stop anything");
    assert.deepEqual(view.streams(), [], "no event stream: the chat's own is the chat's");
    assert.deepEqual(view.listened(), ["visibilitychange"], "and the one page event it watches");
  } finally {
    await view.close();
  }
});

test("the read-out asks the server on the beat it is given, faster while its numbers are open", async () => {
  // The four seconds the read-out's numbers are open to be read hold a request every 2 s, and the
  // five-second beat a folded read-out asks for holds only the first. The page's own readings run on
  // their own tick either way, so folding slows the asking, never the countdowns.
  const open = await startReadout({ pollingMs: DEBUG_POLL_MS });
  try {
    assert.equal(open.asked(), 1, "asked as the read-out opens");
    await open.tick(DEBUG_POLL_MS - 1);
    assert.equal(open.asked(), 1, "nothing before the beat is due");
    await open.tick(1);
    assert.equal(open.asked(), 2, `one more at ${DEBUG_POLL_MS}ms`);
    await open.tick(DEBUG_POLL_MS);
    assert.equal(open.asked(), 3, "then one per beat");
    assert.equal(open.askedUrl(), "/api/agent/debug?session=s1", "about the session on screen");
  } finally {
    await open.close();
  }

  // ActivityPanel's SLOW_POLL_MS: what the fold asks for once its numbers are out of the way.
  const folded = await startReadout({ pollingMs: 5 * SECOND });
  try {
    await folded.tick(4 * SECOND);
    assert.equal(folded.asked(), 1, "the folded beat asked nothing while the open one asked twice");
    assert.ok(folded.reading(), "while the page kept being read on its own tick");
    await folded.tick(SECOND);
    assert.equal(folded.asked(), 2, "and one at its own 5s");
  } finally {
    await folded.close();
  }
});

test("server states, run statuses and close reasons read as words, not codes", () => {
  const html = render({
    page: page({ client: client({ connection: { ...client().connection, lastClose: { reason: "set_tools", at: LOCAL - 4 * SECOND } } }) }),
    server: withDetail({
      subagents: {
        active: true,
        runs: [
          { sessionId: "sub-queued-1", parentSessionId: "s1", status: "queued", profile: "general", background: true, resumed: false, dispatchedAt: SERVER - 2 * SECOND, abortRequested: false, mcpWaiting: false },
          { sessionId: "sub-newer-2", parentSessionId: "s1", status: "paused", profile: null, background: false, resumed: false, dispatchedAt: null, abortRequested: true, mcpWaiting: false },
        ],
        notifications: [{ sessionId: "sub-queued-1", parentSessionId: "s1", since: SERVER - SECOND }],
      },
      mcp: {
        active: true, disposed: false, runActive: false, idleMs: 0, idleReleaseAt: null, problems: 0,
        servers: [
          { name: "github", scope: "global", state: "needs-auth", hasError: false, released: false },
          { name: "later", scope: "project", state: "warming", hasError: false, released: false },
        ],
      },
    }),
  });
  const stateTitle = titles(html).find((title) => title.startsWith("readyState 1"));
  assert.ok(stateTitle?.split("\n").includes("Last close tools changed · 4s ago"), stateTitle);
  assert.ok(stateTitle.split("\n").includes("Page wants it yes"));
  assert.ok(stateTitle.split("\n").includes("hidden 1× · last hidden 2m 00s ago"));
  const text = visibleText(html);
  // The runs are summed up in one line, never named here: they are listed in Agents.
  assert.ok(text.includes("2 runs · 1 running"), text);
  assert.ok(text.includes("12s ago") || text.includes("11s ago") || text.includes("10s ago"), text);
  assert.ok(text.includes("1 to deliver"), text);
  assert.ok(text.includes("stop requested 1"), text);
  assert.doesNotMatch(text, /general|sub-newe|notifying/);
  assert.ok(text.includes("a run is unsettled"));
  assert.ok(titles(html).includes("github (global) · Needs sign-in"));
  assert.ok(titles(html).includes("later (project) · warming"));

  const noReason = render({ page: page({ client: client({ connection: { ...client().connection, lastClose: { reason: null, at: LOCAL - SECOND } } }) }) });
  assert.ok(titles(noReason).some((title) => title.split("\n").includes("Last close — · 1s ago")));
});

test("an MCP server's state is never the dot's hue alone: words after the name, and the pill's name", () => {
  const servers = [
    { name: "github", scope: "global", state: "connected", hasError: false, released: false },
    { name: "linear", scope: "project", state: "needs-auth", hasError: false, released: false },
    { name: "fs", scope: "global", state: "connected", hasError: false, released: true },
    { name: "sentry", scope: "global", state: "failed", hasError: true, released: false },
    { name: "jira", scope: "global", state: "connected", hasError: true, released: false },
  ];
  const html = render({
    server: withDetail({ mcp: { active: true, disposed: false, runActive: false, idleMs: 0, idleReleaseAt: null, problems: 1, servers } }),
  });
  const card = detailOf(html);
  const pill = (name) => card.match(new RegExp(`<span class="debug-pill" role="img"[^>]*>(?:(?!</span></span>).)*?>${name}</span>.*?</span>(?=<span class="debug-(?:pill|chip)|</div>)`))?.[0];
  assert.match(pill("github"), /^<span class="debug-pill" role="img" aria-label="github \(global\) · Connected" title="github \(global\) · Connected"><span class="debug-dot is-ok" aria-hidden="true"><\/span><span>github<\/span><\/span>$/);
  assert.match(pill("linear"), /aria-label="linear \(project\) · Needs sign-in"[^>]*><span class="debug-dot is-warning" aria-hidden="true"><\/span><span>linear<\/span><span class="debug-pill-state">· Needs sign-in<\/span><\/span>$/);
  // Let go while idle: a dim ring and a dim name, no state word (it was connected).
  assert.match(pill("fs"), /aria-label="fs \(global\) · Connected · released"[^>]*><span class="debug-dot is-dim is-ring" aria-hidden="true"><\/span><span class="is-dim">fs<\/span><\/span>$/);
  assert.match(pill("sentry"), /aria-label="sentry \(global\) · Did not connect · error"[^>]*><span class="debug-dot is-error" aria-hidden="true"><\/span><span>sentry<\/span><span class="debug-pill-state">· Did not connect<\/span><\/span>$/);
  // Red beside a green dot of the same shape: the error is written out too.
  assert.match(pill("jira"), /<span class="debug-dot is-error" aria-hidden="true"><\/span><span>jira<\/span><span class="debug-pill-state">· error<\/span><\/span>$/);
  const text = visibleText(card);
  assert.ok(text.includes("linear · Needs sign-in") && text.includes("sentry · Did not connect"), text);
});

test("the run's chips show only what is true: no chip row while idle, amber for what waits", () => {
  const withRun = (run) => {
    const answer = reply();
    answer.session.wrapper = { ...answer.session.wrapper, run: { ...answer.session.wrapper.run, ...run } };
    answer.sessions = answer.sessions.map((entry) => (entry.sessionId === "s1" ? { ...entry, running: run.running ?? entry.running } : entry));
    return sessionList(render({ server: server({ reply: answer }) }));
  };
  assert.doesNotMatch(detailOf(render()), /debug-chip/);
  const busy = withRun({ running: true, streaming: true, promptRunning: true, pendingPrompts: 1, retrying: true });
  assert.match(detailOf(busy), /<span class="debug-chip is-dim">streaming<\/span><span class="debug-chip is-dim">prompt<\/span><span class="debug-chip is-warning">1 more prompts in flight<\/span><span class="debug-chip is-warning">retrying<\/span><span class="debug-line">/);
  const row = busy.slice(busy.indexOf("debug-row is-current"), busy.indexOf("debug-detail"));
  assert.match(row, /<span class="debug-status is-accent" title="running">/, "running is the status slot, not a chip");
});

/** The chat's wrapper closing after Stop, its row's summary saying so too. */
function closingAfterStop() {
  const answer = reply();
  answer.session = {
    ...answer.session,
    wrapper: wrapper({
      state: "closing",
      closingAt: SERVER - 3 * SECOND,
      idle: { timeoutMs: 10 * MINUTE, nextCheckAt: SERVER + 40 * SECOND, lastResetAt: null, forcedByStop: true },
    }),
  };
  answer.sessions = answer.sessions.map((entry) => (entry.sessionId === "s1"
    ? { ...entry, state: "closing", forcedByStop: true, nextIdleCheckAt: SERVER + 40 * SECOND }
    : entry));
  return server({ reply: answer });
}

test("notable states show in place and raise no fault", () => {
  const html = render({
    page: page({ client: client({ released: { active: true, count: 1, lastAt: LOCAL - MINUTE }, graceDueAt: LOCAL + 24 * SECOND }) }),
    server: closingAfterStop(),
  });
  assert.doesNotMatch(html, /<ul/, "a state that is only worth knowing is not a fault");
  const list = sessionList(html);
  const row = list.slice(list.indexOf("debug-row is-current"), list.indexOf("debug-detail"));
  assert.match(row, /<span class="debug-status-ring is-closing"><\/span>/);
  assert.match(detailOf(html), /<span class="debug-chip is-warning">closing 13s ago<\/span>/);
  // Closing after Stop: the stop square, then the time alone, amber; the tooltip says why.
  assert.match(row, /<span class="debug-row-idle is-warning" title="Reap countdown 30s · timeout 10m 00s · Stopped: [^"]*">[^]*?<span class="debug-row-forced" role="img" aria-label="closes in 30s \(after Stop\)"[^>]*><\/span><span class="debug-row-idle-text">30s<\/span>/);
  const stream = measure(html, "stream");
  assert.match(stream, /<span class="debug-chip is-accent">released while hidden<\/span><span class="debug-chip is-accent">Grace before close in 24s<\/span>/);
});

test("a session closing after Stop carries a stop square, not the amber alone", () => {
  const rowOf = (forcedByStop) => {
    const answer = reply();
    answer.sessions = answer.sessions.map((entry) => (entry.sessionId === "notes-1" ? { ...entry, awaitingInput: false, running: true, forcedByStop } : entry));
    const list = sessionList(render({ server: server({ reply: answer }) }));
    const from = list.indexOf('<div class="debug-row" title="notes-1');
    return list.slice(from, list.indexOf("</div>", from));
  };
  const forced = rowOf(true);
  const normal = rowOf(false);
  assert.match(forced, /<span class="debug-row-idle is-warning">[^]*?<span class="debug-row-forced" role="img" aria-label="closes in 2m 50s \(after Stop\)" title="closes in 2m 50s \(after Stop\)"><\/span><span class="debug-row-idle-text">2m 50s<\/span>/);
  assert.doesNotMatch(normal, /debug-row-forced/);
  // More than a class name apart: with every class dropped, the two rows still differ.
  const shape = (html) => html.replace(/ class="[^"]*"/g, "").replace(/ title="[^"]*"/g, "");
  assert.notEqual(shape(forced), shape(normal));
  // Kept at every width: the narrow rules hide the bar, never the square.
  const narrow = panelSource.slice(panelSource.indexOf("@container debug-panel (max-width: 520px)"));
  assert.doesNotMatch(narrow, /debug-row-forced/);
  // Source text, on purpose: a dotted ring is a declaration; the render above carries its classes.
  assert.match(panelSource, /\.debug-status-ring\.is-none \{\s*border-style: dotted;\s*border-color: var\(--text-dim\);/, "the no-wrapper ring is visible");
});

test("the sparklines draw the poll samples against the give-up mark", () => {
  const html = render({
    samples: {
      poll: [
        { ms: 41, tone: "dim", failed: false },
        { ms: 1000, tone: "dim", failed: false },
        { ms: 20, tone: "dim", failed: false },
        { ms: 30_000, tone: "warning", failed: true },
      ],
      running: [],
    },
  });
  const labels = ariaLabels(html);
  assert.ok(labels.includes("3 answers · median 41 ms · max 1s"), labels.join("\n"));
  // The values line up on the right, in ms in every language.
  // Source text, on purpose: alignment and width are layout, computed by a browser from these
  // declarations; the render above can only carry the element's classes and text.
  assert.match(panelSource, /\.debug-measures > \.debug-value \{\s*justify-self: end;\s*text-align: right;/);
  assert.equal(zhCNLocale.messages["debug.duration.ms"], "{count} ms");
  assert.ok(labels.includes("40 polls · 1 failed · not yet"));
  // A faint baseline under the bars, the chart's full width: a few short answers are no dashed line.
  assert.match(html, /<svg width="120" height="15" viewBox="0 0 120 15" aria-hidden="true"><rect x="0" y="14" width="120" height="1" style="fill:var\(--border\)"><\/rect><rect class="is-dim"/);
  const empty = section(html, "page", "server").split('aria-label="40 polls')[1];
  assert.match(empty, /^[^>]*><svg[^>]*><rect x="0" y="14" width="120" height="1" style="fill:var\(--border\)"><\/rect><\/svg>/, "drawn before the first sample");
  // Newest on the right, standing on the baseline; 41 ms and 20 ms are 1px stubs, 1 s is 3px, a poll given up on is a full bar.
  assert.match(html, /<rect class="is-dim" x="105" y="13" width="3" height="1" fill="currentColor"><\/rect>/);
  assert.match(html, /<rect class="is-dim" x="109" y="11" width="3" height="3" fill="currentColor"><\/rect>/);
  assert.match(html, /<rect class="is-dim" x="113" y="13" width="3" height="1" fill="currentColor"><\/rect>/);
  assert.match(html, /<rect class="is-warning" x="117" y="0" width="3" height="14" fill="currentColor"><\/rect>/);
  assert.match(html, /<span class="debug-value is-warning">—<\/span>/, "no round trip for a failure");
});

test("without a chat or with a reader that throws, the panel says so and still shows the server", () => {
  const failed = render({ page: page({ client: null, clientFailed: true }) });
  assert.ok(failed.includes(`<span class="debug-issue-text">${t("debug.stream.readerFailed")}</span>`));
  assert.ok(visibleText(failed).includes("Uptime 2h 00m"));
  const none = render({ page: page({ client: null }), selectedSessionId: null });
  assert.ok(visibleText(none).includes(t("debug.stream.noChat")));
  assert.ok(visibleText(none).includes(t("debug.server.noSession")));
  // Before the page has been read there are no numbers to draw; what the server answered for its
  // sessions is still the truth about them, so the list does not wait for the page.
  const before = render({ page: null });
  assert.doesNotMatch(before, /debug-numbers/, "no numbers before the first page reading");
  assert.ok(visibleText(before).includes("Current chat"));
});

test("the panel keeps to the theme and to Safari 16.2: tokens, the three state colors, no :has or nesting", () => {
  const colors = new Set((panelSource.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).map((color) => color.toLowerCase()));
  assert.deepEqual([...colors].sort(), ["#16a34a", "#d97706", "#ef4444"]);
  // The API floor, not the syntax floor: `components/client-syntax.test.mjs` walks every
  // component and hook for a RegExp lookbehind, which Safari parses only from 16.4, so that
  // half is not this file's to repeat. `AbortSignal.any` / `.timeout` are the same class of
  // promise and no tree-wide scan covers them.
  assert.doesNotMatch(panelSource, /AbortSignal\.(any|timeout)/, "Safari 16.2 has no AbortSignal.any / .timeout");
  const css = panelSource.slice(panelSource.indexOf("export const DIAGNOSTICS_CSS"));
  assert.doesNotMatch(css, /:has\(|&|transition/);
  // Rules are flat: only the container queries hold rules inside braces.
  const outside = css.replace(/@container debug-panel \(max-width: \d+px\) \{[^]*?\n {2}\}\n/g, "");
  // Two columns where the read-out is wide: the page's as wide as its own table, the server's
  // taking the rest; one above the other where the rail is narrower than that table.
  assert.match(css, /\.debug-cols \{\s*display: grid;\s*grid-template-columns: minmax\(320px, max-content\) minmax\(0, 1fr\);/);
  assert.match(css, /@container debug-panel \(max-width: 700px\) \{\s*\.debug-cols \{\s*grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(css, /\.debug-col-server \{\s*margin-left: 20px;\s*padding-left: 20px;\s*border-left: 1px solid var\(--border\);/);
  // A measure's details wrap in the table instead of widening it.
  assert.match(css, /\.debug-measure-sub,\s*\.debug-measure-empty \{\s*grid-column: 2 \/ -1;\s*width: 0;\s*min-width: 100%;/);
  assert.doesNotMatch(outside, /\{[^}]*\{/, "no nested rule");
  assert.match(css, /container-type: inline-size;\s*container-name: debug-panel;/);
  // The host owns the scroll, the padding, the background and the heading: the read-out takes
  // none of them, so a section of the rail and a wide read-out are drawn by the same rules.
  assert.match(css, /\.debug-panel \{\s*--dbg-ok: var\(--act-ok, #16a34a\);\s*--dbg-warn: var\(--act-warn, #d97706\);\s*--dbg-err: var\(--act-err, #ef4444\);\s*container-type: inline-size;\s*container-name: debug-panel;\s*display: flex;\s*min-width: 0;\s*flex-direction: column;\s*gap: 10px;/);
  // app/debug-panel.css draws the standalone Debug panel's .debug-panel as a white slab with a
  // drop shadow and an 80dvh clamp. The rail undoes it in one block of its own, which names those
  // properties, so the read-out's own rules are checked without it.
  const undo = /\.activity-panel \.debug-panel \{[^}]*\}/.exec(css)?.[0] ?? "";
  assert.match(undo, /max-height: none;\s*padding: 0;\s*border: 0;\s*border-radius: 0;\s*background: transparent;\s*box-shadow: none;/, "the rail undoes the debug panel's slab");
  assert.doesNotMatch(css.replace(undo, ""), /max-height|box-shadow: 0 |overflow: auto|position: fixed|is-embedded|debug-panel-header|debug-panel-copy/);
  assert.match(css, /@container debug-panel \(max-width: 520px\)/);
  // A rail tab has no Escape: it closes like every other tab. The handler it would need is an
  // effect's keydown listener, and a static render runs no effects, so the source is where this can
  // be read without a browser. That the read-out also keeps nothing alive is measured instead: see
  // "the read-out only reads", where its effects run.
  assert.doesNotMatch(panelSource, /addEventListener\("keydown"/);
});

function between(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.notEqual(from, -1, start);
  assert.notEqual(to, -1, end);
  return source.slice(from, to);
}

test("a tooltip holds the view still: the mouse on a titled element freezes what the panel shows", async () => {
  const view = await startReadout();
  try {
    assert.deepEqual(view.element.listening(), ["pointerover", "pointerleave"], "the read-out listens on its own element");
    const opened = view.reading();
    assert.equal(view.shown(), opened, "with the mouse resting nowhere the view shows the newest reading");

    // The mouse comes to rest on a row's tooltip. Every tick would rewrite the words under it, and
    // the browser hides and shows again a tooltip whose text changed, so the view keeps the reading
    // it had and catches up once the mouse is off.
    await view.pointer("pointerover", { pointerType: "mouse", target: new TitledElement() });
    const held = view.shown();
    await view.tick(DEBUG_TICK_MS);
    assert.notEqual(view.reading(), held, "readings go on underneath");
    assert.equal(view.shown(), held, "while the view holds the one the open tooltip names");

    await view.pointer("pointerleave", {});
    assert.equal(view.shown(), view.reading(), "the mouse moving off shows the newest reading again");

    // A touch shows no tooltips, so there is nothing to hold still.
    await view.pointer("pointerover", { pointerType: "touch", target: new TitledElement() });
    await view.tick(DEBUG_TICK_MS);
    assert.equal(view.shown(), view.reading(), "a finger holds nothing");

    // Nor does a row without a tooltip, nor a tooltip outside the read-out's element.
    await view.pointer("pointerover", { pointerType: "mouse", target: new UntitledElement() });
    await view.tick(DEBUG_TICK_MS);
    assert.equal(view.shown(), view.reading(), "no tooltip, nothing held");
    await view.pointer("pointerover", { pointerType: "mouse", target: new TitledElement(true) });
    await view.tick(DEBUG_TICK_MS);
    assert.equal(view.shown(), view.reading(), "a tooltip the read-out does not hold");

    // Closed, the listeners go with it: a panel no longer on screen holds no tooltip.
    view.detach();
    assert.deepEqual(view.element.listening(), []);
  } finally {
    await view.close();
  }
});

test("the activity view is one panel: faults, agents, commands, sessions, then one fold", () => {
  // AppShell cannot be rendered here: it imports next/navigation, which resolves only inside a
  // Next server, so the tab the rail is opened from is read off its source. What the panel itself
  // shows is rendered below.
  // One tab the rail always carries, without a close button, first in the default order.
  assert.match(shellSource, /const panelTabs: Tab\[\] = orderPanelTabs\(\[\s*\{\s*id: "bg-tasks",[^]*?kind: "bg-tasks" as const,\s*closable: false,\s*\},/);
  // Its count, and the button's badge, say what runs inside: the session's commands and its subagents.
  assert.match(shellSource, /const runningSubagents = activeSessionFamily\n\s*\? countRunningSubagents\(activeSessionFamily\.subagents, runningSessionIds\)/);
  assert.match(shellSource, /const activityRunningCount = bgTaskRunningCount \+ runningSubagents;/);
  assert.match(shellSource, /label: activityRunningCount > 0\n\s*\? translate\("activity\.tabCount", \{ count: activityRunningCount \}\)\n\s*: translate\("activity\.tab"\),/);

  // The faults a reading raises head the panel, above the agents at work. What a reader sees below
  // them is the rendered order; the faults need a page reading an effect takes, so only their place
  // in the source says they come first.
  assert.match(activitySource, /\{issues\.length > 0 && \([\s\S]*?<ActivityAgents \{\.\.\.agents\} \/>/);
  const panel = renderPanel();
  assert.deepEqual(panelSections(panel), [
    t("agentSwitcher.title"),
    t("activity.notifications"),
    t("bgTasks.title"),
    t("activity.sessions"),
    t("activity.diagnostics"),
  ], panelSections(panel).join(", "));
  // The fold starts open, so it is a way to get the numbers out of the way rather than a door that
  // has to be opened to see them: the disclosure says open, and the Copy button only an open fold
  // carries sits beside it.
  assert.match(panel, /<button type="button" class="activity-disclosure" aria-expanded="true"/);
  assert.match(panel, /<button type="button" class="activity-copy"/);
  // The sessions the server holds are what is running: a section of their own above the fold, saying
  // what they hold before the server has answered.
  const fold = panel.indexOf('class="activity-disclosure"');
  const list = panel.indexOf('<div class="debug-panel debug-sessions">');
  assert.ok(fold !== -1 && list !== -1 && list < fold, "the server's sessions sit outside the fold");
  assert.ok(panel.slice(list, fold).includes(t("debug.poll.waiting")), "the list is the read-out's own");
  // Only the numbers are foldable, and only they wait for the fold: mounted on opening, and on the
  // slower beat while they are closed. Which beat the closed fold asks for takes a click on the
  // disclosure and the poll timer the hook sets from it, neither of which a static render reaches;
  // what the hook does with the beat it is given is measured in the read-out's own tests below.
  assert.match(activitySource, /\{detailsOpen && \(\s*<DiagnosticsBoundary fallback=\{t\("debug\.failed"\)\}>\s*<DiagnosticsNumbers/);
  assert.match(activitySource, /pollingMs: detailsOpen \? DEBUG_POLL_MS : SLOW_POLL_MS/);
  // One host sheet plus the read-out's own, injected once for the panel rather than per part.
  assert.equal((panel.match(/<style>/g) ?? []).length, 2, "two sheets, once each");
  assert.equal(panel.split(`<style>${DIAGNOSTICS_CSS}</style>`).length - 1, 1, "the read-out's sheet, once");
  // The read-out's parts bring no stylesheet with them, so a page showing only them prints none.
  assert.doesNotMatch(render(), /<style>/);

  // Which handler a task card's button reaches, the tab it opens for the log, and the view that
  // tab shows: a prop and a callback inside AppShell, which nothing here can render.
  assert.match(shellSource, /onOpenTask=\{handleOpenBgOutputTab\}/);
  assert.match(shellSource, /const \[bgOutputTabs, setBgOutputTabs\] = useState<\{ taskId: string; label: string \}\[\]>\(\[\]\);/);
  assert.match(shellSource, /id: `bg:\$\{tab\.taskId\}`,[^]*?kind: "bg-output" as const,/);
  assert.match(shellSource, /<BgTaskOutputView\s+key=\{activeBgOutputTab\.taskId\}/);
  // No top-bar panel is left to hold open across a switch: what each of these handlers does with
  // it is read where it is written, since the component that holds the state cannot be rendered.
  for (const [name, next] of [["handleCwdChange", "handleSelectSession"], ["handleSelectSession", "handleNewSession"], ["handleNewSession", "hydrateSelectedSession"], ["handleSessionDeleted", "handleOpenFile"]]) {
    const panel = between(shellSource, `const ${name} = useCallback`, `const ${next} = useCallback`);
    assert.match(panel, /setActiveTopPanel\(null\);/, name);
  }
});

// ── The sidebar's running poll ──
// One `GET /api/agent/running` poll, lifted out of the sidebar and run, to see what it tells the
// read-out about itself. Its clock is the test's own, moved only by the answer and by the session-
// list reload a newer list makes the poll wait for, so a duration is a number the test wrote rather
// than one the machine happened to take.
const runningPollCode = between(sidebarSource, "const clearTimer = () => {", "const onVisibilityChange = () => {");

function startRunningPoll({ answerMs = 50, bodyMs = 150, reloadMs = 3000, fails = false } = {}) {
  const opened = Date.now();
  let now = opened;
  const requests = [];
  const loaded = [];
  const notes = [];
  const context = vm.createContext({
    // The page's clock, moved only by the two waits below.
    Date: { now: () => now },
    AbortController, Promise, Set, Math, JSON, Error, TypeError, console,
    document: { visibilityState: "visible" },
    // When the next poll is due is the scheduling's own claim, not one poll's.
    setTimeout: () => 0,
    clearTimeout: () => {},
    fetch: async (url) => {
      const request = { url };
      const index = requests.push(request) - 1;
      // Held until the test answers it, so two polls can be on their way at once.
      await new Promise((resolve) => { requests[index].resolve = resolve; });
      now += answerMs;
      if (fails) throw new TypeError("Failed to fetch");
      return {
        ok: true,
        status: 200,
        json: async () => {
          now += bodyMs;
          return { sessionListVersion: 8, runningSessionIds: [], awaitingInputSessionIds: [], serverNow: now };
        },
      };
    },
    // The session list moved on while the poll was out: the poll waits for this reload, and the
    // running sets come with it.
    loadSessions: async (_keep, _scan, _force, applyRunning) => {
      now += reloadMs;
      loaded.push("list");
      applyRunning?.();
    },
    stopped: false,
    timer: null,
    controller: null,
    runningPollAuthoritativeRef: { current: false },
    serverClockRef: { current: { note: () => {} } },
    runningObservedAtRef: { current: { latest: 0, before: 0 } },
    currentSuppressedCompletionSessionIdsRef: { current: new Set() },
    initialSummaryStartedAtRef: { current: null },
    sessionListVersionRef: { current: 7 },
    INITIAL_SUMMARY_WAIT_MS: 5000,
    RUNNING_SESSIONS_POLL_MS: 2500,
    sameIdsOr: (previous, next) => (previous.length === next.length ? previous : next),
    setRunningSessionIds: () => {},
    setAwaitingInputSessionIds: () => {},
    setSubagentsActiveSessionIds: () => {},
    noteUiRevision: () => {},
    // What the sidebar hands the read-out's record; what the record makes of it is
    // lib/page-debug.test.mjs' own claim.
    noteRunningPoll: (startedAt, outcome, httpStatus, endedAt) => notes.push({ startedAt, outcome, httpStatus, endedAt }),
  });
  const poll = runStripped(`${runningPollCode}\npoll`, context);
  const view = {
    notes,
    loaded,
    asked: () => requests.length,
    /** The clock as the poll sees it, from the moment the test started it. */
    elapsed: () => now - opened,
    poll: () => poll(),
    /** Every request on its way, answered at once. */
    async answerAll() { for (const request of requests) request.resolve(); },
    /** The record's span: from the request's start to the answer the poll read. */
    span: (note) => (note.endedAt === null ? null : note.endedAt - note.startedAt),
  };
  return view;
}

test("the sidebar's running poll records its request alone, not the session-list reload after it", async () => {
  const view = startRunningPoll();
  const running = view.poll();
  await settle();
  assert.equal(view.asked(), 1, "one request out");
  view.answerAll();
  await running;
  assert.deepEqual(view.loaded, ["list"], "the newer list was reloaded inside the same poll");
  assert.equal(view.elapsed(), 3200, "and took three seconds more than the request");

  assert.equal(view.notes.length, 1, "one record of the poll");
  const note = view.notes[0];
  assert.equal(note.outcome, "ok");
  assert.equal(note.httpStatus, 200);
  // Headers at 50ms, the body read at 200ms, the reload done at 3200ms: the record is the request.
  assert.equal(view.span(note), 200, view.span(note));
});

test("a running poll the network refused is recorded, with no answer to measure to", async () => {
  const view = startRunningPoll({ fails: true });
  const running = view.poll();
  await settle();
  view.answerAll();
  await running;
  assert.equal(view.notes.length, 1, "the poll the page cannot see is still recorded");
  assert.deepEqual({ ...view.notes[0], startedAt: 0 }, { startedAt: 0, outcome: "error", httpStatus: null, endedAt: null }, "no answer read, so nothing to stop at");
  assert.deepEqual(view.loaded, [], "and it loaded no list");
});

test("a running poll the next one replaced is recorded on its own answer's time", async () => {
  // The poll runs on its own timer and on a visible tab's return; whichever starts the next one,
  // the request it supersedes is still recorded, and stops at its own answer.
  const view = startRunningPoll();
  const first = view.poll();
  const second = view.poll();
  await settle();
  assert.equal(view.asked(), 2, "two requests out");
  view.answerAll();
  await Promise.all([first, second]);

  // Both answers came 400 ms from the start: two requests' headers at 50 ms each and two bodies at
  // 150 ms each. The reload the one that kept the race waited for ran three seconds past them.
  assert.deepEqual(view.notes.map((note) => [note.outcome, view.span(note)]), [["ok", 400], ["ok", 400]], JSON.stringify(view.notes));
  assert.deepEqual(view.loaded, ["list"], "the list reloaded once, by the poll that kept the race");
  assert.equal(view.elapsed(), 3400, "which is what the records do not count");
});

test("the narrow phone's more overlay scrolls the buttons it cannot fit instead of clipping the last", () => {
  // The row's own inline styles, in AppShell: the box they are read from is one no test here can
  // render, and whether it scrolls is a browser's answer in any case.
  const overlay = between(shellSource, 'data-mobile-toolbar-actions="true"', "{renderChatToolbarActions(true)}");
  assert.match(overlay, /overflowX: "auto",\s*overflowY: "hidden",\s*scrollbarWidth: "none",/);
});

test("AppShell keeps the chat's reader in a ref, and the debug tab follows the chat", () => {
  // Which prop carries the chat's snapshot reader, and where the read-out reads it back, is wiring
  // inside AppShell: it imports next/navigation, which resolves only inside a Next server, so no
  // test here renders it. What the panel then shows is rendered in "the activity view is one panel".
  assert.match(shellSource, /onToolbarFeed=\{handleToolbarFeed\}/);
  assert.match(shellSource, /toolbarFeedRef\.current\?\.debugSnapshotReader/);
  // The page starts watching its own visibility as it loads, before any read-out asks for it. Which
  // component mounts that effect is AppShell's; that the read-out listens for it is measured in
  // "the read-out only reads".
  assert.match(shellSource, /useEffect\(\(\) => \{\s*startPageVisibilityTracking\(\);\s*\}, \[\]\);/);
});
