import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

import { inventoryRows, methodsClaimed, routeMethods } from "./doc-inventory.ts";

const INVENTORY = "docs/inventory.md";

function read(file) {
  return readFileSync(file, "utf8").replaceAll("\r\n", "\n");
}

function trackedFiles() {
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
  assert.ok(files.length > 500, `expected the repository's files, saw ${files.length}`);
  return new Set(files);
}

test("inventoryRows: a listing line is a path and its words, fence or no fence", () => {
  const rows = inventoryRows(["# Title", "", "```", "lib/a.ts        one module", "  nested/thing.ts  indented, so not a root", "```"].join("\n"));
  assert.deepEqual(rows, [{ path: "lib/a.ts", gloss: "one module", line: 4 }]);
});

test("routeMethods: what the file exports is the method list", () => {
  assert.deepEqual(
    routeMethods(["export const dynamic = \"force-dynamic\";", "export async function GET() {}", "export async function POST() {}"].join("\n")),
    ["GET", "POST"],
  );
  assert.deepEqual(routeMethods("export async function GETJSON() {}"), [], "a name that only starts like a method is not one");
});

test("methodsClaimed: a slash list and a bar-separated gloss both read", () => {
  assert.deepEqual(methodsClaimed("GET/PATCH/DELETE a session"), ["GET", "PATCH", "DELETE"]);
  assert.deepEqual(methodsClaimed("GET state (?systemPrompt=0: without the prompt) | POST any command"), ["GET", "POST"]);
  assert.deepEqual(methodsClaimed("GET ?offset=&tail= the task's log bytes as base64"), ["GET"]);
  assert.deepEqual(methodsClaimed("POST { ids } delete sessions and their subagents"), ["POST"]);
});

test("the injected instruction file stays inside the budget a measurement set", () => {
  const bytes = Buffer.byteLength(read("AGENTS.md"), "utf8");
  const BUDGET = 32 * 1024;
  assert.ok(
    bytes <= BUDGET,
    "AGENTS.md is " + bytes + " bytes; the budget is " + BUDGET + ". It goes into every session, including the ones "
      + "whose task it has nothing to do with. A blind ablation ran one such task three times with the 63 KB file and "
      + "three times with the 28 KB one that moved the route and file index to docs/inventory.md: the same median "
      + "score, 222 s against 68 s of median wall time. Where the tree lives is docs/inventory.md's job, and a section "
      + "that copies a listing back into this file is what the budget refuses.",
  );
});

test("the inventory names only files in this repository", () => {
  const tracked = trackedFiles();
  const gone = inventoryRows(read(INVENTORY)).filter((row) => !tracked.has(row.path));
  assert.deepEqual(
    gone.map((row) => `  ${INVENTORY}:${row.line}  ${row.path}`),
    [],
    "A listing line is a promise that the file is there. Delete or rename it and the line has to go in the " +
      "same change: `docs/inventory.md` is where a reader looks for where something lives, and a stale line " +
      "sends them to a file that is not coming back.\n\n" +
      `${gone.map((row) => `  ${INVENTORY}:${row.line}  ${row.path}`).join("\n")}`,
  );
});

test("every route file on disk has a line in the inventory", () => {
  const listed = new Set(inventoryRows(read(INVENTORY)).map((row) => row.path));
  const missing = [...trackedFiles()].filter((file) => file.startsWith("app/api/") && file.endsWith("/route.ts") && !listed.has(file)).sort();
  assert.deepEqual(
    missing.map((file) => `  ${file}`),
    [],
    "The routes are the app's whole outside, so the listing has to be exhaustive where they are: a route with no " +
      "line is an endpoint no reader will find by name. The hand-written table this test replaced had quietly " +
      "lost eight of them, including a whole feature's endpoints.\n\n" +
      `${missing.map((file) => `  ${file}`).join("\n")}`,
  );
});

test("the methods a route line claims are the ones its file exports", () => {
  const problems = [];
  for (const row of inventoryRows(read(INVENTORY))) {
    if (!row.path.startsWith("app/api/") || !row.path.endsWith("/route.ts")) continue;
    const exported = routeMethods(read(row.path));
    const claimed = methodsClaimed(row.gloss);
    if (exported.length === 0) problems.push(`  ${row.path}: exports no HTTP method at all`);
    const wrong = [...new Set([...claimed, ...exported])].filter((m) => !claimed.includes(m) || !exported.includes(m));
    if (wrong.length > 0) {
      problems.push(`  ${INVENTORY}:${row.line}  ${row.path}  says [${claimed.join(",")}] and the file exports [${exported.join(",")}]  (off: ${wrong.join(",")})`);
    }
  }
  assert.deepEqual(
    problems,
    [],
    "A route's methods are in its exports, so a gloss that names a method the file does not export, or misses " +
      "one it does, is a wrong API reference. Add the method to the line when you add the export.\n\n" +
      `${problems.join("\n")}`,
  );
});
