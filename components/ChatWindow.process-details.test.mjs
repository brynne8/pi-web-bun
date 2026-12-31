import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
const messageSource = await readFile(new URL("./MessageView.tsx", import.meta.url), "utf8");

test("groups the leading segment when the history page starts mid-turn", () => {
  // A turn longer than the initial page loses its anchor, and the old loop
  // flattened every message before the first anchor instead of grouping them.
  assert.match(source, /const hasAnchor = isAnchor\(idx\)/);
  assert.match(source, /if \(!hasAnchor && \(idx !== 0 \|\| idx === sideHistory\.boundaryIndex\)\)/);
  assert.match(source, /const userIdx = hasAnchor \? idx : -1/);
  assert.match(source, /const groupStartIdx = hasAnchor \? idx : 0/);
  // The rendered list is entries that remember the message they came from, so the window
  // below can count messages rather than entries.
  assert.match(source, /if \(hasAnchor\) rendered\.push\(\{ node: renderMessage\(userIdx\), messageIdx: userIdx \}\)/);
});

test("renders a turn as its segments, so nothing the model wrote is filed away", () => {
  // One fold per run of thinking and tool calls, with the text between them
  // rendered in place: the turn's words used to sit inside the group.
  assert.match(source, /const segments = splitTurnSegments\(messages, userIdx \+ 1, endIdx, isPinnedTool, isPinnedCustomType\)/);
  assert.match(source, /for \(const \[segmentIdx, segment\] of segments\.entries\(\)\)/);
  assert.match(source, /if \(segment\.kind === "process"\) \{/);
  // An answer segment's views render directly: mergeSegmentViews is the identity for
  // them, because a part holding text or an image carries no tool family and every
  // one of its views comes back a singleton, in order.
  assert.match(source, /rendered\.push\(\.\.\.mergeSegmentViews\(views, messages, toolResultsMap, toolClocks, t, locale, revealSegment\)\)/, "an answer segment renders directly");
  assert.match(source, /key=\{`process-group-\$\{entryIds\[groupStartIdx\] \?\? groupStartIdx\}-\$\{segmentIdx\}`\}/);
});

test("a ! command no segment covers still renders in the turn", () => {
  // Upstream renders a turn that has no reply at all, and the messages past its last
  // reply, in place. The segment rewrite dropped both branches, so a command's card
  // vanished the moment the session was read back: a session whose only entry is one
  // showed an empty chat, and every command run after a reply disappeared on reload.
  assert.match(source, /for \(const tailIdx of unsegmentedTurnMessages\(messages, segments, userIdx, endIdx\)\)/);
  // A settled turn's thoughts are finished, so this path hides them like the rest.
  assert.match(source, /rendered\.push\(\{ node: renderMessage\(tailIdx, \{ hideFinishedThinking: !thinkingVisible \}\), messageIdx: tailIdx \}\)/);
});

test("a group starts collapsed even when the turn wrote nothing", () => {
  // Thinking and tool calls are the workings whatever else the turn produced, so
  // they fold the same way. What used to open the last group was the worry that a
  // turn whose only content is a failure would show nothing at all — that failure
  // now renders below the group, so nothing is hidden by the fold (#906).
  assert.match(source, /const \[expanded, setExpanded\] = useState\(false\)/);
});

test("a turn's failure renders below the fold, not inside it", () => {
  // pi records the provider error or the output limit on the response that ended
  // the run, which sits inside the last group. Collapsing that group would hide the
  // one thing the user needs to read, so ChatWindow pulls the notice out to the
  // turn's end, where the footer already is (#906).
  assert.match(source, /let noticeMessage: AssistantMessage \| undefined;/);
  assert.match(source, /<AssistantNotice/);
  assert.match(source, /key=\{`turn-notice-\$\{entryIds\[groupStartIdx\] \?\? groupStartIdx\}`\}/);
  // Only a run the output limit cut off, with no answer anywhere in the turn and the
  // session's tail still where it stopped, offers to compact.
  assert.match(source, /const canRecover = !answered && isAssistantTruncated\(notice\) && !hasAssistantAnswer\(notice\)/);
  assert.match(source, /&& endIdx === messages\.length && !isStreaming;/);
  // A part never renders the notice itself, or it would print inside the group as well.
  assert.match(messageSource, /\{!isTurnPart && \(providerError \|\| truncated\) && \(/);
});

test("a part shows the turn's model label once, on the turn's last part", () => {
  // The label used to render for every part of the same entry, because a part carries the
  // whole message's provider: a turn with two answer runs printed "test / E2E Model" twice,
  // which is the same repeated metadata the footer was introduced to end.
  assert.match(messageSource, /\{\(!isTurnPart \|\| isTurnTail\) && \(/);
  assert.match(source, /isTurnTail: segmentIdx === lastSegmentIdx && partIdx === lastPartIdx/);
  assert.match(source, /const lastSegmentIdx = segments\.length - 1/);
});

test("a running turn prints no token counts under its parts", () => {
  // While the run was going, each stored entry printed its own "… in · … out" row,
  // and every one of them vanished the moment the run ended and folded. The numbers
  // describe the turn, so they come with the turn's footer and not before it exists.
  assert.match(source, /rendered\.push\(\{ node: renderMessage\(item\.index, \{ isTurnPart: true \}\), messageIdx: item\.index \}\)/);
});

test("a running turn folds each step as the next one starts", () => {
  // The live tail used to render every part raw until the run settled, so a long
  // tool loop kept every step on screen. It folds the same way history does now,
  // except that the step in progress stays open.
  assert.match(source, /const isLiveTail = \(sessionBusy \|\| isStreaming\) && endIdx === messages\.length && userIdx === lastAnchorIdx/);
  assert.match(source, /const liveSegments = splitTurnSegments\(messages, userIdx \+ 1, endIdx, isPinnedTool, isPinnedCustomType\)/);
  assert.match(source, /for \(const item of planTurnRender\(liveSegments, groupStartIdx, endIdx\)\)/);
  assert.match(source, /if \(segment\.kind === "process" && liveSegmentIdx !== lastLiveSegmentIdx\)/);
  assert.match(source, /const lastLiveSegmentIdx = liveSegments\.length - 1/);
});

test("a group keeps its open or closed state across a turn's updates", () => {
  // Nothing about a group's default depends on the turn's answer any more, so
  // re-keying it would close a group the user had opened by hand on every update.
  assert.match(source, /<ProcessDetailsGroup\s+messageCount=/);
});

test("keeps a part's blocks under the indices they were stored at", () => {
  // A turn renders as slices of stored messages, and deferred thinking is loaded
  // by its stored index: a slice that reported its own offsets would fetch the
  // wrong block.
  assert.match(source, /blockIndexOffset: part\.start/);
  assert.match(messageSource, /originalIndex: index \+ \(blockIndexOffset \?\? 0\)/);
});

test("passes a grouped turn's MessageViews the same copies on every render (#1005)", () => {
  // Fresh copies per render re-ran every visible part's markdown on each chat
  // update, e.g. on every key typed into an extension's custom panel.
  assert.match(source, /const turnPartCache = useMemo<TurnPartCache>\(\(\) => new WeakMap\(\), \[\]\)/);
  // The file list and the numbers are the turn's, computed once per turn: the
  // footer is one element at the turn's end, not a prop on each part.
  assert.match(source, /getTurnPart\(turnPartCache, stored, part\.start, part\.end\)/);
});

test("a group's contents are not the turn's scroll target", () => {
  // The minimap and the jump-to-message refs belong on what stays on screen — the
  // turn's words and a pinned card — never on a collapsed group, whose
  // workings the user cannot see at that moment.
  assert.equal(source.match(/attachRef: segment\.kind !== "process"/g)?.length, 2, "the running turn's path and history's");
});

test("a merged run's header is a call's card, drawn in the run's own state", () => {
  // `app/new_design.css` replaces a call's raw tinted box with the console's log row by the
  // one hook `[data-tool-state]`. A run's header is a card of the same kind and had no such
  // attribute, so it fell back to the plain box and a stretch of `bash ×4` read as the tinted
  // card the sheet exists to replace (#2064 brought the attribute into the sheet).
  const css = readFileSync(new URL("../app/new_design.css", import.meta.url), "utf8");
  assert.match(css, /\.chat-content \[data-tool-state\] \{/);
  assert.match(source, /data-tool-state=\{state\}/);
  assert.match(source, /className="tool-call-name"[^>]*>\{toolName\}/);
  assert.match(css, /\[data-tool-state\] \.tool-call-name::before/);
  // The state is the run's own: a failed member colours it, a member still running keeps it
  // neutral, and a part pi never ran keeps the done look its own cards have.
  assert.match(source, /state=\{runToolState\(calls, toolResults, toolClocks, group\.items\.some\(\(entry\) => entry\.callsNotRun === true\)\)\}/);
});

test("a pinned call is never merged into a run of its neighbours", () => {
  // Source text, on purpose: which calls merge at all is `lib/tool-call-runs.test.mjs`; what is
  // read here is this page refusing a run for a part that holds a pinned call, since a card
  // folded into `tool ×3` is the one thing on the turn the reader would not find.
  assert.match(
    source,
    /if \(blocks\.some\(\(block\) => block\.type === "toolCall" && isPinnedTool\(block\.toolName\)\)\) return \{ family: null, callCount: calls\.length, calls \}/,
  );
});

test("skips custom messages without display and counts them nowhere (#1043)", () => {
  // pi's TUI never renders them; one card per idle session restart flooded the chat.
  assert.match(source, /const msg = options\.messageOverride \?\? messages\[idx\];\s*if \(msg\.role === "custom" && msg\.customType === SIDE_BOUNDARY_MESSAGE_TYPE\) \{[\s\S]*?<SideChatDivider[\s\S]*?\}\s*if \(isHiddenMessage\(msg\)\) return null;/);
});

test("a turn's footer is the turn's, rendered once where the turn ends", () => {
  // Copy, the changed-file list and the token counts belong to the turn. Attached to
  // a part they repeated — pi-web saves one assistant entry per tool call — and they
  // landed under a sentence in the middle whenever the turn ended on thinking or a
  // tool call, as it does when the user stops a run mid-thinking. So no part shows
  // them, and `TurnFooter` renders after the last segment.
  assert.match(source, /isTurnPart: true,/);
  assert.match(source, /<TurnFooter/);
  assert.match(source, /key=\{`turn-footer-\$\{entryIds\[groupStartIdx\] \?\? groupStartIdx\}`\}/);
  // The numbers are the turn's: every request the tool loop made, summed.
  assert.match(source, /const turnUsage = getTurnUsage\(messages, userIdx, endIdx\)/);
  assert.match(messageSource, /const showsTurnFooter = !isTurnPart;/);
  assert.match(messageSource, /\{showsTurnFooter && stats\.length > 0 && !isStreaming && \(/);
  assert.match(messageSource, /\{textContent && showsTurnFooter && !isStreaming && \(/);
});

test("the turn's time is the turn's too, not one stamp walking down its parts", () => {
  // While the run went on, the entry that had just finished showed a timestamp and
  // lost it as soon as the next entry arrived: a clock ticking down the turn, then
  // nothing once it folded. The footer carries the one time that means something.
  assert.match(source, /turnTimestamp = turnMessage\.timestamp \?\? turnTimestamp;/);
  assert.match(source, /timestamp=\{turnTimestamp\}/);
  assert.match(messageSource, /const time = showTimestamp && !isTurnPart \? formatTime\(message\.timestamp, locale\) : null;/);
});

test("a process group sits in the same vertical rhythm as a message", () => {
  // The group carried 14 against the message's 16, and collapsed it holds only its
  // own button, so no child margin reaches through to even it out: the gap above it
  // read larger than the one below, like a stray blank line. The ref is the element
  // the fold measures, so it is on that same div and not inside it.
  assert.match(source, /<div ref=\{attachFolding\} style=\{\{ marginBottom: 16 \}\}>/);
  // MessageView.test.mjs checks the matching 16px gap on the rendered reply.
});

test("the memoized MessageView notices a part that gained or lost the turn", () => {
  // A turn's parts are cached copies: a message copy is the same object whether or
  // not it belongs to a segmented turn, so a comparator that ignores these props
  // keeps the footer painted, or missing, from the previous layout.
  assert.match(messageSource, /&& prev\.blockIndexOffset === next\.blockIndexOffset/);
  assert.match(messageSource, /&& prev\.isTurnPart === next\.isTurnPart/);
});

test("rebuilds the transcript only when its own data changes", () => {
  // AppShell re-renders the chat on each session stat and context update, which
  // used to rebuild the whole transcript: every turn re-segmented, every turn's
  // written files re-listed and every turn's words re-joined, while the message
  // array itself had not changed.
  assert.match(source, /const transcript = useMemo\(\(\) => \{/);
  assert.match(source, /\{transcript\}/);
  // The window's own slice is part of that build, so a window that grows rebuilds it.
  assert.match(source, /const startIndex = getVisibleEntryStart\(rendered, messages\.length, visibleCount\);/);
});

test("joins a turn's copy text when the footer's Copy reads it", () => {
  assert.match(source, /const turnTextBlocks = turnContent\.filter\(\(block\): block is TextContent => block\.type === "text"\);/);
  assert.match(source, /const turnCopyText = turnTextBlocks\.length > 0 \? lazyTurnCopyText\(turnTextBlocks\) : undefined;/);
  assert.match(source, /text=\{turnCopyText\}/);
});
