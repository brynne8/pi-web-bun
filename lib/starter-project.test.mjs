import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const { ensureStarterProject, starterProjectPath, STARTER_FILES } =
  await createJiti(import.meta.url).import("./starter-project.ts");

function tempHome(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), "pi-web-starter-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test("creates the starter project in the agent's workspaces folder", (t) => {
  const agentDir = tempHome(t);
  const dir = ensureStarterProject(agentDir);
  assert.equal(dir, path.join(agentDir, "workspaces", "starter"));
  assert.equal(dir, starterProjectPath(agentDir));
  assert.deepEqual(readdirSync(dir).sort(), Object.keys(STARTER_FILES).sort());
  assert.equal(readFileSync(path.join(dir, "AGENTS.md"), "utf8"), STARTER_FILES["AGENTS.md"]);
});

test("opens a starter folder already there as it is", (t) => {
  const agentDir = tempHome(t);
  const dir = ensureStarterProject(agentDir);
  writeFileSync(path.join(dir, "notes.md"), "mine");
  rmSync(path.join(dir, "sales.csv"));
  assert.equal(ensureStarterProject(agentDir), dir);
  assert.equal(readFileSync(path.join(dir, "notes.md"), "utf8"), "mine");
  assert.deepEqual(readdirSync(dir).sort(), ["AGENTS.md", "notes.md"]);
});
