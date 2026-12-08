import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after, mock } from "node:test";
import { SESSION, getDraft, json, withAgentSession } from "./__fixtures__/agent-session-harness.mjs";

const jitiSource = async (url) => (await readFile(url, "utf8")).replace(/\r\n/g, "\n");

const source = await jitiSource(new URL("./useAgentSession.ts", import.meta.url));
const chatWindowSource = await jitiSource(new URL("../components/ChatWindow.tsx", import.meta.url));
const chatInputSource = await jitiSource(new URL("../components/ChatInput.tsx", import.meta.url));
const messageViewSource = await jitiSource(new URL("../components/MessageView.tsx", import.meta.url));
const appShellSource = await jitiSource(new URL("../components/AppShell.tsx", import.meta.url));

// The browser storage the tool pick is kept in (see TOOL_PRESET_KEY below).
const presetStore = new Map();
// The page the hook reads, installed here rather than inherited: under `bun test` the suite is
// one process, and a file that runs before this one can leave `window` a plain object with no
// event listeners, which the harness then keeps (`??=`) and every effect that renews a lease or
// listens for `online` dies on it. Taken back at the end of the file, as docs/agents/tests.md
// asks of anything a file writes on the process.
const pageGlobals = { document: globalThis.document, window: globalThis.window };
globalThis.document = Object.assign(new EventTarget(), { visibilityState: "visible" });
globalThis.window = new EventTarget();
Object.defineProperty(globalThis.window, "localStorage", {
  configurable: true,
  get: () => ({
    getItem: (key) => presetStore.get(key) ?? null,
    setItem: (key, value) => presetStore.set(key, String(value)),
    removeItem: (key) => presetStore.delete(key),
  }),
});
after(() => {
  Object.assign(globalThis, pageGlobals);
  presetStore.clear();
});

// The stream's idle grace (EVENT_STREAM_IDLE_GRACE_MS) and what arms it. The grace's own
// clock — 30 s, then the server's state, the poll while a compaction or an unreadable state
// holds it, the hidden page's release and lease — is `hooks/hidden-page-stream.test.mjs`; what
// is here is which event of a run arms it and which ones must not close the stream. What a
// failed send does with its text and its bubble is `hooks/send-recovery.test.mjs`.

/** The status read the grace ends on, counted so a cancelled grace is proved by the reads it never made. */
const statusReads = (env) => env.requests.filter((entry) => entry.url === `/api/agent/${env.sid}?systemPrompt=0`).length;

/** Move the hook's own timers along, letting each macrotask the tick queues land. */
async function tick(env, ms) {
  for (let left = ms; left > 0; left -= 100) {
    mock.timers.tick(Math.min(100, left));
    await env.settle();
  }
}

/**
 * The live-follow's frame handle, stubbed: a streaming event that is near the tail asks for one
 * frame, and there is no window here that could paint it.
 */
function stubAnimationFrames() {
  const frames = { request: globalThis.requestAnimationFrame, cancel: globalThis.cancelAnimationFrame };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  return () => {
    globalThis.requestAnimationFrame = frames.request;
    globalThis.cancelAnimationFrame = frames.cancel;
  };
}

test("keeps the session event stream open through the idle grace window", async () => {
  // setInterval stays unmocked on purpose: the running session's 15 s reconcile would
  // otherwise read the server's state and end the run on its own, ahead of the grace.
  mock.timers.enable({ apis: ["setTimeout"] });
  const ends = [];
  try {
    await withAgentSession({
      session: null,
      newSessionCwd: "/project",
      props: { onAgentEnd: (end) => ends.push(end) },
    }, async (env) => {
      const sending = env.hook.result.handleSend("hello");
      await env.settle();
      await env.start();
      await sending;

      // The run ends the way pi ends one: agent_end, then agent_settled, then the
      // command's own prompt_done. None of them tears the stream down.
      await env.emit({ type: "agent_end" });
      assert.equal(env.sources.at(-1).readyState, 1, "agent_end keeps the stream");
      await env.emit({ type: "agent_settled" });
      assert.equal(env.sources.at(-1).readyState, 1, "agent_settled keeps it");
      assert.deepEqual(ends, [], "the run is not over until its prompt is");
      await env.emit({ type: "prompt_done" });
      assert.equal(env.sources.at(-1).readyState, 1, "prompt_done keeps it");
      assert.equal(env.hook.result.agentRunning, false, "the composer is free again");
      assert.deepEqual(ends, [{ aborted: false }], "one completion for the run");

      // The page has no session row for this composer yet, so the stream waits out
      // the grace rather than closing with the run.
      await tick(env, 29_999);
      assert.equal(env.sources.at(-1).readyState, 1, "the grace is not over a second early");
      const readsBefore = statusReads(env);
      await tick(env, 1);
      assert.equal(statusReads(env), readsBefore + 1, "the server is asked whether anything is under way");
      assert.equal(env.sources.at(-1).readyState, 2, "and the stream lets go");
    });
  } finally {
    mock.timers.reset();
  }
});

test("unmounting while the idle grace is armed cancels it", async () => {
  // The real clock on purpose: the harness fails a test that unmounts with a timer longer than 5 s
  // still armed, and `mock.timers` would shadow that guard. A promoted composer is the case that
  // arms the grace while the page is still up: the session id is not the prop's yet, so the run's
  // end schedules the stream's close for 30 s later.
  const longTimers = [];
  const byId = new Map();
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  globalThis.setTimeout = (fn, ms, ...rest) => {
    const id = realSetTimeout(fn, ms, ...rest);
    if (ms >= 5_000) {
      const entry = { ms, cancelled: false, fired: false };
      byId.set(id, entry);
      longTimers.push(entry);
      realSetTimeout(() => { entry.fired = true; }, ms);
    }
    return id;
  };
  globalThis.clearTimeout = (id) => {
    const entry = byId.get(id);
    if (entry) entry.cancelled = true;
    return realClearTimeout(id);
  };
  try {
    await withAgentSession({ session: null, newSessionCwd: "/project" }, async (env) => {
      const sending = env.hook.result.handleSend("hello");
      await env.settle();
      await env.start();
      await sending;
      // pi ends a run as three events; the last one is what arms the grace.
      await env.emit({ type: "agent_end" });
      await env.emit({ type: "agent_settled" });
      await env.emit({ type: "prompt_done" });
      await env.settle();
      const grace = longTimers.find((timer) => timer.ms === 30_000);
      assert.ok(grace, "the run's end left the idle grace armed");
      assert.equal(grace.cancelled, false, "and it is still counting down");
      // The page goes away: the cleanup cancels the grace rather than let it fire against a hook
      // nothing will unmount again — the shape that hung CI's checks job for ten minutes.
      env.unmount();
      await env.settle();
      assert.equal(grace.cancelled, true, "an abandoned grace is cancelled, not left counting");
    });
  } finally {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
  }
});

test("a run that starts inside the idle grace keeps the stream and cancels its check", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    await withAgentSession({
      session: null,
      newSessionCwd: "/project",
      props: { onAgentEnd: () => {} },
    }, async (env) => {
      const sending = env.hook.result.handleSend("hello");
      await env.settle();
      await env.start();
      await sending;
      await env.emit({ type: "agent_end" });
      await env.emit({ type: "agent_settled" });
      await env.emit({ type: "prompt_done" });
      assert.equal(env.sources.at(-1).readyState, 1);

      // An extension's injected agent, or the reader sending again, starts a run in
      // the window: the grace is off, and the stream is never asked about. (Short of
      // the stream's own 75 s heartbeat watchdog, which would close it for its own reason.)
      await env.emit({ type: "agent_start" });
      const readsBefore = statusReads(env);
      await tick(env, 45_000);
      assert.equal(env.sources.at(-1).readyState, 1, "the stream stays");
      assert.equal(statusReads(env), readsBefore, "the grace's check never runs");
      assert.equal(env.hook.result.agentRunning, true);
    });
  } finally {
    mock.timers.reset();
  }
});

test("a stopped run ends quietly, naming the abort and any subagent left running", async () => {
  const ends = [];
  await withAgentSession({ props: { onAgentEnd: (end) => ends.push(end) } }, async (env) => {
    await env.connect();
    // A run the page did not submit (a settled report that started a turn, a reconnect
    // mid-run): agent_settled is the event that hands the session back.
    await env.emit({ type: "agent_start" });
    await env.emit({ type: "agent_end" });
    await env.emit({ type: "agent_settled", aborted: true });
    assert.deepEqual(ends, [{ aborted: true }]);
    assert.equal(env.hook.result.agentRunning, false, "no spinner is left behind");

    await env.emit({ type: "agent_start" });
    await env.emit({ type: "agent_end" });
    await env.emit({ type: "agent_settled", subagentsActive: true });
    assert.deepEqual(ends.at(-1), { aborted: false, subagentsActive: true });

    // The same through prompt_done, the event a prompt the page sent ends on.
    await env.emit({ type: "agent_start" });
    await env.emit({ type: "prompt_done", aborted: true });
    assert.deepEqual(ends.at(-1), { aborted: true });
    assert.equal(ends.length, 3, "one completion per run");
  });
});

// A prompt the session refuses (another tab holds the run) says nothing about that other
// run: the page gives the text back and asks the server what is under way, instead of
// tearing down a run it can see. What each send failure does with its text and its bubble
// is `hooks/send-recovery.test.mjs`.
test("a rejected submission preserves a different run reported by the server", async () => {
  const ends = [];
  // What the status read reports: first a run under way, then nothing.
  let running = true;
  const status = () => json(running
    ? { running: true, state: { isStreaming: true, isPromptRunning: true } }
    : { running: false, state: { isStreaming: false, isPromptRunning: false } });

  await withAgentSession({
    session: SESSION,
    props: { onAgentEnd: (end) => ends.push(end) },
    handle: (entry) => {
      if (entry.body?.type === "prompt") {
        return json({ error: "The session is busy", code: "prompt_rejected", accepted: false }, 500);
      }
      if (entry.url === `/api/agent/${SESSION.id}?systemPrompt=0`) return status();
      return undefined;
    },
  }, async (env) => {
    await env.connect();
    await env.hook.result.handleSend("hello");
    await env.settle();

    assert.equal(env.hook.result.agentRunning, true, "the run the server reports is still the run on screen");
    assert.deepEqual(ends, [], "its completion is not reported with the refusal");
    assert.equal(env.sources.at(-1).readyState, 1, "the stream stays for it");
    assert.equal(getDraft(SESSION.id)?.value, "hello", "the refused text is back in the composer");

    // The other run ends; the recovery net (the page coming back, an online tick) reads the
    // idle server, and only then does the session hand itself back.
    running = false;
    window.dispatchEvent(new Event("online"));
    await env.settle();
    assert.equal(env.hook.result.agentRunning, false);
    assert.deepEqual(ends, [{ aborted: false }]);

    // A page that already thinks nothing is running asks nothing.
    const reads = env.requests.length;
    window.dispatchEvent(new Event("online"));
    await env.settle();
    assert.equal(env.requests.length, reads, "an idle page reads no state");
  });
});

// The System Prompt / Tools panel reads a session that may never have run: opening it
// starts the dormant session and asks it two questions, and writes nothing to its file.
const TOOLS = [
  { name: "read", description: "", active: true },
  { name: "bash", description: "", active: true },
];

async function openSystemInfo(setup = {}, run) {
  const loaders = [];
  const toolLists = [];
  await withAgentSession({
    ...setup,
    props: {
      onSystemInfoLoaderChange: (loader) => loaders.push(loader),
      onSystemToolsChange: (tools) => toolLists.push(tools),
      ...setup.props,
    },
    handle: (entry) => {
      if (entry.body?.type === "get_state") {
        return json({ success: true, data: { systemPrompt: "the session's prompt", model: { provider: "custom", id: "fast" } } });
      }
      if (entry.body?.type === "get_tools") return json({ success: true, data: TOOLS });
      return entry.handleResult?.(entry);
    },
  }, async (env) => {
    assert.equal(typeof loaders[0], "function", "the panel gets its reader while the chat is open");
    const open = async () => {
      await loaders.at(-1)();
      await env.settle();
    };
    await run({ ...env, loaders, toolLists, open });
  });
}

test("opening System or Tools lazily starts a dormant session without sending a prompt", async () => {
  await openSystemInfo({ session: null, newSessionCwd: "/project" }, async (env) => {
    await env.open();
    assert.deepEqual(env.toolLists, [TOOLS], "the tool list the panel shows");
    assert.equal(env.hook.result.systemPrompt, "the session's prompt");
    assert.deepEqual(env.requests.filter((entry) => entry.url === "/api/agent/new").length, 1,
      "the composer's session exists now, started by the panel alone");
    assert.ok(!env.log.includes("prompt"), "and nothing was sent to the model");
    assert.deepEqual(env.log.filter((type) => type === "get_state" || type === "get_tools"), ["get_state", "get_tools"]);
    // Reading the panel again asks the session that exists; it does not start a second one.
    await env.open();
    assert.equal(env.requests.filter((entry) => entry.url === "/api/agent/new").length, 1);
    assert.equal(env.log.filter((type) => type === "get_state").length, 2);

    // Leaving the chat takes the reader back, so a closed panel cannot start anything.
    env.unmount();
    assert.equal(env.loaders.at(-1), null);
  });
});

test("opening System or Tools on a session that already ran reads it, without starting another", async () => {
  await openSystemInfo({ session: SESSION }, async (env) => {
    await env.open();
    assert.deepEqual(env.log.filter((type) => type === "get_state" || type === "get_tools"), ["get_state", "get_tools"]);
    assert.equal(env.requests.filter((entry) => entry.url === "/api/agent/new").length, 0);
    assert.ok(!env.log.includes("prompt"));
    assert.equal(env.hook.result.systemPrompt, "the session's prompt");
  });
});

test("the toolbar's System and Tools buttons reach that reader", () => {
  // Source text, on purpose: which button's click calls the registered loader is AppShell's
  // own wiring, and a click belongs to a browser (no DOM harness here, and no e2e check of our own).
  assert.match(appShellSource, /onClick={\(\) => handleSystemInfoToggle\("system", mobile\)}/);
  assert.match(appShellSource, /onClick={\(\) => handleSystemInfoToggle\("tools", mobile\)}/);
  assert.match(appShellSource, /toolbarFeedRef\.current\?\.loadSystemInfo\(\)/);
});

// A fresh composer's session gets a real id while the page still shows the composer. The
// draft has to move to that id before the page is told the session exists, or the new row
// opens an empty composer.
test("new-session promotion rekeys drafts before publishing the real session", async () => {
  const order = [];
  const published = [];
  const composer = {
    rekeyDraft: (from, to) => order.push(`rekey:${from}>${to}`),
    restoreSubmission: () => order.push("restore"),
  };
  await withAgentSession({
    session: null,
    newSessionCwd: "/project",
    props: {
      chatInputRef: { current: composer },
      onSessionCreated: (row, sourceDraftKey) => {
        order.push("created");
        published.push([row, sourceDraftKey]);
      },
    },
  }, async (env) => {
    const sending = env.hook.result.handleSend("first prompt");
    await env.settle();
    await env.connect();
    await sending;

    assert.deepEqual(order, ["rekey:new:draft>s1", "created"], "the composer is rekeyed, then the session is published");
    const [row, sourceKey] = published[0];
    assert.equal(row.id, "s1");
    assert.equal(row.cwd, "/project");
    assert.equal(row.transient, true, "a row the sidebar does not have yet");
    assert.equal(row.messageCount, 1);
    assert.equal(row.firstMessage, "first prompt");
    assert.equal(sourceKey, "new:draft", "the page can tell which composer this session came from");

    // The next run of the same composer publishes nothing again: the page already has the row.
    await env.emit({ type: "prompt_done" });
    const later = env.hook.result.handleSend("second prompt");
    await env.settle();
    await later;
    assert.deepEqual(order.slice(2), [], "no second rekey, no second publish");
    assert.equal(published.length, 1);
  });
});

test("a text given back to a fresh composer's key follows the session it became", async () => {
  // No composer is mounted here, so the hook moves the stored draft itself and the page's
  // provisional key keeps resolving to the session through the alias it left behind.
  let refuseNew = true;
  let refusePrompt = true;
  await withAgentSession({
    session: null,
    newSessionCwd: "/project",
    handle: (entry) => {
      if (entry.url === "/api/agent/new") {
        return refuseNew ? json({ error: "That folder is gone" }, 400) : json({ sessionId: "s1" });
      }
      if (entry.body?.type === "prompt" && refusePrompt) {
        return json({ error: "Refused", code: "prompt_rejected", accepted: false }, 500);
      }
      return undefined;
    },
  }, async (env) => {
    // A first send the server refuses: nothing was created, so the text waits under the key
    // the page has for this composer.
    await env.hook.result.handleSend("first prompt");
    assert.equal(getDraft("new:draft")?.value, "first prompt");

    // The folder comes back and the same composer's next send starts the session: the draft
    // moves to its real id, and the provisional key is left empty.
    refuseNew = false;
    refusePrompt = false;
    const sending = env.hook.result.handleSend("second prompt");
    await env.settle();
    await env.connect();
    await sending;
    assert.equal(getDraft("new:draft"), null);
    assert.equal(getDraft("s1")?.value, "first prompt");

    // A later send the session refuses is given back to the same composer, whose key the page
    // still holds: it lands in the session's draft, not in a key no composer reads.
    refusePrompt = true;
    await env.emit({ type: "prompt_done" });
    await env.hook.result.handleSend("third prompt");
    // The refused text goes in front of what the composer holds, as always.
    assert.equal(getDraft("s1")?.value, "third prompt\n\nfirst prompt");
    assert.equal(getDraft("new:draft"), null);
  });
});

// The composer sends its first prompt to a folder that may be gone, a model Chat only
// cannot load, or a server behind a proxy. What the composer shows afterwards is the server's
// reason; the text stays put and no session row is promised to the sidebar.
test("a refused new session reports the server's reason, not a bare status (#1061)", async () => {
  for (const [reply, expected] of [
    [() => json({ error: "That folder is no longer on this machine" }, 400), "That folder is no longer on this machine"],
    // A proxy's HTML answer says nothing readable: the status is all there is.
    [() => new Response("<html>502 Bad Gateway</html>", { status: 502 }), "HTTP 502"],
  ]) {
    const published = [];
    await withAgentSession({
      session: null,
      newSessionCwd: "/project",
      props: { onSessionCreated: (row) => published.push(row) },
      handle: (entry) => (entry.url === "/api/agent/new" ? reply() : undefined),
    }, async (env) => {
      await env.hook.result.handleSend("hello");
      await env.settle();
      assert.deepEqual(env.hook.result.notices.map(({ type, message }) => [type, message]), [["error", expected]]);
      assert.equal(getDraft("new:draft")?.value, "hello", "the text is back in the composer");
      assert.deepEqual(published, [], "no session row is promised");
      assert.deepEqual(env.sources, [], "and no stream is opened for a session there is not");
    });
  }
});

test("a new session refused for a folder that is gone names the folder instead of a notice", async () => {
  await withAgentSession({
    session: null,
    newSessionCwd: "/old/app",
    handle: (entry) => (entry.url === "/api/agent/new"
      ? json({ error: "Directory does not exist: /old/app", reason: "cwd-missing", cwd: "/old/app" }, 400)
      : undefined),
  }, async (env) => {
    await env.hook.result.handleSend("hello");
    await env.settle();
    assert.equal(env.hook.result.missingCwd, "/old/app", "the composer's banner names the folder");
    assert.deepEqual(env.hook.result.notices, [], "its own English sentence is not printed beside it");
    assert.equal(getDraft("new:draft")?.value, "hello");
  });
});

// The tool picker's two states: an explicit pick, stored per browser and carried to every
// fresh composer; and "configured", which sends pi no list at all so settings.json
// defaultTools decides the loadout (#700).
const PRESET_TOOLS = (names) => ["read", "bash", "edit", "write", "grep", "find", "ls"].map((name) => ({
  name,
  description: "",
  active: names.includes(name),
}));
const TOOL_PRESET_KEY = "pi-tool-preset";

/** The commands the page sent, in order. */
const commands = (env) => env.requests.filter((entry) => entry.method === "POST" && entry.url.startsWith("/api/agent/") && entry.body?.type);
/** The body of one command the page sent. */
const commandBody = (env, type) => commands(env).filter((entry) => entry.body?.type === type).map((entry) => entry.body);

test("fresh sessions use the preference while persisted and live sessions restore their selection", async () => {
  presetStore.set(TOOL_PRESET_KEY, "read-only");

  // A composer that has sent nothing yet starts from the stored pick.
  await withAgentSession({ session: null, newSessionCwd: "/project" }, async (env) => {
    assert.equal(env.hook.result.toolPreset, "read-only");
  });

  // A session the file says runs read-only shows that, whatever this browser last picked.
  await withAgentSession({
    session: SESSION,
    sessionReply: { toolNames: ["read", "grep", "find", "ls"] },
  }, async (env) => {
    assert.equal(env.hook.result.toolPreset, "read-only");
  });

  // A session the file says nothing about follows pi's configured defaultTools, and the
  // browser's pick does not overwrite what the session actually has.
  await withAgentSession({ session: SESSION }, async (env) => {
    assert.equal(env.hook.result.toolPreset, "configured");
  });

  // A session opened while a run is under way is asked its tools with its state, since the
  // picker stays usable during the run.
  await withAgentSession({
    session: SESSION,
    handle: (entry) => {
      if (entry.url === `/api/sessions/${SESSION.id}/state`) {
        return json({ running: true, state: { isStreaming: true, isPromptRunning: false } });
      }
      if (entry.body?.type === "get_tools") {
        return json({ success: true, data: PRESET_TOOLS(["read", "bash", "edit", "write"]) });
      }
      return undefined;
    },
  }, async (env) => {
    assert.equal(commandBody(env, "get_tools").length, 1);
    assert.equal(env.hook.result.agentRunning, true);
    assert.equal(env.hook.result.toolPreset, "configured", "unpinned, as the read said");
  });

  presetStore.clear();
});

test("choosing a loadout saves the pick and sends it; configured sends no list", async () => {
  presetStore.clear();
  // The loadout the session holds server-side: what the page set, until "configured" hands
  // it back to settings.json.
  let active = ["read", "grep", "find", "ls"];
  await withAgentSession({
    session: SESSION,
    handle: (entry) => {
      if (entry.body?.type === "set_tools") {
        active = entry.body.toolNames ?? ["read", "bash", "edit", "write"];
        return json({ success: true, data: null });
      }
      if (entry.body?.type === "get_tools") return json({ success: true, data: PRESET_TOOLS(active) });
      return undefined;
    },
  }, async (env) => {
    assert.equal(env.hook.result.toolPreset, "configured", "the file names no list of its own");

    await env.hook.result.handleToolPresetChange("full");
    await env.settle();
    assert.equal(presetStore.get(TOOL_PRESET_KEY), "full", "an explicit pick is remembered");
    assert.deepEqual(commandBody(env, "set_tools").at(-1), {
      type: "set_tools",
      toolNames: ["bash", "read", "edit", "write", "grep", "find", "ls"],
    });
    assert.equal(env.hook.result.toolPreset, "full");

    // "configured" is not a list: it retracts the session's pin, so what the session reports
    // afterwards is shown as configured rather than whichever preset it happens to match.
    await env.hook.result.handleToolPresetChange("configured");
    await env.settle();
    assert.deepEqual(commandBody(env, "set_tools").at(-1), { type: "set_tools" });
    assert.equal(presetStore.get(TOOL_PRESET_KEY), "configured");
    assert.equal(env.hook.result.toolPreset, "configured");
  });

  // A rebuilt wrapper is a different session: the page follows its id for the reads that
  // answer the same change.
  await withAgentSession({
    session: SESSION,
    handle: (entry) => {
      if (entry.body?.type === "set_tools") return json({ success: true, data: { sessionId: "B", recreated: true } });
      if (entry.body?.type === "get_tools") return json({ success: true, data: PRESET_TOOLS(["read", "bash", "edit", "write"]) });
      return undefined;
    },
  }, async (env) => {
    await env.hook.result.handleToolPresetChange("default");
    await env.settle();
    assert.ok(commandBody(env, "get_state").length >= 1 && env.requests.some((entry) => entry.url === "/api/agent/B" && entry.body?.type === "get_state"),
      "the new wrapper is asked its prompt");
    assert.ok(env.requests.some((entry) => entry.url === "/api/agent/B" && entry.body?.type === "get_tools"),
      "and its tools, under its own id");
    assert.equal(env.hook.result.toolPreset, "default");
  });
  presetStore.clear();
});

test("a session's own tool list is read, never remembered as this browser's pick", async () => {
  presetStore.clear();
  await withAgentSession({
    session: SESSION,
    handle: (entry) => (entry.body?.type === "get_tools"
      ? json({ success: true, data: PRESET_TOOLS(["read", "bash", "edit", "write"]) })
      : undefined),
  }, async (env) => {
    await env.hook.result.loadTools(SESSION.id);
    await env.settle();
    assert.equal(env.hook.result.toolPreset, "configured", "the session never pinned a list");
    assert.equal(presetStore.get(TOOL_PRESET_KEY), undefined, "reading a loadout writes no pick");
  });
  presetStore.clear();
});

test("sessions the user never overrode follow pi's configured defaultTools (#700)", async () => {
  // Nobody picked a loadout in this browser.
  presetStore.clear();
  // A fresh composer nobody touched asks for no list at all, so pi resolves the setting.
  await withAgentSession({ session: null, newSessionCwd: "/project" }, async (env) => {
    const sending = env.hook.result.handleSend("hello");
    await env.settle();
    await env.connect();
    await sending;
    const started = env.requests.find((entry) => entry.url === "/api/agent/new");
    assert.ok(started, "the composer's session was started");
    assert.ok(!("toolNames" in started.body), `no toolNames key at all: ${JSON.stringify(started.body)}`);
  });

  // Its session keeps saying "configured" while it has no pin of its own, even though the
  // tools pi resolved are exactly one of pi-web's presets.
  await withAgentSession({
    session: SESSION,
    handle: (entry) => (entry.body?.type === "get_tools"
      ? json({ success: true, data: PRESET_TOOLS(["read", "bash", "edit", "write"]) })
      : undefined),
  }, async (env) => {
    await env.hook.result.loadTools(SESSION.id);
    await env.settle();
    assert.equal(env.hook.result.toolPreset, "configured");

    // Once the reader does choose, the same answer is read as that choice.
    await env.hook.result.handleToolPresetChange("default");
    await env.hook.result.loadTools(SESSION.id);
    await env.settle();
    assert.equal(env.hook.result.toolPreset, "default");
  });
});

// A composer replaced by another one (a new tab, a folder change) hands its picks to the
// one that takes its place: they show in its selectors, they are what its session starts
// with, and it reports its own back to the page. Which model a folder offers, and the
// reasoning level pinned to it, is `hooks/model-loading.test.mjs`.
test("a fresh composer starts from carried model picks and reports its own", async () => {
  presetStore.clear();
  const reported = [];
  const carried = { model: { provider: "custom", modelId: "fast" }, thinkingLevel: "low" };
  await withAgentSession({
    session: null,
    newSessionCwd: "/project",
    props: { initialNewSessionChoices: carried, onNewSessionChoicesChange: (choices) => reported.push(choices) },
  }, async (env) => {
    assert.deepEqual(env.hook.result.displayModel, { provider: "custom", modelId: "fast" });
    assert.equal(env.hook.result.thinkingLevel, "low");
    assert.equal(env.hook.result.isAutoModelSelection, false, "the composer does not say Automatic");
    assert.deepEqual(reported.at(-1), carried, "the page is told what this composer starts with");

    // The reader changes the model before sending: the session that gets started is that one.
    await env.hook.result.handleModelChange("custom", "test");
    await env.settle();
    assert.deepEqual(reported.at(-1), { model: { provider: "custom", modelId: "test" }, thinkingLevel: "low" });

    const sending = env.hook.result.handleSend("hello");
    await env.settle();
    await env.connect();
    await sending;
    const started = env.requests.find((entry) => entry.url === "/api/agent/new");
    assert.deepEqual(started.body, {
      cwd: "/project",
      type: "ensure_session",
      provider: "custom",
      modelId: "test",
      thinkingLevel: "low",
    }, "what the composer shows is what it asks for");
  });

  // A composer nobody touched asks for none of it: pi decides, as the CLI does.
  await withAgentSession({ session: null, newSessionCwd: "/project" }, async (env) => {
    assert.equal(env.hook.result.isAutoModelSelection, true);
    const sending = env.hook.result.handleSend("hello");
    await env.settle();
    await env.connect();
    await sending;
    const started = env.requests.find((entry) => entry.url === "/api/agent/new");
    assert.equal(started.body.provider, undefined);
    assert.equal(started.body.modelId, undefined);
    assert.equal(started.body.thinkingLevel, undefined);
  });
});

test("the composer's own keys and picks reach the session hook", () => {
  // Source text, on purpose: ChatWindow is what mounts the hook, and which props it forwards
  // shows only by mounting it — its render opens an event stream, and the tree has no DOM
  // harness for the page it sits in. What each of these does once forwarded is driven above.
  assert.match(chatWindowSource, /draftKey=\{session\?\.id \?\? newSessionDraftKey \?\? undefined\}/);
  assert.match(chatWindowSource, /newSessionDraftKey, initialNewSessionChoices, onNewSessionChoicesChange, onAgentEnd: wrappedOnAgentEnd,/);
});

// Opening a session must show what its file holds, including an append another window made
// while this page sat open; every later read is the joinable, cacheable one. What the disk
// answer is asked for in the two other places is driven where those rules live: the `!` result
// a run holds back is `hooks/bash-command.test.mjs` ("a ! result held for the run's end leaves
// with a read started after the run"), and a branch switch reading its own window rather than
// the one paged in is `hooks/session-view-cache.test.mjs` ("a branch switch replaces the window
// even when its entries sit in the cache").
test("only the session-mount load probes disk for external appends", async () => {
  const reads = (env) => env.requests.filter((entry) => entry.url.startsWith(`/api/sessions/${SESSION.id}?`)).map((entry) => entry.url);
  await withAgentSession({ session: SESSION }, async (env) => {
    assert.ok(reads(env)[0].includes("force=1"), "the read that opens the session asks the file");

    await env.start();
    await env.emit({ type: "agent_end" });
    await env.emit({ type: "agent_settled" });
    await env.emit({ type: "prompt_done" });
    const later = reads(env).slice(1);
    assert.ok(later.length >= 2, "the run's end read the session again");
    assert.ok(later.every((url) => !url.includes("force=1")), "none of those reads bypasses the caches");
  });
});

// A run blocks the branch switches pi refuses mid-run, and does not block the fork that copies
// the branch into its own file.
test("forking stays available during a run while in-session branch switches wait for it", async () => {
  const branches = [];
  const held = Promise.withResolvers();
  await withAgentSession({
    session: SESSION,
    props: {
      onBranchDataChange: (tree, activeLeafId, change, locked) => branches.push({ activeLeafId, change, locked }),
    },
    handle: (entry) => (entry.body?.type === "bash" ? held.promise : undefined),
  }, async (env) => {
    await env.connect();
    assert.equal(branches.at(-1).locked, false, "an idle session switches freely");
    const switchLeaf = branches.at(-1).change;

    // pi's Fork copies to a new file, so a run is no reason to refuse it.
    await env.start();
    assert.equal(branches.at(-1).locked, true, "the branch switch is held while it runs");
    await env.hook.result.handleFork("e2");
    assert.deepEqual(commandBody(env, "fork").map((body) => body.entryId), ["e2"], "the fork went ahead");

    // The in-session switch waits: pi refuses navigate_tree mid-run, and switching only the
    // view would draw the live run under another branch.
    branches.length = 0;
    await switchLeaf("e1");
    assert.deepEqual(env.requests.filter((entry) => entry.url.includes("/context")), [], "no branch read");
    assert.deepEqual(commandBody(env, "navigate_tree"), [], "no move either");

    // A shell command blocks both: it holds the one session the fork would copy. It runs
    // beside the model run, as it does in pi's TUI.
    const running = env.hook.result.handleSend("!sleep 30");
    await env.settle();
    assert.equal(env.hook.result.bashRunning, true);
    await switchLeaf("e1");
    await env.hook.result.handleFork("e2");
    assert.equal(commandBody(env, "fork").length, 1, "no fork while the command runs");
    held.resolve(json({ success: true, data: null }));
    await running;
    await env.settle();
    assert.equal(env.hook.result.bashRunning, false);
    assert.equal(branches.at(-1).locked, true, "the model run is still going");

    // The run ends, and with it the hold.
    await env.emit({ type: "agent_end" });
    await env.emit({ type: "agent_settled" });
    assert.equal(env.hook.result.agentRunning, false);

    // A compaction holds the branch too, and both let go when it is over.
    branches.length = 0;
    await env.emit({ type: "compaction_start", reason: "manual" });
    assert.equal(branches.at(-1).locked, true);
    await env.emit({ type: "compaction_end", reason: "manual", result: { summary: "s" } });
    assert.equal(branches.at(-1).locked, false);
  });
});

// Which controls the page greys out for those two rules is drawn, not decided, by the components:
test("the fork control and the branch navigator follow those two rules", () => {
  // Source text, on purpose: which prop ChatWindow hands the message row's fork, and how many
  // BranchNavigators AppShell passes `branchSwitchLocked` to, show only in a mounted page — the
  // tree has no DOM harness and this branch adds no browser check. The state they read
  // (agentRunning, bashRunning, isCompacting, and the locked flag on the branch data) is driven
  // in the test above.
  assert.match(chatWindowSource, /onFork=\{bashRunning \|\| isNew \? undefined : forkFromMessage\}/);
  assert.match(chatWindowSource, /onEditContent=\{sessionBusy \? undefined : handleEditContent\}/);
  assert.equal((appShellSource.match(/locked=\{branchSwitchLocked\}/g) ?? []).length, 2);
});

// An earlier entry moves the branch when asked, and the session is read as that branch.
test("moving to an earlier entry asks pi, then reads the session at that leaf", async () => {
  await withAgentSession({ session: SESSION }, async (env) => {
    await env.connect();
    assert.equal(await env.hook.result.handleNavigate("e7"), true);
    assert.deepEqual(commandBody(env, "navigate_tree"), [{ type: "navigate_tree", targetId: "e7" }]);
    const reads = env.requests.filter((entry) => entry.url.startsWith(`/api/sessions/${SESSION.id}?`));
    assert.equal(reads.length, 2, "the session is read again at the leaf it moved to");

    // An extension's session_before_fork-style handler cancelled the move: nothing is read, and
    // the caller says the move did not happen.
    let moved = false;
    await withAgentSession({
      session: SESSION,
      handle: (entry) => (entry.body?.type === "navigate_tree"
        ? json({ success: true, data: { cancelled: true } })
        : undefined),
    }, async (inner) => {
      await inner.connect();
      moved = await inner.hook.result.handleNavigate("e7");
      assert.equal(moved, false);
      assert.equal(inner.requests.filter((entry) => entry.url.startsWith(`/api/sessions/${SESSION.id}?`)).length, 1,
        "the session is not read as a branch it did not move to");
    });
  });
});

// "Edit from here" prefills the composer and marks the entry; the branch moves only when the
// edited text is sent, so cancelling or reloading leaves the rest of the conversation in view.
test("history edits move the branch only when sent, so cancel or reload keeps it", async () => {
  const edited = [];
  const givenBack = [];
  const composer = {
    replaceMessage: (message) => edited.push(message),
    restoreSubmission: (text) => givenBack.push(text),
  };
  const message = { role: "user", content: "the older question", timestamp: 1 };
  let refuseNavigate = false;
  await withAgentSession({
    session: SESSION,
    props: { chatInputRef: { current: composer } },
    handle: (entry) => (entry.body?.type === "navigate_tree" && refuseNavigate
      ? json({ success: true, data: { cancelled: true } })
      : undefined),
  }, async (env) => {
    await env.connect();

    env.hook.result.handleEditContent(message, "e2");
    await env.settle();
    assert.deepEqual(edited, [message], "the composer holds the message as it was written");
    assert.equal(env.hook.result.editEntryId, "e2");
    assert.equal(commandBody(env, "navigate_tree").length, 0, "the branch has not moved");
    assert.equal(env.requests.filter((entry) => entry.url.startsWith(`/api/sessions/${SESSION.id}?`)).length, 1,
      "and nothing has been read as another branch");

    // Cancel, or a reload that drops the composer: the branch was never moved, so there is
    // nothing to move back.
    env.hook.result.cancelEdit();
    await env.settle();
    assert.equal(env.hook.result.editEntryId, null);
    assert.equal(env.hook.result.cancelEdit, undefined, "nothing left to cancel");

    // Sending it moves the branch first, then prompts the session at that leaf.
    env.hook.result.handleEditContent(message, "e2");
    await env.settle();
    const sending = env.hook.result.handleSend("the older question, reworded");
    await env.settle();
    await sending;
    assert.deepEqual(
      commands(env).map((entry) => entry.body.type),
      ["navigate_tree", "prompt"],
      "the move and the prompt, in that order",
    );
    assert.deepEqual(commandBody(env, "navigate_tree").at(-1), { type: "navigate_tree", targetId: "e2" });
    assert.equal(env.hook.result.editEntryId, null, "the edit is over once it is sent");

    // A move the session refuses leaves the reader where they were, with the edit still open
    // and the reworded text back in the composer.
    refuseNavigate = true;
    givenBack.length = 0;
    env.hook.result.handleEditContent(message, "e3");
    await env.settle();
    const refused = env.hook.result.handleSend("reworded again");
    await env.settle();
    await refused;
    assert.equal(env.hook.result.editEntryId, "e3", "the edit waits for the server to agree");
    assert.deepEqual(givenBack, ["reworded again"]);
    assert.equal(commandBody(env, "prompt").length, 1, "nothing is sent to a branch that was refused");
    env.hook.result.cancelEdit();
  });
});

test("the row under edit carries its own Cancel", () => {
  // Source text, on purpose: which handler the row's Cancel button calls is a click, and a click
  // belongs to a browser (no DOM harness here). What Cancel does is driven above.
  assert.match(messageViewSource, /onClick=\{onCancelEdit\}/);
});

// The model the selector shows for a session with no messages yet is the one its first
// prompt will use, so opening an empty session says what pi would pick rather than nothing.
const CATALOG = {
  models: { "custom:fast": "Fast" },
  modelList: [{ provider: "custom", id: "fast", name: "Fast" }],
  defaultModel: { provider: "custom", modelId: "fast" },
};
const emptyContext = { messages: [], entryIds: [], oldestEntryId: null, hasMore: false };
const usedContext = {
  messages: [{ role: "user", content: "hi", timestamp: 1 }],
  entryIds: ["e1"],
  oldestEntryId: "e1",
  hasMore: false,
};

test("an empty persisted session displays the model it will use on first send", async () => {
  await withAgentSession({
    session: { ...SESSION, relation: undefined },
    modelPayload: CATALOG,
    sessionReply: { context: emptyContext },
  }, async (env) => {
    assert.deepEqual(env.hook.result.displayModel, { provider: "custom", modelId: "fast" });
    assert.deepEqual(env.hook.result.defaultModel, { provider: "custom", modelId: "fast" });
    assert.equal(env.hook.result.isAutoModelSelection, false, "a persisted session is not a fresh composer");
  });

  // A session that already answered under some model shows that model; the browser's default
  // is not what it ran with. With neither, the selector stays empty instead of guessing.
  await withAgentSession({
    session: SESSION,
    modelPayload: CATALOG,
    sessionReply: { context: { ...usedContext, model: { provider: "custom", modelId: "slow" } } },
  }, async (env) => {
    assert.deepEqual(env.hook.result.displayModel, { provider: "custom", modelId: "slow" });
  });

  await withAgentSession({
    session: SESSION,
    modelPayload: CATALOG,
    sessionReply: { context: usedContext },
  }, async (env) => {
    assert.equal(env.hook.result.displayModel, null);
  });
});

// The wrapper's own model beats what the session file recorded: the running wrapper is what
// the next prompt will use, and the file's metadata is only the fallback for a session whose
// wrapper reports nothing.
test("the selector prefers the live wrapper model over persisted response metadata", async () => {
  // What the live state reads answer for the wrapper's model: `{ provider, id }`, or nothing.
  let liveModel = { provider: "custom", id: "live" };
  const liveState = () => json({ running: false, state: liveModel ? { model: liveModel } : {} });
  await withAgentSession({
    session: SESSION,
    sessionReply: { context: { ...usedContext, model: { provider: "custom", modelId: "file" } } },
    handle: (entry) => {
      if (entry.url === `/api/sessions/${SESSION.id}/state` || entry.url.startsWith(`/api/agent/${SESSION.id}`)) {
        return liveState();
      }
      return undefined;
    },
  }, async (env) => {
    await env.connect();
    // The mount's state read and the one each stream connect makes both report the wrapper.
    assert.deepEqual(env.hook.result.currentModel, { provider: "custom", modelId: "live" });
    assert.deepEqual(env.hook.result.displayModel, { provider: "custom", modelId: "live" },
      "the file's model is not shown while the wrapper names one");

    // A wrapper that reports no model of its own gives the file's back rather than nothing.
    liveModel = null;
    await env.emit({ type: "agent_start" });
    await env.emit({ type: "agent_end" });
    await env.settle();
    assert.deepEqual(env.hook.result.displayModel, { provider: "custom", modelId: "file" });
  });

  // With a wrapper that never names a model, the file's metadata is what shows from the start.
  await withAgentSession({
    session: SESSION,
    sessionReply: { context: { ...usedContext, model: { provider: "custom", modelId: "file" } } },
  }, async (env) => {
    await env.connect();
    assert.deepEqual(env.hook.result.displayModel, { provider: "custom", modelId: "file" });
  });
});

// A session's loadout belongs to the session. A prompt carries no tool list of its own, so
// whatever the picker shows — the session's own pin, or pi's configured default — cannot
// restate itself on every send. Only the picker changes tools.
test("existing-session prompts rely on the persisted tool selection", async () => {
  await withAgentSession({
    // The file names a loadout, so the picker reads it as read-only.
    session: SESSION,
    sessionReply: { toolNames: ["read", "grep", "find", "ls"] },
  }, async (env) => {
    await env.connect();
    assert.equal(env.hook.result.toolPreset, "read-only");

    await env.hook.result.handleSend("hello");
    await env.settle();
    assert.deepEqual(commandBody(env, "prompt"), [{ type: "prompt", message: "hello" }],
      "the prompt carries no list of its own");

    await env.emit({ type: "prompt_done" });
    await env.hook.result.handleSend("with a picture", [{ data: "AQID", mimeType: "image/png", previewUrl: "blob:x" }]);
    await env.settle();
    assert.deepEqual(commandBody(env, "prompt").at(-1), {
      type: "prompt",
      message: "with a picture",
      images: [{ type: "image", data: "AQID", mimeType: "image/png" }],
    }, "images ride along; tools do not");

    assert.deepEqual(commandBody(env, "set_tools"), [], "sending never changes the session's loadout");
  });

  // A session pi resolved from settings.json, which the picker shows as "configured", sends
  // the same request.
  await withAgentSession({ session: SESSION }, async (env) => {
    await env.connect();
    assert.equal(env.hook.result.toolPreset, "configured");
    await env.hook.result.handleSend("hello");
    await env.settle();
    assert.deepEqual(commandBody(env, "prompt"), [{ type: "prompt", message: "hello" }]);
    assert.ok(!("toolNames" in commandBody(env, "prompt")[0]));
  });
});

test("submission recovery updates live refs before a possible session rekey", () => {
  // Source text, on purpose: the promise is that the composer's imperative snapshot is written
  // before React's own setters, so a session promotion that rekeys this composer in the same
  // tick cannot have its text overwritten by a queued state update. Watching that needs the
  // mounted ChatInput's handle and React's batching — the shim runs hooks, not components, the
  // tree carries no DOM harness, and this branch adds no browser check. What the hook does with
  // a restored submission (which draft key it lands in, once and only once) is driven in
  // `hooks/send-recovery.test.mjs` and in the promotion tests above.
  const restoreMethod = chatInputSource.slice(
    chatInputSource.indexOf("    restoreSubmission(text:"),
    chatInputSource.indexOf("    insertText(text:"),
  );

  assert.ok(
    restoreMethod.indexOf("valueRef.current = restoredDraft.value")
      < restoreMethod.indexOf("setValue((current) =>"),
  );
  assert.ok(
    restoreMethod.indexOf("attachedImagesRef.current = restoredImages")
      < restoreMethod.indexOf("setAttachedImages((current) =>"),
  );
});

test("stale fresh-session completion cannot replace the active composer", () => {
  // Source text, on purpose: every claim here is AppShell's own bookkeeping of which fresh
  // composer is the live one, and AppShell is the page — it mounts the session hook, the event
  // stream and every panel, so nothing in this tree mounts it, and this branch adds no browser
  // check. The hook's half of the same rule is driven above: a fresh composer publishes its
  // session once, with the draft key it came from, and `onSessionCreated` is what a stale
  // completion would have to pass through.
  const cwdChangeSource = appShellSource.slice(
    appShellSource.indexOf("  const handleCwdChange = useCallback"),
    appShellSource.indexOf("  const handleSelectSession = useCallback"),
  );
  const newSessionSource = appShellSource.slice(
    appShellSource.indexOf("  const handleNewSession = useCallback"),
    appShellSource.indexOf("  // Global keyboard shortcuts"),
  );
  const createdSource = appShellSource.slice(
    appShellSource.indexOf("  const handleSessionCreated = useCallback"),
    appShellSource.indexOf("  const handleAgentEnd = useCallback"),
  );

  assert.match(newSessionSource, /const draftKey = `new:\$\{sessionId\}:\$\{cwd\}`/);
  assert.match(newSessionSource, /activeNewSessionDraftKeyRef\.current = draftKey/);
  assert.match(createdSource, /activeNewSessionDraftKeyRef\.current !== sourceDraftKey/);
  assert.match(cwdChangeSource, /const currentFreshCwd = newSessionCwd \?\? activeCwd/);
  assert.match(
    cwdChangeSource,
    /currentProject === newProject\s*&& \(selectedSession !== null \|\| currentFreshCwd === cwd\)/,
  );
  assert.match(cwdChangeSource, /if \(currentProject !== newProject\) \{[\s\S]*?changeFileWorkspace\(currentProject, newProject\)/);
  assert.match(
    appShellSource,
    /useLayoutEffect\(\(\) => \{\s*activeNewSessionDraftKeyRef\.current = newSessionDraftKey;/,
  );
  assert.ok(
    createdSource.indexOf("activeNewSessionDraftKeyRef.current !== sourceDraftKey")
      < createdSource.indexOf("setSelectedSession(session)"),
  );
});

// A fresh composer's draft belongs to a page that is still there: leaving before the session
// existed takes the text with it, and a refusal that lands afterwards has no composer to hand it
// back to. The composer that became a session keeps its draft, under the session's own key — the
// rekey itself is driven above, in "new-session promotion rekeys drafts before publishing".
test("abandoned fresh-session drafts are cleared and cannot be recreated by late rejection", async () => {
  const late = Promise.withResolvers();
  let holdNext = false;
  const refusal = () => json({ error: "The session is busy", code: "prompt_rejected", accepted: false }, 500);
  await withAgentSession({
    session: null,
    newSessionCwd: "/project",
    handle: (entry) => {
      if (entry.body?.type !== "prompt") return undefined;
      return holdNext ? late.promise : refusal();
    },
  }, async (env) => {
    // A refused first send leaves its text in the composer's own key.
    const first = env.hook.result.handleSend("first");
    await env.settle();
    await env.connect();
    await first;
    assert.equal(getDraft("new:draft")?.value, "first");

    // A second send the server has not answered, then the page goes away.
    holdNext = true;
    const pending = env.hook.result.handleSend("second");
    await env.settle();
    assert.ok(commandBody(env, "prompt").some((body) => body.message === "second"), "the held prompt went out");
    env.unmount();
    await env.settle();
    assert.equal(getDraft("new:draft"), null, "an abandoned composer's draft goes with it");

    // Its refusal lands afterwards: nothing is given back to a composer that is gone.
    late.resolve(refusal());
    await env.settle();
    await pending;
    assert.equal(getDraft("new:draft"), null, "a late refusal cannot bring the draft back");
  });

  // The composer that became a session is not abandoned: the page owns the session's key now.
  await withAgentSession({
    session: null,
    newSessionCwd: "/project",
    handle: (entry) => (entry.body?.type === "prompt" && entry.body.message === "second" ? refusal() : undefined),
  }, async (env) => {
    const sending = env.hook.result.handleSend("first");
    await env.settle();
    await env.connect();
    await sending;
    await env.emit({ type: "prompt_done" });
    await env.hook.result.handleSend("second");
    await env.settle();
    assert.equal(getDraft("s1")?.value, "second", "the refusal lands in the session's own draft");

    env.unmount();
    await env.settle();
    assert.equal(getDraft("s1")?.value, "second", "a promoted composer keeps its draft when the page goes");
    assert.equal(getDraft("new:draft"), null, "and the key it came from stays empty");
  });
});

// A steer or a follow-up is pi's own delivery mode, carried on the prompt itself: the
// wrapper's `steer`/`follow_up` commands would park the text in a queue the session may have
// left already, and nothing would answer it.
test("a streaming submission is sent as pi's steer or follow-up, never a direct queue command", async () => {
  await withAgentSession({ session: SESSION }, async (env) => {
    await env.start();
    await env.hook.result.handleSteer("steer me");
    await env.settle();
    await env.hook.result.handleFollowUp("and then");
    await env.settle();

    assert.deepEqual(
      commandBody(env, "prompt").map((body) => [body.message, body.streamingBehavior]),
      [["steer me", "steer"], ["and then", "followUp"]],
    );
    assert.deepEqual(
      [...commandBody(env, "steer"), ...commandBody(env, "follow_up")],
      [],
      "never a queue command of their own",
    );
    assert.deepEqual(env.hook.result.queuedMessages, { steering: [], followUp: [] }, "nothing parked behind the run");
  });

  // A steer has no bubble of its own standing for it, so a refusal gives its text straight
  // back to the composer, with the server's reason.
  await withAgentSession({
    session: SESSION,
    handle: (entry) => (entry.body?.type === "prompt"
      ? json({ error: "The session is busy", code: "prompt_rejected", accepted: false }, 500)
      : undefined),
  }, async (env) => {
    await env.start();
    await env.hook.result.handleSteer("kept for later");
    await env.settle();

    assert.equal(getDraft("A")?.value, "kept for later", "the text is back in the composer");
    assert.deepEqual(
      env.hook.result.notices.map(({ type, message }) => [type, message]),
      [["error", "The session is busy"]],
    );
  });
});

// pi's Esc stops the run and drops the queued text into its editor; pi-web sends it on, in
// pi's own order and delivery mode, so a steer its author wrote before stopping is answered.
test("Stop resends what it took from pi's queue instead of leaving it unanswered", async () => {
  await withAgentSession({
    session: SESSION,
    handle: (entry) => (entry.body?.type === "abort"
      ? json({ success: true, data: { queuedMessages: { steering: ["keep going"], followUp: ["and then"] } } })
      : undefined),
  }, async (env) => {
    await env.start();
    await env.hook.result.handleAbort();
    await env.settle();

    assert.deepEqual(
      commandBody(env, "prompt").map((body) => [body.message, body.streamingBehavior]),
      [["keep going", "steer"], ["and then", "followUp"]],
      "each text keeps the delivery mode pi had it in, in order",
    );
    assert.deepEqual([...commandBody(env, "steer"), ...commandBody(env, "follow_up")], []);
    assert.deepEqual(env.hook.result.queuedMessages, { steering: [], followUp: [] }, "the queue is emptied");
  });

  // A text that cannot go out is back in the composer, and the ones behind it stay there
  // instead of starting a run alone.
  await withAgentSession({
    session: SESSION,
    handle: (entry) => {
      if (entry.body?.type === "abort") {
        return json({ success: true, data: { queuedMessages: { steering: ["refused"], followUp: ["behind it"] } } });
      }
      if (entry.body?.type === "prompt") {
        return json({ error: "The session is busy", code: "prompt_rejected", accepted: false }, 500);
      }
      return undefined;
    },
  }, async (env) => {
    await env.start();
    await env.hook.result.handleAbort();
    await env.settle();

    assert.deepEqual(commandBody(env, "prompt").map((body) => body.message), ["refused"], "the one behind it is not sent alone");
    assert.equal(getDraft("A")?.value, "refused");
  });
});

// The server refuses `clone` mid-run (lib/rpc-manager.test.mjs drives that guard); the
// composer's half is that it asks nothing of a session it knows is running. That the command
// opens the copy — the leaf it names, and `onSessionForked` — is `hooks/clone-command.test.mjs`.
test("a /clone asked for mid-run is refused before any clone command is sent", async () => {
  await withAgentSession({ session: { ...SESSION, leafId: "leaf-1" } }, async (env) => {
    await env.start();
    assert.deepEqual(await env.hook.result.handleBuiltinSlashCommand("/clone"), {
      handled: true,
      error: "Cannot clone while the session is running",
    });
    assert.deepEqual(commandBody(env, "clone"), [], "no clone command, and no copy to open");
  });
});

// A prompt that failed after it was accepted is the server's word, not a reason to hand the
// text back: the bubble is on screen and the run owns it.
test("a prompt error after the send is a notice, not a second copy of the text", async () => {
  await withAgentSession({ session: null, newSessionCwd: "/project" }, async (env) => {
    const sending = env.hook.result.handleSend("hello");
    await env.settle();
    await env.connect();
    await sending;

    await env.emit({ type: "prompt_error", errorMessage: "boom" });

    assert.deepEqual(
      env.hook.result.notices.map(({ type, message }) => [type, message]),
      [["error", "boom"]],
    );
    assert.equal(getDraft("s1"), null, "the text is not given back to the composer");
    assert.equal(getDraft("new:draft"), null);
  });
});

// How the running phase reads — an empty phase as nothing at all, a tool's own progress
// appended to its name — is lib/chat-phase-label.test.mjs; the stream a selected session's
// page opens and maintains is hooks/hidden-page-stream.test.mjs. What is left here is the
// page's half: which of the two streaming blocks ChatWindow draws for the phase it is handed.
test("hides an empty agent phase and draws the streaming reply in its place", () => {
  // Source text, on purpose: whether the typing block or the phase label is drawn is
  // ChatWindow's own render, and the state that decides between them is a stream that has
  // produced a chunk whose phase the page has already cleared. Seeing that needs a mounted
  // ChatWindow subscribed to a live streaming store, and this branch adds no browser check.
  assert.match(chatWindowSource, /const hasStreamingContent = useStreamingSelector\(streamingStore, selectHasStreamingContent\)/);
  assert.match(chatWindowSource, /isStreaming && hasStreamingContent && \([\s\S]*?<StreamingReply store=\{streamingStore\}/);
  assert.match(chatWindowSource, /\(agentRunning \|\| isCompacting\) && !hasStreamingContent && \(agentPhase \|\| isCompacting\)/);
  // Compaction is what the user needs to know while a turn is being compacted, so it is
  // forwarded to the label instead of letting the stream phase read as a hang.
  assert.match(chatWindowSource, /phaseLabel\(agentPhase, t, isCompacting, \(queuedMessages\?\.steering\.length \?\? 0\) \+ \(queuedMessages\?\.followUp\.length \?\? 0\)\)/);
});

// A stream that never opens must not be given up on in five seconds: starting a session can
// take a minute, and the readiness deadline is the whole of that wait.
test("waits a minute for the stream to become ready before giving up on it", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    await withAgentSession({ session: SESSION }, async (env) => {
      assert.equal(env.sources.length, 1, "the selected session's stream opens on mount");
      await tick(env, 59_000);
      assert.equal(env.sources.length, 1, "still the one it opened, a second short of the deadline");
      await tick(env, 2_000);
      assert.equal(env.sources.length, 2, "given up on after a minute, and opened again");
    });
  } finally {
    mock.timers.reset();
  }
});

test("pages upward by the cursor the server names, and follows what it says is left", async () => {
  const pageReply = (content, id, hasMore) => json({
    context: { messages: [{ role: "user", content }], entryIds: [id], oldestEntryId: id, hasMore },
  });
  await withAgentSession({
    session: SESSION,
    sessionReply: { context: { messages: [{ role: "user", content: "newest" }], entryIds: ["e2"], oldestEntryId: "e2", hasMore: true } },
    handle: (entry) => (entry.url.startsWith(`/api/sessions/${SESSION.id}/context`)
      ? pageReply("older", "e1", false)
      : undefined),
  }, async (env) => {
    await env.connect();
    assert.deepEqual(env.hook.result.messages.map((message) => message.content), ["newest"]);
    assert.equal(env.hook.result.hasEarlierMessages, true, "the server says older history exists");
    assert.equal(env.hook.result.historyCursor, "e2", "and names the cursor that asks for it");

    await env.hook.result.loadContext(SESSION.id, null, env.hook.result.historyCursor);
    await env.settle();

    assert.deepEqual(env.hook.result.messages.map((message) => message.content), ["older", "newest"], "the page lands above the one on screen");
    assert.equal(env.hook.result.hasEarlierMessages, false, "its own answer says the history starts there");
    assert.equal(env.hook.result.historyCursor, "e1");
    const asked = env.requests.filter((entry) => entry.url.includes("/context"));
    assert.ok(asked.at(-1).url.includes("before=e2"), "asked for with the server's cursor, never a rendered row");
  });
});


// Strict Mode cleans every effect up (the mount guard goes off, and with it the stream) and runs
// them again in declaration order — the warm-session effect before the mount guard is put back.
test("opens the selected session's event stream even when Strict Mode re-runs effects", async () => {
  await withAgentSession({ session: SESSION }, async (env) => {
    const open = () => env.sources.filter((source) => source.readyState !== 2).length;
    await env.connect();
    assert.equal(open(), 1, "the selected session's stream opens on mount");

    env.hook.remount();
    await env.settle();

    assert.equal(open(), 1, "and the stream is open again after the re-run");
    assert.ok(env.sources.length > 1, "a stream of its own, not the one the cleanup closed");
  });
});

// One partial per run, fed by Pi's own JSON deltas and settled into the transcript once, so the
// reply never appears twice and never freezes half-drawn.
test("keeps one reducer-owned assistant partial and consumes Pi JSON deltas", async () => {
  const restoreFrames = stubAnimationFrames();
  try {
    await withAgentSession({ session: SESSION }, async (env) => {
      const store = () => env.hook.result.streamingStore.getState();
      await env.connect();
      assert.deepEqual(store(), { isStreaming: false, streamingMessage: null });

      // A replayed stream says a run is in progress: the page shows it as running.
      await env.emit({ type: "connected", sessionId: SESSION.id, isStreaming: true });
      assert.equal(env.hook.result.agentRunning, true, "a streaming session is a running one");
      assert.deepEqual(store(), { isStreaming: false, streamingMessage: null }, "no partial until its own event arrives");

      await env.emit({
        type: "message_start",
        message: { role: "assistant", content: [{ type: "text", text: "" }] },
      });
      await env.emit({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Hi" },
      });
      assert.deepEqual(store().streamingMessage.content, [{ type: "text", text: "Hi" }], "the deltas grow the one partial");

      // Pi >= 0.86 sends its prompt and tool loadout as transcript system messages: they are
      // not chat, and neither the partial nor the transcript takes them.
      const messages = env.hook.result.messages.length;
      await env.emit({ type: "message_start", message: { role: "system", content: "loadout" } });
      await env.emit({ type: "message_end", message: { role: "system", content: "loadout" } });
      assert.deepEqual(store().streamingMessage.content, [{ type: "text", text: "Hi" }]);
      assert.equal(env.hook.result.messages.length, messages, "a system message never enters the chat");

      await env.emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Hi" }] } });
      assert.deepEqual(store(), { isStreaming: false, streamingMessage: null }, "the run's one partial is settled and gone");
    });
  } finally {
    restoreFrames();
  }
});

test("restoring a running session does not clear an SSE snapshot", async () => {
  const restoreFrames = stubAnimationFrames();
  try {
    await withAgentSession({
      session: SESSION,
      handle: (entry) => (entry.url === `/api/sessions/${SESSION.id}/state`
        ? json({ running: true, state: { isStreaming: true, isPromptRunning: false } })
        : undefined),
    }, async (env) => {
      await env.start();
      await env.emit({
        type: "message_start",
        message: { role: "assistant", content: [{ type: "text", text: "half a word" }] },
      });
      const partial = () => env.hook.result.streamingStore.getState().streamingMessage;
      assert.deepEqual(partial()?.content, [{ type: "text", text: "half a word" }]);

      // A read of the running session (a branch move reads it) resumes the run the stream is
      // already drawing: starting it again would drop the partial and the reply would blink out.
      assert.equal(await env.hook.result.handleNavigate("e1"), true);
      assert.deepEqual(partial()?.content, [{ type: "text", text: "half a word" }], "the snapshot survived the read");
      assert.equal(env.hook.result.agentRunning, true);
    });
  } finally {
    restoreFrames();
  }
});

test("shows the latest streamed tool execution progress in the running phase", async () => {
  await withAgentSession({ session: SESSION }, async (env) => {
    await env.start();
    await env.emit({ type: "tool_execution_start", toolCallId: "b1", toolName: "bash" });
    await env.emit({
      type: "tool_execution_update",
      toolCallId: "b1",
      toolName: "bash",
      partialResult: { content: [{ type: "text", text: "line1\nline2" }] },
    });
    assert.deepEqual(env.hook.result.agentPhase, {
      kind: "running_tools",
      tools: [{ id: "b1", name: "bash", progress: "line2" }],
    }, "the newest line of the call is its progress, not the tool's name");

    // A second call starts beside it and the first one answers: the answered one moves to the
    // newest slot, so the phase names the call the run is now waiting on.
    await env.emit({ type: "tool_execution_start", toolCallId: "b2", toolName: "grep" });
    await env.emit({
      type: "tool_execution_update",
      toolCallId: "b1",
      toolName: "bash",
      partialResult: { content: [{ type: "text", text: "line3" }] },
    });
    assert.deepEqual(env.hook.result.agentPhase.tools.map((tool) => tool.id), ["b2", "b1"]);
  });
});

test("reconnects active shell output to its streaming tool call", async () => {
  await withAgentSession({ session: SESSION }, async (env) => {
    await env.start();
    await env.emit({ type: "tool_execution_start", toolCallId: "b1", toolName: "bash" });
    await env.emit({
      type: "tool_execution_update",
      toolCallId: "b1",
      toolName: "bash",
      partialResult: { content: [{ type: "text", text: "$ make" }] },
    });
    assert.deepEqual(
      env.hook.result.activeToolResults.get("b1")?.content,
      [{ type: "text", text: "$ make" }],
      "a shell's live output waits beside its call",
    );

    // A call whose output is not live text (a read's slice) puts nothing next to the run.
    await env.emit({
      type: "tool_execution_update",
      toolCallId: "r1",
      toolName: "read",
      partialResult: { content: [{ type: "text", text: "file" }] },
    });
    assert.equal(env.hook.result.activeToolResults.has("r1"), false);

    // The call ends: its live output goes with it.
    await env.emit({ type: "tool_execution_end", toolCallId: "b1", toolName: "bash" });
    assert.equal(env.hook.result.activeToolResults.has("b1"), false);
  });
});

test("reports a running script's newest call as its progress", async () => {
  await withAgentSession({ session: SESSION }, async (env) => {
    await env.start();
    await env.emit({ type: "tool_execution_start", toolCallId: "c1", toolName: "codemode" });
    // A codemode snapshot carries the calls its script made and no text content, so the
    // generic progress reads has nothing to show.
    await env.emit({
      type: "tool_execution_update",
      toolCallId: "c1",
      toolName: "codemode",
      partialResult: { content: [], details: { calls: [{ id: "c/1", name: "read", args: "{\"path\":\"a\"}", status: "running" }] } },
    });
    assert.deepEqual(env.hook.result.agentPhase, {
      kind: "running_tools",
      tools: [{ id: "c1", name: "codemode", progress: "read {\"path\":\"a\"}" }],
    });
  });
});

// A codemode script's nested calls would otherwise show as top-level running tools beside the
// script that made them, and one cut off by its script could end after the parent did.
test("keeps calls a tool made itself out of the running tools", async () => {
  await withAgentSession({ session: SESSION }, async (env) => {
    await env.start();
    await env.emit({ type: "tool_execution_start", toolCallId: "p1", toolName: "codemode" });
    await env.emit({ type: "tool_execution_start", toolCallId: "n1", toolName: "read", parentToolCallId: "p1" });
    await env.emit({
      type: "tool_execution_update",
      toolCallId: "n1",
      toolName: "read",
      parentToolCallId: "p1",
      partialResult: { content: [{ type: "text", text: "nested" }] },
    });
    assert.deepEqual(
      env.hook.result.agentPhase,
      { kind: "running_tools", tools: [{ id: "p1", name: "codemode" }] },
      "the script's own calls stay out",
    );
    assert.equal(env.hook.result.activeToolResults.has("n1"), false, "and put no output beside the run");

    await env.emit({ type: "tool_execution_end", toolCallId: "n1", toolName: "read", parentToolCallId: "p1" });
    assert.deepEqual(
      env.hook.result.agentPhase,
      { kind: "running_tools", tools: [{ id: "p1", name: "codemode" }] },
      "and a nested call ending does not take the parent with it",
    );
  });
});

// Source text, on purpose: when the completion chime plays is a mounted ChatWindow's effect over
// its dialog state, and an AudioContext exists only in a page — no renderer here runs an effect.
// The queue the dialog arrives from is driven in the tests above.
test("plays the enabled sound once when an extension dialog appears over an empty slot", () => {
  const soundSource = chatWindowSource.slice(
    chatWindowSource.indexOf("const surfaced = "),
    chatWindowSource.indexOf("}, [completionNotificationsEnabled, extensionDialog]);"),
  );
  assert.match(chatWindowSource, /extensionDialogShownRef = useRef\(false\)/);
  // A dialog queued behind another surfaces right after the user answers that one,
  // so only the transition from no dialog to a dialog sounds.
  assert.match(soundSource, /const surfaced = Boolean\(extensionDialog\) && !extensionDialogShownRef\.current;/);
  assert.match(soundSource, /extensionDialogShownRef\.current = Boolean\(extensionDialog\);\s+if \(!completionNotificationsEnabled \|\| !surfaced\) return;/);
  assert.match(soundSource, /playDoneSoundRef\.current\(\)/);
});

test("queues extension dialogs and custom panels by request id instead of sharing one slot", async () => {
  const dialog = (id) => ({ type: "extension_ui_request", id, method: "confirm", title: id, message: "" });
  const custom = (id, webCard) => ({ type: "extension_ui_request", id, method: "custom", lines: [], ...(webCard ? { webCard } : {}) });

  await withAgentSession({ session: SESSION }, async (env) => {
    await env.start();
    await env.emit(dialog("d1"));
    await env.emit(dialog("d2"));
    assert.equal(env.hook.result.extensionDialog.id, "d1", "the head of the queue is the one on screen");
    assert.equal(env.hook.result.waitingExtensionDialogCount, 1);

    // Answering it answers that one, and the next comes up in its place.
    await env.hook.result.respondToExtensionUi(env.hook.result.extensionDialog, { confirmed: true });
    await env.settle();
    assert.deepEqual(commandBody(env, "extension_ui_response").map((body) => [body.id, body.confirmed]), [["d1", true]]);
    assert.equal(env.hook.result.extensionDialog?.id, "d2");
    assert.equal(env.hook.result.waitingExtensionDialogCount, 0);

    // A custom panel re-renders under its own id: one row, replaced where it stands, gone on close.
    await env.emit(custom("c1"));
    await env.emit({ ...custom("c1"), lines: ["second"] });
    assert.deepEqual(env.hook.result.waitingCustomUis.map((item) => item.id), ["c1"]);
    assert.deepEqual(env.hook.result.waitingCustomUis[0].lines, ["second"]);
    await env.emit({ ...custom("c1"), closed: true });
    assert.deepEqual(env.hook.result.waitingCustomUis, []);

    // A tool call's card answers its own request; a command's card takes a right-panel tab.
    await env.emit(custom("tool", { toolCallId: "call-1" }));
    await env.emit(custom("game", { placement: "panel" }));
    assert.deepEqual(env.hook.result.waitingCustomUis.map((item) => item.id), [], "a card's panel waits on the card");
    assert.deepEqual([...env.hook.result.webCardWaits], [["call-1", "tool"]]);
    assert.deepEqual(env.hook.result.longLivedCustomUis.map((item) => item.id), ["game"]);
  });

  // A (re)connect names what the server still holds; the replay that follows brings it back.
  await withAgentSession({ session: SESSION }, async (env) => {
    await env.start();
    await env.emit(dialog("d1"));
    await env.emit(dialog("d2"));
    await env.emit({ type: "connected", sessionId: SESSION.id, pendingExtensionUiIds: ["d2"] });
    assert.equal(env.hook.result.extensionDialog?.id, "d2", "the request the server dropped goes with the reconnect");
    assert.equal(env.hook.result.waitingExtensionDialogCount, 0);
  });
});

test("drops queued extension UI when a tool change rebuilds the wrapper", async () => {
  let recreated = false;
  await withAgentSession({
    session: SESSION,
    handle: (entry) => (entry.body?.type === "set_tools"
      ? json({ success: true, data: { sessionId: SESSION.id, recreated } })
      : undefined),
  }, async (env) => {
    await env.start();
    await env.emit({ type: "extension_ui_request", id: "d1", method: "confirm", title: "Proceed?", message: "" });

    // A change that keeps the wrapper keeps what it is waiting on.
    await env.hook.result.handleToolPresetChange("full");
    await env.settle();
    assert.equal(env.hook.result.extensionDialog?.id, "d1", "a kept wrapper keeps its pending request");

    // The old wrapper closes its stream before cancelling its requests, so their close events
    // never arrive: the page drops them, or they queue in front of the new wrapper's.
    recreated = true;
    await env.emit({ type: "extension_ui_request", id: "c1", method: "custom", lines: [] });
    await env.hook.result.handleToolPresetChange("read-only");
    await env.settle();
    assert.equal(env.hook.result.extensionDialog, null);
    assert.deepEqual(env.hook.result.waitingCustomUis, []);
  });
});

// A blocking request is the reader's to answer, so the page asks for their attention; a notice
// or a status line is not.
test("asks for the reader's attention only for an extension request that blocks the run", async () => {
  const attention = [];
  await withAgentSession({
    session: SESSION,
    props: { onAttentionNeeded: (request) => attention.push(request.id) },
  }, async (env) => {
    await env.start();
    await env.emit({ type: "extension_ui_request", id: "d1", method: "confirm", title: "Proceed?", message: "" });
    assert.deepEqual(attention, ["d1"]);

    await env.emit({ type: "extension_ui_request", id: "n1", method: "notify", notifyType: "info", message: "done" });
    await env.emit({ type: "extension_ui_request", id: "s1", method: "setStatus", statusKey: "build", statusText: "ok" });
    assert.deepEqual(attention, ["d1"], "nothing a page can read without stopping the run");
  });
});

// Source text, on purpose: whether a browser notification or a chime is raised belongs to
// AppShell's notification code and to a page that can raise one; what the source names is the
// relation flag both paths read (`isHiddenRelation`).
test("suppresses sounds and browser attention for the active subagent session", () => {
  const completionSource = appShellSource.slice(
    appShellSource.indexOf("  const handleAgentEnd = useCallback"),
    appShellSource.indexOf("  const handleAttentionNeeded = useCallback"),
  );
  const attentionSource = appShellSource.slice(
    appShellSource.indexOf("  const handleAttentionNeeded = useCallback"),
    appShellSource.indexOf("  const handleAutoName = useCallback"),
  );

  assert.match(chatWindowSource, /completionNotificationsEnabled = !isHiddenRelation\(session\?\.relation\)/);
  assert.match(chatWindowSource, /completionNotificationsEnabled && soundEnabledRef\.current/);
  assert.match(chatWindowSource, /!completionNotificationsEnabled \|\| !surfaced/);
  assert.match(completionSource, /isHiddenRelation\(selectedSession\?\.relation\)\) return/);
  assert.match(attentionSource, /isHiddenRelation\(selectedSession\?\.relation\)\) return/);
});

// A blocking request is the reader's to answer, so the page asks for their attention; a notice
// or a status line is not.

// Source text, on purpose: every step here reads and writes a real scroll container — scrollTop,
// clientHeight, a scroll listener, a frame handle — so a shim with no layout cannot run it. The
// arithmetic those steps hand each other is lib/chat-lazy-load.test.mjs.
test("keeps live following cancellable when the user scrolls away from the tail", () => {
  const streamUpdateSource = source.slice(
    source.indexOf('case "message_start"'),
    source.indexOf('case "message_end"'),
  );
  const scrollHandlerSource = source.slice(
    source.indexOf("const handleScrollPositionChange"),
    source.indexOf("// Load session on mount"),
  );
  const scrollToBottomSource = source.slice(
    source.indexOf("const scrollToBottom"),
    source.indexOf("const currentModel"),
  );

  assert.match(source, /const liveFollowFrameRef = useRef<number \| null>\(null\)/);
  assert.match(source, /const previousScrollTopRef = useRef\(0\)/);
  assert.match(source, /const wasAttached = isNearBottomRef\.current;[\s\S]*?const isAttached = getLiveFollowAttached\([\s\S]*?wasAttached,[\s\S]*?previousScrollTopRef\.current,[\s\S]*?scrollTop,[\s\S]*?clientHeight,[\s\S]*?scrollHeight/);
  assert.match(scrollHandlerSource, /const isAgentRunning = agentRunningRef\.current;[\s\S]*?isAgentRunning\s*\? CHAT_SCROLL_REATTACH_TOLERANCE\s*:\s*CHAT_SCROLL_TAIL_TOLERANCE/);
  assert.match(source, /previousScrollTopRef\.current = scrollTop/);
  assert.match(scrollToBottomSource, /const container = scrollContainerRef\.current;\s*if \(!container\) return;/);
  assert.match(scrollToBottomSource, /container\.scrollTo\(\{ top: container\.scrollHeight, behavior \}\);\s*previousScrollTopRef\.current = container\.scrollTop;/);
  assert.doesNotMatch(scrollToBottomSource, /scrollIntoView/);
  assert.match(streamUpdateSource, /liveFollowFrameRef\.current === null/);
  assert.match(streamUpdateSource, /requestAnimationFrame\(\(\) => \{[\s\S]*?liveFollowFrameRef\.current = null;[\s\S]*?if \(isNearBottomRef\.current\) followTail\(\)/);
  assert.match(scrollHandlerSource, /!wasAttached && isAttached && isAgentRunning[\s\S]*?followTail\(\)/);
  assert.match(scrollHandlerSource, /cancelAnimationFrame\(liveFollowFrameRef\.current\)/);
  assert.match(source, /previousScrollTopRef\.current = container\.scrollTop;\s*container\.addEventListener\("scroll", handleScrollPositionChange/);
});

// Source text, on purpose: the chase is one requestAnimationFrame loop over a live container,
// and a frame that never paints is not a chase. The step's arithmetic and its convergence are
// lib/chat-lazy-load.test.mjs; what is here is the loop's own wiring.
test("follows the tail with a slide instead of a jump", () => {
  const followTailSource = source.slice(
    source.indexOf("const followTail = useCallback"),
    source.indexOf("const currentModel"),
  );
  const scrollHandlerSource = source.slice(
    source.indexOf("const handleScrollPositionChange"),
    source.indexOf("// Load session on mount"),
  );

  // The chase runs on the follow's own frame handle, so the places that place the
  // viewport themselves cancel it exactly the way they always did.
  assert.match(source, /const tailFollowAtRef = useRef\(0\)/);
  assert.match(followTailSource, /liveFollowFrameRef\.current = requestAnimationFrame\(step\)/);
  // The tail is re-read every frame: a run keeps writing while the slide is under way.
  assert.match(followTailSource, /container\.scrollHeight - container\.clientHeight/);
  assert.match(followTailSource, /getTailFollowScrollTop\(/);
  // The commanded position decides the landing, never the read-back: a browser that rounds
  // scrollTop would otherwise never report that it arrived and hand the frame back.
  assert.match(
    followTailSource,
    /if \(nextTop >= targetTop\) \{\s*tailFollowAtRef\.current = 0;\s*liveFollowFrameRef\.current = null;/,
  );
  // The chase names its own behavior every frame, so nothing else's smooth stacks under it.
  assert.match(followTailSource, /behavior: "instant"/);
  // A browser that asked for less movement gets the jump back.
  assert.match(followTailSource, /if \(prefersReducedMotion\(\)\) \{\s*scrollToBottom\("instant"\);/);
  // A chase already owns the frame: a second one would overwrite the handle those places
  // cancel, and go on chasing after they cancelled it.
  assert.match(followTailSource, /if \(liveFollowFrameRef\.current !== null\) return;/);
  // One that finds no viewport gives the frame back, so no handle outlives its chase.
  assert.match(
    followTailSource,
    /if \(!container\) \{\s*tailFollowAtRef\.current = 0;\s*liveFollowFrameRef\.current = null;\s*return;/,
  );
  assert.match(
    source,
    /window\.matchMedia\?\.\("\(prefers-reduced-motion: reduce\)"\)\.matches === true/,
  );
  // While the chase owns the frame the viewport is on its way to the tail, so the button
  // that jumps there does not blink on for those frames.
  assert.match(
    scrollHandlerSource,
    /const shouldShow = liveFollowFrameRef\.current === null\s*&& shouldShowScrollToLatest\(/,
  );
});

// Source text, on purpose: a reading position is a painted page's — the anchor the reader was
// at, and where the viewport comes back to, are read off a scrolled message list.
test("restores an in-page session viewport without the default tail jump", () => {
  assert.match(source, /const initialScrollDoneRef = useRef\(Boolean\(opts\.deferInitialScroll\)\)/);
  assert.match(source, /const scrollToMessage = useCallback\(\(element: HTMLElement, viewportOffset = 16\)/);
  assert.match(source, /container\.scrollTop\s+- viewportOffset/);
  assert.match(chatWindowSource, /deferInitialScroll: Boolean\(pendingScrollRestore\)/);
  assert.match(chatWindowSource, /isScrollAtTail\(container\.scrollTop, container\.clientHeight, container\.scrollHeight\)/);
  assert.match(chatWindowSource, /findChatScrollAnchor\(/);
  assert.match(chatWindowSource, /while \(hasMore && before && !controller\.signal\.aborted\)/);
  assert.match(chatWindowSource, /context\.oldestEntryId === position\.oldestEntryId/);
  assert.match(chatWindowSource, /if \(!context\) \{\s*scrollToBottom\("instant"\);\s*setPendingScrollRestore\(null\);/);
  assert.match(chatWindowSource, /scrollToMessage\(element, position\.anchorOffset\)/);
  assert.match(chatWindowSource, /visibility: pendingScrollRestore \? "hidden" : undefined/);
});

// Source text, on purpose: the spacer, its measurement and the scrollTop it produces are layout,
// so the arithmetic is lib/chat-lazy-load.test.mjs and the positions need a painted list.
test("keeps a newly sent user message at the top while its response starts", () => {
  const streamUpdateSource = source.slice(
    source.indexOf('case "message_start"'),
    source.indexOf('case "message_end"'),
  );
  const userScrollSource = source.slice(
    source.indexOf("const scrollUserMsgToTop"),
    source.indexOf("const handleScrollPositionChange"),
  );
  const scrollEffectSource = source.slice(
    source.indexOf("useLayoutEffect(() => {\n    if (messages.length > 0)"),
    source.indexOf("// Load the model list"),
  );

  assert.match(streamUpdateSource, /!pendingScrollToUserRef\.current && isNearBottomRef\.current/);
  assert.match(source, /const \[promptAnchorActive, setPromptAnchorActive\] = useState\(false\)/);
  assert.match(source, /pendingScrollToUserRef\.current = true;\s*setPromptAnchorActive\(true\)/);
  assert.match(userScrollSource, /const targetTop = Math\.min\(Math\.max\(0, elAbsTop - 16\), maxScrollTop\)/);
  assert.match(userScrollSource, /cancelAnimationFrame\(liveFollowFrameRef\.current\)/);
  assert.match(userScrollSource, /isNearBottomRef\.current = true/);
  assert.match(userScrollSource, /previousScrollTopRef\.current = targetTop/);
  assert.match(userScrollSource, /container\.scrollTo\(\{ top: targetTop, behavior: "auto" \}\)/);
  assert.match(scrollEffectSource, /pendingScrollToUserRef\.current = false;[\s\S]*?scrollUserMsgToTop\(\)/);
  assert.match(chatWindowSource, /const contentEnd = spacer\.getBoundingClientRect\(\)\.top[\s\S]*?getPromptAnchorSpacerHeight\([\s\S]*?targetTop,[\s\S]*?contentEnd,[\s\S]*?container\.clientHeight/);
  assert.match(chatWindowSource, /<div ref=\{promptAnchorSpacerRef\} aria-hidden="true" \/>/);
  assert.match(chatWindowSource, /const promptAnchorAdjustmentDoneRef = useRef\(false\)/);
  assert.match(chatWindowSource, /promptAnchorAdjustmentDoneRef\.current = false/);
  assert.match(chatWindowSource, /const isInitialMeasurement = !promptAnchorAdjustmentDoneRef\.current;[\s\S]*?promptAnchorAdjustmentDoneRef\.current = true;[\s\S]*?if \(needsInitialAdjustment\) scrollUserMsgToTop\(\)/);
});

// Source text, on purpose: the claim is about a layout effect and a ResizeObserver's timing
// against a real box — a size change no renderer in this tree produces.
test("keeps prompt anchor measurement outside the React update cycle", () => {
  const anchorEffectStart = chatWindowSource.indexOf(
    "useLayoutEffect(() => {\n    const spacer = promptAnchorSpacerRef.current;",
  );
  assert.notEqual(anchorEffectStart, -1);
  const syncEffectStart = chatWindowSource.indexOf(
    "const updatePromptAnchor = useCallback(",
    anchorEffectStart,
  );
  assert.notEqual(syncEffectStart, -1);
  const anchorLifecycleEffectSource = chatWindowSource.slice(
    anchorEffectStart,
    syncEffectStart,
  );
  const anchorSyncEffectSource = chatWindowSource.slice(
    syncEffectStart,
    chatWindowSource.indexOf("const availableThinkingLevels"),
  );

  assert.doesNotMatch(anchorLifecycleEffectSource, /\bset[A-Z][A-Za-z0-9]*\s*\(/);
  assert.doesNotMatch(anchorSyncEffectSource, /\bset[A-Z][A-Za-z0-9]*\s*\(/);
  assert.doesNotMatch(anchorLifecycleEffectSource, /streamingStore|streamingMessage/);
  assert.match(anchorLifecycleEffectSource, /spacer\.style\.height = nextPromptAnchorSpacerHeight > 0/);
  assert.match(anchorLifecycleEffectSource, /promptAnchorUpdateRef\.current = updatePromptAnchorSpacer/);
  assert.match(anchorLifecycleEffectSource, /new ResizeObserver\(schedulePromptAnchorMeasure\)/);
  assert.match(anchorLifecycleEffectSource, /observer\?\.observe\(messageContent\)/);
  assert.match(anchorLifecycleEffectSource, /if \(disposed \|\| promptAnchorMeasureFrameRef\.current !== null\) return/);
  assert.match(anchorLifecycleEffectSource, /promptAnchorMeasureFrameRef\.current = requestAnimationFrame\(\(\) => \{\s*promptAnchorMeasureFrameRef\.current = null;\s*updatePromptAnchorSpacer\(\)/);
  assert.match(anchorLifecycleEffectSource, /disposed = true;[\s\S]*?promptAnchorUpdateRef\.current === updatePromptAnchorSpacer[\s\S]*?cancelAnimationFrame\(promptAnchorMeasureFrameRef\.current\)/);
  assert.match(anchorSyncEffectSource, /promptAnchorUpdateRef\.current\?\.\(\);[\s\S]*?\}, \[\]\);\s*useLayoutEffect\(updatePromptAnchor, \[isStreaming, hasStreamingContent, updatePromptAnchor\]\);/);
  assert.match(chatWindowSource, /<div ref=\{attachTranscript\}[^>]*style=\{\{/);
});

// Source text, on purpose: which spacer the message list ends with is its markup around the
// transcript, and rendering that needs the whole list; the spacer's arithmetic is
// lib/chat-lazy-load.test.mjs.
test("uses the prompt anchor as the only trailing message spacer", () => {
  assert.match(chatWindowSource, /<div ref=\{promptAnchorSpacerRef\} aria-hidden="true" \/>[\s\S]*?<\/div>/);
});

// Source text, on purpose: a detached viewport is a scroll position on a painted page, and the
// condition that keeps it is read there.
test("keeps a detached viewport in place when streaming completes", () => {
  const scrollEffectSource = source.slice(
    source.indexOf("useLayoutEffect(() => {\n    if (messages.length > 0)"),
    source.indexOf("// Load the model list"),
  );

  assert.match(scrollEffectSource, /!agentRunningRef\.current && isNearBottomRef\.current[\s\S]*?followTail\(\)/);
  assert.doesNotMatch(scrollEffectSource, /\|\|/);
  assert.match(source, /addEventListener\("scroll", handleScrollPositionChange/);
});

test("auto-compact slash command toggles session auto-compaction", async () => {
  let compactionEnabled = true;
  await withAgentSession({
    session: SESSION,
    handle: (entry) => (entry.body?.type === "get_state"
      ? json({ success: true, data: { autoCompactionEnabled: compactionEnabled } })
      : undefined),
  }, async (env) => {
    await env.connect();
    assert.deepEqual(await env.hook.result.handleBuiltinSlashCommand("/auto-compact"), {
      handled: true,
      message: "Auto-compaction disabled",
    });
    await env.settle();
    assert.deepEqual(commandBody(env, "set_auto_compaction"), [{ type: "set_auto_compaction", enabled: false }]);
    assert.equal(env.hook.result.autoCompactionEnabled, false);

    // It reads the live wrapper, so the toggle follows what settings.json says, not the React
    // default of on.
    compactionEnabled = false;
    assert.deepEqual(await env.hook.result.handleBuiltinSlashCommand("/auto-compact"), {
      handled: true,
      message: "Auto-compaction enabled",
    });
    await env.settle();
    assert.deepEqual(commandBody(env, "set_auto_compaction").at(-1), { type: "set_auto_compaction", enabled: true });
    assert.equal(env.hook.result.autoCompactionEnabled, true);
  });

  // A session's own state is the source, so a change made elsewhere (settings, another tab)
  // shows here too.
  await withAgentSession({
    session: SESSION,
    handle: (entry) => (entry.url === `/api/sessions/${SESSION.id}/state`
      ? json({ running: true, state: { autoCompactionEnabled: false } })
      : undefined),
  }, async (env) => {
    await env.connect();
    assert.equal(env.hook.result.autoCompactionEnabled, false);
  });
});

test("keeps the compaction control reachable while a turn is auto-compacting", () => {
  // Auto-compaction starts mid-turn, so `isStreaming` (sessionBusy) is already true; hiding the
  // control behind `!isStreaming` left only the generic Stop, which aborts the whole prompt
  // rather than the compaction. What the control looks like in a run — its slot, its disabled
  // state, the tooltip that explains the wait — is rendered by components/ChatInput.test.mjs.
  // Source text, on purpose: which handler a click on a compacting turn's control reaches is a
  // browser's to show, and no renderer here fires one.
  const controlBlock = chatInputSource.slice(
    chatInputSource.indexOf("{onCompact && (() => {"),
    chatInputSource.indexOf("{onSoundToggle !== undefined && ("),
  );
  assert.ok(controlBlock.length > 0, "compaction control not found before the sound toggle");

  // The same control aborts the compaction it started, and says so while it does.
  assert.match(controlBlock, /onClick=\{isCompacting \? onAbortCompaction : \(e\) => \{ if \(!isStrayClick\(e\)\) onCompact\(\); \}\}/);
  assert.match(controlBlock, /title=\{isCompacting \? t\("chat\.stopCompaction"\) : compactBlocked \? undefined : t\("chat\.compactContext"\)/);
});
