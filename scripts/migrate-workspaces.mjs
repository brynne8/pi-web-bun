// Offline, one-time conversion. No legacy naming rules are imported by the app.
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync,
  readdirSync, renameSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { workspacePath } from "../lib/default-cwd.ts";
import { homeDir } from "../lib/home-dir.ts";
import { projectIdentityKey } from "../lib/project-identity.ts";

function entries(path) {
  if (!existsSync(path)) return [];
  if (!lstatSync(path).isDirectory()) throw Error("Expected a directory: " + path);
  return readdirSync(path, { withFileTypes: true });
}

// SDK getDefaultSessionDirPath, without creating a directory during preview.
function bucket(agent, cwd) {
  return join(agent, "sessions", "--" + resolve(cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-") + "--");
}

function headerOf(path) {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(65536);
    const bytes = buf.subarray(0, readSync(fd, buf));
    const end = bytes.indexOf(10);
    if (end < 0 && bytes.length === buf.length) throw Error("Oversized header: " + path);
    const first = bytes.subarray(0, end < 0 ? bytes.length : end);
    if (!first.length) return null;
    try { return JSON.parse(first.toString()); }
    catch { throw Error("Invalid session header: " + path); }
  } finally { closeSync(fd); }
}

export function planMigration(home, agent) {
  const base = join(home, "pi-cwd");
  const candidates = new Set();
  for (const day of entries(base)) {
    if (!day.isDirectory() || !/^\d{8}$/.test(day.name)) continue;
    const parent = join(base, day.name);
    for (const dir of entries(parent)) {
      if (dir.isDirectory() && /^scratch-[a-zA-Z0-9]{6}$/.test(dir.name)) candidates.add(join(parent, dir.name));
    }
  }
  const workspaces = join(agent, "workspaces");
  const preferred = new Map();
  for (const dir of entries(workspaces)) {
    const match = /^pi-web-([a-f0-9]{8})-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.exec(dir.name);
    if (!dir.isDirectory() || !match) continue;
    const cwd = join(workspaces, dir.name);
    candidates.add(cwd);
    preferred.set(cwd, join(workspaces, "pi-web-" + match[1]));
  }
  const reserved = new Set();
  const moves = new Map();
  const files = new Map();
  const headers = new Map();
  const root = join(agent, "sessions");
  for (const dir of entries(root)) {
    if (!dir.isDirectory()) continue;
    const folder = join(root, dir.name);
    for (const entry of entries(folder)) {
      if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
      const path = join(folder, entry.name);
      const header = headerOf(path);
      if (header?.type !== "session") continue;
      headers.set(path, header);
      const cwd = header.cwd;
      if (!candidates.has(cwd)) continue;
      if (folder !== bucket(agent, cwd)) throw Error("Unexpected session bucket: " + folder);
      if (!moves.has(cwd)) {
        let target = preferred.get(cwd) ?? workspacePath(agent);
        while (reserved.has(target) || existsSync(target) || existsSync(bucket(agent, target))) {
          target = workspacePath(agent);
        }
        reserved.add(target);
        moves.set(cwd, target);
      }
      files.set(path, join(bucket(agent, moves.get(cwd)), basename(path)));
    }
  }
  const edits = [];
  for (const [path, header] of headers) {
    const target = files.get(path) ?? path;
    if (target === path && !files.has(header.parentSession)) continue;
    if (moves.has(header.cwd)) header.cwd = moves.get(header.cwd);
    if (files.has(header.parentSession)) header.parentSession = files.get(header.parentSession);
    edits.push({ path, target, header, stat: lstatSync(path) });
  }
  const statePath = join(agent, "pi-web-session-state.json");
  if (moves.size && existsSync(statePath)) {
    if (!lstatSync(statePath).isFile()) throw Error("Unexpected UI state file");
    const state = JSON.parse(readFileSync(statePath, "utf8"));
    const before = JSON.stringify(state);
    for (const cwd of moves.keys()) {
      const key = projectIdentityKey(cwd);
      delete state.projects?.[key];
      delete state.projectNames?.[key];
      if (state.projectOrder) state.projectOrder = state.projectOrder.filter(k => k !== key);
    }
    if (JSON.stringify(state) !== before) {
      state.revision++;
      edits.push({ path: statePath, target: statePath, state, stat: lstatSync(statePath) });
    }
  }
  return { agent, moves, edits, sessions: files.size, unmatched: candidates.size - moves.size };
}

export function applyMigration({ agent, moves, edits }) {
  if (!moves.size) return null;
  const workspaces = join(agent, "workspaces");
  mkdirSync(workspaces, { recursive: true, mode: 0o700 });
  if (!lstatSync(workspaces).isDirectory()) throw Error("Unexpected workspaces directory");
  const backup = mkdtempSync(join(agent, "workspace-migration-"));
  const manifest = { moves: [...moves], files: edits.map(({ path, target }, i) => ({ path, target, original: String(i) })) };
  writeFileSync(join(backup, "manifest.json"), JSON.stringify(manifest, null, 2), { flag: "wx", mode: 0o600 });
  const undo = [];
  try {
    for (const [from, to] of moves) {
      if (existsSync(to) || !lstatSync(from).isDirectory()) throw Error("Workspace changed: " + from);
      renameSync(from, to);
      undo.push(() => renameSync(to, from));
    }
    for (const [i, { path, target, header, state, stat }] of edits.entries()) {
      const current = lstatSync(path);
      if (current.size !== stat.size || current.mtimeMs !== stat.mtimeMs || current.ino !== stat.ino) {
        throw Error("File changed during migration: " + path);
      }
      const original = join(backup, String(i));
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      const raw = readFileSync(path);
      const newline = raw.indexOf(10);
      const data = state ? JSON.stringify(state, null, 2) + "\n" : Buffer.concat([
        Buffer.from(JSON.stringify(header)), newline < 0 ? Buffer.alloc(0) : raw.subarray(newline),
      ]);
      renameSync(path, original);
      undo.push(() => renameSync(original, path));
      const fd = openSync(target, "wx", stat.mode & 0o777);
      undo.push(() => unlinkSync(target));
      try { writeFileSync(fd, data); } finally { closeSync(fd); }
      utimesSync(target, stat.atime, stat.mtime);
    }
    return backup;
  } catch (error) {
    const failures = [error];
    for (const revert of undo.reverse()) {
      try { revert(); } catch (failure) { failures.push(failure); }
    }
    throw new AggregateError(failures, "Migration failed; check rollback and manifest in " + backup);
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length && args.join(" ") !== "--apply --offline") throw Error("Stop Pi and Pi Web before using --apply --offline");
  const plan = planMigration(homeDir(), getAgentDir());
  console.log({ workspaces: plan.moves.size, sessions: plan.sessions, filesToUpdate: plan.edits.length, unmatched: plan.unmatched });
  console.log(args.length ? applyMigration(plan) ?? "Nothing to migrate" : "Preview only. No data changed.");
  process.exit();
}
