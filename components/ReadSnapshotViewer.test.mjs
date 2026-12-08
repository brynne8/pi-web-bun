import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

// tryNative: false — under Bun jiti would import the .tsx natively and answer its
// `@/hooks/useI18n` from Bun's own registry, so the panel would read a different
// Context object than the provider this file supplies.
const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true, tryNative: false,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { ReadSnapshotViewer } = await jiti.import("./ReadSnapshotViewer.tsx");
const { DisplayModeSwitch, WrapToggleButton } = await jiti.import("./FileViewer.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { loadPrismLanguage, prismLanguageReady } = await jiti.import("@/lib/prism-languages");
const {
  clearReadSnapshotViewChoices,
  saveReadSnapshotViewChoice,
} = await jiti.import("@/lib/read-snapshot-view-state");

// The choices are one Map for the process: the cards this file opened are forgotten
// when it ends, the way a page reload forgets them.
after(clearReadSnapshotViewChoices);

// Two claims about this component's own source are kept as source text, each in the
// test it belongs to, with what a browser (or a renderer that re-renders one live
// instance) would be needed to observe it. Everything else here is rendered markup.
const viewer = await readFile(new URL("./ReadSnapshotViewer.tsx", import.meta.url), "utf8");

function render(props) {
  return renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(ReadSnapshotViewer, props)),
  );
}

/** The control's own markup, rendered on its own out of the shared module. */
function control(component, props) {
  return renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(component, props)));
}

/** The gutter's own spans: what a reader sees beside each line. */
const gutterNumbers = (html) =>
  [...html.matchAll(/react-syntax-highlighter-line-number[^>]*>([^<]*)</g)].map((match) => match[1]);

/** The file line each highlighted row says it is. */
const rowNumbers = (html) =>
  [...html.matchAll(/class="file-source-line" data-line-number="(\d+)"/g)].map((match) => match[1]);

/** A source slice's token spans, which only a registered Prism language produces. */
const hasTokens = (html) => /class="token"/.test(html);

test("markdown renders as markdown, and never as a numbered source view", () => {
  const html = render({ filePath: "/tmp/notes.md", content: "# Title\n\nsome **text**\n" });
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<strong>text<\/strong>/);
  assert.doesNotMatch(html, /react-syntax-highlighter-line-number/);
});

test("source keeps the file's line numbers, continuing from the read's offset", () => {
  // The gutter's own span, not the row's data-line-number attribute: what a reader
  // sees in the gutter is what the test asks about.
  assert.deepEqual(gutterNumbers(render({ filePath: "/tmp/a.ts", content: "const a = 1;\nconst b = 2;" })), ["1", "2"]);
  assert.deepEqual(gutterNumbers(render({ filePath: "/tmp/a.ts", content: "const a = 1;\nconst b = 2;", offset: 40 })), ["40", "41"]);

  // The highlighted rows agree with their gutter: a row is numbered by the renderer
  // that draws it, and both of them start at the read's first line.
  const sliced = render({ filePath: "/tmp/a.ts", content: "const a = 1;\nconst b = 2;\nconst c = 3;", offset: 40 });
  assert.deepEqual(rowNumbers(sliced), ["40", "41", "42"]);
  assert.deepEqual(rowNumbers(sliced), gutterNumbers(sliced));
});

test("a source slice colours itself when its language arrives, and a plain-text file never does", async () => {
  // The Prism languages load in a chunk of their own, usually after this panel
  // mounted. Zig registers nothing else in this suite, so this render is the one
  // that finds the language missing: the words are on the page, untokenised.
  assert.equal(prismLanguageReady("zig"), false, "Zig must be unregistered for this render to be the colourless one");
  const slice = { filePath: "/tmp/parser.zig", content: "var a: i32 = 1;\n" };
  const colourless = render(slice);
  assert.ok(!hasTokens(colourless), "an unregistered language draws no tokens");
  assert.ok(colourless.includes("var a: i32 = 1;"), "its words are still there");

  // The same slice, once the chunk has registered: coloured without anything else
  // being asked for.
  await loadPrismLanguage("zig");
  assert.match(render(slice), /class="token"[^>]*>var</);

  // A plain-text file has no language to wait for, so no chunk and no tokens ever.
  assert.ok(!hasTokens(render({ filePath: "/tmp/app.log", content: "INFO  started\n" })));

  // What no render here can show: the panel mounts once and the chunk arrives after
  // that, and a static render mounts a fresh memo every time. Only a live instance
  // re-rendered by the hook (a browser, or a renderer that keeps one mounted) shows
  // the memoized source element being rebuilt with the flag — hence source text.
  const sourceMemo = viewer.match(/const source = useMemo\(\s*\(\) => \([\s\S]*?\n {4}\[([^\]]+)\],\n {2}\);/);
  assert.ok(sourceMemo, "the source view is a memo of its own");
  assert.match(sourceMemo[1], /prismReady/, "readiness is one of its dependencies");
});

test("a slice of any size is highlighted source: there is no plain-text fallback", () => {
  // pi's read hands back up to 2 000 lines, which is past the 1 000-line limit
  // this panel used to carry: a long file read came back as a wall of plain text
  // with a line above it explaining why. The highlighter now takes every slice,
  // and the memo below is what keeps that affordable on a re-render.
  const body = (n) => Array.from({ length: n }, (_, i) => `const line${i} = ${i};`).join("\n");
  const html = render({ filePath: "/tmp/big.ts", content: body(2_000), offset: 21 });
  assert.match(html, /react-syntax-highlighter-line-number/);
  assert.doesNotMatch(html, /shown as plain text/);
  // Still the file's own numbering, from the read's offset.
  const numbers = rowNumbers(html);
  assert.equal(numbers.length, 2_000);
  assert.equal(numbers[0], "21");
  assert.equal(numbers[numbers.length - 1], String(21 + 2_000 - 1));
  // Nothing is dropped on the way through the highlighter.
  assert.ok(html.includes("const line1999 = 1999;"));
});

test("a delimited slice is a table, scroller included, and says where parsing starts", () => {
  const html = render({ filePath: "/tmp/a.csv", content: "alice,plain\nbob,\"two\nlines\"\n", offset: 40 });
  assert.match(html, /role="table"/);
  assert.match(html, /role="columnheader"[^>]*>#1</);
  // The gutter reads the file's lines, not the slice's: the header strip plus the
  // two records, the second of which spans lines 41 and 42.
  assert.deepEqual([...html.matchAll(/role="rowheader"[^>]*>([^<]*)</g)].map((match) => match[1]), ["40", "40", "41"]);
  // The component never scrolls itself; this box does — and it is the only scroller.
  assert.equal((html.match(/overflow:auto/g) ?? []).length, 1);
  // A slice cut inside a quoted multi-line field mis-splits for any parser: say so.
  assert.match(html, /Lines 40-42 of the file; parsing starts at line 40/);

  // A read from the top of the file has a header row and nothing to warn about.
  const top = render({ filePath: "/tmp/a.csv", content: "name,note\nalice,plain\n" });
  assert.match(top, /role="columnheader"[^>]*>name</);
  assert.doesNotMatch(top, /parsing starts at line/);
});

test("a slice with no record in it falls back to source instead of an empty table", () => {
  // DelimitedTable renders nothing for text with no record: the viewer must not
  // hand the panel a blank box.
  const html = render({ filePath: "/tmp/a.csv", content: "\n", offset: 12 });
  assert.doesNotMatch(html, /role="table"/);
  assert.match(html, /line-number[^>]*>12</);
});

test("a markdown slice offers Source, and its source is wrapped until told otherwise", () => {
  const preview = render({ filePath: "/tmp/notes.md", content: "# Title\n\nsome **text**\n" });
  // The switch is there, and Preview is the one pressed: the rendered view is still
  // what a read of a markdown file opens to.
  assert.match(preview, /aria-label="File view mode"/);
  assert.match(preview, /aria-pressed="true"[^>]*>Preview</);
  assert.match(preview, /aria-pressed="false"[^>]*>Source</);
  // A rendered preview has no lines to wrap, so no wrap key beside it.
  assert.doesNotMatch(preview, /aria-label="Disable word wrap"|aria-label="Enable word wrap"/);

  const toolCallId = "call-md-source";
  clearReadSnapshotViewChoices();
  // The mode is the panel's own state, not a prop: seeding it the way a click
  // would is the only honest way in.
  saveReadSnapshotViewChoice(toolCallId, { displayMode: "source" });
  const source = render({ filePath: "/tmp/notes.md", content: "# Title\n\nsome **text**\n", toolCallId });
  assert.doesNotMatch(source, /<h1>Title<\/h1>/);
  assert.match(source, /react-syntax-highlighter-line-number/);
  // Prose opens wrapped: the box is the panel's width, not the longest line's.
  assert.match(source, /class="file-source-view is-wrapped"/);
  assert.match(source, /width:100%/);
  assert.match(source, /white-space:pre-wrap/);
  assert.match(source, /aria-pressed="true"[^>]*aria-label="Disable word wrap"|aria-label="Disable word wrap"/);
});

test("a source slice wraps by its kind: .txt yes, .log and code no", () => {
  const wrapped = (html) => /class="file-source-view is-wrapped"/.test(html);
  assert.ok(wrapped(render({ filePath: "/tmp/notes.txt", content: "a long line\n" })));
  assert.ok(!wrapped(render({ filePath: "/tmp/app.log", content: "INFO  line\n" })));
  assert.ok(!wrapped(render({ filePath: "/tmp/a.ts", content: "const a = 1;\n" })));
  // A markdown slice opens rendered, so the kind rule shows up only in its source
  // view — the test above pins that one.
});

test("the panel's Source/Preview switch and wrap key are the file viewer's own", () => {
  // The same components the live file draws, not a copy made for a snapshot: the
  // markup the two render on their own is byte for byte what the panel draws.
  const preview = render({ filePath: "/tmp/notes.md", content: "# Title\n" });
  assert.ok(preview.includes(control(DisplayModeSwitch, {
    modes: ["source", "preview"], active: "preview", onSelect() {},
  })), "the markdown preview carries the file viewer's mode switch");

  const toolCallId = "call-shared-controls";
  clearReadSnapshotViewChoices();
  saveReadSnapshotViewChoice(toolCallId, { displayMode: "source" });
  const source = render({ filePath: "/tmp/notes.md", content: "# Title\n", toolCallId });
  clearReadSnapshotViewChoices();
  assert.ok(source.includes(control(DisplayModeSwitch, {
    modes: ["source", "preview"], active: "source", onSelect() {},
  })), "the switch is still the same one in the source view");
  // Prose opens wrapped, so this is the wrap key in its on state.
  assert.ok(source.includes(control(WrapToggleButton, { wrapLines: true, onToggle() {} })));

  // The gutter is the shared column too: the sticky cell and its width are the file
  // viewer's, so a read's slice and the live file number their lines the same way.
  assert.match(source, /class="linenumber react-syntax-highlighter-line-number"[^>]*position:sticky;left:0/);
});

test("the panel keeps its own Source and wrap choices per read card", () => {
  const toolCallId = "call-kept-choice";
  clearReadSnapshotViewChoices();
  saveReadSnapshotViewChoice(toolCallId, { displayMode: "preview", wrapLines: false });
  // A markdown slice kept as Preview by an earlier visit comes back as Preview, and
  // its source honours the wrap choice that was made, against the kind's default.
  const back = render({ filePath: "/tmp/notes.md", content: "# Title\n", toolCallId });
  assert.match(back, /aria-pressed="true"[^>]*>Preview</);
  saveReadSnapshotViewChoice(toolCallId, { displayMode: "source", wrapLines: false });
  const source = render({ filePath: "/tmp/notes.md", content: "# Title\n", toolCallId });
  assert.doesNotMatch(source, /class="file-source-view is-wrapped"/);
  assert.match(source, /aria-pressed="false"[^>]*aria-label="Enable word wrap"|aria-label="Enable word wrap"/);

  // The choice belongs to the card that opened the panel, not to the file: two cards
  // reading the same file keep two views of it.
  const other = "call-other-card";
  saveReadSnapshotViewChoice(other, { displayMode: "source" });
  saveReadSnapshotViewChoice(toolCallId, { displayMode: "preview" });
  assert.match(render({ filePath: "/tmp/notes.md", content: "# Title\n", toolCallId }), /<h1>Title<\/h1>/);
  const second = render({ filePath: "/tmp/notes.md", content: "# Title\n", toolCallId: other });
  assert.doesNotMatch(second, /<h1>Title<\/h1>/);
  assert.match(second, /class="file-source-view is-wrapped"/);
  clearReadSnapshotViewChoices();

  // The panel unmounts when another tab comes forward, so the choices live outside
  // it (lib/read-snapshot-view-state.ts), keyed by the card that opened it — the
  // renders above read them back through the card's id. What they cannot do is press
  // a key: making a choice saves it, and a static render has no clicks, so the write
  // stays source text until something drives a pointer at the switch.
  assert.match(viewer, /saveReadSnapshotViewChoice\(toolCallId,/);
});

test("the viewer holds the snapshot: it fetches nothing and never opens the live file", async () => {
  // A file that really is on disk, holding words the snapshot never had. The panel
  // shows what the model was shown and asks the server for nothing — the way to
  // prove that is to make a request answer and watch that it never comes.
  const dir = await mkdtemp(join(tmpdir(), "pi-web-read-snapshot-"));
  const filePath = join(dir, "notes.md");
  await writeFile(filePath, "What the file holds now\n");
  const requested = [];
  // Whatever a real request would do is recorded instead. The three globals are put
  // back by descriptor: under `bun test` the suite is one process and the next file
  // asks the real server.
  const restore = new Map();
  const stub = (name, value) => {
    restore.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  };
  stub("fetch", (input) => {
    requested.push(`fetch ${String(input)}`);
    return Promise.resolve(new Response("the live file", { status: 200 }));
  });
  stub("EventSource", class { constructor(url) { requested.push(`sse ${String(url)}`); } });
  stub("XMLHttpRequest", class { open(_method, url) { requested.push(`xhr ${String(url)}`); } send() {} });
  try {
    const snapshot = { filePath, content: "What the model was shown\n", toolCallId: "call-holds-snapshot" };
    const views = [
      [render(snapshot), "What the model was shown"],
      [render({ ...snapshot, filePath: join(dir, "notes.ts"), content: "const a = 1;\n" }), "const a = 1;"],
      [render({ ...snapshot, filePath: join(dir, "notes.csv"), content: "name,note\nalice,plain\n" }), "alice"],
    ];
    for (const [html, shown] of views) {
      assert.ok(html.includes(shown), "the slice the card handed over is what renders");
      assert.doesNotMatch(html, /What the file holds now/);
    }
    assert.deepEqual(requested, [], "opening a read's snapshot asks the server for nothing");
  } finally {
    for (const [name, descriptor] of restore) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
    await rm(dir, { recursive: true, force: true });
    clearReadSnapshotViewChoices();
  }
});

// What this file deliberately does not cover: how a snapshot tab is opened, named,
// closed and dropped (AppShell's readTabs / handleOpenReadSnapshot / the close-path
// fallbacks), the tab's "Read snapshot …" label (TabBar) and the read card's header
// that asks for the panel (MessageView). None of it is this component's render; it
// belongs to AppShell.side-tabs.test.mjs, TabBar.test.mjs and MessageView.test.mjs,
// where those components are driven.
