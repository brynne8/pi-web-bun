import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import React from "react";

import { createJiti } from "jiti";
import ts from "typescript";

import { HTML_PREVIEW_MAX_BYTES, decideFileDisplay } from "../lib/file-viewer-display.ts";
import { isDelimitedTablePath } from "../lib/delimited-table.ts";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const {
  DiffView,
  SplitDiffView,
  FILE_CODE_STYLE,
  FILE_LINE_NUMBER_STYLE,
  FILE_LINE_NUMBER_WIDTH,
  SOURCE_HIGHLIGHT_MAX_LINES,
} = await jiti.import("./FileViewer.tsx");
const { SOURCE_HIGHLIGHT_MAX_CHARS } = await jiti.import("@/lib/file-viewer-source");

const source = await readFile(new URL("./FileViewer.tsx", import.meta.url), "utf8");
const sourceFile = ts.createSourceFile("FileViewer.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** The module's own top-level functions and constants of these names, as source text. */
function declarations(...names) {
  return names.map((name) => {
    const node = sourceFile.statements.find((statement) =>
      (ts.isFunctionDeclaration(statement) && statement.name?.text === name)
      || (ts.isVariableStatement(statement) && statement.declarationList.declarations.some((declaration) =>
        ts.isIdentifier(declaration.name) && declaration.name.text === name,
      )),
    );
    assert.ok(node, `${name} is declared in the module`);
    return node.getText(sourceFile);
  }).join("\n");
}

test("the source view renders and highlights a window, never every line", () => {
  const large = { content: "line\n".repeat(50_000), language: "text" };
  const showingSource = (data, displayMode, hasGitDiff = false, isDeletedDiff = false, filePath = "/tmp/file.txt") => decideFileDisplay({
    filePath, data, displayMode, hasGitDiff, isDeletedDiff, isDelimitedTablePath,
  }).showingSource;

  // Only the line list is windowed; a diff and a rendered preview draw themselves.
  assert.equal(showingSource(large, "source"), true);
  assert.equal(showingSource(large, "diff", true), false);
  assert.equal(showingSource(large, "diff", false), true);
  for (const language of ["html", "markdown"]) {
    assert.equal(showingSource({ ...large, language }, "preview"), false);
  }
  assert.equal(showingSource({ ...large, truncated: true }, "preview", false, false, "/tmp/data.csv"), false);

  // The window is chosen by `highlightBlocks()` from the total line count and the
  // rendered range; nothing maps over every source line any more.
  assert.match(source, /highlightBlocks\(sourceLines\.length, sourceVirtual\.range\.start, sourceVirtual\.range\.end\)/);
  assert.match(source, /sourceBlocks\.map\(\(block\) => \(/);
  assert.doesNotMatch(source, /sourceLines\.map\(/);
  // A block tokenizes its context but renders only its own lines.
  assert.match(source, /rows=\{rendererProps\.rows\.slice\(contextLines\)\}/);
  assert.match(source, /startingLineNumber=\{start \+ 1\}/);
  // Find searches every loaded line, not the rendered window.
  assert.match(source, /findSourceMatches\(sourceLines, findQuery, findCaseSensitive\)/);
  assert.match(source, /sourceVirtual\.scrollToLine|scrollToSourceLine\(activeMatch\.line\)/);
});

test("a JSON file opens indented, and one that does not parse stays as written", () => {
  const display = (content, filePath = "/tmp/data.json") => decideFileDisplay({
    filePath, data: { content, language: "json" }, displayMode: "source", hasGitDiff: false, isDeletedDiff: false, isDelimitedTablePath,
  });

  assert.equal(display('{"a":1,"b":[2,3]}').viewerContent, '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}');
  assert.deepEqual(display('{"a":1}').sourceLines, ["{", '  "a": 1', "}"]);
  // A truncated read, a JSONL file and an unknown extension keep their lines.
  assert.equal(display('{"a":1,{"b"').viewerContent, '{"a":1,{"b"');
  assert.equal(display('{"a":1}\n{"b":2}', "/tmp/log.jsonl").viewerContent, '{"a":1}\n{"b":2}');
  assert.equal(display('{"a":1}', "/tmp/data.txt").viewerContent, '{"a":1}');
});

test("the source gutter stays pinned and shares the code line's height", () => {
  const codeBlock = source.slice(source.indexOf("export const FILE_CODE_STYLE"), source.indexOf("export const fileViewerDarkTheme"));
  const gutterBlock = source.slice(source.indexOf("export const FILE_LINE_NUMBER_STYLE"), source.indexOf("type SourceCodeRendererProps"));
  assert.notEqual(source.indexOf("export const FILE_LINE_NUMBER_STYLE"), -1);
  assert.notEqual(source.indexOf("type SourceCodeRendererProps"), -1);

  // The gutter is a fixed column: it sticks to the scroller's left edge (that box
  // is `overflow: auto` in both viewers) instead of sliding away with the text.
  assert.match(gutterBlock, /position: "sticky"/);
  assert.match(gutterBlock, /left: 0/);
  // Sticky needs room to travel, so every row spans the widest line: the row's
  // class comes from sourceLineClassName(), which is what marks a link's lines.
  assert.match(source, /className=\{sourceLineClassName\(firstLine \+ lineIndex, targetLines\)\}[\s\S]{0,200}minWidth: "100%"/);

  // The gutter repeats its height in px, so a code-font change without it puts
  // the numbers off the line boxes they belong to.
  const fontSize = Number(codeBlock.match(/fontSize: (\d+)/)?.[1]);
  const lineHeightFactor = Number(codeBlock.match(/lineHeight: ([\d.]+)/)?.[1]);
  const gutterLineHeight = Number(gutterBlock.match(/lineHeight: "([\d.]+)px"/)?.[1]);
  assert.ok(Number.isFinite(fontSize) && Number.isFinite(lineHeightFactor), "code style sets a numeric font size and factor");
  assert.equal(gutterLineHeight, Number((fontSize * lineHeightFactor).toFixed(1)));
});

test("markdown preview keeps app links and opens web and app links in a new tab (#1108)", () => {
  assert.match(source, /urlTransform=\{onOpenFile \? markdownUrlTransform : markdownAppUrlTransform\}/);
  assert.match(
    source,
    /return href\?\.startsWith\("#"\)\s*\? <a href=\{href\} \{\.\.\.props\} onClick=\{jumpToMarkdownFragment\}>\{children\}<\/a>\s*: <a href=\{href\} \{\.\.\.props\} target="_blank" rel="noopener noreferrer">\{children\}<\/a>;/,
  );
});

test("the diff view wraps when the viewer wraps, and the key reaches the diff", () => {
  const diffView = source.slice(source.indexOf("function DiffView"), source.indexOf("function ImageViewer"));
  assert.notEqual(source.indexOf("function DiffView"), -1);

  // Wrapped: the box stops being the widest line's width and the row's text
  // column gives way instead of pushing a horizontal scrollbar.
  assert.match(diffView, /width: wrapLines \? "100%" : "max-content"/);
  assert.match(diffView, /whiteSpace: wrapLines \? "pre-wrap" : "pre"/);
  assert.match(diffView, /overflowWrap: wrapLines \? "anywhere" : "normal"/);
  assert.match(diffView, /flexShrink: wrapLines \? 1 : 0/);
  // Unwrapped stays exactly as before: one line per row, sideways scroll. The
  // +/- marker column never shrinks either way.
  assert.match(diffView, /padding: "0 6px",[\s\S]{0,160}flexShrink: 0/);
  assert.match(source, /<MemoizedDiffView[\s\S]{0,200}patch=\{gitDiff\.patch!\}[\s\S]{0,200}wrapLines=\{wrapLines\}[\s\S]{0,200}language=\{language\}[\s\S]{0,200}prismReady=\{prismReady\}[\s\S]{0,200}isDark=\{isDark\}[\s\S]{0,200}\/>/);

  // The wrap control is offered for the diff as well as the source, never for a
  // rendered preview (markdown, HTML, table), where there are no lines to wrap.
  assert.match(source, /\(editing \|\| effectiveDisplayMode === "source" \|\| \(effectiveDisplayMode === "diff" && diffLayout === "stacked"\)\) && !isBinary/);
  assert.match(source, /modes=\{editing \? undefined : displayModes\}/);
  assert.match(source, /modes\.map\(value => \(\{[\s\S]*?checked: value === mode[\s\S]*?onSelect: \(\) => onMode\(value\)/);
  assert.doesNotMatch(source, /<DisplayModeSwitch\b/);
  assert.match(source, /export function WrapToggleButton/);
  assert.match(source, /export function SourceCodeRenderer/);
});

test("all viewer types use the compact file bar; only public paths reach More and the clipboard", () => {
  const bar = declarations("FileBar");
  assert.equal(source.match(/<FileBar filePath=/g).length, 5);
  assert.match(bar, /<FilePicker /);
  assert.match(bar, /!editActions && !deleted && onLocate/);
  assert.match(bar, /!editActions && onReference/);
  assert.match(bar, /const displayPath = workspaceDisplayPath\(filePath\)/);
  assert.match(bar, /file-menu-path" dir="auto">\{displayPath\}/);
  assert.match(bar, /copyText\(displayPath\)/);
  assert.match(bar, /\{editActions\}[\s\S]*<MoreIcon [^>]*\/><\/button>\s*<\/div>\s*<CloseCurrentFileButton \/>\s*<\/div>/);
  assert.match(source, /!editing && !isBinary && showingSource && \(/);
  assert.match(source, /<FilePickerFallback \/>/);
});

test("one diff request runs per path at a time", () => {
  const start = source.indexOf("const fetchGitDiff = useCallback");
  assert.notEqual(start, -1);
  const fetchDiff = source.slice(start, source.indexOf("// Reset and load the file itself", start));

  // Opening a tab and the watcher's `connected` synchronize ask the same question a few
  // frames apart, and the route would do the same work twice.
  assert.match(fetchDiff, /const requested = `\$\{cwd\}\\u0000\$\{targetPath\}`;/);
  assert.match(fetchDiff, /if \(gitDiffInFlightRef\.current === requested\) return;/);
  // A call let go of leaves the request counter alone, so the one still running answers.
  assert.ok(fetchDiff.indexOf("=== requested) return") < fetchDiff.indexOf("++gitDiffRequestRef.current"),
    "the in-flight check runs before the request is counted");
  // The path is let go when its request lands, whatever the answer was.
  assert.match(fetchDiff, /finally \{[\s\S]{0,140}gitDiffInFlightRef\.current = null/);
});

test("a highlighted diff line keeps the row's line box, wrap and background", async () => {
  const lineCode = await readFile(new URL("./HighlightedText.tsx", import.meta.url), "utf8");
  const customStyle = lineCode.slice(lineCode.indexOf("customStyle={{"), lineCode.indexOf("}}", lineCode.indexOf("customStyle={{")));
  // The theme's <pre> rules land on the inline wrapper: vs draws a border, both
  // set their own font and `white-space: pre`, which grew every row by a pixel
  // or two and kept a wrapped long line on one row.
  for (const rule of [/border: 0/, /fontFamily: "inherit"/, /lineHeight: "inherit"/, /whiteSpace: "inherit"/]) {
    assert.match(customStyle, rule);
  }
  // vs colors <pre> with backgroundColor: the shorthand beside it left a white
  // box behind each line after a dark-to-light switch (as #1060 in the source view).
  assert.match(customStyle, /backgroundColor: "transparent"/);
  assert.doesNotMatch(customStyle, /\bbackground:/);
  // The code span's own white-space comes from the highlighter.
  assert.match(lineCode, /wrapLongLines=\{wrapLines\}/);
  // Unrelated renders reuse the tokens instead of running Prism on every line.
  assert.match(lineCode, /const HighlightedText = memo\(function HighlightedText/);
  assert.match(source, /const MemoizedDiffView = memo\(DiffView\);/);
});

test("partly loaded HTML previews up to the HTML cap; partly loaded markdown does not", () => {
  const hasPreview = (data, filePath = "/tmp/page.html") => decideFileDisplay({
    filePath, data, displayMode: "preview", hasGitDiff: false, isDeletedDiff: false, isDelimitedTablePath,
  }).hasPreview;
  const cap = HTML_PREVIEW_MAX_BYTES;
  const html = { language: "html", truncated: true, size: 900 * 1024 };

  assert.equal(hasPreview(html), true);
  assert.equal(hasPreview({ ...html, size: cap + 1 }), false);
  assert.equal(hasPreview({ language: "html", truncated: false, size: cap + 1 }), true);
  assert.equal(hasPreview({ ...html, language: "markdown" }), false);
  assert.equal(hasPreview({ ...html, language: "text" }, "/tmp/table.csv"), true);
});

test("the code column is the real sideways scroller, beside the numbers", async () => {
  // A scroller's horizontal scrollbar spans its whole box, so it would run under
  // the line numbers. The source view instead makes the code its own scroller and
  // keeps the numbers in a column beside it: no fake bar, no hidden scrollbar.
  const width = source.match(/export const FILE_LINE_NUMBER_WIDTH = (\d+);/)?.[1];
  assert.equal(Number(width), 48);
  assert.match(source, /width: FILE_LINE_NUMBER_WIDTH,\s*minWidth: FILE_LINE_NUMBER_WIDTH/);

  // The gutter renders one absolutely positioned cell per rendered line, at that
  // line's own offset and height, so a wrapped line's number stays on its row.
  assert.match(source, /export const FILE_GUTTER_NUMBER_STYLE/);
  assert.match(source, /height: Math\.max\(0, \(offsets\[line \+ 1\] \?\? 0\) - \(offsets\[line\] \?\? 0\)\),/);
  assert.match(source, /export const FILE_LINE_NUMBER_STYLE/);

  // The column pair is sticky at the top of the scrollable space, so its height
  // is the scroller's visible one and it never scrolls away.
  assert.match(source, /position: "sticky",\s*top: 0,\s*width: "100%",\s*height: Math\.max\(1, sourceVirtual\.viewportHeight\),/);
  // Both layers ride the scroll with a transform, written straight to the nodes
  // so a scroll lands in the same frame and React never resets it.
  assert.match(source, /applySourceScroll\(scrollTop, codeInnerRef\.current, gutterInnerRef\.current\)/);
  assert.match(source, /applySourceScroll\(viewerStateRef\.current\.scrollTop, codeInnerRef\.current, gutterInnerRef\.current\)/);
  assert.match(source, /if \(code\) code\.style\.transform = transform;/);
  assert.match(source, /if \(gutter\) gutter\.style\.transform = transform;/);
  // Neither layer carries the transform in its style prop.
  assert.doesNotMatch(source, /transform: `translateY/);

  // The code column is the scroller: sideways in it, never in the outer box.
  assert.match(source, /overflowX: "auto",\s*overflowY: "hidden",/);
  assert.match(source, /flex: "1 1 auto",\s*minWidth: 0,/);
  // Rows carry no inline number cell any more; the column owns them.
  assert.match(source, /showLineNumbers=\{false\}/);
  assert.doesNotMatch(source, /lineNumberStyle=\{\{\s*\.\.\.FILE_LINE_NUMBER_STYLE/);
  // No fake scrollbar, no hidden native one, no per-browser escape hatch.
  assert.doesNotMatch(source, /file-hscroll|file-viewer-content-gutter/);

  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /file-hscroll|file-viewer-content-gutter/);
});

test("the line-number gutter is pinned in every view", () => {
  // The numbers in the highlighted, diff and snapshot views all come from these
  // constants, so the diff view's rows are checked against them.
  const [gutterWidth, codeStyle, gutterStyle] = [
    FILE_LINE_NUMBER_WIDTH, FILE_CODE_STYLE, FILE_LINE_NUMBER_STYLE,
  ];
  assert.equal(gutterWidth, 48);

  // The Diff view still numbers its rows inline, so its gutter is the same
  // column the source view used to draw (the source view moved it out; see the
  // code-column test above).
  const numberStyle = (rowCount) => {
    const patch = [
      "--- a/f.txt",
      "+++ b/f.txt",
      "@@ -1," + String(rowCount) + " +1," + String(rowCount) + " @@",
      ...Array.from({ length: rowCount }, (_, index) => `+line ${index}`),
    ].join("\n");
    const html = renderToStaticMarkup(
      React.createElement(I18nProvider, null, React.createElement(DiffView, { patch, wrapLines: false })),
    );
    const cell = html.slice(html.indexOf("<span style=\""), html.indexOf(">", html.indexOf("<span style=\"")));
    return cell;
  };

  // The pinned gutter is the same column in every view: pinned to the left edge
  // of the viewer's `overflow: auto` content box, above the tokens sliding behind.
  assert.equal(gutterStyle.position, "sticky");
  assert.equal(gutterStyle.left, 0);
  assert.ok(gutterStyle.zIndex >= 1, "the pinned gutter must stack above the scrolling text");
  for (const rows of [SOURCE_HIGHLIGHT_MAX_LINES, SOURCE_HIGHLIGHT_MAX_LINES + 1]) {
    assert.match(numberStyle(rows), /position:sticky/);
    assert.match(numberStyle(rows), /left:0/);
    assert.match(numberStyle(rows), /z-index:\d+/);
  }

  // The gutter repeats the code line's height in px, so a code-font change
  // without it puts the numbers off the line boxes they belong to.
  assert.equal(parseFloat(gutterStyle.lineHeight), Number((codeStyle.fontSize * codeStyle.lineHeight).toFixed(1)));
});

test("the Prism themes are imported where a default import is the theme itself", async () => {
  // The theme is the highlighter's only source of a token's colour: a token whose
  // theme entry is missing keeps its class and gets no inline style, which reads as
  // "no highlighting" with nothing wrong in the tree. `dist/cjs/styles/prism/<name>`
  // is CommonJS assigning `exports.default`, so under this build a default import of
  // it is the module namespace — `{ default: { ... } }` — and every token lookup
  // misses. It shows up in the browser only: rendering the same component in a test
  // unwraps the namespace, so the colours appear and nothing is caught. The esm build
  // has the theme as its own default export, which is what a default import gets there.
  const sources = await Promise.all([
    readFile(new URL("./FileViewer.tsx", import.meta.url), "utf8"),
    readFile(new URL("./MermaidBlock.tsx", import.meta.url), "utf8"),
    readFile(new URL("./ReadSnapshotViewer.tsx", import.meta.url), "utf8"),
  ]);
  for (const [name, code] of [["FileViewer", sources[0]], ["MermaidBlock", sources[1]], ["ReadSnapshotViewer", sources[2]]]) {
    const themeImports = code.match(/import \w+ from "react-syntax-highlighter\/[^"]*styles\/prism[^"]*"/g) ?? [];
    assert.ok(themeImports.length > 0, `${name} must import a Prism theme`);
    for (const line of themeImports) {
      assert.doesNotMatch(line, /\/dist\/cjs\//, `${name}: a cjs theme import arrives as a namespace: ${line}`);
      assert.match(line, /\/dist\/esm\/styles\/prism\//, `${name}: the theme must come from the esm build: ${line}`);
    }
  }
});

test("the split diff sets each old line beside the line that replaced it", async () => {
  const { parseUnifiedPatch } = await import("../lib/patch.ts");
  const splitStart = source.indexOf("export function SplitDiffView");
  const splitSource = source.slice(splitStart, source.indexOf("\nexport ", splitStart + 1)).replace("export function", "function");
  const { outputText } = ts.transpileModule(`
    ${declarations("diffRows", "DIFF_CONTEXT", "collapseDiff", "DIFF_ADDED_BACKGROUND", "DIFF_REMOVED_BACKGROUND", "diffChangeBackground", "diffChangeBorder")}
    ${splitSource}
    return SplitDiffView;
  `, { compilerOptions: { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 } });
  const SplitDiffView = new Function("React", "memo", "useI18n", "parseUnifiedPatch", "DiffGapMarker", "DiffLineCode", "DiffView", "SOURCE_HIGHLIGHT_MAX_LINES", "FILE_CODE_STYLE", "FILE_LINE_NUMBER_STYLE", outputText)(
    React, React.memo, () => ({ t: (key) => key }), parseUnifiedPatch, "gap", "code", () => null, 1_000, {}, {},
  );
  const patch = [
    "--- a/app.ts",
    "+++ b/app.ts",
    "@@ -1,3 +1,4 @@",
    " keep",
    "-old one",
    "-old two",
    "+new one",
    "+new two",
    "+added",
    " end",
  ].join("\n");
  const view = SplitDiffView({ patch, language: "text", prismReady: false, isDark: false });
  const cells = view.props.children;
  const text = (cell) => cell.props.children[2].props.children;
  const number = (cell) => cell.props.children[0].props.children;
  // Two cells a row: left the old file, right the new one.
  assert.deepEqual(cells.map(text), ["keep", "keep", "old one", "new one", "old two", "new two", " ", "added", "end", "end"]);
  assert.deepEqual(cells.map(number), [1, 1, 2, 2, 3, 3, "", 4, 4, 5]);

  // Two equal halves of the box, lines wrapping inside them: an unwrapped
  // column as wide as the longest line pushed the new side off a narrow panel.
  assert.equal(view.props.style.gridTemplateColumns, "minmax(0, 1fr) minmax(0, 1fr)");
  assert.equal(view.props.style.width, undefined);
  assert.equal(cells[0].props.children[2].props.style.whiteSpace, "pre-wrap");
});

test("the diff takes two columns only where the viewer's own box has room for them", () => {
  // The box's width decides, never the window's: a desktop window holds a file
  // panel as narrow as a phone.
  assert.match(source, /setLayout\(box\.clientWidth >= SPLIT_DIFF_MIN_WIDTH \? "split" : "stacked"\)/);
  assert.match(source, /const boxDiffLayout = useDiffLayout\(contentBox\);/);
  // A file created or deleted whole stays in one column: the other would be empty.
  assert.match(source, /const diffLayout: DiffLayout = diffOneSided \? "stacked" : boxDiffLayout;/);
  assert.match(source, /ref=\{attachContentBox\}\s+className="file-viewer-content"/);
  assert.match(source, /<MemoizedDiffView[\s\S]{0,400}layout=\{diffLayout\}[\s\S]{0,40}\/>/);
  // The panel's default width on a desktop (at least 360px, 42% of the window:
  // 538px at 1280) splits; a phone's 390px panel does not.
  const [minWidth] = new Function(`${ts.transpileModule(declarations("SPLIT_DIFF_MIN_WIDTH"), {}).outputText}\nreturn [SPLIT_DIFF_MIN_WIDTH];`)();
  assert.ok(minWidth <= 0.42 * 1280 && minWidth > 390);
});

test("a link's chunks stop loading by themselves once one fails", () => {
  // Each failed chunk ends `loadingMore`, which re-runs the effect at the same
  // offset: without the error guard it asked hundreds of times a second.
  const effect = source.match(/\/\/ Load more by itself[\s\S]*?\}, \[[^\]]*\]\);/)?.[0];
  assert.ok(effect, "the auto-load effect is found");
  assert.match(effect, /if \([^)]*\berror\b[^)]*\) return;/);
  assert.match(effect, /\}, \[[^\]]*\berror\b[^\]]*\]\);$/);
});

/** The element tree a component returns, its hooks run inside a real render. */
function elementOf(Component, props) {
  let tree;
  function Capture() {
    tree = Component(props);
    return null;
  }
  renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(Capture)));
  return tree;
}

test("a source row whose tokens change in number is a new row, so React never inserts them one by one", () => {
  assert.match(source, /key=\{`source-line-\$\{lineIndex\}-\$\{contentNodes\.length\}`\}/);
});

test("a diff past SOURCE_HIGHLIGHT_MAX_CHARS shown characters stays plain, as the Source view does", () => {
  const patch = (line) => ["--- a/m.min.js", "+++ b/m.min.js", "@@ -1 +1 @@", `-${line}`, `+${line};`].join("\n");
  const props = (line) => ({ patch: patch(line), language: "javascript", prismReady: true, isDark: false });
  // A changed minified line: its old and new text are both shown and both count.
  const fits = "x".repeat(SOURCE_HIGHLIGHT_MAX_CHARS / 2 - 1);
  const over = "x".repeat(SOURCE_HIGHLIGHT_MAX_CHARS / 2);
  const stackedText = (line) => elementOf(DiffView, { ...props(line), wrapLines: false }).props.children[0].props.children[0].props.children[2].props.children;
  const splitText = (line) => elementOf(SplitDiffView, props(line)).props.children[1].props.children[2].props.children;
  assert.equal(typeof stackedText(fits), "object");
  assert.equal(stackedText(over), over);
  assert.equal(typeof splitText(fits), "object");
  assert.equal(splitText(over), `${over};`);
});

test("a partly loaded file's line count says there are more", async () => {
  const { lineCountLabel } = await jiti.import("./FileViewer.tsx");
  assert.equal(lineCountLabel(4100, true), "4100+ lines");
  assert.equal(lineCountLabel(48000, false), "48000 lines");
  assert.match(source, /lineCountLabel\(lines\.length, data\.truncated\)/);
});

test("a recording of an hour or more shows its hours, as the player under it does", async () => {
  const { formatDuration } = await jiti.import("./FileViewer.tsx");
  assert.equal(formatDuration(7.4), "0:07");
  assert.equal(formatDuration(3599.4), "59:59");
  assert.equal(formatDuration(3599.6), "1:00:00");
  assert.equal(formatDuration(5405), "1:30:05");
  assert.equal(formatDuration(Infinity), "");
});

test("a Markdown preview is parsed again only for its own changes", () => {
  // The viewer renders with every update of the shell (a session switched, Settings opened),
  // and parsing a 64 KB document takes 150 ms or more each time.
  assert.match(source, /const MemoizedMarkdown = memo\(ReactMarkdown\);/);
  assert.doesNotMatch(source, /<ReactMarkdown\b/);
  // Its props keep their identity across those renders: no inline arrays, objects or functions.
  const props = source.match(/<MemoizedMarkdown\s([\s\S]*?)>\s*\{markdownPreview\}/)?.[1];
  assert.ok(props, "the preview is found");
  assert.doesNotMatch(props, /=>|=\{[[{]/);
});
