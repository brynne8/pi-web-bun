import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const { startRpcSession } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./rpc-manager.ts");

function response(res, text, input, cached, id) {
  const item = text === null
    ? { type: "function_call", id: "fc_fixture", name: "read", call_id: "call_fixture", arguments: JSON.stringify({ path: "fixture.txt" }) }
    : { type: "message", id: "msg_" + id, role: "assistant", content: [{ type: "output_text", text }] };
  const usage = { input_tokens: input, input_tokens_details: { cached_tokens: cached }, output_tokens: 50, total_tokens: input + 50 };
  const events = [
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { id: "resp_" + id, status: "completed", output: [item], usage } },
  ];
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(events.map(event => "data: " + JSON.stringify(event) + "\n\n").join(""));
}

async function run(t, { cached = 21800, valid = true, tool = false, change = false, promptChange = false, manual = false } = {}) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    requests.push(request);
    const n = requests.length;
    if (request.tool_choice === "none") {
      const prompt = request.input.at(-1).content[0].text;
      const summary = prompt.split("\n").filter(line => line.startsWith("## ")).map(line => line + "\nhandoff").join("\n");
      response(res, valid ? summary : "incomplete", 16000, 15900, n);
    } else if (n === 2) response(res, tool ? null : "finished", manual ? 12000 : 22000, manual ? 11800 : cached, n);
    else response(res, request.prompt_cache_key ? "reply" : "native summary", 1000, 0, n);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const dir = await mkdtemp(join(tmpdir(), "pi-web-cache-"));
  t.after(async () => { server.close(); server.closeAllConnections(); await rm(dir, { recursive: true, force: true }); });
  await writeFile(join(dir, "fixture.txt"), "fixture content");
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  });
  await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { localtest: {
    baseUrl: "http://127.0.0.1:" + server.address().port + "/v1", apiKey: "test-only", api: "openai-responses",
    models: [{ id: "local", name: "Local", reasoning: true, input: ["text"], contextWindow: 32000, maxTokens: 8192,
      cost: { input: 1, output: 1, cacheRead: 0.1, cacheWrite: 0 } }],
  } } }));
  await writeFile(join(dir, "settings.json"), JSON.stringify({ retry: { enabled: false },
    compaction: { enabled: true, reserveTokens: 12000, keepRecentTokens: 1 } }));
  const { session: wrapper } = await startRpcSession("__new__" + dir, "", dir, {
    initialModel: { provider: "localtest", modelId: "local" }, thinkingLevel: "medium", toolNames: ["read"],
  });
  t.after(() => wrapper.shutdown());
  const session = wrapper.inner;
  if (change) {
    const original = session.agent.onPayload;
    session.agent.onPayload = (payload, model) => original({ ...payload,
      input: [payload.input[0], { role: "user", content: [{ type: "input_text", text: "added" }] }, ...payload.input.slice(1)] }, model);
  }
  if (promptChange) {
    const original = session.agent.onPayload;
    session.agent.onPayload = (payload, model) => {
      const input = payload.input.map((item, index) => index === 0 && item.role === "developer"
        ? { ...item, content: `${item.content}\nRuntime prompt change` } : item);
      return original({ ...payload, input }, model);
    };
  }
  await session.prompt("earlier task");
  await session.prompt("current task");
  if (manual) await session.compact();
  else if (!tool) await session.prompt("continue");
  const entries = session.sessionManager.getBranch();
  return { requests, entries, checkpoint: entries.find(entry => entry.type === "compaction") };
}

test("one split-turn summary uses the real Responses prefix and pi resumes from its checkpoint", async t => {
  const { requests, entries, checkpoint } = await run(t);
  assert.equal(requests.length, 4);
  const [, prior, summary, resumed] = requests;
  assert.equal(summary.tool_choice, "none");
  assert.equal(summary.prompt_cache_key, prior.prompt_cache_key);
  assert.deepEqual(summary.tools, prior.tools);
  assert.deepEqual(summary.input.slice(0, -1), prior.input);
  assert.equal(checkpoint.fromHook, true);
  assert.equal(checkpoint.usage.cacheRead, 15900);
  assert.match(checkpoint.summary, /## Context for Suffix/);
  assert.match(JSON.stringify(resumed.input), /handoff/);
  assert.equal(entries.filter(e => e.message?.role === "user").length, 3);
});

test("pi automatically continues the same tool turn with the kept call and result", async t => {
  const { requests, checkpoint } = await run(t, { tool: true });
  assert.equal(requests.length, 4);
  assert.equal(checkpoint.fromHook, true);
  assert.equal(requests[2].tool_choice, "none");
  const resumed = requests[3].input;
  assert.match(JSON.stringify(resumed), /handoff/);
  assert.equal(resumed.at(-1).type, "function_call_output");
  assert.match(JSON.stringify(resumed.at(-1)), /fixture content/);
});

test("a transformed conversation prefix still uses the cache-aware handoff", async t => {
  const { requests, checkpoint } = await run(t, { change: true });
  assert.equal(requests.length, 4);
  assert.equal(checkpoint.fromHook, true);
  assert.equal(requests[2].tool_choice, "none");
});

test("a runtime-rendered system prompt is reused in the handoff request", async t => {
  const { requests, checkpoint } = await run(t, { promptChange: true });
  assert.equal(requests.length, 4);
  assert.equal(checkpoint.fromHook, true);
  assert.equal(requests[2].tool_choice, "none");
  assert.deepEqual(requests[2].input[0], requests[1].input[0]);
  assert.match(requests[2].input[0].content, /Runtime prompt change/);
});

test("manual compaction also uses the cache-aware handoff", async t => {
  const { requests, checkpoint } = await run(t, { manual: true });
  assert.equal(requests.length, 3);
  assert.equal(checkpoint.fromHook, true);
  assert.equal(requests[2].tool_choice, "none");
  assert.deepEqual(requests[2].input.slice(0, -1), requests[1].input);
  assert.equal(checkpoint.usage.cacheRead, 15900);
});

test("low cache reads still use the cache-aware handoff", async t => {
  const { requests, checkpoint } = await run(t, { cached: 0 });
  assert.equal(requests.length, 4);
  assert.equal(checkpoint.fromHook, true);
  assert.equal(requests[2].tool_choice, "none");
});

test("malformed summary is billed once and replaced by native compaction", async t => {
  const { entries, checkpoint } = await run(t, { valid: false });
  assert.match(checkpoint.summary, /native summary/);
  assert.equal(entries.find(e => e.kind === "compaction-attempt").usage.cacheRead, 15900);
});
