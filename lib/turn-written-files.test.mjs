import assert from "node:assert/strict";
import test from "node:test";

import { extractTurnWrittenFiles, mergeTurnDiffs } from "./turn-written-files.ts";

function toolCall(toolCallId, toolName, input) {
  return { type: "toolCall", toolCallId, toolName, input };
}

function okResult(toolCallId) {
  return { role: "toolResult", toolCallId, content: [{ type: "text", text: "ok" }] };
}

function errorResult(toolCallId) {
  return { role: "toolResult", toolCallId, content: [{ type: "text", text: "boom" }], isError: true };
}

function results(...entries) {
  return new Map(entries.map((r) => [r.toolCallId, r]));
}

function paths(content, toolResults, cwd) {
  return extractTurnWrittenFiles(content, toolResults, cwd).map((f) => f.filePath);
}

test("extracts a file from a successful write tool call", () => {
  const content = [toolCall("1", "write", { file_path: "/abs/out/report.html" })];
  assert.deepEqual(paths(content, results(okResult("1"))), ["/abs/out/report.html"]);
});

test("extracts a file from a successful edit tool call using input.path", () => {
  const content = [toolCall("1", "edit", { path: "/abs/src/a.ts" })];
  assert.deepEqual(paths(content, results(okResult("1"))), ["/abs/src/a.ts"]);
});

test("accepts namespaced write/edit tool names from MCP servers", () => {
  const content = [
    toolCall("1", "write_file", { file_path: "/abs/a.txt" }),
    toolCall("2", "fs.edit", { file_path: "/abs/b.txt" }),
    toolCall("3", "str_replace_editor", { file_path: "/abs/c.txt" }),
  ];
  assert.deepEqual(
    paths(content, results(okResult("1"), okResult("2"), okResult("3"))),
    ["/abs/a.txt", "/abs/b.txt", "/abs/c.txt"],
  );
});

test("a path under ~ is the home folder's, as pi's tools write it", () => {
  const content = [toolCall("1", "write", { path: "~/repo/notes.md" })];
  const written = (cwd) => paths(content, results(okResult("1")), cwd);
  assert.deepEqual(written("/home/alex/repo"), ["/home/alex/repo/notes.md"]);
  assert.deepEqual(written("/Users/alex"), ["/Users/alex/repo/notes.md"]);
  assert.deepEqual(written("/root/work"), ["/root/repo/notes.md"]);
  assert.deepEqual(written("C:\\Users\\alex\\work"), ["C:/Users/alex/repo/notes.md"]);
  assert.deepEqual(paths([toolCall("1", "write", { path: "~\\repo\\notes.md" })], results(okResult("1")), "C:\\Users\\alex\\work"), ["C:/Users/alex/repo/notes.md"]);
  // The home folder is not known from here, and /srv/app/~ is not it.
  assert.deepEqual(written("/srv/app"), []);
  assert.deepEqual(written("D:\\work\\app"), []);
  // One file, written once by each spelling.
  const twice = [...content, toolCall("2", "edit", { path: "notes.md" })];
  assert.deepEqual(paths(twice, results(okResult("1"), okResult("2")), "/home/alex/repo"), ["/home/alex/repo/notes.md"]);
  // Only a leading ~ of its own is the home folder.
  assert.deepEqual(paths([toolCall("1", "write", { path: "~draft.md" })], results(okResult("1")), "/home/alex"), ["/home/alex/~draft.md"]);
});

test("skips a tool call whose result errored", () => {
  const content = [toolCall("1", "write", { file_path: "/abs/out/report.html" })];
  assert.deepEqual(paths(content, results(errorResult("1"))), []);
});

test("skips a tool call whose result has not arrived (streaming)", () => {
  const content = [toolCall("1", "write", { file_path: "/abs/out/report.html" })];
  assert.deepEqual(paths(content, results()), []);
  assert.deepEqual(paths(content, undefined), []);
});

test("deduplicates the same file written then edited", () => {
  const content = [
    toolCall("1", "write", { file_path: "/abs/out/report.html" }),
    toolCall("2", "edit", { path: "/abs/out/report.html" }),
  ];
  assert.deepEqual(paths(content, results(okResult("1"), okResult("2"))), ["/abs/out/report.html"]);
});

test("resolves a relative path against cwd", () => {
  const content = [toolCall("1", "write", { file_path: "out/report.html" })];
  assert.deepEqual(paths(content, results(okResult("1")), "/abs"), ["/abs/out/report.html"]);
});

test("resolves extensionless and dot-prefixed filenames against cwd", () => {
  const content = [
    toolCall("1", "write", { path: "LICENSE" }),
    toolCall("2", "write", { path: ".env" }),
  ];
  assert.deepEqual(
    paths(content, results(okResult("1"), okResult("2")), "/repo"),
    ["/repo/LICENSE", "/repo/.env"],
  );
});

test("preserves path characters that have special meaning in hrefs", () => {
  const content = [
    toolCall("1", "write", { path: "release#1.md" }),
    toolCall("2", "write", { path: "query?.json" }),
    toolCall("3", "write", { path: "report.md:42" }),
  ];
  assert.deepEqual(
    paths(content, results(okResult("1"), okResult("2"), okResult("3")), "/repo"),
    ["/repo/release#1.md", "/repo/query?.json", "/repo/report.md:42"],
  );
});

test("normalizes Windows-relative tool paths against a Windows cwd", () => {
  const content = [toolCall("1", "write", { path: "src\\report.html" })];
  assert.deepEqual(
    paths(content, results(okResult("1")), "C:\\repo"),
    ["C:/repo/src/report.html"],
  );
});

test("skips non-writing tools like read and bash", () => {
  const content = [
    toolCall("1", "read", { file_path: "/abs/a.ts" }),
    toolCall("2", "bash", { command: "echo hi > /abs/a.txt" }),
  ];
  assert.deepEqual(paths(content, results(okResult("1"), okResult("2"))), []);
});

test("ignores paths that only appear in the reply text", () => {
  // A path the assistant merely writes in prose is not evidence of a write.
  const content = [
    { type: "text", text: "I saved the report to /abs/out/report.html for you." },
  ];
  assert.deepEqual(paths(content, results()), []);
});

test("lists only the file actually written, not others named in the text", () => {
  const content = [
    toolCall("1", "write", { file_path: "/abs/out/real.html" }),
    { type: "text", text: "See also /abs/out/imagined.html and /etc/passwd" },
  ];
  assert.deepEqual(paths(content, results(okResult("1"))), ["/abs/out/real.html"]);
});

test("skips a write call missing both file_path and path", () => {
  const content = [toolCall("1", "write", { content: "hi" })];
  assert.deepEqual(paths(content, results(okResult("1"))), []);
});

test("returns an empty array for an empty or text-only turn", () => {
  assert.deepEqual(paths([], results()), []);
  assert.deepEqual(paths([{ type: "text", text: "hi" }], results()), []);
});

function applyPatchCall(toolCallId, input) {
  return toolCall(toolCallId, "apply_patch", { input });
}

function applyPatchResult(toolCallId, details, text = "ok") {
  return { role: "toolResult", toolCallId, content: [{ type: "text", text }], details };
}

const MULTI_FILE_PATCH = [
  "*** Begin Patch",
  "*** Add File: src/a.ts",
  "+hello",
  "*** Update File: old.ts",
  "*** Move to: renamed.ts",
  "-x",
  "+y",
  "*** Delete File: gone.ts",
  "*** End Patch",
].join("\n");

test("apply_patch uses appliedFiles and drops deletes", () => {
  const content = [applyPatchCall("1", MULTI_FILE_PATCH)];
  const result = applyPatchResult("1", {
    result: { appliedFiles: ["src/a.ts", "renamed.ts", "gone.ts"], failures: [] },
    preview: {
      files: [
        { filePath: "src/a.ts", operation: "add", diff: "+  1 hello" },
        { filePath: "old.ts", movePath: "renamed.ts", operation: "update", diff: "+  1 y" },
        { filePath: "gone.ts", operation: "delete", diff: "-  1 bye" },
      ],
    },
  });
  assert.deepEqual(paths(content, results(result), "/repo"), ["/repo/src/a.ts", "/repo/renamed.ts"]);
});

test("apply_patch returned failures write nothing unless some files applied", () => {
  const content = [applyPatchCall("1", MULTI_FILE_PATCH)];
  const failed = applyPatchResult("1", {
    result: { appliedFiles: [], failures: [{ filePath: "src/a.ts", message: "boom" }] },
  }, "apply_patch failed.");
  assert.deepEqual(paths(content, results(failed), "/repo"), []);

  const partial = applyPatchResult("1", {
    result: { appliedFiles: ["src/a.ts"], failures: [{ filePath: "old.ts", message: "miss" }] },
    preview: { files: [{ filePath: "src/a.ts", operation: "add", diff: "+  1 hello" }] },
  }, "apply_patch partially failed.");
  assert.deepEqual(paths(content, results(partial), "/repo"), ["/repo/src/a.ts"]);
});

test("apply_patch falls back to preview newPath and ignores planned deletes", () => {
  const content = [applyPatchCall("1", MULTI_FILE_PATCH)];
  const result = applyPatchResult("1", {
    preview: {
      files: [
        { filePath: "src/a.ts", operation: "add", diff: "+  1 hello" },
        { filePath: "gone.ts", operation: "delete", diff: "-  1 bye" },
      ],
    },
  });
  assert.deepEqual(paths(content, results(result), "/repo"), ["/repo/src/a.ts"]);
});

const EDIT_PATCH = [
  "--- src/a.ts",
  "+++ src/a.ts",
  "@@ -1,2 +1,2 @@",
  " keep",
  "-old",
  "+new",
].join("\n");

const EDIT_DISPLAY_DIFF = [
  "+  1 new",
  " 2 keep",
  "-  3 old",
].join("\n");

function editResult(toolCallId, details) {
  return { role: "toolResult", toolCallId, content: [{ type: "text", text: "ok" }], details };
}

function diffsOf(content, toolResults, cwd) {
  return extractTurnWrittenFiles(content, toolResults, cwd).map((file) => file.diffs ?? []);
}

test("an edit keeps the diff its result reported, as rows", () => {
  const content = [toolCall("1", "edit", { path: "src/a.ts" })];
  const [diffs] = diffsOf(content, results(editResult("1", { patch: EDIT_PATCH, diff: "" })), "/repo");
  assert.equal(diffs.length, 1);
  const rows = diffs[0].rows.filter((row) => row.type === "line");
  assert.deepEqual(rows.map((row) => [row.left.type, row.left.text, row.right.type, row.right.text]), [
    ["context", "keep", "context", "keep"],
    ["removed", "old", "added", "new"],
  ]);
});

test("an older edit result without a patch still yields its display diff", () => {
  const content = [toolCall("1", "edit", { path: "src/a.ts" })];
  const [diffs] = diffsOf(content, results(editResult("1", { diff: EDIT_DISPLAY_DIFF })), "/repo");
  assert.equal(diffs.length, 1);
  const rows = diffs[0].rows.filter((row) => row.type === "line");
  assert.deepEqual(rows.map((row) => [row.left.text, row.right.text]), [
    ["", "new"],
    ["keep", "keep"],
    ["old", ""],
  ]);
  // The display diff's numbers are its own: the added line is line 1 of the new file.
  assert.equal(rows[0].right.lineNo, 1);
  assert.equal(rows[2].left.lineNo, 3);
});

test("a write reports no diff, and its whole file is what the panel draws", () => {
  const content = [toolCall("1", "write", { file_path: "out/report.html", content: "<p>whole</p>\n" })];
  assert.deepEqual(diffsOf(content, results(okResult("1")), "/repo"), [[]]);
  const [file] = extractTurnWrittenFiles(content, results(okResult("1")), "/repo");
  assert.equal(file.content, "<p>whole</p>\n");
});

test("apply_patch keeps the rows of each file it changed, and none for the deleted one", () => {
  const content = [applyPatchCall("1", MULTI_FILE_PATCH)];
  const result = applyPatchResult("1", {
    result: { appliedFiles: ["src/a.ts", "renamed.ts", "gone.ts"], failures: [] },
  });
  const [added, renamed] = diffsOf(content, results(result), "/repo");
  assert.deepEqual(added.map((file) => file.newPath), ["src/a.ts"]);
  assert.deepEqual(renamed.map((file) => file.newPath), ["renamed.ts"]);
});

test("the same file written twice keeps both changes, in the order they happened", () => {
  const content = [
    toolCall("1", "edit", { path: "src/a.ts" }),
    toolCall("2", "edit", { path: "src/a.ts" }),
  ];
  const [diffs] = diffsOf(content, results(
    editResult("1", { patch: EDIT_PATCH }),
    editResult("2", { patch: EDIT_PATCH.replace("new", "newer") }),
  ), "/repo");
  assert.equal(diffs.length, 2);
  assert.ok(diffs[1].rows.some((row) => row.type === "line" && row.right.text === "newer"));
});

test("a write keeps the whole file it wrote, and no diff", () => {
  const content = [toolCall("1", "write", { path: "out/report.html", content: "<p>written whole</p>\n" })];
  const [file] = extractTurnWrittenFiles(content, results(okResult("1")), "/repo");
  assert.equal(file.filePath, "/repo/out/report.html");
  assert.equal(file.content, "<p>written whole</p>\n");
  assert.equal(file.diffs, undefined);
});

test("a write with empty content keeps no content, so its chip offers the file's own diff", () => {
  const content = [toolCall("1", "write", { path: "out/empty.txt", content: "" })];
  const [file] = extractTurnWrittenFiles(content, results(okResult("1")), "/repo");
  assert.equal(file.content, undefined);
});

test("a later write of the same file replaces an earlier one's content", () => {
  const content = [
    toolCall("1", "write", { path: "out/report.html", content: "first\n" }),
    toolCall("2", "write", { path: "out/report.html", content: "second\n" }),
  ];
  const [file] = extractTurnWrittenFiles(content, results(okResult("1"), okResult("2")), "/repo");
  assert.equal(file.content, "second\n");
});

test("every change to one file is kept, so the viewer can merge them into one diff", () => {
  const content = [
    toolCall("1", "edit", { path: "src/a.ts" }),
    toolCall("2", "edit", { path: "src/a.ts" }),
    toolCall("3", "edit", { path: "src/b.ts" }),
  ];
  const [a, b] = extractTurnWrittenFiles(content, results(
    editResult("1", { patch: EDIT_PATCH }),
    editResult("2", { patch: EDIT_PATCH.replace("new", "newer") }),
    editResult("3", { patch: EDIT_PATCH }),
  ), "/repo");
  assert.equal(a.diffs.length, 2);
  assert.equal(b.diffs.length, 1);
  // One file's rows, in the order the calls happened: the first call's change
  // comes first, and the file is the first call's path.
  const merged = mergeTurnDiffs(a.diffs);
  assert.equal(merged.rows.filter((row) => row.type === "line").length, 4);
  assert.ok(merged.rows.some((row) => row.type === "line" && row.right.text === "newer"));
  assert.equal(mergeTurnDiffs([]), null);
});

test("a result naming several files lends only the one the call named", () => {
  // A merged editor can report both files in one patch; the call named one of them.
  const patch = [EDIT_PATCH, EDIT_PATCH.replace("src/a.ts", "src/b.ts").replace("old", "other")].join("\n");
  const content = [toolCall("1", "edit", { path: "src/a.ts" })];
  const [file] = extractTurnWrittenFiles(content, results(editResult("1", { patch })), "/repo");
  assert.equal(file.diffs.length, 1);
  assert.ok(file.diffs[0].rows.some((row) => row.type === "line" && row.right.text === "new"));
  assert.ok(!file.diffs[0].rows.some((row) => row.type === "line" && row.right.text === "other"));
});
