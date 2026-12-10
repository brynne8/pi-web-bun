import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

import { codePathsIn, findSharedProse, findStaleCitations, globToRegExp, resolveCitation } from "./doc-claims.ts";

function read(file) {
  // Read with "\n": a Windows checkout has CRLF on disk, and a line ending in CR
  // matches neither a path nor a list marker.
  return readFileSync(file, "utf8").replaceAll("\r\n", "\n");
}

/** Repository Markdown from git, so a shell glob cannot shrink the scan to the root. */
function markdown(patterns) {
  const files = execFileSync("git", ["ls-files", "-z", "--", ...patterns], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  assert.ok(files.length > 10, `expected repository Markdown, saw ${files.length} files`);
  return files.map((file) => ({ file, markdown: read(file) }));
}

function trackedFiles() {
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
  assert.ok(files.length > 500, `expected the repository's files, saw ${files.length}`);
  return new Set(files);
}

/** The documents that tell an agent how to work here: the root file and the notes. */
function agentDocs() {
  return markdown(["AGENTS.md", "docs/agents/*.md", "docs/inventory.md"]);
}

test("codePathsIn: a path is read without the punctuation behind it", () => {
  assert.deepEqual(codePathsIn("Read `lib/a.ts`, then `lib/b.ts`."), ["lib/a.ts", "lib/b.ts"]);
  assert.deepEqual(codePathsIn("see lib/sub for the family"), ["lib/sub"]);
  assert.deepEqual(codePathsIn("app/api/ lists folders"), ["app/api/"]);
});

test("codePathsIn: an absolute system path is not a claim about this tree", () => {
  assert.deepEqual(codePathsIn("runs /usr/bin/tsc and ./bin/run.mjs from $HOME/bin/x"), []);
  assert.deepEqual(codePathsIn("`bin/run.mjs` sits in the package"), ["bin/run.mjs"]);
});

test("resolveCitation: exact, folder, stem and pattern all resolve", () => {
  const tracked = new Set(["lib/a.ts", "lib/a.test.mjs", "lib/a-b.ts", "app/api/x/route.ts", "bin/x.cjs"]);
  assert.equal(resolveCitation("lib/a.ts", tracked), true);
  assert.equal(resolveCitation("lib/a", tracked), true, "a stem covers its family");
  assert.equal(resolveCitation("app/api/", tracked), true, "a folder covers what it holds");
  assert.equal(resolveCitation("app/api/*/route.ts", tracked), true, "a pattern covers a match");
  assert.equal(resolveCitation("lib/a*.test.mjs", tracked), true, "a suffix glob covers a name");
  assert.equal(resolveCitation("lib/gone.ts", tracked), false, "an extension that is absent is stale");
  assert.equal(resolveCitation("lib/gone", tracked), false);
  assert.equal(resolveCitation("app/api/nope/", tracked), false);
});

test("globToRegExp: `**` reaches any depth including none, `*` crosses no folder", () => {
  assert.equal(globToRegExp("components/**/*.test.mjs").test("components/A.test.mjs"), true);
  assert.equal(globToRegExp("components/**/*.test.mjs").test("components/deep/A.test.mjs"), true);
  assert.equal(globToRegExp("app/api/auth/**").test("app/api/auth/api-key/[p]/route.ts"), true);
  assert.equal(globToRegExp("lib/a*/x.ts").test("lib/a/b/x.ts"), false);
  // A bracketed segment is a folder's own name, not a character class.
  assert.equal(globToRegExp("app/api/sessions/[id]/route.ts").test("app/api/sessions/[id]/route.ts"), true);
  assert.equal(globToRegExp("app/api/sessions/[id]/route.ts").test("app/api/sessions/i/route.ts"), false);
});

test("findStaleCitations: a fenced block and an opted-out line are not claims", () => {
  const tracked = new Set(["lib/a.ts"]);
  const doc = [
    {
      file: "d.md",
      markdown: ["```", "lib/inside.ts", "```", "Gone: `lib/gone.ts` <!-- docs-lint: ignore -->", "Also gone: `lib/gone.ts`"].join("\n"),
    },
  ];
  assert.deepEqual(findStaleCitations(doc, tracked), [{ file: "d.md", line: 5, path: "lib/gone.ts" }]);
});

test("findSharedProse: the same sentence in two documents is one finding, in neither", () => {
  const sentence = "the row's menu offers Fork, and Fork copies the branch the reader is on into a new session";
  const docs = [
    { file: "a.md", markdown: `- ${sentence}\n` },
    { file: "b.md", markdown: `\`${sentence}\`\n` },
    { file: "c.md", markdown: "- a shorter line here\n- another short line\n" },
  ];
  const findings = findSharedProse(docs);
  assert.equal(findings.length, 1);
  assert.deepEqual(findings[0].places, ["a.md:1", "b.md:1"]);
  assert.ok(findings[0].bytes > 0);
});

test("findSharedProse: a label shorter than a sentence is not a duplicate", () => {
  const docs = [
    { file: "a.md", markdown: "- Files: `lib/a.ts`\n" },
    { file: "b.md", markdown: "- Files: `lib/a.ts`\n" },
  ];
  assert.deepEqual(findSharedProse(docs), []);
});

test("every path an agent-facing document cites is a file or folder in this repository", () => {
  const findings = findStaleCitations(agentDocs(), trackedFiles());
  assert.deepEqual(
    findings.map((f) => `  ${f.file}:${f.line}  ${f.path}`),
    [],
    "A document that names `lib/x.ts` promises the reader that file exists. Rename or delete the file and the " +
      "sentence becomes a lie nothing catches, so cite only tracked paths — or say the folder (`lib/`) or the " +
      "family (`lib/session-fork`). An illustrative path that is deliberately not real takes " +
      "`<!-- docs-lint: ignore -->` on its own line.\n\n" +
      `${findings.map((f) => `  ${f.file}:${f.line}  ${f.path}`).join("\n")}`,
  );
});

test("no sentence is carried whole by two agent-facing documents", () => {
  const findings = findSharedProse(agentDocs());
  assert.deepEqual(
    findings.map((f) => `  ${f.bytes}B  ${f.places.join("  ")}  ${f.text.slice(0, 90)}`),
    [],
    "One note owns one behaviour, which is what makes the notes readable instead of searchable. A sentence in " +
      "two notes is two copies to keep in step, and the copy that was not edited is the one that gets read: " +
      "a split that left its paragraphs behind has already given this repository two notes that state opposite " +
      "rules for one behaviour. Move the sentence to the note that owns the behaviour and leave a link.\n\n" +
      `${findings.map((f) => `  ${f.bytes}B  ${f.places.join("  ")}  ${f.text.slice(0, 90)}`).join("\n")}`,
  );
});
