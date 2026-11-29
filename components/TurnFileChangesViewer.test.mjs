import assert from "node:assert/strict";
import test from "node:test";
import React from "react";

import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { TurnFileChangesViewer } = await jiti.import("./TurnFileChangesViewer.tsx");

function render(file, props = {}) {
  return renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(TurnFileChangesViewer, { file, cwd: "/repo", ...props })),
  );
}

const rowsFor = (removed, added) => ({
  rows: [{ type: "line", left: { lineNo: 1, text: removed, type: "removed" }, right: { lineNo: 1, text: added, type: "added" } }],
});

test("the panel is one file's own diff, headed by what this turn did", () => {
  const html = render({ filePath: "/repo/src/a.ts", diffs: [rowsFor("old rule", "new rule")] }, { onOpenFile: () => {} });

  assert.match(html, /This turn&#x27;s change/);
  assert.match(html, />a\.ts</);
  assert.match(html, /src/);
  assert.match(html, /old rule/);
  assert.match(html, /new rule/);
  // Nothing to fall back to: the diff is the turn's own.
  assert.doesNotMatch(html, /Diff vs HEAD/);
});

test("several calls to one file are drawn as one diff, in the order they happened", () => {
  const html = render({
    filePath: "/repo/src/a.ts",
    diffs: [rowsFor("first old", "first new"), rowsFor("second old", "second new")],
  });

  const first = html.indexOf("first new");
  const second = html.indexOf("second new");
  assert.ok(first !== -1 && second > first);
  // One file's rows, so no per-call file header splits them.
  assert.doesNotMatch(html, /Before/);
});

test("a write draws the whole file it wrote, numbered as the file's own lines", () => {
  const html = render({
    filePath: "/repo/out/report.html",
    content: "<!doctype html>\n<p>first written line</p>\n<p>second written line</p>\n",
  });

  assert.match(html, /This turn wrote the whole file/);
  assert.match(html, /first written line/);
  assert.match(html, /second written line/);
  // The file's own numbering, not a diff's.
  assert.match(html, /data-line-number="1"/);
  assert.match(html, /data-line-number="3"/);
  assert.doesNotMatch(html, /Diff vs HEAD/);
});

test("a tool that reported no diff says so and offers the two ways to look at the file", () => {
  const html = render({ filePath: "/repo/out/report.html" }, { onOpenFile: () => {}, onOpenGitDiff: () => {} });

  assert.match(html, /This tool reported no diff for report\.html\./);
  assert.match(html, /Diff vs HEAD/);
  assert.match(html, /Open file/);
});
