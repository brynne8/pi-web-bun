import type { AgentMessage, AssistantContentBlock, AssistantMessage } from "./types.ts";
import { isEmptyThinkingBlock, isHiddenCustomMessage } from "./message-display.ts";

/**
 * A turn as the chat should show it: everything the model wrote stays on the
 * screen, and each run of thinking and tool calls between those words becomes
 * one collapsed group of its own.
 *
 * The old view kept one group holding everything up to the turn's last tool
 * call, so the sentences the model wrote while working — often the useful ones —
 * were hidden behind a fold whose label said "messages". Segmenting instead of
 * splitting keeps the fold where it belongs (on the noise) and puts the words
 * where they were written.
 */

/** One piece of a turn: a stored message and the block range of it this piece carries. */
export interface TurnPart {
  /** Index into the message array passed to `splitTurnSegments`. */
  index: number;
  /** First stored block index the part carries, so a deferred thinking keeps the index it was stored under. */
  start: number;
  /** One past the last stored block index. */
  end: number;
  /** A custom message: it carries no blocks and needs no offset. */
  custom: boolean;
}

export interface TurnSegment {
  /** `answer` is the model's own output; `process` is what it did to get there; `pinned` is an entry its extension registered to keep at the top level. */
  kind: "answer" | "process" | "pinned";
  parts: TurnPart[];
  /** Stored messages in the segment, for the group's "N messages". */
  messageCount: number;
  toolCallCount: number;
}

/**
 * The segment a block belongs to. What reads as the turn's output rather than as its
 * workings is what stays on screen: text the model wrote and an image it returned, and
 * an entry its extension pinned — a layout promise the extension made for the reader,
 * not a guess the page makes about what matters.
 */
function segmentKindOf(block: AssistantContentBlock, isPinnedTool: (toolName: string) => boolean): TurnSegment["kind"] {
  if (block.type === "image") return "answer";
  if (block.type === "text") return block.text.trim().length > 0 ? "answer" : "process";
  if (block.type === "toolCall") return isPinnedTool(block.toolName) ? "pinned" : "process";
  return "process";
}

const neverPinned = () => false;

/**
 * A block that renders nothing: empty thinking once the turn is finished, and a
 * text block of only whitespace. Neither may open a segment — a group holding
 * nothing, or an answer of nothing, is a control the user has to reason about
 * for no information.
 */
function rendersNothing(block: AssistantContentBlock): boolean {
  if (isEmptyThinkingBlock(block)) return true;
  return block.type === "text" && block.text.trim().length === 0;
}

function countToolCalls(blocks: AssistantContentBlock[], start: number, end: number): number {
  let count = 0;
  for (let index = start; index < end; index++) {
    if (blocks[index]?.type === "toolCall") count += 1;
  }
  return count;
}

/**
 * The turn's messages, in order, as segments to render. Consecutive pieces of the
 * same kind merge, so thinking and tool calls spanning several stored messages —
 * one assistant entry per tool call — form one group, and the words in between get
 * their own place on screen. A displayed custom message belongs with the workings
 * around it: it joins the group it follows, and opens one after an answer — unless
 * its extension pinned the type, which earns it a top-level row of its own.
 */
export function splitTurnSegments(
  messages: AgentMessage[],
  from: number,
  to: number,
  isPinnedTool: (toolName: string) => boolean = neverPinned,
  isPinnedCustomType: (customType: string) => boolean = neverPinned,
): TurnSegment[] {
  const segments: TurnSegment[] = [];
  let current: TurnSegment | null = null;

  const segmentFor = (kind: TurnSegment["kind"]): TurnSegment => {
    if (current?.kind === kind) return current;
    const started: TurnSegment = { kind, parts: [], messageCount: 0, toolCallCount: 0 };
    segments.push(started);
    current = started;
    return started;
  };

  const add = (kind: TurnSegment["kind"], part: TurnPart, toolCalls: number) => {
    const segment = segmentFor(kind);
    const previous = segment.parts[segment.parts.length - 1];
    if (previous && previous.index === part.index && previous.end === part.start && !part.custom) {
      previous.end = part.end;
      segment.toolCallCount += toolCalls;
      return;
    }
    segment.parts.push(part);
    segment.messageCount += 1;
    segment.toolCallCount += toolCalls;
  };

  for (let index = from; index < to; index++) {
    const message = messages[index];
    if (!message) continue;

    if (message.role === "custom") {
      if (isHiddenCustomMessage(message)) continue;
      // Its own part: a custom message has no blocks to carry. A pinned type stands at the
      // turn's top level; anything else files with the workings, as it always did.
      const segment = segmentFor(isPinnedCustomType(message.customType ?? "") ? "pinned" : "process");
      if (!segment.parts.some((part) => part.index === index && part.custom)) {
        segment.parts.push({ index, start: -1, end: -1, custom: true });
        segment.messageCount += 1;
      }
      continue;
    }

    if (message.role !== "assistant") continue;
    const blocks = ((message as AssistantMessage).content ?? []) as AssistantContentBlock[];

    let runStart = -1;
    let runKind: TurnSegment["kind"] | null = null;
    const flush = (end: number) => {
      if (runStart < 0 || runKind === null) return;
      add(runKind, { index, start: runStart, end, custom: false }, countToolCalls(blocks, runStart, end));
      runStart = -1;
      runKind = null;
    };

    for (let block = 0; block < blocks.length; block++) {
      const entry = blocks[block];
      if (!entry || rendersNothing(entry)) continue;
      // With nothing pinned, every call is workings and every custom message joins them, as always.
      const kind = segmentKindOf(entry, isPinnedTool);
      if (runKind === null) {
        runKind = kind;
        runStart = block;
      } else if (kind !== runKind) {
        flush(block);
        runKind = kind;
        runStart = block;
      }
    }
    flush(blocks.length);
  }

  return segments;
}

/** Filter after planning: otherwise a hidden entry comes back as a raw live message. */
export function visibleTurnSegment(
  segment: TurnSegment,
  messages: readonly AgentMessage[],
  thinkingVisible: boolean,
  liveTail = false,
): TurnSegment | null {
  if (thinkingVisible || segment.kind !== "process") return segment;
  const parts: TurnPart[] = [];
  for (const part of segment.parts) {
    if (part.custom || (liveTail && part === segment.parts[segment.parts.length - 1])) {
      parts.push(part);
      continue;
    }
    // Only calls remain in a finished assistant step. MessageView hides thoughts
    // before a call but treats a trailing thought as still in progress.
    const blocks = (messages[part.index] as AssistantMessage).content;
    let end = part.end;
    while (end > part.start && blocks[end - 1].type !== "toolCall") end--;
    if (end > part.start) parts.push(end === part.end ? part : { ...part, end });
  }
  return parts.length ? { ...segment, parts, messageCount: parts.length } : null;
}

/** Whether a turn has output to show, which decides how its last group starts. */
export function turnHasAnswer(segments: TurnSegment[]): boolean {
  return segments.some((segment) => segment.kind === "answer");
}

/**
 * The indices a settled turn renders outside its segments: what follows its last
 * reply, and all of it when the turn has no reply at all. A `!` command is no
 * segment's, and both halves are the one rule upstream renders it by — its
 * `finalAssistantIdx === -1` branch and its loop past the last reply.
 */
export function unsegmentedTurnMessages(
  messages: readonly AgentMessage[],
  segments: readonly TurnSegment[],
  from: number,
  to: number,
): number[] {
  let lastReply = from;
  for (let index = from + 1; index < to; index++) {
    if (messages[index]?.role === "assistant") lastReply = index;
  }
  const covered = new Set<number>();
  for (const segment of segments) {
    for (const part of segment.parts) covered.add(part.index);
  }
  const indexes: number[] = [];
  for (let index = Math.max(from + 1, lastReply + 1); index < to; index++) {
    if (covered.has(index)) continue;
    indexes.push(index);
  }
  return indexes;
}

/** One thing a turn renders, in order: a segment, or a message no segment covers. */
export type TurnRenderItem =
  | { kind: "segment"; segment: TurnSegment; segmentIndex: number }
  | { kind: "raw"; index: number };

/**
 * The live turn's render order: its segments in turn, with the messages no segment
 * covers (the anchor, a tool result) kept in place. The plan comes from the segments
 * themselves, never from walking message indices: one message can start two of them,
 * so a walk advancing one index per rendered thing drops every later one on it, what
 * hid a running turn's later steps and left its foot waiting over nothing.
 */
export function planTurnRender(segments: TurnSegment[], from: number, to: number): TurnRenderItem[] {
  const covered = new Set<number>();
  for (const segment of segments) {
    for (const part of segment.parts) covered.add(part.index);
  }
  const uncovered: number[] = [];
  for (let index = from; index < to; index++) {
    if (!covered.has(index)) uncovered.push(index);
  }

  const items: TurnRenderItem[] = [];
  let at = 0;
  for (const [segmentIndex, segment] of segments.entries()) {
    while (at < uncovered.length && uncovered[at] < segment.parts[0].index) {
      items.push({ kind: "raw", index: uncovered[at++] });
    }
    items.push({ kind: "segment", segment, segmentIndex });
  }
  while (at < uncovered.length) {
    items.push({ kind: "raw", index: uncovered[at++] });
  }
  return items;
}
