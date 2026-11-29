import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true, tryNative: false,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { ReadSnapshotViewer } = await jiti.import("./ReadSnapshotViewer.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
// The size limit is the file viewer's own: a test with its own number would drift
// from the one the component reads.
const { SOURCE_HIGHLIGHT_MAX_LINES } = await jiti.import("./FileViewer.tsx");
const {
  clearReadSnapshotViewChoices,
  saveReadSnapshotViewChoice,
} = await jiti.import("@/lib/read-snapshot-view-state");

const viewer = await readFile(new URL("./ReadSnapshotViewer.tsx", import.meta.url), "utf8");
const appShell = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const messageView = await readFile(new URL("./MessageView.tsx", import.meta.url), "utf8");
const tabBar = await readFile(new URL("./TabBar.tsx", import.meta.url), "utf8");

function render(props) {
  return renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(ReadSnapshotViewer, props)),
  );
}

test("markdown renders as markdown, and never as a numbered source view", () => {
  const html = render({ filePath: "/tmp/notes.md", content: "# Title\n\nsome **text**\n" });
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<strong>text<\/strong>/);
  assert.doesNotMatch(html, /react-syntax-highlighter-line-number/);
});

test("source keeps the file's line numbers, continuing from the read's offset", () => {
  // The gutter's own span, not the row's data-line-number attribute: what a reader
  // sees in the gutter is what the test asks about.
  const numbers = (html) => [...html.matchAll(/react-syntax-highlighter-line-number[^>]*>([^<]*)</g)].map((match) => match[1]);
  assert.deepEqual(numbers(render({ filePath: "/tmp/a.ts", content: "const a = 1;\nconst b = 2;" })), ["1", "2"]);
  assert.deepEqual(numbers(render({ filePath: "/tmp/a.ts", content: "const a = 1;\nconst b = 2;", offset: 40 })), ["40", "41"]);
});

test("a source slice colours itself when the languages arrive, without re-opening the read", () => {
  // The Prism languages load in a chunk of their own, usually after this panel
  // mounted, so the first render is untokenised on purpose. What colours it
  // afterwards is the hook's answer: the memo holds the element, so a memo that
  // never sees readiness keeps the untokenised one for the life of the tab, and
  // the slice stays colourless until its card is opened again.
  assert.match(viewer, /const prismReady = usePrismLanguages\(/);
  assert.match(viewer, /language === "text" \|\| !prismReady \? "plaintext" : language/);
  const sourceMemo = viewer.match(/const source = useMemo\(\s*\(\) => \([\s\S]*?\n {4}\[([^\]]+)\],\n {2}\);/);
  assert.ok(sourceMemo, "the source view is a memo of its own");
  assert.match(sourceMemo[1], /prismReady/, "readiness is one of its dependencies");
});

test("past the file viewer's limit a big slice is plain text, still numbered, and says so", () => {
  const body = (n) => Array.from({ length: n }, (_, i) => `const line${i} = ${i};`).join("\n");

  // The limit reads "more than", exactly as FileViewer's own check, so a slice of
  // the largest allowed size still gets its colours.
  const atLimit = render({ filePath: "/tmp/big.ts", content: body(SOURCE_HIGHLIGHT_MAX_LINES), offset: 21 });
  assert.match(atLimit, /react-syntax-highlighter-line-number/);
  assert.doesNotMatch(atLimit, /shown as plain text/);

  const over = render({ filePath: "/tmp/big.ts", content: body(SOURCE_HIGHLIGHT_MAX_LINES + 1), offset: 21 });
  assert.doesNotMatch(over, /react-syntax-highlighter/);
  assert.match(over, new RegExp(`More than ${SOURCE_HIGHLIGHT_MAX_LINES} lines: shown as plain text`));
  // Plain, but still the file's own lines: the gutter runs the slice's whole span,
  // so a reader can still name the line to go back to.
  const numbers = [...over.matchAll(/data-line-number="(\d+)"/g)].map((match) => match[1]);
  assert.equal(numbers.length, SOURCE_HIGHLIGHT_MAX_LINES + 1);
  assert.equal(numbers[0], "21");
  assert.equal(numbers[numbers.length - 1], String(21 + SOURCE_HIGHLIGHT_MAX_LINES));
  // Nothing is dropped on the way to the fallback.
  assert.ok(over.includes(`const line${SOURCE_HIGHLIGHT_MAX_LINES} = ${SOURCE_HIGHLIGHT_MAX_LINES};`));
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
  clearReadSnapshotViewChoices();

  // The panel unmounts when another tab comes forward, so the choices live outside
  // it (lib/read-snapshot-view-state.ts), keyed by the card that opened it.
  assert.match(viewer, /readSnapshotViewChoice\(toolCallId\)/);
  assert.match(viewer, /saveReadSnapshotViewChoice\(toolCallId,/);
  assert.match(appShell, /<ReadSnapshotViewer[\s\S]*?toolCallId=\{activeReadTab\.toolCallId\}/);
  // The file line each row is stays the file's own even in the highlighted rows.
  assert.match(viewer, /<SourceCodeRenderer \{\.\.\.rendererProps\} wrapLines=\{wrapLines\} firstLine=\{firstLine\} \/>/);
});

test("the viewer holds the snapshot: it fetches nothing and never opens the live file", () => {
  assert.doesNotMatch(viewer, /fetch\(|XMLHttpRequest|\/api\/|EventSource|useSWR/);
  assert.doesNotMatch(viewer, /<FileViewer[\s/]/);
  // The shared controls and the shared source renderer on top of the styling: the
  // snapshot's own content is what renders, in the file viewer's own gutter.
  assert.match(viewer, /import \{\s*DisplayModeSwitch,[\s\S]*?SourceCodeRenderer,[\s\S]*?fileViewerDarkTheme,\s*\} from "\.\/FileViewer"/);
  assert.match(viewer, /startingLineNumber=\{firstLine\}/);
});

test("the tab reaches the panel through the same machinery as file, terminal and sub-agent tabs", () => {
  assert.match(tabBar, /kind\?: "terminal" \| "agent" \| "side" \| "read-snapshot" \| "turn-changes" \| "bg-tasks" \| "bg-output"/);
  assert.match(tabBar, /tab\.kind === "read-snapshot" \? t\("readPanel\.tabLabel", \{ name: tab\.label \}\)/);

  assert.match(appShell, /const \[readTabs, setReadTabs\] = useState<\{ toolCallId: string; snapshot: ReadSnapshot \}\[\]\>\(\[\]\)/);
  assert.match(appShell, /const handleOpenReadSnapshot = useCallback\(\(toolCallId: string, snapshot: ReadSnapshot\) => \{/);
  assert.match(appShell, /setActiveFileTabId\(`read:\$\{toolCallId\}`\)/);
  assert.match(appShell, /kind: "read-snapshot" as const/);
  assert.match(appShell, /const activeReadTab = readTabs\.find\(\(tab\) => `read:\$\{tab\.toolCallId\}` === activeFileTabId\)/);
  assert.match(appShell, /<ReadSnapshotViewer[\s\S]*?filePath=\{activeReadTab\.snapshot\.filePath\}[\s\S]*?content=\{activeReadTab\.snapshot\.content\}[\s\S]*?offset=\{activeReadTab\.snapshot\.offset\}/);
  // One tab per call: re-opening a call replaces its tab's snapshot rather than adding a tab.
  assert.match(appShell, /prev\.some\(\(tab\) => tab\.toolCallId === toolCallId\)[\s\S]{0,120}prev\.map\(\(tab\) => tab\.toolCallId === toolCallId \? \{ \.\.\.tab, snapshot \} : tab/);
  // Closing one falls back to another tab of any kind; see the next test for what
  // that fallback ends on, and for why closing tabs never folds the panel.
  assert.match(appShell, /if \(tabId\.startsWith\("read:"\)\) \{/);
  assert.match(appShell, /lastAgentTabId\(agentTabs\) \?\? lastReadTabId\(readTabs\)/);
  // The "no file open" placeholder must not show behind an active snapshot tab.
  assert.match(appShell, /&& !activeAgentTab && !activeReadTab && !activeBgTasksTab && !activeBgOutputTab && !activeTurnFileTab \? \(/);
  // A snapshot came from this project's chat: a project switch drops them, unparked.
  // The agent tabs in the same path keep only the side tabs, which belong to their
  // main session rather than to the project (upstream #1512).
  assert.match(appShell, /setAgentTabs\(\(tabs\) => tabs\.filter\(\(tab\) => tab\.side\)\);[\s\S]{0,400}setReadTabs\(\[\]\);/);
  assert.match(appShell, /activeFileTabId\.startsWith\("agent:"\) \|\| activeFileTabId\.startsWith\("read:"\) \|\| activeFileTabId\.startsWith\("turn:"\)\)/);
  // It is a snapshot of a read, so no viewer state, watcher or path is involved:
  // FileViewer keeps the live-file tabs to itself.
  assert.equal((appShell.match(/<FileViewer/g) ?? []).length, 1);
  assert.match(appShell, /onOpenReadSnapshot=\{handleOpenReadSnapshot\}/);
});

test("a turn's changed files join the panel's kinds the same way", () => {
  // One tab per file per turn, opened from a chip in that turn's footer, holding
  // the turn's own diff for that file rather than reading the file: the same
  // machinery as a read's snapshot, which is what keeps it out of the file tabs.
  assert.match(tabBar, /"turn-changes"/);
  assert.match(appShell, /const \[turnFileTabs, setTurnFileTabs\] = useState<TurnFileTab\[\]>\(\[\]\)/);
  assert.match(appShell, /kind: "turn-changes" as const/);
  assert.match(appShell, /const handleOpenTurnChanges = useCallback\(\(next: \{ id: string; filePath: string; diffs: SplitDiffFile\[\]; content\?: string \}\) => \{/);
  assert.match(appShell, /setActiveFileTabId\(next\.id\)/);
  assert.match(appShell, /const activeTurnFileTab = turnFileTabs\.find\(\(tab\) => tab\.id === activeFileTabId\)/);
  assert.match(appShell, /<TurnFileChangesViewer[\s\S]*?file=\{\{ filePath: activeTurnFileTab\.filePath/);
  // A tab per file, so two turns that changed the same file are two tabs.
  assert.match(appShell, /label: getFileName\(tab\.filePath\) \|\| tab\.filePath/);
  // Closing one falls back through every kind, as a read's does.
  assert.match(appShell, /if \(tabId\.startsWith\("turn:"\)\) \{/);
  assert.match(appShell, /lastReadTabId\(readTabs\) \?\? lastBgOutputTabId\(bgOutputTabs\) \?\? "bg-tasks"/);
  // A turn's tab is as transient as a read's: it came from this session's chat.
  assert.match(appShell, /setTurnFileTabs\(\[\]\);/);
  // No file is read for it, so FileViewer is not involved.
  assert.equal((appShell.match(/<FileViewer/g) ?? []).length, 1);
});

test("closing tabs never folds the rail: it always holds the activity view", () => {
  // The rail's first tab is the activity view and it is not closable, so closing the
  // last file, terminal, sub-agent or snapshot tab leaves something shown. Folding
  // then hid a panel that had a tab in it, and the hide control became the only way
  // to see what the rail was opened for. So the close paths only pick the next tab.
  const closers = appShell.slice(
    appShell.indexOf("const handleTerminalClosed"),
    appShell.indexOf("const handleViewFullHistory"),
  );
  assert.ok(closers.length > 1000, "the tab-close paths were found");
  assert.doesNotMatch(closers, /setRightPanelOpen\(/, "closing a tab never folds the panel");
  // Each of the five paths ends on the activity view instead of on nothing.
  assert.equal((closers.match(/\?\? "bg-tasks"/g) ?? []).length, 6, "every close path falls back to the activity view");
  // The hide control is still what folds it.
  assert.match(appShell, /onClick=\{\(\) => setRightPanelOpen\(false\)\}[\s\S]{0,200}title=\{translate\("files\.hidePanel"\)\}/);
});

test("a read card opens the panel from its header and keeps its body only as the fallback", () => {
  assert.match(messageView, /onOpenReadSnapshot\?: \(toolCallId: string, snapshot: ReadSnapshot\) => void/);
  // The decision is the lib's, so the card has one job: ask for the panel.
  assert.match(messageView, /readSnapshotOfCall\(\{[\s\S]*?toolName: block\.toolName,[\s\S]*?resultText,[\s\S]*?isError,[\s\S]*?hasImages: resultImages\.length > 0,[\s\S]*?streamingInput: isStreamingInput,/);
  assert.match(messageView, /onClick=\{readSnapshot \? \(\) => onOpenReadSnapshot\?\.\(block\.toolCallId, readSnapshot\) : toggleExpanded\}/);
  // No snapshot: the chevron and the expandable body are exactly as they were.
  assert.match(messageView, /const showBody = readSnapshot === null && expanded;/);
  assert.match(messageView, /\{readSnapshot \? \(\s*\/\/ The panel's own outline[\s\S]*?<\/svg>\s*\) : \(\s*<svg width="10" height="10"[\s\S]*?transform: expanded \? "rotate\(180deg\)"/);
  // Only the card's own body: a custom message and a compaction summary still
  // fold from their headers with their own `expanded`.
  const card = messageView.slice(
    messageView.indexOf("function ToolCallBlock("),
    messageView.indexOf("interface ResultDiff {"),
  );
  assert.notEqual(messageView.indexOf("function ToolCallBlock("), -1);
  assert.ok(card.length > 1000);
  assert.doesNotMatch(card, /\{expanded && /);
  // The five body branches, plus the result footer a `!` command's truncated output
  // carries: it sits under the result, so it follows the body and not the fold either.
  assert.equal((card.match(/\{showBody && /g) ?? []).length, 6);
  // Result images stay put: an image read keeps the card that shows it.
  assert.match(messageView, /\{resultImages\.length > 0 && <ResultImages images=\{resultImages\} isError=\{isError\} \/>\}/);
});
