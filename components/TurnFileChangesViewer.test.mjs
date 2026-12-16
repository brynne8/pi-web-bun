import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import React from "react";

import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { TurnFileChangesViewer } = await jiti.import("./TurnFileChangesViewer.tsx");
const { FileTabsContext } = await jiti.import("./TabBar.tsx");
const appShell = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");

const turnTab = { id: "turn:e2e:root:/repo/src/a.ts", label: "a.ts", filePath: "/repo/src/a.ts", kind: "turn-changes" };
const tabsContext = {
  tabs: [turnTab],
  activeTabId: turnTab.id,
  onSelectTab: () => {},
  onCloseTab: () => {},
};

function render(file, props = {}, context = tabsContext) {
  return renderToStaticMarkup(
    React.createElement(I18nProvider, null,
      React.createElement(FileTabsContext.Provider, { value: context },
        React.createElement(TurnFileChangesViewer, { file, cwd: "/repo", ...props }))),
  );
}

const rowsFor = (removed, added) => ({
  rows: [{ type: "line", left: { lineNo: 1, text: removed, type: "removed" }, right: { lineNo: 1, text: added, type: "added" } }],
});

test("the panel is headed like a file preview: the file, its view, and the shared controls", () => {
  const html = render({ filePath: "/repo/src/a.ts", diffs: [rowsFor("old rule", "new rule")] }, { onOpenFile: () => {} });

  assert.match(html, /class="file-viewer-toolbar turn-changes-toolbar"/);
  assert.match(html, /class="file-picker-trigger"/);
  assert.match(html, /<bdi><span>a\.ts<\/span><\/bdi>/);
  assert.match(html, /<small>This turn&#x27;s change<\/small>/);
  assert.match(html, />Open file</);
  assert.match(html, /aria-label="Close current file"/);
  assert.match(html, /class="read-excerpt turn-changes-note"/);
  assert.match(html, /Reported by this turn&#x27;s tools/);
  assert.match(html, />\+1 −1</);
  assert.match(html, /old rule/);
  assert.match(html, /new rule/);
  // Nothing to fall back to: the diff is the turn's own.
  assert.doesNotMatch(html, /Diff vs HEAD/);
});

test("a turn tab has no strip of its own: the preview header names the panel and the viewer holds the picker", () => {
  assert.match(appShell, /const showTabStrip = resumePreview\?\.kind !== undefined\s*&& resumePreview\.kind !== "read-snapshot" && resumePreview\.kind !== "turn-changes"/);
  assert.match(appShell, /<FileTabsContext\.Provider value=\{rightPanelOpen \? previewTabs : null\}>\s*<Suspense fallback=\{<FilePickerFallback \/>\}>\s*<TurnFileChangesViewer/);
});

test("several calls to one file are drawn as one diff, in the order they happened, and counted together", () => {
  const html = render({
    filePath: "/repo/src/a.ts",
    diffs: [rowsFor("first old", "first new"), rowsFor("second old", "second new")],
  });

  const first = html.indexOf("first new");
  const second = html.indexOf("second new");
  assert.ok(first !== -1 && second > first);
  // One file's rows, so no per-call file header splits them.
  assert.doesNotMatch(html, /Before/);
  assert.match(html, />\+2 −2</);
});

test("a write draws the whole file it wrote, numbered as the file's own lines", () => {
  const html = render({
    filePath: "/repo/out/report.html",
    content: "<!doctype html>\n<p>first written line</p>\n<p>second written line</p>\n",
  });

  assert.match(html, /Whole file written/);
  assert.match(html, />4 lines</);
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
  assert.doesNotMatch(html, /turn-changes-note/);
});
