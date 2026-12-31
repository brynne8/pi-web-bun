import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-git-status-route-")));
process.env.PI_CODING_AGENT_DIR = path.join(base, "agent");
fs.mkdirSync(process.env.PI_CODING_AGENT_DIR);

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() }, interopDefault: true, moduleCache: false,
});
const { GET } = await jiti.import("./route.ts");
const { allowFileRoot } = await jiti.import("../../../../lib/file-access.ts");
const { NextRequest } = await jiti.import("vinext/shims/server");

test.after(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
}

function fixture() {
  const root = fs.mkdtempSync(path.join(base, "repo-"));
  git(root, "init", "--quiet");
  fs.writeFileSync(path.join(root, "tracked.txt"), "original\n");
  git(root, "add", ".");
  git(root, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--quiet", "-m", "fixture");
  fs.writeFileSync(path.join(root, "tracked.txt"), "updated\n");
  allowFileRoot(root);
  return root;
}

async function request(cwd) {
  const url = new URL("http://localhost/api/git/status");
  if (cwd !== undefined) url.searchParams.set("cwd", cwd);
  const response = await GET(new NextRequest(url));
  return { response, body: await response.json() };
}

test("answers the listing the sidebar consumes", async () => {
  const root = fixture();
  fs.writeFileSync(path.join(root, "untracked.txt"), "one\ntwo\n");
  const { response, body } = await request(root);

  assert.equal(response.status, 200);
  assert.equal(body.isGitRepository, true);
  assert.equal(typeof body.repositoryRoot, "string");
  const byPath = new Map(body.files.map((file) => [file.filePath, file]));
  assert.deepEqual(byPath.get(path.join(root, "tracked.txt")), {
    filePath: path.join(root, "tracked.txt"),
    status: "modified",
    code: "M",
    indexStatus: " ",
    worktreeStatus: "M",
  });
  assert.equal(byPath.get(path.join(root, "untracked.txt"))?.status, "untracked");
  assert.equal(body.additions, 3);
  assert.equal(body.deletions, 1);
});

test("every request answers for the tree as it is now", async () => {
  const root = fixture();
  const other = fixture();

  const first = await request(root);
  const otherListing = await request(other);
  assert.equal(otherListing.response.status, 200);
  assert.ok(
    otherListing.body.files.some((file) => file.filePath === path.join(other, "tracked.txt")),
    "a second cwd answers about its own files",
  );
  assert.ok(
    !otherListing.body.files.some((file) => file.filePath === path.join(root, "tracked.txt")),
    "a second cwd is never served the first cwd's listing",
  );

  // A file written since the last listing is in the next answer: the changed-file
  // badges are what the reloads are for, so a listing older than the request is
  // not one.
  fs.writeFileSync(path.join(root, "added-after.txt"), "new\n");
  const next = await request(root);
  assert.ok(
    next.body.files.some((file) => file.filePath === path.join(root, "added-after.txt")),
    "a file written since the last listing shows up in the next answer",
  );
  assert.notDeepEqual(next.body, first.body);
});

test("lists the changes of an allowed folder", async () => {
  const repo = path.join(base, "repo");
  fs.mkdirSync(repo);
  execFileSync("git", ["-C", repo, "init", "--quiet"]);
  fs.writeFileSync(path.join(repo, "new.txt"), "new\n");
  allowFileRoot(repo);
  const answer = await request(repo);
  assert.equal(answer.response.status, 200);
  assert.deepEqual(answer.body.files.map((file) => file.filePath), [path.join(repo, "new.txt")]);
});

test("refuses what is not a folder inside the allowed roots", async () => {
  const allowed = path.join(base, "allowed");
  const outside = path.join(base, "outside");
  fs.mkdirSync(allowed);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(allowed, "file.txt"), "");
  // A link inside the root is judged by where it leads.
  fs.symlinkSync(outside, path.join(allowed, "link"), process.platform === "win32" ? "junction" : "dir");
  allowFileRoot(allowed);

  assert.equal((await request()).response.status, 400);
  assert.equal((await request("relative/path")).response.status, 400);
  assert.equal((await request(path.join(allowed, "file.txt"))).response.status, 400);
  assert.equal((await request(path.join(allowed, "missing"))).response.status, 404);
  assert.equal((await request(path.join(allowed, "link"))).response.status, 403);
  // Outside the roots, a folder that exists and one that does not answer alike.
  const there = await request(outside);
  assert.equal(there.response.status, 403);
  assert.deepEqual((await request(path.join(base, "nowhere"))).body, there.body);
});
