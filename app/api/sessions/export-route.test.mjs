import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import test, { after } from "node:test";
import { createJiti } from "jiti";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { resetSessionScanIndex } from "../../../lib/__fixtures__/session-scan-index.mjs";
import { waitFor } from "../../../lib/__fixtures__/async-wait.mjs";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
});
const { GET } = await jiti.import("./[id]/export/route.ts");
const { cacheSessionPath, invalidateSessionPathCache } = await jiti.import("../../../lib/session-reader.ts");

// One agent dir and one temp root for the whole file: the route reads both from the
// environment (`getAgentDir()`, `os.tmpdir()`), and under a runner that starts a file's
// cases at once (Bun) a case-local write would be whichever case wrote it last.
const root = await mkdtemp(join(tmpdir(), "pi-web-export-route-"));
const agentDir = join(root, "agent");
const exportTmp = join(root, "tmp");
const ENV_KEYS = ["PI_CODING_AGENT_DIR", "TMPDIR", "TMP", "TEMP"];
const previousEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
await mkdir(agentDir, { recursive: true });
await mkdir(exportTmp, { recursive: true });
process.env.PI_CODING_AGENT_DIR = agentDir;
for (const key of ENV_KEYS.slice(1)) process.env[key] = exportTmp;

// The scan index is a module global, shared by every file under a runner that keeps one
// process for the suite. Start and end with an empty one, as Node's per-file process does.
await resetSessionScanIndex();

/** The private folders the export has written in this file's temp root, right now. */
function exportDirs() {
  let entries;
  try {
    entries = readdirSync(exportTmp);
  } catch {
    return [];
  }
  return entries.filter((name) => name.startsWith("pi-web-export-"));
}

/** A session of the SDK's own writer, in a project folder of its own under the agent dir. */
function session(project, words) {
  const manager = SessionManager.create(join(root, project), join(agentDir, "sessions", project));
  manager.appendMessage({ role: "user", content: words, timestamp: Date.now() });
  manager.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: `${words} reply` }],
    timestamp: Date.now(),
  });
  return { id: manager.getSessionId(), file: manager.getSessionFile() };
}

const first = session("export-first", "First session words");
const second = session("export-second", "Second session words");

after(async () => {
  for (const key of ENV_KEYS) {
    if (previousEnv[key] === undefined) delete process.env[key];
    else process.env[key] = previousEnv[key];
  }
  for (const { id } of [first, second]) invalidateSessionPathCache(id);
  await resetSessionScanIndex();
  await rm(root, { recursive: true, force: true });
});

// Every case watches the same temp root, and under a runner that starts a file's cases at
// once (Bun) one case's export in flight would be read as another case's leftover, so the
// cases take turns.
let turn = Promise.resolve();
/**
 * Takes the cases one at a time. A case reserves its place when it starts rather than when it
 * is registered, so a run that filters cases (`bun test -t`) does not wait on one that never came.
 */
function oneAtATime(run) {
  return async (...args) => {
    const previous = turn;
    let release;
    turn = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      await run(...args);
    } finally {
      release();
    }
  };
}

/**
 * The session the exported document carries: pi's exporter puts the header and its entries
 * in one base64 `<script id="session-data">`, which is what the page renders from.
 */
function exportedSession(html) {
  const encoded = /<script id="session-data"[^>]*>([^<]*)<\/script>/.exec(html)?.[1];
  assert.ok(encoded, "the document carries no session data");
  return JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
}

function getExport({ id }, query = "") {
  const request = new Request(`http://localhost/api/sessions/${id}/export${query}`, {
    headers: { host: "localhost" },
  });
  return GET(request, { params: Promise.resolve({ id }) });
}

test("an unknown session id is refused without exporting anything", oneAtATime(async () => {
  const missing = { id: "00000000-0000-4000-8000-000000000000" };
  const response = await getExport(missing);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "Session not found" });
  assert.deepEqual(exportDirs(), [], "no temp folder is made for a session that is not there");
}));

test("the export is the session's own HTML, offered as a download", { timeout: 30_000 }, oneAtATime(async () => {
  const response = await getExport(first);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "text/html; charset=utf-8");
  // Named for the session it exported, so a folder of exports says which is which.
  const disposition = response.headers.get("Content-Disposition");
  assert.match(disposition, /^attachment; /);
  assert.ok(
    disposition.includes(`pi-session-${basename(first.file, ".jsonl")}.html`),
    `the download is named for the session file: ${disposition}`,
  );
  assert.equal(response.headers.get("Cache-Control"), "no-cache");
  // An exported session holds someone's conversation: never framed, never sniffed.
  assert.equal(response.headers.get("Content-Security-Policy"), "frame-ancestors 'none'");
  assert.equal(response.headers.get("X-Frame-Options"), "DENY");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");

  const html = await response.text();
  assert.match(html, /^<!DOCTYPE html>/);
  const exported = exportedSession(html);
  assert.equal(exported.header.id, first.id);
  assert.deepEqual(
    exported.entries.filter((entry) => entry.type === "message").map((entry) => entry.message.content),
    ["First session words", [{ type: "text", text: "First session words reply" }]],
    "both messages of the session are in the document",
  );
  assert.equal(exportDirs().length, 0, "the temp folder it wrote is gone again");
}));

test("?inline=1 shows the document in the page instead of offering it as a file", { timeout: 30_000 }, oneAtATime(async () => {
  const response = await getExport(second, "?inline=1");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Disposition"), /^inline; /);
  assert.equal(exportedSession(await response.text()).header.id, second.id);
}));

test("two exports at once each write to a temp folder of their own", { timeout: 30_000 }, oneAtATime(async () => {
  const running = Promise.all([getExport(first), getExport(second)]);
  // One shared `/tmp/pi-web-export` is one folder: whichever export finishes first deletes it
  // from under the other, which then cannot read what it wrote. Two folders being present at
  // once is the per-request directory being what it claims to be, and both documents arriving
  // is what that buys.
  await waitFor(() => exportDirs().length >= 2, "two export temp folders at once");
  const [a, b] = await running;
  const [htmlFirst, htmlSecond] = await Promise.all([a.text(), b.text()]);

  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(exportedSession(htmlFirst).header.id, first.id, "each document carries its own session");
  assert.equal(exportedSession(htmlSecond).header.id, second.id, "each document carries its own session");
  assert.deepEqual(exportDirs(), [], "both temp folders are taken back");
}));

test("an export that cannot read its session leaves no temp folder behind", { timeout: 30_000 }, oneAtATime(async (t) => {
  // A session the path cache still names, whose file is gone (deleted in another tab).
  const gone = { id: "11111111-1111-4111-8111-111111111111" };
  const missingFile = join(agentDir, "sessions", "export-first", `2020-01-01T00-00-00-000Z_${gone.id}.jsonl`);
  t.after(() => invalidateSessionPathCache(gone.id));
  cacheSessionPath(gone.id, missingFile);

  const response = await getExport(gone);
  assert.equal(response.status, 500);
  assert.ok(typeof (await response.json()).error === "string", "the failure is reported, not swallowed");
  assert.deepEqual(exportDirs(), [], "the failed export takes its folder back too");
}));
