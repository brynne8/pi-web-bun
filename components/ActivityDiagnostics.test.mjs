import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true, tryNative: false,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const {
  DiagnosticsNumbers,
  DiagnosticsSessions,
  IssueList,
  debugFaults,
  debugTitleOf,
} = await jiti.import("./ActivityDiagnostics.tsx");
const { EMPTY_DEBUG_SERVER_READING } = await jiti.import("./debug-panel-state.ts");
const { enLocale } = await jiti.import("@/lib/i18n/messages/en.ts");
const { zhCNLocale } = await jiti.import("@/lib/i18n/messages/zh-CN.ts");
const { interpolateMessage } = await jiti.import("@/lib/i18n/format.ts");
const panelSource = await readFile(new URL("./ActivityDiagnostics.tsx", import.meta.url), "utf8");
const readoutSource = await readFile(new URL("./debug-readout.ts", import.meta.url), "utf8");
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

/** The server's sessions, below its head, without the stylesheet. */
function sessionList(html) {
  const from = html.indexOf('<div class="debug-list">');
  assert.notEqual(from, -1);
  return html.slice(from, html.indexOf("<style>", from));
}

/** The chat's details under its row, up to the next row. */
function detailOf(html) {
  const from = html.indexOf('<div class="debug-detail">');
  assert.notEqual(from, -1);
  const to = html.indexOf("</details>", from);
  return html.slice(from, to === -1 ? html.length : to);
}

/** One measure of the page's table, from its name to the next one's. */
function measure(html, key) {
  const from = html.indexOf(`<span class="debug-label">${t(`debug.section.${key}`)}</span>`);
  assert.notEqual(from, -1, key);
  const next = html.indexOf('<span class="debug-measure-name"', from);
  return html.slice(from, next === -1 ? html.indexOf("debug-col-server", from) : next);
}

function resident(html, name) {
  const list = sessionList(html);
  const mark = list.indexOf(`<span class="debug-resident-name">${name}</span>`);
  assert.ok(mark >= 0, name);
  return list.slice(list.lastIndexOf('<div class="debug-resident', mark), list.indexOf('</details>', mark) + 10);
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
        { holder: "page-other-456", address: "192.168.1.20", client: "Safari · iOS", agent: 2, terminal: 1, fileWatch: 0, notifications: 0 },
        { holder: "page-mine-123", address: "127.0.0.1", client: "Chrome · macOS", agent: 1, terminal: 0, fileWatch: 1, notifications: 0 },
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
    onOpenSession() {},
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
  assert.ok(text.includes("started 2×"));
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
  const card = list.slice(list.indexOf("debug-resident is-current"), list.indexOf("debug-detail"));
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
  bare.server.pages = [{ holder: null, address: null, client: null, agent: 1, terminal: 0, fileWatch: 0, notifications: 0 }];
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
  const row = resident(list, "Weekly plan");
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
  assert.ok(row.includes("</summary><div class=\"debug-resident-body\">"));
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
  assert.match(panelSource, /\.debug-slot\.is-empty \{\s*border: 1px dotted var\(--border\);/);
  // The words follow the language; "SSE" stays as it is.
  const zh = (key, params) => interpolateMessage(zhCNLocale.messages[key], params);
  const zhHtml = render({ page: page({ sources }), t: zh });
  const zhFrom = zhHtml.indexOf('<span class="debug-meter"');
  const zhMeter = zhHtml.slice(zhFrom, zhHtml.indexOf("</div>", zhFrom));
  assert.deepEqual([...zhMeter.matchAll(/class="debug-badge[^"]*"[^>]*>([^<]*)</g)].map((match) => match[1]), ["SSE", "SSE", "文件", "终端"]);
});

test("temporary residents show a label instead of the private workspace", () => {
  const sessions = catalog.map(s => s.id === "notes-1" ? { ...s, cwd: "/tmp/workspaces/pi-web-1234abcd" } : s);
  const row = resident(render({ sessions }), "Weekly plan");
  assert.match(row, /debug-resident-project">Temporary</);
  assert.doesNotMatch(row, /pi-web-1234abcd|:unassigned:/);
});

test("resident sessions put identity and state before inline readings", () => {
  const html = render();
  const current = resident(html, "Current chat");
  assert.match(current, /^<div class="debug-resident is-current"><button[^>]+aria-current="true"/);
  assert.match(resident(html, "Weekly plan"), /<button[^>]+>.*Weekly plan.*<\/button><details><summary/);
  assert.doesNotMatch(resident(html, "other-se"), /<button/);
  const [overview, readings] = current.split("</summary>");
  assert.match(overview, /Current chat.*debug-resident-project">app<\/span><span>idle<\/span>/);
  assert.match(readings, /SSE: 2 \(this page 1, other page 1\)/);
  assert.match(readings, /Next idle check in 8m 20s/);
  assert.match(readings, /1 subagent sessions, listed in Agents/);
  assert.match(readings, /debug-detail-id">s1/);
  assert.match(resident(html, "Weekly plan").split("</summary>")[0], /notes<\/span><span>awaiting input<\/span>/);
  assert.match(resident(html, "Weekly plan"), /Next idle check in 2m 50s/);
  assert.match(resident(html, "other-se"), /<span>closing<\/span>/);
});

test("a chat that moved on waits for its own answer; a hidden page reads nothing", () => {
  // The chat moved to s2: the answer about s1 still on screen is not s2's.
  const moved = render({ page: page({ client: client({ sessionId: "s2" }) }), selectedSessionId: "s2" });
  const list = sessionList(moved);
  const pending = list.indexOf(t("debug.poll.waiting"));
  assert.ok(list.includes("Weekly plan") && pending > list.indexOf("Weekly plan"), "poll status does not push resident rows down");
  assert.doesNotMatch(list, /debug-detail/);

  // A hidden page is not judged: it shows nothing, and the poll pauses to match (components/
  // debug-readout.ts skips the tick and the poll while the page is hidden).

  // Nor does a hidden page read or render each second; it reads again as it comes back.
  const tick = readoutSource.slice(readoutSource.indexOf("const tick = window.setInterval("), readoutSource.indexOf("}, DEBUG_TICK_MS);"));
  assert.match(tick, /^const tick = window\.setInterval\(\(\) => \{\s*\/\/[^\n]*\n\s*if \(document\.visibilityState !== "visible"\) return;\s*read\(\);/);
  const back = readoutSource.slice(readoutSource.indexOf("const onVisibilityChange = () => {"), readoutSource.indexOf("document.addEventListener(\"visibilitychange\", onVisibilityChange)"));
  assert.match(back, /if \(document\.visibilityState !== "visible"\) return;\s*read\(\);\s*poller\.poll\(\);/);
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
  const row = busy.slice(busy.indexOf("debug-resident is-current"), busy.indexOf("debug-detail"));
  assert.match(row, /<span>running<\/span>/, "running is in the summary");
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
  const row = list.slice(list.indexOf("debug-resident is-current"), list.indexOf("debug-detail"));
  assert.match(row, /<span>closing<\/span>/);
  assert.match(detailOf(html), /<span class="debug-chip is-warning">closing 13s ago<\/span>/);
  // Closing after Stop: the stop square, then the time alone, amber; the tooltip says why.
  assert.match(row, /<span class="debug-row-idle is-warning" title="Reap countdown 30s · timeout 10m 00s · Stopped: [^"]*">[^]*?<span class="debug-row-forced" role="img" aria-label="closes in 30s \(after Stop\)"[^>]*><\/span><span class="debug-row-idle-text">closes in 30s \(after Stop\)<\/span>/);
  const stream = measure(html, "stream");
  assert.match(stream, /<span class="debug-chip is-accent">released while hidden<\/span><span class="debug-chip is-accent">Grace before close in 24s<\/span>/);
});

test("a session closing after Stop carries a stop square, not the amber alone", () => {
  const rowOf = (forcedByStop) => {
    const answer = reply();
    answer.sessions = answer.sessions.map((entry) => (entry.sessionId === "notes-1" ? { ...entry, awaitingInput: false, running: true, forcedByStop } : entry));
    const list = sessionList(render({ server: server({ reply: answer }) }));
    return resident(list, "Weekly plan");
  };
  const forced = rowOf(true);
  const normal = rowOf(false);
  assert.match(forced.split("</summary>")[0], /closes in 2m 50s/);
  assert.match(forced, /<span class="debug-row-idle is-warning">[^]*?<span class="debug-row-forced" role="img" aria-label="closes in 2m 50s \(after Stop\)" title="closes in 2m 50s \(after Stop\)"><\/span><span class="debug-row-idle-text">closes in 2m 50s \(after Stop\)<\/span>/);
  assert.doesNotMatch(normal, /debug-row-forced/);
  // More than a class name apart: with every class dropped, the two rows still differ.
  const shape = (html) => html.replace(/ class="[^"]*"/g, "").replace(/ title="[^"]*"/g, "");
  assert.notEqual(shape(forced), shape(normal));
  // Kept at every width: the narrow rules hide the bar, never the square.
  const narrow = panelSource.slice(panelSource.indexOf("@container debug-panel (max-width: 520px)"));
  assert.doesNotMatch(narrow, /debug-row-forced/);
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
  assert.doesNotMatch(panelSource, /AbortSignal\.(any|timeout)|\(\?<[=!]/, "Safari 16.2");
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
  // A rail tab has no Escape: it closes like every other tab. Nothing keeps a session alive.
  assert.doesNotMatch(panelSource, /addEventListener\("keydown"/);
  assert.doesNotMatch(panelSource, /\/lease|\/events|EventSource|sendAgentCommand|method: "POST"/);
});

function between(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  assert.notEqual(from, -1, start);
  assert.notEqual(to, -1, end);
  return source.slice(from, to);
}

test("a tooltip holds the view still: the mouse on a titled element freezes what the panel shows", () => {
  const hold = between(readoutSource, "const [held, setHeld] = useState<DebugReadoutReading | null>(null);", "useEffect(() => {\n    disposedRef.current = false;");
  assert.match(hold, /if \(event\.pointerType !== "mouse"\) return;/, "touch shows no tooltips");
  assert.match(hold, /event\.target\.closest\("\[title\]"\)/);
  assert.match(hold, /setHeld\(target \? liveRef\.current : null\);/);
  assert.match(hold, /section\.addEventListener\("pointerleave", onPointerLeave\);/);
  assert.match(readoutSource, /shown: held \?\? \{ page, server, samples \}/);
});

test("the activity view is one panel: faults, results, commands, agents, sessions, and diagnostics", () => {
  const tabs = between(shellSource, "const panelTabs: Tab[]", "], panelTabOrder)");
  assert.doesNotMatch(tabs, /bg-tasks/);
  assert.match(shellSource, /activeBgTasksTab \? resumePreview.id : "bg-tasks"/);
  assert.match(shellSource, /const showTabStrip = resumePreview\?\.kind !== undefined\s*&& resumePreview\.kind !== "read-snapshot" && resumePreview\.kind !== "turn-changes"/);
  assert.match(shellSource, /\{showTabStrip && previewTabs && <TabBar/);
  assert.match(shellSource, /showTabStrip \? "activity\.openTabs" : "activity\.preview"/);
  assert.match(shellSource, /<FileTabsContext\.Provider value=\{activeAndOpen \? previewTabs : null\}/);
  assert.match(shellSource, /openSessionInPage\(id\)/);
  // Its count, and the button's badge, say what runs inside: the session's commands and its subagents.
  assert.match(shellSource, /const runningSubagents = activeSessionFamily\n\s*\? countRunningSubagents\(activeSessionFamily\.subagents, runningSessionIds\)/);
  assert.match(shellSource, /const activityRunningCount = bgTaskRunningCount \+ runningSubagents;/);
  assert.match(shellSource, /const activityLabel = activityRunningCount > 0\s*\? translate\("activity.tabCount", \{ count: activityRunningCount \}\)\s*: translate\("activity.tab"\)/);
  // The section order is the order of what a reader can do about each of them.
  const body = between(activitySource, "return (\n    <div className=\"activity-panel\">", "const ACTIVITY_PANEL_CSS");
  for (const [before, after] of [
    ['t("activity.problems")', "<ActivityNotifications"],
    ["<ActivityNotifications", 't("bgTasks.title")}'],
    ['t("bgTasks.title")}', "<ActivityAgents {...agents} />"],
    ["<ActivityAgents {...agents} />", 't("activity.residentSessions")}'],
    ['t("activity.residentSessions")}', 't("activity.diagnostics")}'],
  ]) {
    const at = body.indexOf(before);
    const next = body.indexOf(after, at + 1);
    assert.ok(at !== -1 && next > at, `${after.slice(0, 28)} comes after ${before.slice(0, 28)}`);
  }
  assert.match(activitySource, /const \[detailsOpen, setDetailsOpen\] = useState\(false\);/, "closed by default");
  assert.match(activitySource, /\{detailsOpen && \(\s*<DiagnosticsBoundary fallback=\{t\("debug\.failed"\)\}>\s*<DiagnosticsNumbers/);
  assert.match(activitySource, /pollingMs: detailsOpen \? DEBUG_POLL_MS : SLOW_POLL_MS/);
  // The sessions the server holds are what is running: they are not behind the fold.
  assert.match(activitySource, /<DiagnosticsSessions\b/);
  // One host sheet plus the read-out's own, injected once for the panel rather than per part.
  assert.match(activitySource, /<style>\{ACTIVITY_PANEL_CSS\}<\/style>\s*<style>\{DIAGNOSTICS_CSS\}<\/style>/);
  assert.doesNotMatch(panelSource, /<style>/);

  assert.match(shellSource, /onOpenTask=\{handleOpenBgOutputTab\}/);
  assert.match(shellSource, /const \[bgOutputTabs, setBgOutputTabs\] = useState<\{ taskId: string; label: string \}\[\]>\(\[\]\);/);
  assert.match(shellSource, /id: `bg:\$\{tab\.taskId\}`,[^]*?kind: "bg-output" as const,/);
  assert.match(shellSource, /<BgTaskOutputView\s+key=\{activeBgOutputTab\.taskId\}/);
  // No top-bar panel is left to hold open across a switch.
  for (const [name, next] of [["handleCwdChange", "handleSelectSession"], ["handleSelectSession", "handleNewSession"], ["handleNewSession", "handleSessionCreated"], ["handleSessionDeleted", "handleOpenFile"]]) {
    const panel = between(shellSource, `const ${name} = useCallback`, `const ${next} = useCallback`);
    assert.match(panel, /setActiveTopPanel\(null\);/, name);
  }
});

test("the sidebar's running poll records its request alone, not the session-list reload after it", () => {
  const poll = between(sidebarSource, "const poll = async () => {", "const onVisibilityChange = () => {");
  const json = poll.indexOf("await res.json()");
  const answered = poll.indexOf("answeredAt = Date.now();");
  assert.ok(json !== -1 && answered > json, "after the answer is read");
  assert.ok(answered < poll.indexOf("if (stopped || controller !== current) return;"), "before a poll that lost the race returns");
  const reload = poll.indexOf("await loadSessions(");
  assert.ok(reload !== -1 && answered < reload, "before the reload");
  assert.match(poll, /\} finally \{[^]*?noteRunningPoll\(startedAt, outcome, httpStatus, answeredAt\);\s*\}/);
});

test("the phone puts secondary actions in the menu and leaves usage and the rail beside it", () => {
  const toolbar = between(shellSource, 'data-mobile-toolbar="true"', "</div>");
  assert.match(toolbar, /renderChatToolbarActions\(true\)[^]*renderSessionStatsButton\([^]*renderMainFileToggle\(true\)/);
});

test("AppShell keeps the chat's reader in a ref, and the debug tab follows the chat", () => {
  assert.match(shellSource, /onToolbarFeed=\{handleToolbarFeed\}/);
  assert.match(shellSource, /toolbarFeedRef\.current\?\.debugSnapshotReader/);
  assert.doesNotMatch(shellSource, /onDebugSnapshotReaderChange=/);
  assert.match(activitySource, /<DiagnosticsSessions\s/);
  assert.match(shellSource, /useEffect\(\(\) => \{\s*startPageVisibilityTracking\(\);\s*\}, \[\]\);/);
});
