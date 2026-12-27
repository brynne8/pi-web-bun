import { mock } from "node:test";
import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// The real useAgentSession(), driven through the hooks stand-in with a fetch stub and an
// EventSource stub in place of the server: a test plays out what the page does and reads
// what the hook returns. `handle` answers the requests a test cares about, before the
// defaults below.
const shimPath = fileURLToPath(new URL("./react-hook-shim.mjs", import.meta.url));
// tryNative: false — Bun imports a .ts file natively and answers its `react` import
// from node_modules, so jiti's alias to the hook shim would never apply. Bun runs the
// whole suite in one process with one module registry, so a file that ran earlier may
// have loaded the hook natively, with the real React; drop that copy so this gets its
// own. Under Node each file has its own process.
const nodeRequire = createRequire(import.meta.url);
delete nodeRequire.cache[realpathSync(fileURLToPath(new URL("../useAgentSession.ts", import.meta.url)))];
export const jiti = createJiti(import.meta.url, { tsconfigPaths: true, tryNative: false, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useAgentSession } = await jiti.import("../useAgentSession.ts");
const { clearDraft, getDraft } = await jiti.import("@/lib/draft-store");
const { deleteSessionViewSnapshot } = await jiti.import("@/lib/session-view-cache");

export const SESSION = { id: "A", cwd: "/project", path: "/A.jsonl", name: "A" };

// The page globals the hook reads (visibility, the window's online event). Installed
// once per file and left in place: the file's own tests share them, and one that sets
// its own would find it taken back if this harness restored anything.
const PAGE_DOCUMENT = () => Object.assign(new EventTarget(), { visibilityState: "visible" });
function takePageGlobals() {
  globalThis.document ??= PAGE_DOCUMENT();
  globalThis.window ??= new EventTarget();
  return () => {};
}

// The store the composer writes drafts to, loaded through the harness' own jiti so a test
// reads the copy the hook wrote.
export { clearDraft, getDraft };

export const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json" },
});

/** A command refused the way /api/agent/[id] refuses one: `{ error }` with a non-2xx status. */
export const refusal = (error, status = 500, extra = {}) => json({ error, ...extra }, status);

/** What GET /api/sessions/[id] answers for `sid`, with `overrides` on top (`context` merged). */
export function sessionRead(sid, overrides = {}) {
  const { context, ...rest } = overrides;
  return {
    sessionId: sid,
    filePath: `/${sid}.jsonl`,
    leafId: null,
    tree: [],
    treeFormat: "summary",
    ...rest,
    context: {
      messages: [],
      entryIds: [],
      oldestEntryId: null,
      hasMore: false,
      turnsBefore: 0,
      thinkingLevel: "off",
      model: null,
      ...context,
    },
  };
}

export class StubEventSource {
  static instances = [];
  readyState = 0;
  onmessage = null;
  onerror = null;
  constructor(url) { this.url = url; StubEventSource.instances.push(this); }
  close() { this.readyState = 2; }
  emit(event) {
    this.readyState = 1;
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}

export async function settle(times = 10) {
  for (let index = 0; index < times; index++) await new Promise((resolve) => setImmediate(resolve));
}

export async function setupAgentSession({
  session = SESSION,
  newSessionCwd = session ? null : "/project",
  newSessionDraftKey = session ? null : "new:draft",
  draftKeys = ["A", "s1", "new:draft"],
  modelPayload = { models: {}, modelList: [] },
  props = {},
  // The `/api/sessions/<id>` read's reply, for a test that needs a session file with
  // stats or entries in it. Fields below merge into the empty session's; a function
  // takes the id the read is for, so a session switch answers differently.
  sessionReply = {},
  // What `GET /api/agent/<id>?systemPrompt=0` answers: the usage and live active-time
  // reads (the state read, the reconcile, each stream connect).
  agentState = {},
  handle,
} = {}) {
  let sid = session?.id ?? "s1";
  const replyFor = (value) => (typeof value === "function" ? value(sid) : value);
  const log = [];
  const sources = [];
  const requests = [];
  const realFetch = globalThis.fetch;
  const realEventSource = globalThis.EventSource;
  takePageGlobals();
  globalThis.EventSource = class {
    readyState = 0;
    onmessage = null;
    onerror = null;
    constructor(url) { this.url = url; sources.push(this); }
    close() { this.readyState = 2; }
    emit(event) {
      this.readyState = 1;
      this.onmessage?.({ data: JSON.stringify(event) });
    }
  };
  globalThis.fetch = async (requestUrl, init = {}) => {
    const url = String(requestUrl);
    const entry = { url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : undefined, init };
    requests.push(entry);
    if (entry.method === "POST" && url.startsWith("/api/agent/") && entry.body?.type) log.push(entry.body.type);
    const answered = await handle?.(entry, { sid, log, sources, requests });
    if (answered !== undefined) return answered;
    if (url.startsWith("/api/models")) return json(modelPayload);
    if (url === "/api/agent/new") return json({ sessionId: sid });
    if (url.startsWith(`/api/sessions/${sid}?`)) {
      log.push("read");
      return json({
        sessionId: sid,
        filePath: `/${sid}.jsonl`,
        leafId: null,
        tree: [],
        treeFormat: "summary",
        snapshotRevision: "r",
        context: { messages: [], entryIds: [], oldestEntryId: null, hasMore: false },
        ...(session ?? {}),
        ...replyFor(sessionReply),
      });
    }
    if (url === `/api/sessions/${sid}/state`) return json({ running: false });
    if (url.startsWith(`/api/sessions/${sid}/context`)) {
      return json({ messages: [], entryIds: [], oldestEntryId: null, hasMore: false });
    }
    if (url === `/api/agent/${sid}` && init.method === "POST") {
      return json({ success: true, data: null });
    }
    if (url.startsWith(`/api/agent/${sid}`)) return json({ running: false, state: agentState });
    return json({});
  };
  const initialProps = {
    session,
    newSessionCwd,
    newSessionDraftKey,
    t: (key) => key,
    ...props,
  };
  let currentProps = initialProps;
  // The hook instance the page runs now: `switchTo()` mounts another one, and the
  // instance it replaces is unmounted there. Both the cleanup and the next rerender
  // must reach the live one, or a switch leaves that one's effects armed (a polling
  // interval keeps Node's process alive past the end of the file).
  let mounted = renderHook(useAgentSession, initialProps);
  // The shim renders once per flush, but a read's state writes land in the render
  // after the one that read them: flush until the hook's answer stops moving.
  let rendered = mounted;
  const settleAll = async () => {
    await settle();
    for (let round = 0; round < 3; round++) {
      const before = JSON.stringify(rendered.result);
      rendered.flush();
      if (JSON.stringify(rendered.result) === before) break;
    }
  };
  await settleAll();
  // New props for the same page: a refresh key, a callback that changed, a session switch.
  const rerender = async (patch = {}) => {
    if (patch.session) sid = patch.session.id ?? sid;
    currentProps = { ...currentProps, ...patch };
    mounted.rerender(currentProps);
    await settleAll();
  };
  const connect = async () => {
    for (const source of sources) if (source.readyState === 0) source.emit({ type: "connected", sessionId: sid, isStreaming: false });
    await settleAll();
  };
  const emit = async (event) => {
    sources.filter((source) => source.readyState === 1).at(-1)?.emit(event);
    await settleAll();
  };
  // The page remounts the hook per session (AppShell keys ChatWindow by sessionKey), so a
  // switch is a fresh mount with the session present, not a prop change.
  const switchTo = async (nextSession) => {
    sid = nextSession?.id ?? "s1";
    mounted.unmount();
    for (const source of sources) source.close();
    sources.length = 0;
    currentProps = {
      session: nextSession ?? null,
      newSessionCwd: nextSession ? null : "/project",
      newSessionDraftKey: nextSession ? null : "new:draft",
      t: (key) => key,
      ...(nextSession ? {} : props),
    };
    const next = renderHook(useAgentSession, currentProps);
    mounted = next;
    env.hook = next;
    rendered = next;
    env.sid = sid;
    await settleAll();
    return env;
  };
  // A page that navigated away or closed the tab: every read still out is stale.
  const unmount = () => {
    mounted.unmount();
    for (const source of sources) source.close();
  };
  const teardown = () => {
    unmount();
    for (const key of draftKeys) clearDraft(key);
    for (const key of ["A", "s1", ...draftKeys]) deleteSessionViewSnapshot(key);
    globalThis.fetch = realFetch;
    if (realEventSource === undefined) delete globalThis.EventSource;
    else globalThis.EventSource = realEventSource;
  };
  // The run a page shows: a stream connected and a run started. Kept inside the
  // harness so a test's clock and gates stay armed across it.
  const start = async () => {
    await connect();
    await emit({ type: "agent_start" });
    return env;
  };
  const env = { hook: mounted, sid, log, sources, requests, connect, emit, start, unmount, rerender, switchTo, settle: settleAll, teardown, json };
  return env;
}

export async function withAgentSession(options, body) {
  const originalError = console.error;
  console.error = () => {};
  const env = await setupAgentSession(options);
  try {
    return await body(env);
  } finally {
    console.error = originalError;
    env.teardown();
  }
}

/**
 * Renders useAgentSession for `session` (an existing session's row), or a fresh
 * composer when `session` is null (`newSessionCwd` "/project", draft key "new:draft").
 * `props` are more hook options. `server` is the scripted server, which a test
 * may change at any point:
 * - `read(sid, url)` answers a session read, `state(sid)` its state read, `status(sid, url)`
 *   a GET /api/agent/[id] (the status reads and the agent_end read);
 * - `commands[type](command, sid)` answers a POST /api/agent/[id]: its `data`, or a
 *   Response (a refusal), or a promise of either; it may throw (no network);
 * - `newSessionId` is what /api/agent/new starts; `models` what /api/models lists.
 * Unless `connect` is false, the session's stream connects idle once rendered.
 */
export async function renderSession(t, {
  session = { id: "s1", cwd: "/project", path: "/s1.jsonl", name: "s1" },
  props = {},
  server: serverOverrides = {},
  connect = true,
} = {}) {
  const saved = { fetch: globalThis.fetch, EventSource: globalThis.EventSource, document: globalThis.document, window: globalThis.window };
  globalThis.document ??= Object.assign(new EventTarget(), { visibilityState: "visible" });
  globalThis.window ??= new EventTarget();
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

  const server = {
    read: (sid) => sessionRead(sid),
    state: () => ({ running: false }),
    status: () => ({ running: false }),
    commands: {},
    newSessionId: "s1",
    models: { models: {}, modelList: [] },
    ...serverOverrides,
  };
  const requests = [];
  const readSessions = new Set();
  const answer = async (url, command) => {
    const [path] = url.split("?");
    const [, api, area, rawId, sub] = path.split("/");
    if (api !== "api") return {};
    const sid = rawId && decodeURIComponent(rawId);
    if (area === "models") return server.models;
    if (area === "agent" && sid === "new") return { sessionId: server.newSessionId };
    if (area === "agent" && sub === "lease") return { success: true, running: false, awaitingInput: false, subagentsActive: false };
    if (area === "agent" && sid && !sub && command) {
      const handler = server.commands[command.type];
      const data = handler ? await handler(command, sid) : null;
      return data instanceof Response ? data : { success: true, data: data ?? null };
    }
    if (area === "agent" && sid && !sub) return server.status(sid, url);
    if (area === "sessions" && sid && sub === "state") return server.state(sid);
    if (area === "sessions" && sid && !sub) {
      readSessions.add(sid);
      return server.read(sid, url);
    }
    return {};
  };
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const command = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    requests.push({ url, command });
    const reply = await answer(url, command);
    return reply instanceof Response ? reply : json(reply);
  };
  StubEventSource.instances = [];
  globalThis.EventSource = StubEventSource;
  const sources = StubEventSource.instances;

  let hookProps = session
    ? { session, newSessionCwd: null, newSessionDraftKey: null, t: (key) => key, ...props }
    : { session: null, newSessionCwd: "/project", newSessionDraftKey: "new:draft", t: (key) => key, ...props };
  const hook = renderHook(useAgentSession, hookProps);
  /** Renders again with these options changed. */
  const rerender = (changed) => {
    hookProps = { ...hookProps, ...changed };
    hook.rerender(hookProps);
  };
  let unmounted = false;
  const unmount = () => {
    if (unmounted) return;
    unmounted = true;
    hook.unmount();
  };
  let tornDown = false;
  /** Runs at the test's end; call it sooner to render another session in the same test. */
  const teardown = async () => {
    if (tornDown) return;
    tornDown = true;
    unmount();
    for (const source of sources) source.close();
    mock.timers.reset();
    await settle();
    for (const sid of readSessions) deleteSessionViewSnapshot(sid);
    Object.assign(globalThis, saved);
  };
  t.after(teardown);

  /** Lets the hook's requests and effects run, then renders what they changed. */
  const step = async () => { await settle(); hook.flush(); };
  const open = () => sources.filter((source) => source.readyState !== 2);
  /** Sends events down the session's open stream. */
  const emit = async (...events) => {
    const source = open().at(-1);
    if (!source) throw new Error("no open event stream");
    for (const event of events) source.emit(event);
    await step();
  };
  const tick = async (ms) => { mock.timers.tick(ms); await step(); };
  /** POSTed commands, `{ sid, ...command }`, oldest first. */
  const commands = () => requests
    .filter((request) => request.command && request.url.startsWith("/api/agent/") && request.url !== "/api/agent/new")
    .map((request) => ({ sid: decodeURIComponent(request.url.split("/")[3]), ...request.command }));
  const notices = () => hook.result.notices.map(({ type, message }) => ({ type, message }));

  await step();
  if (connect && session) await emit({ type: "connected", sessionId: session.id, isStreaming: false });
  return { hook, server, requests, sources, open, emit, step, tick, commands, notices, rerender, unmount, teardown };
}

/** A promise with its resolve and reject, for a reply a test hands out later. */
export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
