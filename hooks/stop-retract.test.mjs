import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Stop on a run that never answered its prompt: the wrapper moves pi's leaf back over that
// prompt (lib/rpc-manager.test.mjs) and the composer gets the words back. This is the client
// half — the text and the images it was submitted with go back to the input, the transcript is
// read at the moved leaf, and a message that was queued into the run still gets its own run.
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
// tryNative: false — Bun imports the hook's .ts natively and answers its `react` import from
// node_modules, so jiti's alias to the hook shim would never apply.
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, tryNative: false, alias: { react: shimPath } });
const { renderHook } = await import(shimPath);
const { useAgentSession } = await jiti.import("./useAgentSession.ts");

globalThis.document ??= Object.assign(new EventTarget(), { visibilityState: "visible" });
globalThis.window ??= new EventTarget();

const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const settle = async () => { for (let index = 0; index < 12; index++) await new Promise((resolve) => setImmediate(resolve)); };

const SESSION = { id: "s1", cwd: "/project", path: "/tmp/s1.jsonl", mtime: 1, size: 1, name: undefined };

/**
 * Mounts a composer on an existing session, sends `submitted`, then presses Stop and answers
 * with `abortReply`. Returns what the composer was handed and the requests the hook made.
 * With `stopDuringSend`, Stop is pressed in the same tick as Enter.
 */
async function stopAfterSend(submitted, abortReply, { stopDuringSend = false, slow = false, lost = false, statusOnly = false } = {}) {
  const commands = [];
  const reads = [];
  let release;
  const reply = new Promise((resolve) => { release = resolve; });
  const sources = [];
  const restored = [];
  globalThis.EventSource = class {
    readyState = 0;
    onmessage = null;
    onerror = null;
    constructor(url) { this.url = url; sources.push(this); }
    close() { this.readyState = 2; }
    connect() {
      this.readyState = 1;
      this.onmessage?.({ data: JSON.stringify({ type: "connected", isStreaming: false }) });
    }
  };
  globalThis.fetch = async (url, init = {}) => {
    const command = init?.body ? JSON.parse(init.body) : null;
    if (url.startsWith("/api/models")) return json({ models: {}, modelList: [] });
    if (url.startsWith("/api/sessions/s1")) {
      reads.push(url);
      return json({ session: SESSION, context: { messages: [], entryIds: [] }, leafId: "e0", tree: [] });
    }
    if (url === "/api/agent/s1/running") return json({ running: false });
    if (url === "/api/agent/s1?systemPrompt=0" && statusOnly) {
      return json({ running: true, state: { isPromptRunning: true, isStreaming: false } });
    }
    if (command?.type === "prompt") {
      if (slow) await reply;
      if (lost) throw new TypeError("response lost");
    }
    if (url === "/api/agent/s1" && command) {
      commands.push(command);
      if (command.type === "abort") return json({ success: true, data: abortReply });
      return json({ success: true, data: null });
    }
    if (url === "/api/agent/s1") return json({ running: false, state: { isStreaming: false } });
    throw new Error(`unexpected fetch ${url} ${init?.body ?? ""}`);
  };

  const chatInputRef = {
    current: {
      restoreSubmission: (text, images, draftKey) => restored.push({ text, images, draftKey }),
      insertText: () => {},
      insertIfEmpty: () => {},
      replaceMessage: () => {},
      prependText: () => {},
      addImages: () => {},
      rekeyDraft: () => {},
    },
  };

  const hook = renderHook(useAgentSession, {
    session: SESSION,
    sessionRunning: false,
    newSessionCwd: null,
    newSessionDraftKey: null,
    chatInputRef,
  });
  await settle();
  hook.flush();
  const originalError = console.error;
  console.error = () => {};
  try {
    const sending = hook.result.handleSend(submitted.text, submitted.images);
    if (stopDuringSend) void hook.result.handleAbort();
    await settle();
    sources.at(-1)?.connect();
    await settle();
    if (slow) {
      if (!statusOnly) sources.at(-1).onmessage({ data: JSON.stringify({ type: "agent_start" }) });
      if (!stopDuringSend) await hook.result.handleAbort();
      await settle();
      release();
      assert.equal(commands.filter((c) => c.type === "abort").length, 1, "abort before POST returns");
    }
    await sending;
    await settle();
    if (!stopDuringSend && !slow) await hook.result.handleAbort();
    await settle();
  } finally {
    console.error = originalError;
    for (const source of sources) source.close();
    hook.unmount();
  }
  return { commands, reads, restored };
}

for (const stopDuringSend of [true, false]) {
  test(`Stop ${stopDuringSend ? "before" : "after"} agent_start doesn't wait for the HTTP reply`, async () => {
    const { commands } = await stopAfterSend({ text: "work" }, null, { slow: true, stopDuringSend });
    assert.equal(commands.filter((c) => c.type === "abort").length, 1);
  });
}

test("Stop can reach prompt preflight before streaming or HTTP acknowledgement", async () => {
  const { commands } = await stopAfterSend({ text: "work" }, null, { slow: true, statusOnly: true });
  assert.equal(commands.filter((c) => c.type === "abort").length, 1);
});

test("a lost prompt response still delivers a pending Stop", async () => {
  const { commands } = await stopAfterSend({ text: "work" }, null, { lost: true, stopDuringSend: true });
  assert.equal(commands.filter((c) => c.type === "abort").length, 1);
});

test("Stop while connecting keeps a shell command local and restores it", async () => {
  const { commands, restored } = await stopAfterSend({ text: "!!sleep 5" }, null, { stopDuringSend: true });
  assert.deepEqual(restored.map(({ text }) => text), ["!!sleep 5"]);
  assert.deepEqual(commands.filter((c) => c.type === "bash" || c.type === "abort_bash"), []);
});

const EMPTY_QUEUE = { steering: [], followUp: [] };
const IMAGE = { data: "aGVsbG8=", mimeType: "image/png" };

test("Stop on a run with no reply puts its prompt back in the composer with its images", async () => {
  const { commands, reads, restored } = await stopAfterSend(
    { text: "重新弄一下", images: [IMAGE] },
    { queuedMessages: EMPTY_QUEUE, retractedPrompt: { entryId: "e2", text: "重新弄一下" } },
  );

  assert.deepEqual(commands.map((command) => command.type), ["prompt", "abort"]);
  // The words come back as the session file has them, with the images the browser still holds.
  assert.equal(restored.length, 1);
  assert.equal(restored[0].text, "重新弄一下");
  assert.deepEqual(restored[0].images, [{ data: IMAGE.data, mimeType: IMAGE.mimeType }]);
  // No draft key is passed: a fresh session's promotion rekeys the stored draft to the real
  // session id, and a restore aimed at the old key lands where no composer reads it.
  assert.equal(restored[0].draftKey, undefined);
  // The transcript is read again, so the prompt and its empty reply leave the view with the leaf.
  assert.ok(reads.length > 0, "the session is read again after the leaf moved");
});

test("Stop's retract attaches no images to a text it did not submit", async () => {
  const { restored } = await stopAfterSend(
    { text: "重新弄一下", images: [IMAGE] },
    { queuedMessages: EMPTY_QUEUE, retractedPrompt: { entryId: "e2", text: "扩展过的提示词" } },
  );

  assert.equal(restored.length, 1);
  assert.equal(restored[0].text, "扩展过的提示词");
  assert.equal(restored[0].images, undefined);
});

test("Stop pressed the moment Enter was pressed stops that run and takes the prompt back", async () => {
  const { commands, restored } = await stopAfterSend(
    { text: "重新弄一下", images: undefined },
    { queuedMessages: EMPTY_QUEUE, retractedPrompt: { entryId: "e2", text: "重新弄一下" } },
    { stopDuringSend: true },
  );

  // The Stop has no run to name yet, so it waits for the prompt and goes out after it.
  assert.deepEqual(commands.map((command) => command.type), ["prompt", "abort"]);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].text, "重新弄一下");
});

test("Stop that took a message from the queue sends it and leaves the transcript alone", async () => {
  const { commands, restored } = await stopAfterSend(
    { text: "重新弄一下", images: undefined },
    { queuedMessages: { steering: ["换成中文"], followUp: [] } },
  );

  // The queued text is the run its author meant; the prompt stays where it is.
  assert.deepEqual(commands.map((command) => command.type), ["prompt", "abort", "prompt"]);
  assert.equal(commands[2].streamingBehavior, "steer");
  assert.deepEqual(restored, []);
});

test("Stop that took a parked prompt with its image fills the composer instead of resending it", async () => {
  const { commands, restored } = await stopAfterSend(
    { text: "重新弄一下", images: undefined },
    { queuedMessages: { steering: ["看看这张图"], followUp: [], images: [IMAGE] } },
  );

  // Nothing is resent: an image cannot be tied back to one of the recalled texts, and a text-only
  // resend would deliver the words without the picture. The whole batch goes to the composer the
  // way Recall returns it, and the user sends it once.
  assert.deepEqual(commands.map((command) => command.type), ["prompt", "abort"]);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].text, "看看这张图");
  assert.deepEqual(restored[0].images, [{ data: IMAGE.data, mimeType: IMAGE.mimeType }]);
});

/**
 * Mounts on a session the server already reports as running (a reload into a streaming run, or
 * a settled background report that started a turn) and presses Stop without ever sending a
 * prompt from this client. Returns the commands the hook issued.
 */
async function stopResumedRun(abortReply) {
  const commands = [];
  const sources = [];
  globalThis.EventSource = class {
    readyState = 0;
    onmessage = null;
    onerror = null;
    constructor(url) { this.url = url; sources.push(this); }
    close() { this.readyState = 2; }
    connect() {
      this.readyState = 1;
      this.onmessage?.({ data: JSON.stringify({ type: "connected", isStreaming: true }) });
    }
  };
  globalThis.fetch = async (url, init = {}) => {
    const command = init?.body ? JSON.parse(init.body) : null;
    if (url.startsWith("/api/models")) return json({ models: {}, modelList: [] });
    if (url.endsWith("/api/sessions/s1/state")) {
      return json({ running: true, state: { isStreaming: true, isPromptRunning: false, queuedMessages: EMPTY_QUEUE } });
    }
    if (url.startsWith("/api/sessions/s1")) {
      return json({ session: SESSION, context: { messages: [], entryIds: [] }, leafId: "e0", tree: [] });
    }
    if (url === "/api/agent/s1/running") return json({ running: true });
    if (url === "/api/agent/s1" && command) {
      commands.push(command);
      if (command.type === "abort") return json({ success: true, data: abortReply });
      return json({ success: true, data: null });
    }
    if (url === "/api/agent/s1") return json({ running: true, state: { isStreaming: true } });
    throw new Error(`unexpected fetch ${url} ${init?.body ?? ""}`);
  };

  const hook = renderHook(useAgentSession, {
    session: SESSION,
    sessionRunning: true,
    newSessionCwd: null,
    newSessionDraftKey: null,
  });
  await settle();
  hook.flush();
  sources.at(-1)?.connect();
  await settle();
  const originalError = console.error;
  console.error = () => {};
  try {
    await hook.result.handleAbort();
    await settle();
  } finally {
    console.error = originalError;
    for (const source of sources) source.close();
    hook.unmount();
  }
  return { commands };
}

test("Stop aborts a run the server resumed without a submission from this client", async () => {
  const { commands } = await stopResumedRun({ queuedMessages: EMPTY_QUEUE });

  // No prompt is in flight, so Stop must reach the server instead of waiting for one that will
  // never be sent. A background task's completion can start a turn this way after a reload.
  assert.ok(commands.some((command) => command.type === "abort"));
});
