import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyMigration, planMigration } from "./migrate-workspaces.mjs";
import { isManagedWorkspace } from "../lib/project-groups.ts";
import { projectIdentityKey } from "../lib/project-identity.ts";

function fixture(t, longName = false) {
  const home = mkdtempSync(join(tmpdir(), "pi-move-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const agent = join(home, "agent");
  const day = join(home, "pi-cwd", "20260101");
  const cwd = longName ? join(agent, "workspaces", "pi-web-fa7820e7-04b7-432a-ae90-a9d3240292b5") : join(day, "scratch-x1Y2z3");
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, "result.txt"), "result");
  const body = '\n{"type":"message","text":"' + JSON.stringify(cwd).slice(1, -1) + '"}\n';
  function session(dir, id, parentSession) {
    const folder = join(agent, "sessions", "--" + dir.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-") + "--");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, id + ".jsonl");
    writeFileSync(file, JSON.stringify({ type: "session", id, cwd: dir, parentSession }) + body);
    return file;
  }
  const first = session(cwd, "a");
  const fork = session(day, "b", first);
  const state = join(agent, "pi-web-session-state.json");
  const key = projectIdentityKey(cwd);
  writeFileSync(state, JSON.stringify({ revision: 1, projects: { [key]: { root: cwd } }, projectOrder: [key, day], sessions: { a: { pinnedAt: 10 } } }));
  return { home, agent, cwd, day, first, fork, state, body };
}

test("migration moves artifacts, rewrites headers and fork paths and preserves the body and session state", t => {
  const { home, agent, cwd, day, first, fork, state, body } = fixture(t);
  const plan = planMigration(home, agent);
  const target = plan.moves.get(cwd);
  assert.ok(isManagedWorkspace(target));
  assert.equal(plan.sessions, 1);
  assert.ok(existsSync(first) && !existsSync(target));
  const original = readFileSync(first);
  const backup = applyMigration(plan);
  const index = plan.edits.findIndex(e => e.path === first);
  const moved = plan.edits[index].target;
  assert.deepEqual(readFileSync(join(backup, String(index))), original);
  assert.equal(readFileSync(join(target, "result.txt"), "utf8"), "result");
  assert.ok(readFileSync(moved, "utf8").endsWith(body));
  const header = path => JSON.parse(readFileSync(path, "utf8").split("\n")[0]);
  assert.equal(header(moved).cwd, target);
  assert.equal(header(fork).cwd, day);
  assert.equal(header(fork).parentSession, moved);
  const ui = JSON.parse(readFileSync(state, "utf8"));
  assert.deepEqual(ui.projectOrder, [day]);
  assert.equal(ui.sessions.a.pinnedAt, 10);
  assert.equal(planMigration(home, agent).moves.size, 0);
});

test("shorten the UUID without taking over an existing workspace", t => {
  const { home, agent, cwd } = fixture(t, true);
  const preferred = join(agent, "workspaces", "pi-web-fa7820e7");
  assert.equal(planMigration(home, agent).moves.get(cwd), preferred);
  mkdirSync(preferred);
  writeFileSync(join(preferred, "result.txt"), "unrelated");
  const plan = planMigration(home, agent);
  const target = plan.moves.get(cwd);
  assert.notEqual(target, preferred);
  assert.ok(isManagedWorkspace(target));
  applyMigration(plan);
  assert.equal(readFileSync(join(preferred, "result.txt"), "utf8"), "unrelated");
  assert.equal(readFileSync(join(target, "result.txt"), "utf8"), "result");
  assert.equal(planMigration(home, agent).moves.size, 0);
});

test("a concurrent change rolls back moved directories and earlier file edits", t => {
  const { home, agent, cwd, first, fork, state } = fixture(t);
  const plan = planMigration(home, agent);
  const before = [first, fork].map(p => readFileSync(p));
  writeFileSync(state, "{}");
  assert.throws(() => applyMigration(plan), /Migration failed/);
  assert.deepEqual([first, fork].map(p => readFileSync(p)), before);
  assert.equal(readFileSync(join(cwd, "result.txt"), "utf8"), "result");
});
