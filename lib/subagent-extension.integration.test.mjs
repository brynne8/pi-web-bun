import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  getCurrentTools,
} from "@earendil-works/pi-ai";
import {
  createAgentSessionFromServices,
  createAgentSessionServices,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createJiti } from "jiti";

const { createSubagentExtension, SUBAGENT_DELEGATION_BLOCK } = await createJiti(import.meta.url).import("./subagent-extension.ts");
const { createGetResultExtension } = await createJiti(import.meta.url).import("./get-result-extension.ts");
const { createListBgRunsExtension } = await createJiti(import.meta.url).import("./bg-runs-extension.ts");
const { computeForcedSystemPrompt } = await createJiti(import.meta.url).import("./effective-system-prompt.ts");

const CONTROL_TOOLS = ["Agent", "steer_subagent", "abort_subagent", "list_bg_runs"];

// Only `get` answers, so the test can tell a call the model issued itself from one that reached
// the runtime from a script.
function recordingRuntime() {
  const calls = [];
  const refuse = (name) => async () => {
    calls.push(name);
    throw new Error(`${name} must not run`);
  };
  return {
    calls,
    runtime: {
      start: refuse("start"),
      resume: refuse("resume"),
      async get(sessionId) {
        calls.push(`get:${sessionId}`);
        return {
          sessionId,
          sessionPath: "/tmp/child.jsonl",
          parentSessionId: "parent-session",
          parentToolCallId: "model-call",
          profile: "explore",
          description: "Find parser",
          task: "Find the parser",
          runInBackground: false,
          status: "completed",
          result: "The parser is in lib/parse.ts.",
          createdAt: "2026-01-01T00:00:00.000Z",
          completedAt: "2026-01-01T00:00:01.000Z",
        };
      },
      steer: refuse("steer"),
      abort: refuse("abort"),
      notifyParent: refuse("notifyParent"),
      markResultConsumed: () => calls.push("markResultConsumed"),
    },
  };
}

// Stands in for codemode: a direct tool that calls other tools through `ctx.executeTool()`.
function nestedCallerExtension(outcomes) {
  return (pi) => {
    pi.registerTool({
      name: "echo",
      label: "echo",
      description: "Return the text it was given.",
      parameters: Type.Object({ text: Type.String() }),
      async execute(_toolCallId, params) {
        return { content: [{ type: "text", text: params.text }], details: undefined };
      },
    });
    pi.registerTool({
      name: "script",
      label: "script",
      description: "Call other tools the way a codemode script does.",
      parameters: Type.Object({}),
      async execute(_toolCallId, _params, _signal, _onUpdate, ctx) {
        const calls = [
          ["echo", { text: "nested calls work" }],
          ["Agent", { prompt: "Find the parser", description: "Find parser" }],
          ["get_result", { id: "child-session" }],
          ["steer_subagent", { agent_id: "child-session", message: "Stop" }],
          ["abort_subagent", { agent_id: "child-session" }],
          ["list_bg_runs", {}],
        ];
        for (const [name, args] of calls) {
          const outcome = await ctx.executeTool(name, args);
          outcomes.push({
            name,
            isError: outcome.isError,
            text: outcome.result.content.map((block) => block.text).join(""),
          });
        }
        return { content: [{ type: "text", text: "script done" }], details: undefined };
      },
    });
  };
}

async function createSession(dir, faux, extensionFactories) {
  const modelRuntime = await ModelRuntime.create({
    authPath: join(dir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const services = await createAgentSessionServices({
    cwd: dir,
    agentDir: dir,
    settingsManager: SettingsManager.inMemory(),
    modelRuntime,
    resourceLoaderOptions: {
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories,
    },
  });
  const { session } = await createAgentSessionFromServices({
    services,
    sessionManager: SessionManager.inMemory(dir),
    model: faux.getModel("faux-model"),
  });
  return session;
}

function textOf(message) {
  return message.content.map((block) => block.text ?? "").join("");
}

// A forced prompt arrives as content; structured sections arrive as `sections`, already rendered.
function systemText(message) {
  const content = typeof message.content === "string" ? message.content : textOf(message);
  const sections = Object.values(message.sections ?? {}).join("\n\n");
  return `${content}\n\n${sections}`;
}

// A codemode script must not start, collect, steer, or stop subagents: a run started from a script
// would carry a nested parentToolCallId that no transcript entry has, so the chat could not
// link to its session. The model itself keeps all five tools and can still call them.
test("subagent control tools are declared to the model but cannot be called from another tool", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-subagent-exposure-"));
  let session;
  try {
    const faux = fauxProvider({ models: [{ id: "faux-model" }] });
    const { calls, runtime } = recordingRuntime();
    const outcomes = [];
    session = await createSession(dir, faux, [
      createSubagentExtension(runtime, () => []),
      createGetResultExtension({ withdraw() {}, subagents: runtime }),
      // Both of these are their own extensions, shared with background bash; the listing tool is
      // in the control group, so it is declared here the way the session registers it.
      createListBgRunsExtension({ subagents: runtime, bgTasks: () => false }),
      nestedCallerExtension(outcomes),
    ]);

    const toolsByName = new Map(session.getAllTools().map((tool) => [tool.name, tool]));
    for (const name of CONTROL_TOOLS) assert.equal(toolsByName.get(name)?.exposure, "model-only", name);
    const active = session.getActiveToolNames();
    for (const name of CONTROL_TOOLS) assert.ok(active.includes(name), `${name} should be active`);
    const callable = session.getCallableToolNames();
    assert.ok(callable.includes("echo"));
    for (const name of CONTROL_TOOLS) assert.ok(!callable.includes(name), `${name} should not be callable`);

    let declared = [];
    faux.setResponses([
      (context) => {
        declared = getCurrentTools(context.messages).map((tool) => tool.name);
        return fauxAssistantMessage(
          [fauxToolCall("get_result", { id: "child-session" })],
          { stopReason: "toolUse" },
        );
      },
      fauxAssistantMessage([fauxToolCall("script", {})], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("done")]),
    ]);
    await session.prompt("run the script");

    for (const name of CONTROL_TOOLS) assert.ok(declared.includes(name), `${name} should be declared`);
    const modelResult = session.agent.state.messages.find(
      (message) => message.role === "toolResult" && message.toolName === "get_result",
    );
    assert.equal(modelResult?.isError, false);
    assert.equal(textOf(modelResult), "Subagent child-session completed.\n\nThe parser is in lib/parse.ts.");
    assert.deepEqual(outcomes, [
      { name: "echo", isError: false, text: "nested calls work" },
      { name: "Agent", isError: true, text: "Tool Agent not found" },
      { name: "get_result", isError: true, text: "Tool get_result not found" },
      { name: "steer_subagent", isError: true, text: "Tool steer_subagent not found" },
      { name: "abort_subagent", isError: true, text: "Tool abort_subagent not found" },
      { name: "list_bg_runs", isError: true, text: "Tool list_bg_runs not found" },
    ]);
    // Only the model's own call reached the runtime and consumed the terminal result.
    assert.deepEqual(calls, ["get:child-session", "markResultConsumed"]);
  } finally {
    session?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("Agent resume rejects the remaining creation overrides before dispatch", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-subagent-resume-"));
  let session;
  try {
    const faux = fauxProvider({ models: [{ id: "faux-model" }] });
    const { calls, runtime } = recordingRuntime();
    const completed = await runtime.get("child-session");
    runtime.resume = async (request) => {
      calls.push(`resume:${request.sessionId}`);
      return { run: completed, completion: Promise.resolve(completed) };
    };
    session = await createSession(dir, faux, [createSubagentExtension(runtime, () => [])]);
    const params = { resume: "child-session", prompt: "Continue the task.", description: "Continue fixture" };
    const invoke = async (options) => {
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall("Agent", { ...params, ...options })], { stopReason: "toolUse" }),
        fauxAssistantMessage([fauxText("done")]),
      ]);
      await session.prompt("Continue the existing child.");
      return session.agent.state.messages.findLast(
        (message) => message.role === "toolResult" && message.toolName === "Agent",
      );
    };

    // `model` is offered on a new subagent, so a resume call can carry it; it must still be rejected
    // rather than silently switching the model under the resumed session.
    for (const override of [
      { model: "different-provider/different-model" }, { isolation: "worktree" },
    ]) {
      const rejected = await invoke(override);
      const name = Object.keys(override)[0];
      assert.equal(rejected?.isError, true, `${name} must not be silently ignored.`);
      assert.match(textOf(rejected), new RegExp(name));
      assert.deepEqual(calls, ["get:child-session"]);
    }

    // Empty defaults stay compatible, and so do the keys the tool no longer offers: a call written
    // against the old schema still validates, the extra keys are ignored rather than rejected as
    // creation options, and the resumed child keeps its own settings.
    const result = await invoke({
      model: "", isolation: "", run_in_background: false,
      input_files: ["fact.txt"], thinking: "low", max_turns: 8, inherit_context: true,
    });
    assert.equal(result?.isError, false);
    assert.match(textOf(result), /Subagent child-session completed/);
    assert.deepEqual(calls, ["get:child-session", "resume:child-session"]);
  } finally {
    session?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("Agent exposes only the parameters the model can choose correctly", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-subagent-schema-"));
  let session;
  try {
    const faux = fauxProvider({ models: [{ id: "faux-model" }] });
    const { runtime } = recordingRuntime();
    session = await createSession(dir, faux, [
      createSubagentExtension(runtime, () => []),
      // `get_result` is its own extension: the background bash switch shares it.
      createGetResultExtension({ withdraw() {}, subagents: runtime }),
    ]);
    const agent = session.getAllTools().find((tool) => tool.name === "Agent");
    assert.deepEqual(Object.keys(agent.parameters.properties).sort(), [
      "description", "isolation", "model", "prompt", "resume", "run_in_background", "subagent_type", "wait_timeout",
    ]);
    const resultTool = session.getAllTools().find((tool) => tool.name === "get_result");
    for (const tool of [agent, resultTool]) {
      assert.equal(tool.parameters.properties.wait_timeout.type, "integer");
      assert.equal(tool.parameters.properties.wait_timeout.minimum, 1);
      assert.ok(!tool.parameters.required.includes("wait_timeout"));
    }
    // The profile owns these, and a per-call input list is gone: a subagent has `read` and `bash`.
    for (const removed of ["thinking", "max_turns", "inherit_context", "input_files"]) {
      assert.equal(agent.parameters.properties[removed], undefined, `${removed} must not be offered.`);
    }
    // A string, not a "worktree" literal: a model that fills every optional field with "" must still
    // be able to start a subagent.
    assert.equal(agent.parameters.properties.isolation.type, "string");
  } finally {
    session?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a session with the subagent feature switched off registers no control tools", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-subagent-disabled-"));
  let session;
  try {
    const faux = fauxProvider({ models: [{ id: "faux-model" }] });
    const { runtime } = recordingRuntime();
    session = await createSession(dir, faux, [createSubagentExtension(runtime, () => [], () => false)]);

    const names = session.getAllTools().map((tool) => tool.name);
    for (const name of CONTROL_TOOLS) assert.ok(!names.includes(name), `${name} should not be registered`);
  } finally {
    session?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

// Tool `promptGuidelines` land in pi's one flat `<rules>` list beside every other tool's advice,
// where a subagent policy reads as generic. The policy goes on the end of the text each run sends,
// tagged, because that text is what the provider gets in both prompt shapes and what the **System**
// panel reports.
async function sentSystemPrompt(session, faux) {
  let system = null;
  faux.setResponses([(context) => {
    system = context.messages.find((message) => message.role === "system");
    return fauxAssistantMessage([fauxText("done")]);
  }]);
  await session.prompt("Say done.");
  return systemText(system);
}

test("every run's prompt carries the delegation block, and the rules list does not", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-subagent-prompt-"));
  let session;
  try {
    const faux = fauxProvider({ models: [{ id: "faux-model" }] });
    const { runtime } = recordingRuntime();
    session = await createSession(dir, faux, [createSubagentExtension(runtime, () => [])]);
    const text = await sentSystemPrompt(session, faux);

    assert.ok(text.includes(SUBAGENT_DELEGATION_BLOCK), "the block is sent as it is written");
    assert.match(text, /<delegation>\n- `Agent` runs a whole task in a fresh session/);
    assert.match(text, /- Do not duplicate work already delegated\.\n<\/delegation>/);
    const rules = text.slice(text.indexOf("<rules>"), text.indexOf("</rules>"));
    assert.ok(rules.length > 0, "the prompt still carries pi's rules section");
    assert.match(rules, /Be concise in your responses/);
    assert.doesNotMatch(rules, /runs a whole task in a fresh session/);

    // The System panel reads a forced prompt from the session's handlers (`lib/effective-system-prompt.ts`).
    assert.match(await computeForcedSystemPrompt(session), /- `Agent` runs a whole task in a fresh session/);
  } finally {
    session?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

// The profiles live in the system prompt too, not only in `Agent`'s description: a model that
// never reads past the prompt still sees that a read-only `explore` can answer the question.
test("the sent prompt lists the enabled profiles, marking the read-only ones", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-subagent-catalog-"));
  let session;
  try {
    const faux = fauxProvider({ models: [{ id: "faux-model" }] });
    const { runtime } = recordingRuntime();
    const profiles = [
      {
        name: "explore",
        displayName: "Explore",
        description: "Use when mapping an unfamiliar codebase or investigating a question deeply; read-only",
        systemPrompt: "Explore.",
        tools: ["read", "grep", "find", "ls"],
        loadSkills: false,
        loadExtensions: false,
        codemode: "off",
        mcp: "off",
        promptMode: "append",
        inheritContext: false,
        runInBackground: false,
        enabled: true,
        scope: "builtin",
      },
      {
        name: "plan",
        displayName: "Plan",
        description: "Use for a large, complex task that needs its steps broken down; read-only",
        systemPrompt: "Plan.",
        tools: ["read"],
        loadSkills: false,
        loadExtensions: false,
        codemode: "off",
        mcp: "off",
        promptMode: "append",
        inheritContext: false,
        runInBackground: false,
        enabled: true,
        scope: "builtin",
      },
    ];
    session = await createSession(dir, faux, [createSubagentExtension(runtime, () => profiles)]);
    const text = await sentSystemPrompt(session, faux);

    assert.match(text, /- Use `explore` only to map unfamiliar code or trace how a change ripples through code/);
    assert.match(text, /Read known files, symbols, and call sites yourself/);
    assert.match(text, /Never use `explore` subagent to diagnose and fix codebase issues/);
    assert.doesNotMatch(text, /- Use `explore` when you need to map an unfamiliar codebase/);
    assert.match(text, /- Use `plan` for a large, complex task whose steps need thought/);
    // Both enabled agents have a rule of their own, so there is no list left to print.
    assert.doesNotMatch(text, /Other subagents:/);
    assert.doesNotMatch(text, /Use when mapping an unfamiliar codebase or investigating/);
  } finally {
    session?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

// The regression this pins: `pi-l` forces the prompt, and pi sends that text and collapses the
// structured sections away, so anything added as a section afterwards is sent to nobody. Ours rides
// on the text instead, which keeps the earlier plugin's words and adds one block.
test("a plugin that forces the prompt keeps its own words and still carries the delegation block", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-subagent-forced-"));
  let session;
  try {
    const faux = fauxProvider({ models: [{ id: "faux-model" }] });
    const { runtime } = recordingRuntime();
    const voice = (pi) => {
      pi.on("before_agent_start", (event) => ({ systemPrompt: `${event.systemPrompt}\n\nTalk like a caveman.` }));
    };
    session = await createSession(dir, faux, [voice, createSubagentExtension(runtime, () => [])]);
    const text = await sentSystemPrompt(session, faux);

    assert.match(text, /Talk like a caveman\./);
    assert.ok(text.includes(SUBAGENT_DELEGATION_BLOCK));
    assert.equal(text.split("<delegation>").length - 1, 1, "the block is appended once");
    assert.ok(text.indexOf("Talk like a caveman.") < text.indexOf("<delegation>"), "the plugin's prompt comes first");
  } finally {
    session?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

// Switched off, no handler runs and no prompt is forced: the session keeps pi's own prompt exactly.
test("with the subagent feature off, the prompt is pi's own and unforced", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-subagent-off-"));
  let session;
  try {
    const faux = fauxProvider({ models: [{ id: "faux-model" }] });
    const { runtime } = recordingRuntime();
    session = await createSession(dir, faux, [createSubagentExtension(runtime, () => [], () => false)]);
    const text = await sentSystemPrompt(session, faux);

    assert.doesNotMatch(text, /<delegation>/);
    assert.equal(await computeForcedSystemPrompt(session), undefined);
  } finally {
    session?.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
