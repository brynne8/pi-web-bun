import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createJiti } from "jiti";

import { HTML_PREVIEW_MAX_BYTES, decideFileDisplay } from "../lib/file-viewer-display.ts";
import { isDelimitedTablePath } from "../lib/delimited-table.ts";

// tryNative: false — under Bun jiti would import FileViewer.tsx natively and
// answer its `@/hooks/useI18n` from node_modules, which is a second copy of that
// module: the provider supplied here and the Context the component reads would
// then be different objects, and only these cases redden in a full run.
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const {
  DiffView,
  DisplayModeSwitch,
  FILE_CODE_STYLE,
  FILE_GUTTER_NUMBER_STYLE,
  FILE_LINE_NUMBER_STYLE,
  FILE_LINE_NUMBER_WIDTH,
  SourceCodeRenderer,
  SOURCE_HIGHLIGHT_MAX_LINES,
  SplitDiffView,
  WrapToggleButton,
} = await jiti.import("./FileViewer.tsx");

// A source block's rows are the highlighter's own, so the renderer is given real
// ones through it rather than hast nodes built by hand.
const { default: SyntaxHighlighter } = await jiti.import("react-syntax-highlighter/dist/esm/prism-light");
const { default: prismTheme } = await jiti.import("react-syntax-highlighter/dist/esm/styles/prism/vs");

const source = await readFile(new URL("./FileViewer.tsx", import.meta.url), "utf8");

const render = (element) => renderToStaticMarkup(React.createElement(I18nProvider, null, element));

/** One highlighted block, as the source view draws it. */
function renderSource({ code, firstLine = 1, wrapLines = false, targetLines, language = "plaintext" }) {
  return render(React.createElement(SyntaxHighlighter, {
    language,
    style: prismTheme,
    showLineNumbers: false,
    startingLineNumber: firstLine,
    wrapLongLines: wrapLines,
    renderer: (rendererProps) => React.createElement(SourceCodeRenderer, {
      ...rendererProps, wrapLines, firstLine, targetLines,
    }),
  }, code));
}

const parseStyle = (style) => Object.fromEntries(style.split(";").filter(Boolean).map((declaration) => {
  const colon = declaration.indexOf(":");
  return [declaration.slice(0, colon), declaration.slice(colon + 1)];
}));

/**
 * The inline style of every rendered element whose start tag carries `marker` — a
 * whole `class="file-diff-line"` or a `font-variant-numeric:tabular-nums` — in
 * document order.
 */
function stylesOf(html, marker) {
  const found = [];
  for (const [, attrs] of html.matchAll(/<[a-z]+([^>]*)>/g)) {
    if (!attrs.includes(marker)) continue;
    found.push(parseStyle(/(?:^|\s)style="([^"]*)"/.exec(attrs)?.[1] ?? ""));
  }
  assert.ok(found.length > 0, `the rendered markup has no element carrying ${marker}`);
  return found;
}

/** The first such element's style, where every one of them is expected to match. */
const firstStyle = (html, marker) => stylesOf(html, marker)[0];

/** Every rendered source row: its class, its file line, its style and its words. */
function sourceRows(html) {
  const starts = [...html.matchAll(/<span class="(file-source-line[^"]*)" data-line-number="(\d+)"([^>]*)>/g)];
  return starts.map((match, index) => ({
    className: match[1],
    number: match[2],
    style: parseStyle(/(?:^|\s)style="([^"]*)"/.exec(match[3])?.[1] ?? ""),
    text: html.slice(match.index + match[0].length, starts[index + 1]?.index ?? html.length)
      .replace(/<[^>]*>/g, "")
      .replace(/\n+$/, ""),
  }));
}

/**
 * Every row cell of a rendered diff as the reader sees it: `[gutter number,
 * +/- marker, words]`. A cell is three spans with no row nested in it, so the
 * text between them is the whole of the row.
 */
function diffCells(html) {
  return [...html.matchAll(/<div class="file-diff-line"[^>]*>([\s\S]*?)<\/div>/g)].map(([, cell]) =>
    [...cell.matchAll(/<span[^>]*>([^<]*)<\/span>/g)].map(([, text]) => text));
}

/** The gutter cells of a rendered diff: the numbers, whatever view they are in. */
const numberCells = (html) => stylesOf(html, "font-variant-numeric:tabular-nums");

/**
 * The highlighter's own wrapper span, which opens a highlighted row's content and
 * carries the theme's `pre` rules: the row's line box, if those rules are reset.
 */
const HIGHLIGHTED_ROW = /<span class="file-diff-line-content"[^>]*><span style="([^"]*)"/;

/** That wrapper's inline style, read off the first highlighted row of a diff. */
function highlightWrapper(html) {
  const [, style] = HIGHLIGHTED_ROW.exec(html) ?? [];
  assert.ok(style, "the row is drawn through the highlighter, whose wrapper span opens the row's content");
  return parseStyle(style);
}

/** How many rows of a rendered diff went through the highlighter at all. */
const highlightedRows = (html) => (html.match(new RegExp(HIGHLIGHTED_ROW.source, "g")) ?? []).length;

const patchOf = (rows) => [
  "--- a/f.txt",
  "+++ b/f.txt",
  `@@ -0,0 +1,${rows} @@`,
  ...Array.from({ length: rows }, (_, index) => `+line ${index}`),
].join("\n");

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

  // A block draws the lines it was handed and numbers them from the file line it
  // starts at, so the window is chosen above the renderer and a line outside it
  // cannot reach the page.
  const rows = sourceRows(renderSource({ code: "one\ntwo\nthree", firstLine: 41 }));
  assert.deepEqual(rows.map((row) => row.number), ["41", "42", "43"]);
  assert.deepEqual(rows.map((row) => row.text), ["one", "two", "three"]);

  // Which lines those are, and how many, comes from the viewer's measured
  // viewport: `TextFileViewer` renders nothing until its file has been fetched,
  // so the call that asks for the blocks is all a unit test can reach.
  assert.match(source, /highlightBlocks\(sourceLines\.length, sourceVirtual\.range\.start, sourceVirtual\.range\.end\)/);
});

test("the source gutter stays pinned and shares the code line's height", () => {
  // The gutter is a fixed column: it sticks to the scroller's left edge (that box
  // is `overflow: auto` in both viewers) instead of sliding away with the text.
  assert.equal(FILE_LINE_NUMBER_STYLE.position, "sticky");
  assert.equal(FILE_LINE_NUMBER_STYLE.left, 0);
  assert.ok(FILE_LINE_NUMBER_STYLE.zIndex >= 1, "the pinned gutter must stack above the scrolling text");

  // Sticky needs room to travel, so every row spans the widest line. That row's
  // class is also what marks the lines a link pointed at.
  const rows = sourceRows(renderSource({ code: "one\ntwo\nthree", firstLine: 10, targetLines: { start: 11, end: 12 } }));
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.equal(row.style.display, "flex");
    assert.equal(row.style["min-width"], "100%");
  }
  assert.deepEqual(rows.map((row) => row.className), [
    "file-source-line",
    "file-source-line is-link-target",
    "file-source-line is-link-target",
  ]);

  // The gutter repeats the code line's height in px, so a code-font change without
  // it puts the numbers off the line boxes they belong to.
  assert.equal(
    parseFloat(FILE_LINE_NUMBER_STYLE.lineHeight),
    Number((FILE_CODE_STYLE.fontSize * FILE_CODE_STYLE.lineHeight).toFixed(1)),
  );
});

test("markdown preview keeps app links and opens web and app links in a new tab (#1108)", () => {
  // The anchor rules and the choice of URL transform are built in a memo inside the
  // mounted viewer, which renders nothing until its file has been read: what its
  // links do is a live page's answer, not this render's.
  assert.match(source, /urlTransform=\{onOpenFile \? markdownUrlTransform : markdownAppUrlTransform\}/);
  assert.match(
    source,
    /return isExternalMarkdownHref\(href\)\s*\? <a href=\{href\} \{\.\.\.props\} target="_blank" rel="noopener noreferrer">\{children\}<\/a>\s*: <a href=\{href\} \{\.\.\.props\} onClick=\{jumpToMarkdownFragment\}>\{children\}<\/a>;/,
  );
});

test("the diff view wraps when the viewer wraps, and the key reaches the diff", () => {
  // Wrapped: the box stops being the widest line's width and the row's text column
  // gives way instead of pushing a horizontal scrollbar.
  const wrapped = render(React.createElement(DiffView, { patch: patchOf(2), wrapLines: true }));
  const unwrapped = render(React.createElement(DiffView, { patch: patchOf(2), wrapLines: false }));
  assert.equal(firstStyle(wrapped, 'class="file-diff-view"').width, "100%");
  assert.equal(firstStyle(unwrapped, 'class="file-diff-view"').width, "max-content");

  for (const [html, expected] of [
    [wrapped, { "white-space": "pre-wrap", "overflow-wrap": "anywhere", "flex-shrink": "1" }],
    [unwrapped, { "white-space": "pre", "overflow-wrap": "normal", "flex-shrink": "0" }],
  ]) {
    for (const content of stylesOf(html, 'class="file-diff-line-content"')) {
      assert.equal(content["white-space"], expected["white-space"]);
      assert.equal(content["overflow-wrap"], expected["overflow-wrap"]);
      assert.equal(content["flex-shrink"], expected["flex-shrink"]);
      assert.equal(content["min-width"], "0", "the text column gives way before the box does");
    }
  }

  // Unwrapped stays as it was: one line per row, sideways scroll, and the row
  // still spans the widest line so the pinned gutter has room to travel. The +/-
  // marker column keeps its own width and never shrinks, either way.
  for (const html of [wrapped, unwrapped]) {
    assert.equal(diffCells(html).length, 2);
    for (const row of stylesOf(html, 'class="file-diff-line"')) {
      assert.equal(row.display, "flex");
      assert.equal(row["min-width"], "100%");
    }
    for (const marker of stylesOf(html, "color:var(--success)")) {
      assert.equal(marker.padding, "0 6px");
      assert.equal(marker["flex-shrink"], "0");
    }
  }

  // The header's shared controls, the same ones the read-snapshot panel borrows: the
  // active mode is the pressed one, Diff is the one that compares against HEAD, and
  // one mode is nothing to switch between.
  const modes = render(React.createElement(DisplayModeSwitch, {
    modes: ["source", "preview", "diff"], active: "diff", onSelect() {},
  }));
  assert.match(modes, /aria-pressed="true"[^>]*>Diff</);
  assert.match(modes, /aria-pressed="false"[^>]*>Source</);
  assert.match(modes, /aria-pressed="false"[^>]*>Preview</);
  assert.match(modes, /title="Compare working tree with HEAD"/);
  assert.equal(firstStyle(modes, 'aria-pressed="true"').background, "var(--bg-selected)");
  assert.equal(render(React.createElement(DisplayModeSwitch, { modes: ["diff"], active: "diff", onSelect() {} })), "");
  const wrapKey = render(React.createElement(WrapToggleButton, { wrapLines: false, onToggle() {} }));
  assert.match(wrapKey, /aria-pressed="false"/);
  assert.match(wrapKey, /aria-label="Enable word wrap"/);
  assert.equal(firstStyle(wrapKey, 'class="file-viewer-icon-button"').background, "transparent");

  // The wrap choice is offered for the source and a one-column diff, never for a
  // rendered preview or a split diff, and the diff is drawn with the properties of
  // the file it belongs to. Both sit in the viewer's toolbar and its diff branch,
  // which render only once the file and its diff have been fetched: a static render
  // of `TextFileViewer` stops at `if (!data && !isDeletedDiff && !editing) return null;`.
  assert.match(source, /\(editing \|\| effectiveDisplayMode === "source" \|\| \(effectiveDisplayMode === "diff" && diffLayout === "stacked"\)\) && !isBinary/);
  assert.match(source, /<MemoizedDiffView[\s\S]{0,200}patch=\{gitDiff\.patch!\}[\s\S]{0,200}wrapLines=\{wrapLines\}[\s\S]{0,200}language=\{language\}[\s\S]{0,200}prismReady=\{prismReady\}[\s\S]{0,200}isDark=\{isDark\}[\s\S]{0,200}\/>/);
});

test("one diff request runs per path at a time", () => {
  const start = source.indexOf("const fetchGitDiff = useCallback");
  assert.notEqual(start, -1);
  const fetchDiff = source.slice(start, source.indexOf("// Reset and load the file itself", start));

  // Opening a tab and the watcher's `connected` synchronize ask the same question a
  // few frames apart, and the route would do the same work twice. Which request is
  // in flight lives in a ref that effects read, so only the mounted viewer (a
  // browser) can be asked whether the second call went out.
  assert.match(fetchDiff, /const requested = `\$\{cwd\}\\u0000\$\{targetPath\}`;/);
  assert.match(fetchDiff, /if \(gitDiffInFlightRef\.current === requested\) return;/);
  // A call let go of leaves the request counter alone, so the one still running answers.
  assert.ok(fetchDiff.indexOf("=== requested) return") < fetchDiff.indexOf("++gitDiffRequestRef.current"),
    "the in-flight check runs before the request is counted");
  // The path is let go when its request lands, whatever the answer was.
  assert.match(fetchDiff, /finally \{[\s\S]{0,140}gitDiffInFlightRef\.current = null/);
});

test("a highlighted diff line keeps the row's line box, wrap and background", () => {
  // The theme's `pre` rules land on the highlighter's wrapper span inside the row:
  // vs draws a border, both set their own font and `white-space: pre`, which grew
  // every row by a pixel or two and kept a wrapped long line on one row. The resets
  // are read off the rendered span, so a rewrite that loses one is seen.
  const highlighted = render(React.createElement(DiffView, {
    patch: patchOf(2), wrapLines: true, language: "plaintext", prismReady: true, isDark: false,
  }));
  const wrapper = highlightWrapper(highlighted);
  for (const [rule, value] of [
    ["border", "0"],
    ["font-family", "inherit"],
    ["font-size", "inherit"],
    ["line-height", "inherit"],
    ["white-space", "inherit"],
    ["overflow-wrap", "inherit"],
  ]) {
    assert.equal(wrapper[rule], value, `the wrapper resets ${rule}`);
  }
  // vs colors `pre` with backgroundColor: the shorthand beside it left a white box
  // behind each line after a dark-to-light switch (as #1060 in the source view).
  assert.equal(wrapper["background-color"], "transparent");
  assert.equal(wrapper.background, undefined, "no background shorthand beside the row's own tint");

  // The code span's own `white-space` comes from the highlighter, so the wrap toggle
  // reaches it as a prop and a long line breaks inside its row.
  assert.equal(highlightedRows(highlighted), 2, "both rows of the diff went through it");
  assert.match(highlighted, /<span style="white-space:pre-wrap;font-family:var\(--font-mono\)/);
  assert.match(
    render(React.createElement(DiffView, {
      patch: patchOf(2), wrapLines: false, language: "plaintext", prismReady: true, isDark: false,
    })),
    /<span style="white-space:pre;font-family:var\(--font-mono\)/,
  );

  // Unrelated renders reuse the tokens instead of running Prism on every line:
  // whether a re-render reused them is a second render's business, and a static
  // render draws every element exactly once, so nothing here can show it.
  assert.match(source, /const DiffLineCode = memo\(function DiffLineCode/);
  assert.match(source, /const MemoizedDiffView = memo\(DiffView\);/);
});

test("an oversized diff is plain text, and every line of it is still numbered", () => {
  // react-syntax-highlighter rebuilds every token element on each render, so past
  // the cap the rows are drawn as text — with the wrapper span above gone with it.
  const cap = SOURCE_HIGHLIGHT_MAX_LINES;
  const highlighted = render(React.createElement(DiffView, {
    patch: patchOf(cap), wrapLines: false, language: "plaintext", prismReady: true, isDark: false,
  }));
  const plain = render(React.createElement(DiffView, {
    patch: patchOf(cap + 5), wrapLines: false, language: "plaintext", prismReady: true, isDark: false,
  }));
  assert.equal(highlightedRows(highlighted), cap, "a diff up to the cap is highlighted line by line");
  assert.equal(highlightedRows(plain), 0, "an oversized diff runs no highlighter");

  // Dropping the colour costs nothing of the diff itself: each line is still a row
  // with its own number and its own text.
  const rows = diffCells(plain);
  assert.equal(rows.length, cap + 5);
  assert.deepEqual(rows.map(([number]) => number), Array.from({ length: cap + 5 }, (_, index) => String(index + 1)));
  assert.deepEqual(rows.at(-1), [String(cap + 5), "+", `line ${cap + 4}`]);
});

test("an oversized split diff drops the highlighter on the same line budget", () => {
  // The split view draws both columns of a row, so its cap counts the patch twice:
  // half the rows of the stacked view, and the same amount of highlighted text.
  const cap = SOURCE_HIGHLIGHT_MAX_LINES;
  const renderSplit = (rows) => render(React.createElement(SplitDiffView, {
    patch: patchOf(rows), language: "plaintext", prismReady: true, isDark: false,
  }));
  const within = renderSplit(cap / 2 - 10);
  const beyond = renderSplit(cap / 2 + 10);
  assert.ok(highlightedRows(within) > 0, "a split diff inside the budget is highlighted row by row");
  assert.equal(highlightedRows(beyond), 0, "past the budget the split view runs no highlighter");
  // The rows survive the colour the stacked view's does.
  assert.equal(diffCells(beyond).length, (cap / 2 + 10) * 2, "every line keeps its two cells");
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
  // The gutter's width is one number the column pair and every inline number share.
  assert.equal(FILE_LINE_NUMBER_WIDTH, 48);
  assert.equal(FILE_LINE_NUMBER_STYLE.width, 48);
  assert.equal(FILE_LINE_NUMBER_STYLE.minWidth, 48);

  // The source view's numbers are cells of their own column rather than the row's
  // first span: the same figures, right-aligned on tabular numerals, on the code
  // line's own box, and the width is the column's to set.
  assert.equal(FILE_GUTTER_NUMBER_STYLE.width, undefined);
  assert.equal(FILE_GUTTER_NUMBER_STYLE.textAlign, "right");
  assert.equal(FILE_GUTTER_NUMBER_STYLE.fontVariantNumeric, "tabular-nums");
  assert.equal(FILE_GUTTER_NUMBER_STYLE.lineHeight, FILE_LINE_NUMBER_STYLE.lineHeight);

  // A row is one flex box holding the line's own words: no number cell of its own,
  // because the column beside the scroller carries them.
  const rows = sourceRows(renderSource({ code: "one\ntwo" }));
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.style.display, "flex");
    assert.equal(row.style["min-width"], "100%");
  }
  assert.deepEqual(rows.map((row) => row.text), ["one", "two"]);

  // What is left of the code column is a scroller of a live page: the block asks
  // the highlighter for no numbers of its own, the sticky column pair is as tall as
  // the viewport the viewer measured, each number cell sits at its line's own offset
  // and height, and both layers ride the scroll by a transform written straight to
  // the nodes so a scroll lands in the same frame and React never resets it. None of
  // that is there to see in a string render.
  assert.match(source, /showLineNumbers=\{false\}[\s\S]{0,800}renderer=\{\(rendererProps\) =>/);
  assert.match(source, /height: Math\.max\(0, \(offsets\[line \+ 1\] \?\? 0\) - \(offsets\[line\] \?\? 0\)\),/);
  assert.match(source, /position: "sticky",\s*top: 0,\s*width: "100%",\s*height: Math\.max\(1, sourceVirtual\.viewportHeight\),/);
  assert.match(source, /applySourceScroll\(scrollTop, codeInnerRef\.current, gutterInnerRef\.current\)/);
  assert.match(source, /applySourceScroll\(viewerStateRef\.current\.scrollTop, codeInnerRef\.current, gutterInnerRef\.current\)/);
  assert.match(source, /if \(code\) code\.style\.transform = transform;/);
  assert.match(source, /if \(gutter\) gutter\.style\.transform = transform;/);
  assert.match(source, /overflowX: "auto",\s*overflowY: "hidden",/);
  assert.match(source, /flex: "1 1 auto",\s*minWidth: 0,/);
});

test("the line-number gutter is pinned in every view", () => {
  // The numbers in the highlighted, diff and snapshot views all come from these
  // constants, so the diff view's rows are checked against them.
  assert.equal(FILE_LINE_NUMBER_WIDTH, 48);
  assert.equal(FILE_LINE_NUMBER_STYLE.position, "sticky");
  assert.equal(FILE_LINE_NUMBER_STYLE.left, 0);
  assert.ok(FILE_LINE_NUMBER_STYLE.zIndex >= 1, "the pinned gutter must stack above the scrolling text");

  // The Diff view numbers its rows inline, so its gutter is the same column the
  // source view used to draw (the source view moved it out; see the code-column
  // test above): pinned to the left edge of the viewer's `overflow: auto` content
  // box, above the tokens sliding behind, on a short diff and an oversized one.
  for (const rows of [3, SOURCE_HIGHLIGHT_MAX_LINES + 1]) {
    const cells = numberCells(render(React.createElement(DiffView, { patch: patchOf(rows), wrapLines: false })));
    assert.ok(cells.length >= 3, "the diff draws its rows with numbers");
    for (const cell of cells) {
      assert.equal(cell.position, "sticky");
      assert.equal(cell.left, "0");
      assert.ok(Number(cell["z-index"]) >= 1);
      assert.equal(cell.width, "48px");
      // The gutter repeats the code line's height in px, so a code-font change
      // without it puts the numbers off the line boxes they belong to.
      assert.equal(
        parseFloat(cell["line-height"]),
        Number((FILE_CODE_STYLE.fontSize * FILE_CODE_STYLE.lineHeight).toFixed(1)),
      );
    }
  }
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

test("the split diff sets each old line beside the line that replaced it", () => {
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
  const html = render(React.createElement(SplitDiffView, { patch, language: "text", prismReady: false, isDark: false }));

  // Two cells a row: left the old file, right the new one.
  const cells = diffCells(html);
  // The line the old file has nothing for is drawn as a blank cell: no number, no
  // marker, and one nbsp so the row keeps its height.
  assert.deepEqual(cells.map(([, , text]) => text), [
    "keep", "keep", "old one", "new one", "old two", "new two", "\u00a0", "added", "end", "end",
  ]);
  assert.deepEqual(cells.map(([number]) => number), ["1", "1", "2", "2", "3", "3", "", "4", "4", "5"]);
  assert.deepEqual(cells.map(([, marker]) => marker), [" ", " ", "-", "+", "-", "+", " ", "+", " ", " "]);

  // Two equal halves of the box, lines wrapping inside them: an unwrapped column as
  // wide as the longest line pushed the new side off a narrow panel.
  const view = firstStyle(html, 'class="file-diff-view is-split"');
  assert.equal(view["grid-template-columns"], "minmax(0, 1fr) minmax(0, 1fr)");
  assert.equal(view.width, undefined, "the box is the panel's width, not the longest line's");
  for (const content of stylesOf(html, 'class="file-diff-line-content"')) {
    assert.equal(content["white-space"], "pre-wrap");
    assert.equal(content["overflow-wrap"], "anywhere");
  }
});

test("the diff takes two columns only where the viewer's own box has room for them", () => {
  // The layout reaches the view as a prop, and the split one is the two-column grid;
  // which of the two is asked for is measured, and measured next.
  assert.match(
    render(React.createElement(DiffView, { patch: patchOf(2), wrapLines: false, layout: "split" })),
    /<div class="file-diff-view is-split"/,
  );
  assert.match(
    render(React.createElement(DiffView, { patch: patchOf(2), wrapLines: false, layout: "stacked" })),
    /^<div class="file-diff-view" style="width:max-content/,
  );

  // The box's width decides, never the window's: a desktop window holds a file panel
  // as narrow as a phone. That is a live element's `clientWidth`, read in a layout
  // effect behind a ResizeObserver, which no static render of the viewer reaches.
  assert.match(source, /setLayout\(box\.clientWidth >= SPLIT_DIFF_MIN_WIDTH \? "split" : "stacked"\)/);
  assert.match(source, /const diffLayout = useDiffLayout\(contentBox\);/);
  assert.match(source, /ref=\{attachContentBox\}\s+className="file-viewer-content"/);
  assert.match(source, /<MemoizedDiffView[\s\S]{0,400}layout=\{diffLayout\}[\s\S]{0,40}\/>/);

  // The panel's default width on a desktop (at least 360px, 42% of the window:
  // 538px at 1280) splits; a phone's 390px panel does not. The floor is the
  // module's own number and is not exported, so it is read from there.
  const [, minWidth] = /const SPLIT_DIFF_MIN_WIDTH = (\d+);/.exec(source) ?? [];
  assert.ok(Number(minWidth) <= 0.42 * 1280 && Number(minWidth) > 390, `the split floor is ${minWidth}px`);
});

test("a link's chunks stop loading by themselves once one fails", () => {
  // Each failed chunk ends `loadingMore`, which re-runs the effect at the same
  // offset: without the error guard it asked hundreds of times a second. The effect
  // only runs on the mounted viewer, and a dependency list is not a rendered thing,
  // so its text is what is left to hold.
  const effect = source.match(/\/\/ Load more by itself[\s\S]*?\}, \[[^\]]*\]\);/)?.[0];
  assert.ok(effect, "the auto-load effect is found");
  assert.match(effect, /if \([^)]*\berror\b[^)]*\) return;/);
  assert.match(effect, /\}, \[[^\]]*\berror\b[^\]]*\]\);$/);
});
