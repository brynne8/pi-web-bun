import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  createSubagentExtension,
  preferPiWebSubagentExtension,
  SUBAGENT_DELEGATION_BLOCK,
  withSubagentDelegationPrompt,
  subagentDelegationBlock,
  subagentFinalText,
  subagentNotificationText,
  SUBAGENT_NOTIFICATION_PREFIX,
} = await createJiti(import.meta.url).import("./subagent-extension.ts");

const { createGetResultExtension } = await createJiti(import.meta.url).import("./get-result-extension.ts");

async function loadTools(runtime, getProfiles = () => [], isEnabled = () => true) {
  const tools = new Map();
  const sent = [];
  const extension = createSubagentExtension(runtime, getProfiles, isEnabled);
  await extension.factory({
    registerTool(tool) { tools.set(tool.name, tool); },
    sendMessage(message, options) { sent.push({ message, options }); },
  });
  return { tools, sent };
}

async function loadResultTools(runtime) {
  const resultTools = new Map();
  const extension = createGetResultExtension({
    withdraw() {},
    subagents: runtime,
    bgTasks: () => false,
  });
  await extension.factory({ registerTool(tool) { resultTools.set(tool.name, tool); } });
  return resultTools;
}

function run(overrides = {}) {
  return {
    sessionId: "child-session",
    sessionPath: "/tmp/child.jsonl",
    parentSessionId: "parent-session",
    parentToolCallId: "tool-call",
    profile: "explore",
    description: "Find parser",
    task: "Find the parser",
    runInBackground: false,
    status: "running",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

test("integrated extension exposes the legacy-compatible tool names", async () => {
  const tools = new Map();
  const extension = createSubagentExtension({
    async start(request) {
      const running = {
        sessionId: "child-session",
        sessionPath: "/tmp/child.jsonl",
        parentSessionId: "parent-session",
        parentToolCallId: request.parentToolCallId,
        profile: request.profile,
        description: request.description,
        task: request.task,
        runInBackground: true,
        status: "running",
        createdAt: "2026-01-01T00:00:00.000Z",
      };
      return {
        run: running,
        completion: Promise.resolve({
          ...running,
          status: "completed",
          completedAt: "2026-01-01T00:01:00.000Z",
          result: "Done",
        }),
      };
    },
    async get() { return null; },
    async steer() {},
    async notifyParent() {},
  }, () => []);
  await extension.factory({
    registerTool(tool) { tools.set(tool.name, tool); },
    sendMessage() {},
  });

  assert.deepEqual([...tools.keys()], ["Agent", "steer_subagent", "abort_subagent"]);
  const result = await tools.get("Agent").execute(
    "tool-call",
    {
      subagent_type: "explore",
      prompt: "Find the parser",
      description: "Find parser",
      run_in_background: true,
    },
    undefined,
    undefined,
    { sessionManager: { getSessionId: () => "parent-session" } },
  );
  assert.equal(result.details.kind, "pi-web-subagent");
  assert.equal(result.details.sessionId, "child-session");
});

test("control tools are model-only and activated on registration", async () => {
  const runtime = {
    async start() { throw new Error("unused"); },
    async get() { return null; },
    async steer() {},
    async notifyParent() {},
  };
  const { tools } = await loadTools(runtime);

  assert.deepEqual(
    [...tools.values()].map(({ name, exposure, defaultActive }) => ({ name, exposure, defaultActive })),
    [
      { name: "Agent", exposure: "model-only", defaultActive: undefined },
      { name: "steer_subagent", exposure: "model-only", defaultActive: undefined },
      { name: "abort_subagent", exposure: "model-only", defaultActive: undefined },
    ],
  );
});

test("integrated extension registers no tools while its feature is disabled", async () => {
  let enabled = false;
  const runtime = {
    async start() { throw new Error("unused"); },
    async get() { return null; },
    async steer() {},
    async notifyParent() {},
  };
  const extension = createSubagentExtension(runtime, () => [], () => enabled);
  const disabledTools = new Map();
  await extension.factory({ registerTool(tool) { disabledTools.set(tool.name, tool); } });
  assert.deepEqual([...disabledTools], []);

  enabled = true;
  const enabledTools = new Map();
  await extension.factory({ registerTool(tool) { enabledTools.set(tool.name, tool); } });
  assert.deepEqual([...enabledTools.keys()], ["Agent", "steer_subagent", "abort_subagent"]);
  // The delegation policy rides on a prompt the handler forces, so the switch gates it too:
  // no factory run, no handler.
  const agent = enabledTools.get("Agent");
  assert.equal(agent.promptGuidelines, undefined);
  assert.equal(agent.promptSnippet, "Delegate a task to an inspectable subagent session. Read the delegation section of the system prompt for which subagent to pick and when.");
  assert.match(agent.description, /whose profile decides its tools/);
  assert.doesNotMatch(agent.description, /inspectable|carry a task through/);
});

// The delegation policy is no longer `promptGuidelines` (pi would drop it into the flat `<rules>`
// list), so it rides on the text each run sends, in a block that carries its own tag.
test("every run's prompt carries the delegation block, with a plugin's forced prompt kept", async () => {
  const runtime = {
    async start() { throw new Error("unused"); },
    async get() { return null; },
    async steer() {},
    async notifyParent() {},
  };
  const handlers = [];
  const tools = new Map();
  const extension = createSubagentExtension(runtime, () => [], () => true);
  await extension.factory({
    registerTool(tool) { tools.set(tool.name, tool); },
    on(type, handler) { if (type === "before_agent_start") handlers.push(handler); },
  });
  assert.equal(handlers.length, 1);
  assert.equal(tools.get("Agent").promptGuidelines, undefined);
  // "focused" made a subagent read as narrow work that needs preparing for first.
  assert.doesNotMatch(tools.get("Agent").promptSnippet, /focused/);

  // The handler reads the rendered prompt and returns it with the block appended, so whatever
  // pi or an earlier extension produced as text comes first, and the tag travels in the text: a
  // forced prompt is plain text and pi wraps nothing around it.
  const emit = (systemPrompt) => handlers[0]({ systemPrompt });

  const plain = emit("...\n<cwd>\n/work\n</cwd>");
  assert.equal(plain.systemPrompt, `...\n<cwd>\n/work\n</cwd>\n\n${SUBAGENT_DELEGATION_BLOCK}`);

  // A plugin that loaded earlier and forced the prompt (`pi-l`) is what the getter answers, so its
  // words are carried along, not replaced, and the block appears once.
  const voice = "You are an expert coding assistant...\n\nTalk like a caveman.";
  const forced = emit(voice);
  assert.ok(forced.systemPrompt.startsWith(voice), "the plugin's forced prompt survives");
  assert.equal(forced.systemPrompt, withSubagentDelegationPrompt(voice));
  assert.equal(forced.systemPrompt.split("<delegation>").length - 1, 1);

  assert.deepEqual(SUBAGENT_DELEGATION_BLOCK.split("\n").map((line) => line.split(" ")[0]), [
    "<delegation>", "-", "-", "-", "-", "-", "-", "-", "-", "-", "-", "</delegation>",
  ]);
  assert.match(SUBAGENT_DELEGATION_BLOCK, /^- `Agent` runs a whole task in a fresh session and returns only the result, so this conversation stays small\. Delegate work worth a session of its own\. Do the work yourself when a few tool calls finish it\.$/m);
  // What goes into the task: what the parent has and wants, and no rule of its own, since the
  // child reads the harness prompt itself and decides its own steps. The child holds no part of
  // the parent's conversation, so a task that continues work says what is done, and long content
  // reaches the child as a file it reads itself.
  assert.match(SUBAGENT_DELEGATION_BLOCK, /^- A subagent starts without this conversation, so put only what its task needs in the prompt\.$/m);
  assert.match(SUBAGENT_DELEGATION_BLOCK, /^- Write its `prompt` as what you have and what you want: the paths, facts and constraints it cannot infer, and the result you need\.$/m);
  assert.match(SUBAGENT_DELEGATION_BLOCK, /restate no rule and prescribe no order\. A one-line request takes a one-line prompt\.$/m);
  assert.match(SUBAGENT_DELEGATION_BLOCK, /^- When you hand over work already under way, restate in the prompt what is done and what remains\.$/m);
  assert.match(SUBAGENT_DELEGATION_BLOCK, /^- When the content to pass is long, write it to a file first, then name that file in the prompt\.$/m);
  // The fidelity rule is stated where the field is written; the block does not repeat it.
  assert.equal(tools.get("Agent").parameters.properties.prompt.description, "Pass the user's request on faithfully: add no scope, no interpretation of your own, and no requirement they did not state. Say what you have and what you want.");
  assert.doesNotMatch(SUBAGENT_DELEGATION_BLOCK, /no requirement they did not state/);
  assert.match(SUBAGENT_DELEGATION_BLOCK, /^- Split independent implementation across subagents;/m);
  // A delegated result reaches the parent as a report to read, not as work already verified.
  assert.match(SUBAGENT_DELEGATION_BLOCK, /^- Check each delegated result before building on it\.$/m);
  // The limit the session's queue enforces, stated once, beside the rule that splits work.
  assert.match(SUBAGENT_DELEGATION_BLOCK, /^- At most 10 subagent runs at a time in this session; a call beyond that waits in the queue and starts when one finishes\.$/m);
  assert.ok(SUBAGENT_DELEGATION_BLOCK.indexOf("At most") < SUBAGENT_DELEGATION_BLOCK.indexOf("Split independent"), "the limit reads before the split rule it limits");
  assert.match(SUBAGENT_DELEGATION_BLOCK, /^- Do not duplicate work already delegated\.$/m);
  // No subagents named means no catalog and no `explore` / `plan` rule: the empty provider in
  // these tests must not invent one.
  assert.doesNotMatch(SUBAGENT_DELEGATION_BLOCK, /`explore`|`plan`/);
});

// The number is the session's own limit, read again for each run's prompt: Settings can change it
// while the session stays open, so the block is built at the call rather than at registration.
test("the delegation block states the configured concurrency limit, and no other place does", async () => {
  assert.match(subagentDelegationBlock([], 3), /^- At most 3 subagent runs at a time in this session;/m);
  assert.match(subagentDelegationBlock([], 1), /^- At most 1 subagent run at a time in this session;/m);
  assert.equal(subagentDelegationBlock([], 3).split("At most ").length - 1, 1, "stated once");

  const runtime = {
    async start() { throw new Error("unused"); },
    async get() { return null; },
    async steer() {},
    async notifyParent() {},
  };
  let limit = 4;
  const handlers = [];
  const extension = createSubagentExtension(runtime, () => [], () => true, () => limit);
  await extension.factory({
    registerTool() {},
    on(type, handler) { if (type === "before_agent_start") handlers.push(handler); },
  });
  assert.match(handlers[0]({ systemPrompt: "p" }).systemPrompt, /At most 4 subagent runs at a time/);
  limit = 2;
  assert.match(handlers[0]({ systemPrompt: "p" }).systemPrompt, /At most 2 subagent runs at a time/);

  // The tool description and snippet leave the policy to the block.
  const tools = new Map();
  const described = createSubagentExtension(runtime, () => [], () => true, () => 4);
  await described.factory({ registerTool(tool) { tools.set(tool.name, tool); }, on() {} });
  for (const text of [tools.get("Agent").description, tools.get("Agent").promptSnippet, tools.get("Agent").parameters.properties.run_in_background.description]) {
    assert.doesNotMatch(text, /[Aa]t most|concurren|queue/i);
  }
});

const profile = (overrides = {}) => ({
  name: "explore",
  displayName: "Explore",
  description: "Use when locating files or code; read-only",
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
  ...overrides,
});

test("the prompt block names the enabled profiles, read-only ones included, and leaves disabled ones out", async () => {
  const profiles = [
    profile(),
    profile({ name: "plan", displayName: "Plan", description: "Use before a multi-step change", tools: ["read"], thinking: "high" }),
    profile({ name: "general-purpose", displayName: "General purpose", description: "Implement a delegated task", tools: ["read", "bash", "edit", "write"] }),
    profile({ name: "hidden", displayName: "Hidden", description: "Unused", enabled: false }),
  ];
  const emitted = [];
  const extension = createSubagentExtension({}, () => profiles);
  await extension.factory({
    registerTool() {},
    on(type, handler) { if (type === "before_agent_start") emitted.push(handler); },
  });

  const text = emitted[0]({ systemPrompt: "Base." }).systemPrompt;
  const catalog = text.split("<delegation>")[1];
  assert.match(catalog, /Use `explore` only to map unfamiliar code or trace how a change ripples through code/);
  assert.match(catalog, /Read known files, symbols, and call sites yourself/);
  assert.match(catalog, /Never use `explore` subagent to diagnose and fix codebase issues/);
  assert.doesNotMatch(catalog, /Use `explore` when you need to map an unfamiliar codebase/);
  assert.match(catalog, /Use `plan` for a large, complex task whose steps need thought/);
  // The two agents with a rule of their own are not repeated in the list, and the list is names
  // only: a description read once in the rules needs no second copy.
  assert.match(catalog, /^- Other subagents: `general-purpose`\.$/m);
  assert.doesNotMatch(catalog, /Use when locating files or code/);
  assert.doesNotMatch(catalog, /Other subagents:.*`explore`/);
  assert.doesNotMatch(catalog, /`hidden`/);
  assert.equal(text.split("<delegation>").length - 1, 1, "the block is appended once");
});

test("Agent tool description lists enabled effective profiles and refreshes when its factory reloads", async () => {
  const runtime = {
    async start() { throw new Error("unused"); },
    async get() { return null; },
    async steer() {},
    async notifyParent() {},
  };
  let profiles = [
    {
      name: "explore",
      displayName: "Explore",
      description: "Inspect the codebase",
      systemPrompt: "Explore",
      tools: ["read", "grep"],
      inheritContext: false,
      runInBackground: false,
      enabled: true,
      scope: "builtin",
    },
    {
      name: "disabled-agent",
      displayName: "Disabled agent",
      description: "Must stay hidden",
      systemPrompt: "Disabled",
      tools: [],
      model: "provider/hidden",
      inheritContext: false,
      runInBackground: false,
      enabled: false,
      scope: "project",
    },
  ];
  const extension = createSubagentExtension(runtime, () => profiles);

  const firstTools = new Map();
  await extension.factory({ registerTool(tool) { firstTools.set(tool.name, tool); }, sendMessage() {} });
  const first = firstTools.get("Agent");
  assert.match(first.description, /- explore: Inspect the codebase \(Tools: read, grep\)/);
  assert.doesNotMatch(first.description, /disabled-agent|Must stay hidden/);
  assert.match(first.parameters.properties.subagent_type.description, /Available types: explore/);

  profiles = [{
    name: "reviewer",
    displayName: "Reviewer",
    description: "Review a change",
    systemPrompt: "Review",
    tools: [],
    model: "provider/review-model",
    thinking: "high",
    inheritContext: false,
    runInBackground: false,
    enabled: true,
    scope: "project",
  }];
  const reloadedTools = new Map();
  await extension.factory({ registerTool(tool) { reloadedTools.set(tool.name, tool); }, sendMessage() {} });
  const reloaded = reloadedTools.get("Agent");
  assert.match(reloaded.description, /- reviewer: Review a change \(Tools: none; Model: provider\/review-model; Thinking: high\)/);
  assert.doesNotMatch(reloaded.description, /explore/);
  assert.match(reloaded.parameters.properties.subagent_type.description, /Available types: reviewer/);
});

test("subagent_type defaults to general-purpose only while that profile is enabled (#1833)", async () => {
  const started = [];
  const runtime = {
    async start(request) {
      started.push(request.profile);
      throw new Error("stop here");
    },
    async get() { return null; },
    async steer() {},
    async notifyParent() {},
  };
  const profile = (name, enabled) => ({
    name,
    displayName: name,
    description: name,
    systemPrompt: name,
    tools: [],
    inheritContext: false,
    runInBackground: false,
    enabled,
    scope: "builtin",
  });

  const withDefault = (await loadTools(runtime, () => [profile("general-purpose", true), profile("subagent-01", true)])).tools.get("Agent");
  assert.match(withDefault.parameters.properties.subagent_type.description, /Default: general-purpose\./);
  assert.ok(!withDefault.parameters.required.includes("subagent_type"));
  await withDefault.execute("tool-call", { prompt: "Task", description: "Task" }, undefined, undefined, {}).catch(() => {});
  assert.deepEqual(started, ["general-purpose"]);

  let generalPurposeEnabled = false;
  const withoutDefault = (await loadTools(runtime, () => [profile("general-purpose", generalPurposeEnabled), profile("subagent-01", true)])).tools.get("Agent");
  const description = withoutDefault.parameters.properties.subagent_type.description;
  assert.match(description, /Available types: subagent-01\. Required for a new subagent\./);
  assert.doesNotMatch(description, /Default|general-purpose/);
  // `resume` omits the type, so the schema keeps it optional and the call itself refuses.
  assert.ok(!withoutDefault.parameters.required.includes("subagent_type"));
  const refused = await withoutDefault.execute("tool-call", { prompt: "Task", description: "Task" }, undefined, undefined, {});
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /subagent_type is required: general-purpose is not enabled\. Available types: subagent-01\./);
  assert.deepEqual(started, ["general-purpose"]);

  // Settings can switch the profile back on while the session stays open: the call reads it again.
  generalPurposeEnabled = true;
  await withoutDefault.execute("tool-call", { prompt: "Task", description: "Task" }, undefined, undefined, {});
  assert.deepEqual(started, ["general-purpose", "general-purpose"]);
});

test("integrated extension removes a legacy extension that owns the same tools", () => {
  const host = {
    path: "<inline:pi-web-subagents>",
    tools: new Map([["Agent", {}], ["steer_subagent", {}], ["abort_subagent", {}]]),
  };
  const legacy = {
    path: "/tmp/pi-subagents/index.ts",
    tools: new Map([["Agent", {}], ["steer_subagent", {}], ["abort_subagent", {}]]),
  };
  const other = { path: "/tmp/other.ts", tools: new Map([["search", {}]]) };
  const lookalike = {
    path: "/tmp/unrelated/index.ts",
    tools: new Map([["Agent", {}], ["steer_subagent", {}], ["abort_subagent", {}], ["custom", {}]]),
  };
  const result = preferPiWebSubagentExtension({
    extensions: [legacy, lookalike, host, other],
    errors: [{ path: legacy.path, error: "duplicate" }, { path: other.path, error: "other" }],
  });

  assert.deepEqual(result.extensions.map((extension) => extension.path), [lookalike.path, host.path, other.path]);
  assert.deepEqual(result.errors.map((error) => error.path), [other.path]);
});

test("integrated extension removes recognized legacy extensions with any reserved tool", () => {
  const host = {
    path: "<inline:pi-web-subagents>",
    tools: new Map([["Agent", {}], ["steer_subagent", {}], ["abort_subagent", {}]]),
  };
  for (const toolName of ["Agent", "steer_subagent", "abort_subagent"]) {
    const legacy = {
      path: "/tmp/pi-subagents/index.ts",
      tools: new Map([[toolName, {}], ["other", {}]]),
    };
    const result = preferPiWebSubagentExtension({
      extensions: [legacy, host],
      errors: [{
        path: host.path,
        error: `Tool "${toolName}" conflicts with ${legacy.path}`,
      }],
    });
    assert.deepEqual(result.extensions, [host]);
    assert.deepEqual(result.errors, []);
  }
});

test("foreground Agent streams updates and returns the completed result", async () => {
  const updates = [];
  let request;
  const { tools } = await loadTools({
    async start(value) {
      request = value;
      value.onUpdate(run({ status: "running" }));
      return {
        run: run(),
        completion: Promise.resolve(run({
          status: "completed",
          completedAt: "2026-01-01T00:01:00.000Z",
          result: "Parser is in lib/parser.ts",
        })),
      };
    },
    async get() { return null; },
    async steer() {},
  });
  const result = await tools.get("Agent").execute(
    "tool-call",
    {
      subagent_type: "explore",
      prompt: "Find the parser",
      // A call written against the old schema still sends `input_files`; pi's validator allows keys
      // the schema does not name, so the tool must simply ignore it.
      input_files: ["docs/parser.md"],
      description: "Find parser",
    },
    undefined,
    (update) => updates.push(update),
    { sessionManager: { getSessionId: () => "parent-session" } },
  );

  assert.equal(request.parentToolCallId, "tool-call");
  assert.equal(request.task, "Find the parser");
  assert.equal(request.profile, "explore");
  // Nothing is inlined for the child: it has `read` and `bash`, and whole files in the delegated
  // task only filled a freshly opened subagent's context.
  assert.equal("inputFiles" in request, false, "The tool carries no input files to the runtime.");
  assert.equal("model" in request, false, "A call that names no model leaves the choice to the profile.");
  assert.equal("thinking" in request, false);
  assert.equal("maxTurns" in request, false);
  assert.equal("inheritContext" in request, false);
  assert.equal(updates[0].details.status, "running");
  // The session ID must be in the text so the model can pass it back to `resume` / `get_result`.
  assert.equal(result.content[0].text, "Subagent child-session completed.\n\nParser is in lib/parser.ts");
  assert.equal(result.details.status, "completed");
  assert.equal(result.isError, undefined);
});

test("a run may name a different model, which the tool forwards as an override", async () => {
  const started = [];
  const { tools } = await loadTools({
    async start(value) {
      started.push(value);
      return {
        run: run(),
        completion: Promise.resolve(run({
          status: "completed",
          completedAt: "2026-01-01T00:01:00.000Z",
          result: "Parser is in lib/parser.ts",
        })),
      };
    },
    async get() { return null; },
    async steer() {},
  });

  await tools.get("Agent").execute(
    "tool-call",
    { subagent_type: "explore", prompt: "Find the parser", description: "Find parser", model: "deepseek/deepseek-chat" },
    undefined,
    undefined,
    { sessionManager: { getSessionId: () => "parent-session" } },
  );

  // The profile still decides when the call names none (asserted by the foreground test above); this
  // is the one per-run override the tool keeps, so the runtime must receive it.
  assert.equal(started[0].model, "deepseek/deepseek-chat");
});

test("isolation is a boolean: true isolates the run in a worktree, false and omitted do not", async () => {
  const started = [];
  const { tools } = await loadTools({
    async start(value) {
      started.push(value);
      return {
        run: run(),
        completion: Promise.resolve(run({ status: "completed", completedAt: "2026-01-01T00:01:00.000Z", result: "done" })),
      };
    },
    async get() { return null; },
    async steer() {},
  });
  const agent = tools.get("Agent");
  const parameters = agent.parameters;
  assert.equal(parameters.properties.isolation.type, "boolean");
  for (const isolation of [true, false, undefined, null]) {
    started.length = 0;
    await agent.execute(
      "tool-call",
      { subagent_type: "explore", prompt: "Find the parser", description: "Find parser", ...(isolation === undefined ? {} : { isolation }) },
      undefined,
      undefined,
      { sessionManager: { getSessionId: () => "parent-session" } },
    );
    assert.equal(started[0].isolation, isolation === true ? "worktree" : undefined);
  }
});

test("only the background notification text marks itself as not a user message", () => {
  const completed = run({ status: "completed", completedAt: "2026-01-01T00:01:00.000Z", result: "Parser is in lib/parser.ts" });

  // Background completions land as a `custom` message, which pi replays to the model as a user turn;
  // without the marker a compaction pass files the report under Goal / Constraints (#875).
  assert.equal(subagentNotificationText(completed), `${SUBAGENT_NOTIFICATION_PREFIX}${subagentFinalText(completed)}`);
  assert.ok(SUBAGENT_NOTIFICATION_PREFIX.includes("not a message from the user"));
  assert.ok(subagentNotificationText(completed).endsWith("Parser is in lib/parser.ts"));
  // Tool results already carry the `toolResult` role, so they stay unprefixed.
  assert.ok(!subagentFinalText(completed).startsWith(SUBAGENT_NOTIFICATION_PREFIX));
});

test("an isolated run's result says where its worktree was as the result was recorded, never in git's words (#1202)", () => {
  const isolated = (overrides) => run({
    status: "completed",
    completedAt: "2026-01-01T00:01:00.000Z",
    result: "Parser is in lib/parser.ts",
    worktreePath: "/repo-worktrees/pi-web-agent-1",
    worktreeBranch: "pi-web-agent-1",
    worktreeExists: false,
    ...overrides,
  });
  const removed = "Its worktree was removed; branch pi-web-agent-1 keeps any commits it made.";
  const kept = "Its worktree was kept at /repo-worktrees/pi-web-agent-1 (branch pi-web-agent-1) because it still has uncommitted or untracked files.";
  const stillThere = "Its worktree is still at /repo-worktrees/pi-web-agent-1 (branch pi-web-agent-1).";
  const retained = (reason) => `Worktree retained at /repo-worktrees/pi-web-agent-1: ${reason}`;
  const dirty = retained("fatal: '/repo-worktrees/pi-web-agent-1' contains modified or untracked files, use --force to delete it");

  // The line follows the status, before the subagent's own words.
  assert.equal(subagentFinalText(isolated()), `Subagent child-session completed.\n\n${removed}\n\nParser is in lib/parser.ts`);
  assert.equal(
    subagentFinalText(isolated({ worktreeExists: true, worktreeCleanupError: dirty })),
    `Subagent child-session completed.\n\n${kept}\n\nParser is in lib/parser.ts`,
  );
  // A checkout removed during the run (from the sidebar's worktree picker) is gone, though git's removal then failed.
  assert.equal(
    subagentFinalText(isolated({ worktreeCleanupError: retained("Not a worktree of this repository: /repo-worktrees/pi-web-agent-1") })),
    `Subagent child-session completed.\n\n${removed}\n\nParser is in lib/parser.ts`,
  );
  // Still there without this run's refusal for files (a resumed run removes nothing), or for a submodule or a lock.
  for (const worktreeCleanupError of [
    undefined,
    retained("fatal: working trees containing submodules cannot be moved or removed"),
    retained("fatal: cannot remove a locked working tree;\nuse 'remove -f -f' to override or unlock first"),
  ]) {
    assert.equal(
      subagentFinalText(isolated({ worktreeExists: true, worktreeCleanupError })),
      `Subagent child-session completed.\n\n${stillThere}\n\nParser is in lib/parser.ts`,
    );
  }
  assert.equal(subagentFinalText(isolated({ result: undefined })), `Subagent child-session completed without text output.\n\n${removed}`);
  assert.equal(
    subagentFinalText(isolated({ status: "failed", error: "provider down", result: "half" })),
    `Subagent child-session failed: provider down\n\n${removed}\n\nOutput before the failure:\n\nhalf`,
  );
  assert.equal(
    subagentFinalText(isolated({ status: "aborted", result: undefined, worktreeExists: true, worktreeCleanupError: dirty })),
    `Subagent child-session was stopped.\n\n${kept}`,
  );
  // The background notification carries the same line.
  assert.ok(subagentNotificationText(isolated({ worktreeExists: true, worktreeCleanupError: dirty })).includes(kept));
  for (const status of ["completed", "aborted"]) {
    assert.doesNotMatch(subagentFinalText(isolated({ status, worktreeExists: true, worktreeCleanupError: dirty })), /--force|fatal:/);
  }
  // Nothing is said before the result is recorded, once nothing will record it, or for a result recorded before #1202.
  for (const status of ["running", "queued", "interrupted", "completed"]) {
    assert.doesNotMatch(subagentFinalText(isolated({ status, result: undefined, worktreeExists: undefined })), /worktree/i);
  }
});

test("a run without isolation says nothing about a worktree", () => {
  for (const overrides of [
    { status: "completed", result: "Parser is in lib/parser.ts" },
    { status: "completed" },
    { status: "failed", error: "provider down", result: "half" },
    { status: "aborted" },
  ]) {
    assert.doesNotMatch(subagentFinalText(run({ completedAt: "2026-01-01T00:01:00.000Z", ...overrides })), /worktree/i);
  }
  assert.equal(
    subagentFinalText(run({ status: "completed", completedAt: "2026-01-01T00:01:00.000Z", result: "Parser is in lib/parser.ts" })),
    "Subagent child-session completed.\n\nParser is in lib/parser.ts",
  );
});

test("a resumed run's notification says it supersedes the earlier report (#985)", () => {
  const first = run({ runInBackground: true, status: "completed", completedAt: "2026-01-01T00:01:00.000Z", result: "Parser is in lib/parser.ts" });
  const resumed = { ...first, completedAt: "2026-01-01T00:20:00.000Z", result: "Parser moved to lib/parse.ts", resumed: true };

  const text = subagentNotificationText(resumed);

  assert.notEqual(text, subagentNotificationText({ ...resumed, resumed: undefined }));
  assert.ok(text.startsWith(SUBAGENT_NOTIFICATION_PREFIX));
  assert.match(text, /resumed run of subagent child-session; it supersedes any earlier report/);
  assert.ok(text.endsWith(subagentFinalText(resumed)));
  // A first run keeps its wording, and tool results never carry the resumed line.
  assert.equal(subagentNotificationText(first), `${SUBAGENT_NOTIFICATION_PREFIX}${subagentFinalText(first)}`);
  assert.doesNotMatch(subagentFinalText(resumed), /resumed run/);
});

test("foreground Agent reports startup and execution failures as tool errors", async () => {
  const { tools: startFailureTools } = await loadTools({
    async start() { throw new Error("profile missing"); },
    async get() { return null; },
    async steer() {},
  });
  const startup = await startFailureTools.get("Agent").execute(
    "tool-call",
    { subagent_type: "explore", prompt: "task", description: "desc" },
    undefined,
    undefined,
    { sessionManager: { getSessionId: () => "parent-session" } },
  );
  assert.equal(startup.isError, true);
  assert.equal(startup.content[0].text, "profile missing");

  const { tools: runFailureTools } = await loadTools({
    async start() {
      return {
        run: run(),
        completion: Promise.resolve(run({ status: "failed", error: "model failed" })),
      };
    },
    async get() { return null; },
    async steer() {},
  });
  const failure = await runFailureTools.get("Agent").execute(
    "tool-call",
    { subagent_type: "explore", prompt: "task", description: "desc" },
    undefined,
    undefined,
    { sessionManager: { getSessionId: () => "parent-session" } },
  );
  assert.equal(failure.isError, true);
  assert.match(failure.content[0].text, /model failed/);
});

test("Agent resume routes the prompt to the existing-session runtime", async () => {
  let resumed;
  const { tools } = await loadTools({
    async start() { throw new Error("must use resume"); },
    async resume(request) {
      resumed = request;
      return { run: run({ sessionId: "existing", runInBackground: false }), completion: Promise.resolve(run({ sessionId: "existing", status: "completed", result: "continued" })) };
    },
    async get() { return null; },
    async steer() {},
  });
  const result = await tools.get("Agent").execute(
    "tool-call",
    { resume: "existing", prompt: "Continue the review", description: "Continue review" },
    undefined,
    undefined,
    { sessionManager: { getSessionId: () => "parent-session" } },
  );
  assert.equal(resumed.sessionId, "existing");
  assert.equal(resumed.task, "Continue the review");
  assert.equal(result.content[0].text, "Subagent existing completed.\n\ncontinued");
});

test("background Agent returns immediately and delegates one completion notification", async () => {
  let finish;
  const notifications = [];
  const completion = new Promise((resolve) => { finish = resolve; });
  const { tools, sent } = await loadTools({
    async start() {
      return { run: run({ runInBackground: true }), completion };
    },
    async get() { return null; },
    async steer() {},
    async notifyParent(completed) { notifications.push(completed); },
  });
  const result = await tools.get("Agent").execute(
    "tool-call",
    { subagent_type: "explore", prompt: "task", description: "desc", run_in_background: true },
    undefined,
    undefined,
    { sessionManager: { getSessionId: () => "parent-session" } },
  );
  assert.match(result.content[0].text, /started in background/);
  // The report arrives by itself, so the text must rule out polling with get_result.
  assert.match(result.content[0].text, /do not poll it, call get_result for it, or wait on it/);
  assert.match(result.content[0].text, /Stopping does not cancel the subagent/);
  assert.equal(sent.length, 0);

  finish(run({ runInBackground: true, status: "completed", result: "done" }));
  await completion;
  await Promise.resolve();
  assert.equal(sent.length, 0);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].result, "done");
});

test("an id that finds nothing is answered with this session's latest subagents", async () => {
  const toolResult = (sessionId, description) => ({
    type: "message",
    message: { role: "toolResult", toolName: "Agent", details: { kind: "pi-web-subagent", sessionId, description } },
  });
  const entries = [
    toolResult("oldest", "Old task"),
    { type: "message", message: { role: "toolResult", toolName: "read", details: { path: "/tmp/a" } } },
    toolResult("child-a", "First look"),
    toolResult("child-b", "Second look"),
    toolResult("child-a", "First look again"),
    ...Array.from({ length: 9 }, (_, index) => toolResult(`later-${index}`, "")),
  ];
  const ctx = { sessionManager: { getSessionId: () => "parent-session", getEntries: () => entries } };
  const runtime = {
    async start() { throw new Error("unused"); },
    async resume({ sessionId }) { throw new Error(`Subagent not found: ${sessionId}`); },
    async get() { return null; },
    async steer() {},
    markResultConsumed() {},
  };
  const { tools } = await loadTools(runtime);
  const resultTools = await loadResultTools(runtime);

  const result = await resultTools.get("get_result").execute("call", { id: "mangled" }, undefined, undefined, ctx);
  assert.equal(result.isError, true);
  const lines = result.content[0].text.split("\n");
  assert.equal(lines[0], "Subagent not found: mangled");
  assert.equal(lines[1], "This session's latest subagents:");
  // Newest first, ten at most, each id once with its latest description.
  assert.equal(lines.length, 12);
  assert.equal(lines[2], "- later-8");
  assert.equal(lines[10], "- later-0");
  assert.equal(lines[11], "- child-a: First look again");

  const resumed = await tools.get("Agent").execute(
    "call",
    { prompt: "go on", description: "Continue", resume: "mangled" },
    undefined,
    undefined,
    ctx,
  );
  assert.equal(resumed.isError, true);
  assert.match(resumed.content[0].text, /^Subagent not found: mangled\nThis session's latest subagents:\n- later-8/);

  // Nothing to offer: the error stays as it was.
  const none = await resultTools.get("get_result").execute("call", { id: "mangled" }, undefined, undefined, { sessionManager: { getEntries: () => [] } });
  assert.equal(none.content[0].text, "Subagent not found: mangled");
});

test("get_result covers missing, running, completed, failed, and aborted runs", async () => {
  let current = null;
  const tool = (await loadResultTools({
    async start() { throw new Error("unused"); },
    async get() { return current; },
    async steer() {},
    markResultConsumed() {},
  })).get("get_result");

  let result = await tool.execute("call", { id: "missing" });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /not found/);

  current = run();
  result = await tool.execute("call", { id: "child-session" });
  assert.equal(result.details.status, "running");
  assert.equal(result.content[0].text, "Subagent child-session is running.");

  current = run({ status: "completed", result: "done" });
  result = await tool.execute("call", { id: "child-session" });
  assert.equal(result.content[0].text, "Subagent child-session completed.\n\ndone");

  current = run({ status: "completed", result: "" });
  result = await tool.execute("call", { id: "child-session" });
  assert.equal(result.content[0].text, "Subagent child-session completed without text output.");

  current = run({ status: "failed", error: "boom" });
  result = await tool.execute("call", { id: "child-session" });
  assert.match(result.content[0].text, /boom/);
  assert.equal(result.isError, true);

  current = run({ status: "aborted" });
  result = await tool.execute("call", { id: "child-session" });
  assert.match(result.content[0].text, /was stopped/);

  current = run({ status: "interrupted" });
  result = await tool.execute("call", { id: "child-session" });
  assert.match(result.content[0].text, /interrupted before completion/);
});

test("get_result returns a read-only progress snapshot for a running child of this session", async () => {
  const consumed = [];
  const progressCalls = [];
  const running = run({ runInBackground: true, status: "running" });
  const progress = {
    elapsedMs: 65_000,
    text: "CHECKING_TESTS",
    completedToolCalls: 1,
    failedToolCalls: 0,
    activeTools: [{ toolName: "bash", args: { command: "npm test" }, elapsedMs: 1_200 }],
  };
  const tools = await loadResultTools({
    async get() { return running; },
    markResultConsumed(value) { consumed.push(value); },
    getProgress(sessionId, parentSessionId) {
      progressCalls.push([sessionId, parentSessionId]);
      return progress;
    },
  });
  const ctx = { sessionManager: { getSessionId: () => "parent-session", getEntries: () => [] } };

  const result = await tools.get("get_result").execute("call", { id: "child-session" }, undefined, undefined, ctx);

  assert.equal(result.isError, undefined);
  assert.equal(result.details.status, "running");
  assert.equal(result.details.sessionId, "child-session");
  assert.equal(result.content[0].text, [
    "Subagent child-session is running (1m 5s).",
    "Tool calls: 1 completed (0 failed), 1 running.",
    '- bash (1s): {"command":"npm test"}',
    "",
    "Text so far:",
    "CHECKING_TESTS",
  ].join("\n"));
  assert.deepEqual(progressCalls, [["child-session", "parent-session"]]);
  assert.deepEqual(consumed, [], "reading progress must not mark the result consumed");
});

test("get_result answers with the bare status where there is no progress to read", async () => {
  const tools = await loadResultTools({
    async get() { return run({ status: "running" }); },
    markResultConsumed() { throw new Error("a running child is not collected"); },
    // The runtime reads nothing for a session that did not start the child.
    getProgress: () => undefined,
  });
  for (const ctx of [{ sessionManager: { getSessionId: () => "other-session" } }, undefined]) {
    const result = await tools.get("get_result").execute("call", { id: "child-session" }, undefined, undefined, ctx);
    assert.equal(result.content[0].text, "Subagent child-session is running.");
  }
});

test("get_result wait honors abort signals", async () => {
  const tools = await loadResultTools({
    async start() { throw new Error("unused"); },
    async get() { return run(); },
    async steer() {},
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    tools.get("get_result").execute("call", { id: "child-session", wait: true }, controller.signal),
    /Result wait aborted/,
  );
});

test("steer_subagent returns success and runtime failures", async () => {
  const calls = [];
  const { tools } = await loadTools({
    async start() { throw new Error("unused"); },
    async get() { return null; },
    async steer(id, message) {
      calls.push([id, message]);
      if (message === "fail") throw new Error("not running");
    },
  });
  const tool = tools.get("steer_subagent");
  const success = await tool.execute("call", { agent_id: "child-session", message: "focus" });
  assert.deepEqual(calls[0], ["child-session", "focus"]);
  assert.match(success.content[0].text, /sent/);

  const failure = await tool.execute("call", { agent_id: "child-session", message: "fail" });
  assert.equal(failure.isError, true);
  assert.equal(failure.content[0].text, "not running");
});

test("abort_subagent stops a running background run and takes its report back", async () => {
  const calls = [];
  const consumed = [];
  let status = "running";
  const { tools } = await loadTools({
    async start() { throw new Error("unused"); },
    async get(sessionId) {
      calls.push(`get:${sessionId}`);
      return run({
        runInBackground: true,
        status,
        ...(status === "aborted" ? { completedAt: "2026-01-01T00:01:00.000Z" } : {}),
      });
    },
    async steer() {},
    async abort(sessionId) {
      calls.push(`abort:${sessionId}`);
      status = "aborted";
    },
    markResultConsumed(settled) { consumed.push(settled.sessionId); },
  });

  const result = await tools.get("abort_subagent").execute("call", { agent_id: "child-session" });
  // The run is read before and after the stop: the answer names what the abort left behind.
  assert.deepEqual(calls, ["get:child-session", "abort:child-session", "get:child-session"]);
  assert.equal(result.isError, undefined);
  assert.match(result.content[0].text, /^Subagent child-session stopped\./);
  assert.match(result.content[0].text, /get_result\("child-session"\)/);
  assert.equal(result.details.status, "aborted");
  // A run the parent killed itself has nothing to report back, so its notification is withdrawn.
  assert.deepEqual(consumed, ["child-session"]);
});

test("abort_subagent takes a foreground run's report back too, since an expired wait set it going", async () => {
  const consumed = [];
  let status = "running";
  const { tools } = await loadTools({
    async start() { throw new Error("unused"); },
    async get() {
      return run({
        status,
        ...(status === "aborted" ? { completedAt: "2026-01-01T00:01:00.000Z" } : {}),
      });
    },
    async steer() {},
    async abort() { status = "aborted"; },
    markResultConsumed(settled) { consumed.push(settled.sessionId); },
  });

  const result = await tools.get("abort_subagent").execute("call", { agent_id: "child-session" });
  assert.match(result.content[0].text, /^Subagent child-session stopped\./);
  // A foreground run could not notify when this mark was first skipped, so the guard named
  // background runs only. A wait that expires hands one the notifying path (Agent keeps its
  // completion report coming, #1448), and the parent holds its outcome either way: this call's
  // own answer is the result it was waiting for.
  assert.deepEqual(consumed, ["child-session"]);
});

test("abort_subagent answers a run that already finished without stopping it", async () => {
  const calls = [];
  const { tools } = await loadTools({
    async start() { throw new Error("unused"); },
    async get() {
      return run({
        runInBackground: true,
        status: "completed",
        result: "Parser found",
        completedAt: "2026-01-01T00:01:00.000Z",
      });
    },
    async steer() {},
    async abort() { calls.push("abort"); throw new Error("must not abort"); },
    markResultConsumed() { calls.push("markResultConsumed"); },
  });

  const result = await tools.get("abort_subagent").execute("call", { agent_id: "child-session" });
  assert.deepEqual(calls, []);
  assert.equal(result.isError, undefined);
  assert.match(result.content[0].text, /already completed; nothing to stop/);
});

test("abort_subagent reports a missing session, and one that settled as the stop landed", async () => {
  let settled = false;
  const { tools } = await loadTools({
    async start() { throw new Error("unused"); },
    async get(sessionId) {
      if (sessionId === "missing") return null;
      return run(settled
        ? { status: "completed", result: "done", completedAt: "2026-01-01T00:01:00.000Z" }
        : { status: "running" });
    },
    async steer() {},
    async abort(sessionId) {
      if (sessionId === "running") throw new Error("Subagent is not running");
      settled = true; // The run ended between the read and the stop.
      throw new Error("Subagent is no longer queued");
    },
  });

  const missing = await tools.get("abort_subagent").execute("call", { agent_id: "missing" });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /not found/);

  const notRunning = await tools.get("abort_subagent").execute("call", { agent_id: "running" });
  assert.equal(notRunning.isError, true);
  assert.equal(notRunning.content[0].text, "Subagent is not running");

  const raced = await tools.get("abort_subagent").execute("call", { agent_id: "child-session" });
  assert.equal(raced.isError, undefined);
  assert.match(raced.content[0].text, /already completed; nothing to stop/);
});

test("legacy preference leaves unrelated and partial-overlap extensions intact", () => {
  const host = { path: "<inline:pi-web-subagents>", tools: new Map() };
  const partial = { path: "/tmp/partial.ts", tools: new Map([["Agent", {}]]) };
  const base = { extensions: [host, partial], errors: [] };
  assert.equal(preferPiWebSubagentExtension(base), base);

  const noHost = { extensions: [partial], errors: [] };
  assert.equal(preferPiWebSubagentExtension(noHost), noHost);
});

function consumingRuntime(runInfo, consumed) {
  return {
    async start() { throw new Error("unused"); },
    async resume() { throw new Error("unused"); },
    async get() { return runInfo; },
    async steer() {},
    async notifyParent() {},
    markResultConsumed(collected) { consumed.push(collected); },
  };
}

test("collecting a finished background result marks it consumed so the completion notification is skipped", async () => {
  const consumed = [];
  const finished = run({
    runInBackground: true,
    status: "completed",
    completedAt: "2026-01-01T00:01:00.000Z",
    result: "Parser found",
  });
  const tools = await loadResultTools(consumingRuntime(finished, consumed));

  const result = await tools.get("get_result").execute("call", { id: "child-session" });

  assert.equal(result.content[0].text, "Subagent child-session completed.\n\nParser found");
  // The mark names the collected run, so a later run of the same session is not affected.
  assert.deepEqual(consumed.map(({ sessionId, completedAt }) => ({ sessionId, completedAt })), [
    { sessionId: "child-session", completedAt: "2026-01-01T00:01:00.000Z" },
  ]);
});

test("a background result that is still running is not marked consumed", async () => {
  const consumed = [];
  const tools = await loadResultTools(consumingRuntime(run({ runInBackground: true, status: "running" }), consumed));

  await tools.get("get_result").execute("call", { id: "child-session" });

  assert.deepEqual(consumed, []);
});

test("a foreground result is marked consumed in case its Agent wait expired", async () => {
  const consumed = [];
  const finished = run({
    runInBackground: false,
    status: "failed",
    completedAt: "2026-01-01T00:01:00.000Z",
    error: "stream disconnected",
  });
  const tools = await loadResultTools(consumingRuntime(finished, consumed));

  const result = await tools.get("get_result").execute("call", { id: "child-session" });

  assert.equal(result.isError, true);
  assert.deepEqual(consumed, [finished]);
});
