import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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

async function run(t, { cached = 21800, valid = true, tool = false, change = false, promptChange = false,
  manual = false, extension, blockImages = false, maxTokens = 8192, reply, overflow = false, twice = false,
  toolUsage = 22000, firstUsage = 1000, currentTask = "current task", failSummary = false, enabled = true,
  secondTool = false } = {}) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    requests.push(request);
    const n = requests.length;
    if (overflow && n === 2) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "context_length_exceeded", type: "invalid_request_error",
        message: "This model's maximum context length is 32000 tokens. However, your messages resulted in 34000 tokens." } }));
    } else if (failSummary && n > 2) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Summary refused", type: "invalid_request_error" } }));
    } else if (n === 1 && !twice) response(res, "reply", firstUsage, 0, n);
    else if (twice && n === 1) response(res, null, 1000, 0, n);
    else if (request.tool_choice === "none") {
      const prompt = request.input.at(-1).content[0].text;
      const summary = prompt.split("\n").filter(line => line.startsWith("## ")).map(line => line + "\nhandoff").join("\n");
      response(res, valid || (twice && n === 4) ? reply ?? summary : "", 16000, 15900, n);
    } else if (!request.prompt_cache_key) response(res, "native summary", 1000, 0, n);
    else if (n === 2 || (secondTool && n === 4)) response(res, tool ? null : "finished", manual ? 12000 : toolUsage, manual ? 11800 : cached, n);
    else response(res, "reply", 1000, 0, n);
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
    models: [{ id: "local", name: "Local", reasoning: true, input: ["text", "image"], contextWindow: 32000, maxTokens,
      cost: { input: 1, output: 1, cacheRead: 0.1, cacheWrite: 0 } }],
  } } }));
  if (extension) {
    await mkdir(join(dir, "extensions"));
    await writeFile(join(dir, "extensions", "custom.ts"), extension);
  }
  await writeFile(join(dir, "settings.json"), JSON.stringify({ images: { blockImages }, retry: { enabled: false },
    compaction: { enabled, reserveTokens: 12000, keepRecentTokens: 1 } }));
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
  await session.prompt("earlier task", blockImages ? { images: [{ type: "image", mimeType: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" }] } : {});
  const compactions = [];
  const unsubscribe = session.subscribe(event => {
    if (event.type === "compaction_start") compactions.push(event.reason);
  });
  t.after(unsubscribe);
  await session.prompt(currentTask);
  if (manual) await session.compact("keep paths");
  else if (!tool && !overflow) await session.prompt("continue");
  if (twice) {
    await session.prompt("more work");
    await session.compact();
  }
  const entries = session.sessionManager.getBranch();
  return { requests, entries, compactions, checkpoint: entries.find(entry => entry.type === "compaction") };
}

test("one split-turn summary uses the real Responses prefix and pi resumes from its checkpoint", { timeout: 20_000 }, async t => {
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

test("a successful tool response over the model window still gets a complete threshold handoff", async t => {
  const { requests, checkpoint, compactions } = await run(t, { tool: true, toolUsage: 35000, cached: 0 });
  assert.deepEqual(compactions, ["threshold"]);
  assert.equal(requests.length, 4);
  assert.equal(requests[2].max_output_tokens, 8192);
  assert.equal(checkpoint.fromHook, true);
  assert.match(JSON.stringify(requests[3].input), /handoff/);
});

test("a cancelled threshold compaction cannot send the known oversized tool continuation", async t => {
  const { requests, entries, compactions } = await run(t, { tool: true, toolUsage: 35000, cached: 0,
    extension: `export default function (pi) {
      pi.on("session_before_compact", () => ({ cancel: true }));
    }` });
  assert.deepEqual(compactions, ["threshold"]);
  assert.equal(requests.length, 2);
  assert.match(entries.find(e => e.message?.role === "toolResult").message.content[0].text, /fixture content/);
  assert.match(entries.at(-1).message.errorMessage, /Request not sent:.*32000/);
});

test("a new prompt crossing the threshold is sent once with the compacted history", async t => {
  const prompt = "new task ".repeat(900).trim();
  const { requests, checkpoint, compactions } = await run(t, { firstUsage: 19000, currentTask: prompt });
  assert.deepEqual(compactions, ["threshold"]);
  assert.equal(checkpoint.fromHook, false);
  assert.equal(requests.length, 4);
  assert.match(JSON.stringify(requests[1].input), /earlier task/);
  assert.ok(!JSON.stringify(requests[1].input).includes(prompt));
  assert.match(JSON.stringify(requests[2].input), /native summary/);
  assert.equal(requests[2].input.at(-1).content[0].text, prompt);
});

test("a failed summary and fallback stop an oversized continuation without retrying", async t => {
  const { requests, entries, compactions } = await run(t, { tool: true, toolUsage: 35000, failSummary: true });
  assert.deepEqual(compactions, ["threshold"]);
  assert.equal(requests.filter(request => request.tool_choice === "none").length, 1);
  assert.equal(requests.filter(request => request.prompt_cache_key && request.tool_choice !== "none").length, 2);
  assert.match(entries.at(-1).message.errorMessage, /Request not sent:.*32000/);
});

test("another tool response can trigger a second compaction within one run", async t => {
  const { entries, compactions } = await run(t, { tool: true, secondTool: true, toolUsage: 35000 });
  assert.deepEqual(compactions, ["threshold", "threshold"]);
  assert.equal(entries.filter(entry => entry.type === "compaction").length, 2);
  assert.equal(entries.at(-1).message.stopReason, "stop");
});

test("disabling automatic compaction leaves a prompt above the threshold alone", async t => {
  const { requests, compactions } = await run(t, { firstUsage: 19000, currentTask: "task ".repeat(1600), enabled: false });
  assert.deepEqual(compactions, []);
  assert.equal(requests.length, 3);
});

test("an oversized new prompt is still stopped after a successful checkpoint", async t => {
  const prompt = "new task ".repeat(15000);
  const { requests, entries, checkpoint, compactions } = await run(t, { tool: true, currentTask: prompt });
  assert.deepEqual(compactions, ["threshold"]);
  assert.ok(checkpoint);
  assert.equal(requests.some(request => JSON.stringify(request.input).includes(prompt.trimEnd())), false);
  assert.match(entries.at(-1).message.errorMessage, /Request not sent:.*32000/);
});

test("a changed conversation prefix goes directly to native compaction", async t => {
  const { requests, checkpoint } = await run(t, { change: true });
  assert.equal(checkpoint.fromHook, false);
  assert.match(checkpoint.summary, /native summary/);
  assert.ok(requests.every(r => r.tool_choice !== "none"));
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
  const { requests, checkpoint } = await run(t, { manual: true, maxTokens: 512, reply: "## 目标\n保留文件\n## 进度\n已读完" });
  assert.equal(requests[2].max_output_tokens, 512);
  assert.match(requests[2].input.at(-1).content[0].text, /Additional focus: keep paths/);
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

test("empty summary is billed once and replaced by native compaction", async t => {
  const { entries, checkpoint } = await run(t, { valid: false });
  assert.match(checkpoint.summary, /native summary/);
  assert.deepEqual(entries.filter(e => e.kind === "compaction-attempt").map(e => e.usage.cacheRead), [15900]);
});

test("an acknowledgement cannot replace the history", async t => {
  const { checkpoint } = await run(t, { manual: true, reply: "好的。" });
  assert.equal(checkpoint.fromHook, false);
  assert.match(checkpoint.summary, /native summary/);
});

test("image blocking applies to compaction too", async t => {
  const { requests, checkpoint } = await run(t, { manual: true, blockImages: true });
  assert.match(JSON.stringify(requests[1]), /Image reading is disabled/);
  assert.equal(checkpoint.fromHook, false);
  assert.ok(requests.every(r => !JSON.stringify(r).includes("input_image")));
});

test("provider transforms also apply to the serialized summary requests", async t => {
  const { requests, checkpoint } = await run(t, { manual: true, extension: `export default function (pi) {
    pi.on("before_provider_request", ({ payload }) => JSON.parse(JSON.stringify(payload).replaceAll("earlier task", "MASKED")));
  }` });
  assert.match(checkpoint.summary, /native summary/);
  assert.match(JSON.stringify(requests[2].input), /MASKED/);
  assert.ok(requests.every(r => !JSON.stringify(r.input).includes("earlier task")));
});

test("a user compaction hook owns the checkpoint and makes no extra request", async t => {
  const { requests, checkpoint } = await run(t, { manual: true, extension: `export default function (pi) {
      pi.on("session_before_compact", ({ preparation }) => ({ compaction: { summary: "custom",
        firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore } }));
    }` });
  assert.equal(checkpoint.summary, "custom");
  assert.equal(requests.length, 2);
});

test("overflow uses native recovery without replaying the rejected prefix", async t => {
  const { requests, checkpoint } = await run(t, { overflow: true });
  assert.equal(checkpoint.fromHook, false);
  assert.ok(requests.every(r => r.tool_choice !== "none"));
  assert.match(JSON.stringify(requests.at(-1).input), /native summary/);
});

test("the native fallback inherits files from the previous handoff", async t => {
  const { entries } = await run(t, { manual: true, twice: true, valid: false });
  const checkpoints = entries.filter(e => e.type === "compaction");
  assert.deepEqual(checkpoints.map(e => e.fromHook), [true, false]);
  assert.deepEqual(checkpoints[1].details.readFiles, ["fixture.txt"]);
  assert.match(checkpoints[1].summary, /<read-files>\nfixture.txt/);
});
