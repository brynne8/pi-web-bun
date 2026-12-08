import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const source = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
const messageSource = await readFile(new URL("./MessageView.tsx", import.meta.url), "utf8");

// tryNative: false — under Bun jiti would import MessageView.tsx natively and its
// `@/hooks/useI18n` would be a second copy of the module: the rendered part and the
// provider below would read two Context instances (docs/agents/tests.md).
const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { MessageView } = await jiti.import("./MessageView.tsx");

/**
 * Most of this file reads `ChatWindow`'s body, on purpose: the component is mounted by no
 * test here — its render runs `useAgentSession`, and it opens an event stream — and the tree
 * carries no DOM harness, so the transcript loop's own decisions are read where they sit, as
 * `AppShell.side-tabs.test.mjs` reads its handlers. Each test says below it what would show
 * the claim instead, and where the rule beside it (the pure part, the rendering part) is held.
 */

/** One module-level function of `ChatWindow.tsx`, from its name to the `}` that closes it at column 0. */
function moduleDeclaration(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} is there to read`);
  const rest = source.slice(start);
  const end = rest.search(/^\}/m);
  assert.ok(end > 0, `${name} closes at column 0`);
  return rest.slice(0, end + 1);
}

/** The fold a turn's workings sit in — module-private, so nothing here renders it. */
const groupSource = moduleDeclaration("ProcessDetailsGroup");

/** How often a rule is written in the loop: it renders a running turn and history separately. */
const paths = (pattern) => (source.match(pattern) ?? []).length;

function renderPart(message, props) {
  return renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(MessageView, { message, ...props })));
}

test("groups the leading segment when the history page starts mid-turn", () => {
  // Source text, on purpose: this is the loop's own branch, and reaching it means mounting
  // ChatWindow to watch a first page that opens inside a turn. A turn longer than the initial
  // page loses its anchor, and the old loop flattened every message before the first anchor
  // instead of grouping them.
  assert.match(source, /const hasAnchor = turnAnchors\[idx\]/);
  assert.match(source, /if \(!hasAnchor && idx !== 0\)/);
  assert.match(source, /const userIdx = hasAnchor \? idx : -1/);
  assert.match(source, /const groupStartIdx = hasAnchor \? idx : 0/);
  // The turn's own message renders once, ahead of its segments; a leading segment with no
  // anchor renders none — the page's first message is already one of the turn's workings.
  assert.match(source, /if \(hasAnchor\) rendered\.push\(\{ node: renderMessage\(userIdx\), messageIdx: userIdx \}\)/);
});

test("renders a turn as its segments, so nothing the model wrote is filed away", () => {
  // Source text, on purpose: one fold per run of thinking and tool calls, with the text between
  // them rendered in place — a mounted chat is what shows that, and the turn's words used to sit
  // inside the group. That a text part groups as a singleton and so is pushed as it came is
  // `lib/tool-call-runs.test.mjs` ("the model's own words end a run").
  assert.match(source, /const segments = splitTurnSegments\(messages, userIdx \+ 1, endIdx\)/);
  assert.match(source, /for \(const \[segmentIdx, segment\] of segments\.entries\(\)\)/);
  assert.match(source, /if \(segment\.kind === "process"\) \{/, "only a run of workings becomes a fold");
  assert.match(source, /rendered\.push\(\.\.\.mergeSegmentViews\(views, messages, t, locale, revealSegment\)\)/, "an answer segment renders directly");
  assert.match(source, /key=\{`process-group-\$\{entryIds\[groupStartIdx\] \?\? groupStartIdx\}-\$\{segmentIdx\}`\}/);
});

test("a ! command no segment covers still renders in the turn", () => {
  // Source text, on purpose: which messages no segment covers is `lib/turn-segments.test.mjs`
  // ("a ! command no segment covers renders in its own place in the turn"); what is read here is
  // that the loop renders each index that list names — a command's card vanished from the chat
  // the moment the session was read back when this loop stopped walking it.
  assert.match(source, /for \(const tailIdx of unsegmentedTurnMessages\(messages, segments, userIdx, endIdx\)\)/);
  // A settled turn's thoughts are finished, so this path hides them like the rest.
  assert.match(source, /rendered\.push\(\{ node: renderMessage\(tailIdx, \{ hideFinishedThinking: !thinkingVisible \}\), messageIdx: tailIdx \}\)/);
});

test("a group starts collapsed even when the turn wrote nothing", () => {
  // Source text, on purpose: `ProcessDetailsGroup` is module-private and ChatWindow cannot be
  // mounted, so nothing renders this fold and reads `aria-expanded="false"`. The read is sliced
  // to the component, so the rule is pinned to the fold and not to one line of React idiom that a
  // rename would move.
  // Thinking and tool calls are the workings whatever else the turn produced, so they fold the
  // same way. What used to open the last group was the worry that a turn whose only content is a
  // failure would show nothing at all — that failure now renders below the group, so nothing is
  // hidden by the fold (#906).
  assert.match(groupSource, /const \[expanded, setExpanded\] = useState\(false\)/);
  // Folded means its contents are not in the page at all, which is why the failure and the
  // footer below it are the loop's business and not this component's.
  assert.match(groupSource, /\{\(expanded \|\| reveal\) && \(/);
});

test("a turn's failure renders below the fold, not inside it", () => {
  // Source text, on purpose: the loop pulls the notice out to the turn's end, where the footer
  // already is (#906); only a mounted chat shows where it lands. What a part does *not* print is
  // rendered in `MessageView.test.mjs` ("a part of a turn shows no failure notice, because the
  // turn shows it once"), which is why this file stopped reading MessageView for it.
  assert.match(
    source,
    /key=\{`turn-notice-\$\{entryIds\[groupStartIdx\] \?\? groupStartIdx\}`[\s\S]{0,160}<AssistantNotice\s+message=\{notice\}/,
  );
  // Only a run the output limit cut off, with no answer anywhere in the turn and the session's
  // tail still where it stopped, offers to compact. Its parts are held where they live —
  // `turnHasAnswer` by `lib/turn-segments.test.mjs`, `isAssistantTruncated` by
  // `lib/message-display.test.mjs` (`hasAssistantAnswer` is called by no test) — and the
  // composition, which needs the turn's range and the run's state, is the loop's.
  assert.match(
    source,
    /const canRecover = !answered && isAssistantTruncated\(notice\) && !hasAssistantAnswer\(notice\)\s*&& endIdx === messages\.length && !isStreaming;/,
  );
});

test("a part shows the turn's model label once, on the turn's last part", () => {
  // The label used to render for every part of the same entry, because a part carries the
  // whole message's provider: a turn with two answer runs printed "test / E2E Model" twice,
  // which is the same repeated metadata the footer was introduced to end.
  const message = {
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [{ type: "text", text: "A sentence of the turn's answer." }],
  };
  const label = "anthropic/claude-test";
  // A whole message is its own turn and says who answered it.
  assert.match(renderPart(message, {}), new RegExp(label));
  // A part of a segmented turn does not, until the last one, which carries it for the turn.
  assert.doesNotMatch(renderPart(message, { isTurnPart: true }), new RegExp(label));
  const tail = renderPart(message, { isTurnPart: true, isTurnTail: true });
  assert.equal((tail.match(new RegExp(label, "g")) ?? []).length, 1, "once, on the turn's last part");

  // Source text, on purpose: which part is the turn's last is the loop's arithmetic over its
  // segments, and no render shows it — the label itself does, above.
  assert.match(source, /isTurnTail: segmentIdx === lastSegmentIdx && partIdx === lastPartIdx/);
});

test("a running turn prints no token counts under its parts", () => {
  // Source text, on purpose: which parts the live tail marks as parts is the loop's, and the
  // numbers they suppress are rendered away in `MessageView.test.mjs` ("no part of a segmented
  // turn shows the turn's footer"). While the run was going, each stored entry printed its own
  // "… in · … out" row, and every one of them vanished the moment the run ended and folded. The
  // numbers describe the turn, so they come with the turn's footer and not before it exists.
  assert.match(source, /rendered\.push\(\{ node: renderMessage\(item\.index, \{ isTurnPart: true \}\), messageIdx: item\.index \}\)/);
});

test("a running turn folds each step as the next one starts", () => {
  // Source text, on purpose: the live tail is the loop's other path, and it ends only when the
  // run does. That the plan it walks lists every segment of a message several segments start on
  // is `lib/turn-segments.test.mjs` ("every segment of a running message renders, even when
  // several start on it"). The live tail used to render every part raw until the run
  // settled, so a long tool loop kept every step on screen. It folds the way history does now,
  // except that the step in progress stays open.
  assert.match(source, /const isLiveTail = \(sessionBusy \|\| isStreaming\) && endIdx === messages\.length && userIdx === lastAnchorIdx/);
  assert.match(source, /for \(const item of planTurnRender\(liveSegments, groupStartIdx, endIdx\)\)/);
  assert.match(source, /if \(segment\.kind === "process" && liveSegmentIdx !== lastLiveSegmentIdx\)/);
});

test("a group keeps its open or closed state across a turn's updates", () => {
  // Source text, on purpose: React keeps a component's state when its key stands, which is
  // reconciliation and needs a mounted chat. Nothing about a group's key depends on the turn's
  // answer — the entry it started at and its index among the turn's segments, and nothing else —
  // and both render paths key it the same way, so a group opened by hand stays open as the turn
  // is written and as it settles into history.
  assert.equal(paths(/key=\{`process-group-\$\{entryIds\[groupStartIdx\] \?\? groupStartIdx\}-\$\{liveSegmentIdx\}`\}/g), 1, "the running turn's groups");
  assert.equal(paths(/key=\{`process-group-\$\{entryIds\[groupStartIdx\] \?\? groupStartIdx\}-\$\{segmentIdx\}`\}/g), 1, "history's groups");
});

test("keeps a part's blocks under the indices they were stored at", () => {
  // Source text, on purpose: the index reaches the page only through the request an expanded
  // thinking block makes (a click, which no unit test here fires), and its keys are React keys.
  // That a segment's range is in stored block indices is `lib/turn-segments.test.mjs` ("a range
  // is in stored block indices, so a deferred thinking keeps its own"). A turn renders as slices
  // of stored messages, and deferred thinking is loaded by its stored index: a slice that
  // reported its own offsets would fetch the wrong block.
  assert.match(source, /blockIndexOffset: part\.start/);
  assert.match(messageSource, /originalIndex: index \+ \(blockIndexOffset \?\? 0\)/);
});

test("passes a grouped turn's MessageViews the same copies on every render (#1005)", () => {
  // Source text, on purpose: the cache's life is one `useMemo` in the component body, and what it
  // buys is `lib/turn-views.test.mjs` ("the same range of the same message is the same object every
  // render"). Fresh copies per render re-ran every visible part's markdown on each chat update,
  // e.g. on every key typed into an extension's custom panel.
  assert.match(source, /const turnPartCache = useMemo<TurnPartCache>\(\(\) => new WeakMap\(\), \[\]\)/);
  assert.match(source, /getTurnPart\(turnPartCache, stored, part\.start, part\.end\)/);
});

test("a group's contents are not the turn's scroll target", () => {
  // Source text, on purpose: which element a jump scrolls to is measured by the browser; what is
  // read here is which part asks for the ref. Both render paths give it to an answer only: the
  // minimap and the jump-to-message refs belong on the answer, and a collapsed group holds the
  // workings, which the user cannot see at that moment.
  assert.equal(paths(/attachRef: segment\.kind === "answer"/g), 2, "the running turn's path and history's");
});

test("skips custom messages without display and counts them nowhere (#1043)", () => {
  // Source text, on purpose: the guard sits in the loop's own `renderMessage`, which no test
  // mounts. That a custom message without `display` is hidden is `lib/message-display.test.mjs`
  // ("hides custom messages without display, as pi's TUI does"), and that it counts nowhere in a
  // turn is `lib/turn-segments.test.mjs` ("a custom message kept for the model alone appears
  // nowhere and counts nowhere"); the side chat's boundary line is taken first, so a
  // hidden-by-display message never becomes a divider.
  // pi's TUI never renders them; one card per idle session restart flooded the chat.
  assert.match(source, /const msg = options\.messageOverride \?\? messages\[idx\];\s*if \(msg\.role === "custom" && msg\.customType === SIDE_BOUNDARY_MESSAGE_TYPE\) return <SideChatDivider key="side-chat-divider" \/>;\s*if \(isHiddenCustomMessage\(msg\)\) return null;/);
});

test("a turn's footer is the turn's, rendered once where the turn ends", () => {
  // Source text, on purpose: where in the turn the loop puts the footer is the loop's, and only a
  // mounted chat shows the place. What a footer and a part render is `MessageView.test.mjs` ("no
  // part of a segmented turn shows the turn's footer", "the turn's footer collects its copy, its
  // files and its numbers"), which is why this file stopped reading MessageView for it. Copy, the
  // changed-file list and the token counts belong to the turn; attached to a part they repeated —
  // pi-web saves one assistant entry per tool call — and landed under a sentence in the middle
  // whenever the turn ended on thinking or a tool call, as it does when the user stops a run
  // mid-thinking. So no part shows them, and `TurnFooter` renders after the last segment.
  assert.equal(paths(/isTurnPart: true/g), 3, "every part, in the running turn's path and in history's");
  assert.match(
    source,
    /<TurnFooter\n\s+key=\{`turn-footer-\$\{entryIds\[groupStartIdx\] \?\? groupStartIdx\}`\}/,
  );
  // The numbers are the turn's: every request the tool loop made, summed, which is
  // `lib/turn-usage.test.mjs`; the loop hands them over once, for the whole range.
  assert.match(source, /const turnUsage = getTurnUsage\(messages, userIdx, endIdx\)/);
});

test("the turn's time is the turn's too, not one stamp walking down its parts", () => {
  // Source text, on purpose: the loop gathers the one timestamp that means something across the
  // turn's entries and puts it on the footer. While the run went on, the entry that had just
  // finished showed a timestamp and lost it as soon as the next entry arrived: a clock ticking
  // down the turn, then nothing once it folded. That a part shows no time and a whole message
  // shows its own is rendered in `MessageView.test.mjs` ("no part of a segmented turn shows the
  // turn's footer").
  assert.match(source, /turnTimestamp = turnMessage\.timestamp \?\? turnTimestamp;/);
  assert.match(source, /timestamp=\{turnTimestamp\}/);
});

test("a process group sits in the same vertical rhythm as a message", () => {
  // Source text, on purpose: this is the gap a reader sees between two rows, which only layout
  // measures, and this branch adds no browser check (docs/agents/tests.md § e2e). The group
  // carried 14 against the message's 16, and collapsed it holds only its own button, so no child
  // margin reaches through to even it out: the gap above it read larger than the one below, like
  // a stray blank line. The ref is the element the fold measures, so it is on that same div and
  // not inside it.
  assert.match(source, /<div ref=\{attachFolding\} style=\{\{ marginBottom: 16 \}\}>/);
  assert.match(messageSource, /marginBottom: 16 }}\n\s+onMouseEnter/);
});

test("the memoized MessageView notices a part that gained or lost the turn", () => {
  // The `isTurnPart` half of this claim is gone rather than kept: `MessageView.test.mjs`
  // ("updates a reused message when it gains or loses its place in a turn") calls
  // `MessageView.compare` with that prop, so reading its line here checked the rule twice.
  // Source text, on purpose: a memo's comparator runs on a re-render, which
  // `renderToStaticMarkup` never does — only a call of `compare` itself sees it, and that call
  // belongs to `MessageView.test.mjs`, which does not yet pass a `blockIndexOffset`. Until it
  // does, this is the only thing holding the rule.
  // A turn's parts are cached copies: a message copy is the same object whether or not it belongs
  // to a segmented turn, so a comparator that ignores these props keeps the footer painted, or
  // missing, from the previous layout.
  assert.match(messageSource, /&& prev\.blockIndexOffset === next\.blockIndexOffset/);
});

test("rebuilds the transcript only when its own data changes", () => {
  // Source text, on purpose: what a memo recomputes is a render-count question, and mounting this
  // component is the only other way to see it. AppShell re-renders the chat on each session stat
  // and context update, which used to rebuild the whole transcript: every turn re-segmented, every
  // turn's written files re-listed and every turn's words re-joined, while the message array
  // itself had not changed. That the window counts messages rather than entries is
  // `lib/chat-lazy-load.test.mjs` ("the window counts messages, not the entries a turn renders
  // as"), which is why this file stopped reading the loop for `getVisibleEntryStart`.
  assert.match(source, /const transcript = useMemo\(\(\) => \{/);
  assert.match(source, /\{transcript\}/);
  // The dependency list is the promise. The window's own slice is part of the build, so a window
  // that grows rebuilds it; a provider-catalog refresh reaches the chat as a prop and is not the
  // transcript's data, so it must not.
  const memoStart = source.indexOf("const transcript = useMemo(() => {");
  const depsStart = source.indexOf("\n  }, [", memoStart);
  const depsEnd = source.indexOf("\n  ]);", depsStart);
  assert.ok(memoStart !== -1 && depsStart > memoStart && depsEnd > depsStart, "the build's dependency list is there to read");
  const deps = source.slice(depsStart, depsEnd);
  for (const own of ["messages", "entryIds", "visibleCount", "turnAnchors", "thinkingVisible", "turnPartCache"]) {
    assert.match(deps, new RegExp(`\\b${own}\\b`), `a change to ${own} rebuilds the transcript`);
  }
  assert.doesNotMatch(deps, /\bmodelsRefreshKey\b/, "a model list refresh is not the transcript's data");
});

test("joins a turn's copy text when the footer's Copy reads it", () => {
  // Source text, on purpose: `lazyTurnCopyText` is module-private and the footer's own Copy is
  // `MessageView.test.mjs` ("the turn's footer collects its copy, its files and its numbers");
  // what is read here is which blocks become the turn's text, and that the footer gets them. A
  // turn's words can be tens of kilobytes, so they are joined when read rather than per render.
  assert.match(source, /const turnTextBlocks = turnContent\.filter\(\(block\): block is TextContent => block\.type === "text"\);/);
  assert.match(source, /const turnCopyText = turnTextBlocks\.length > 0 \? lazyTurnCopyText\(turnTextBlocks\) : undefined;/);
  assert.match(source, /text=\{turnCopyText\}/);
});
