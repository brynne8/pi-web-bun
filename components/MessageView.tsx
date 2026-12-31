"use client";

import { ActionIcon } from "./ActionIcon";
import { MoreIcon } from "./SidebarIcons";
import { Fragment, memo, useCallback, useContext, useState, useRef, useEffect, useLayoutEffect, useMemo, type CSSProperties, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import { MarkdownBody } from "./MarkdownBody";
import { SessionReferenceBlock } from "./SessionReferenceBlock";
import { EXPANDABLE_TITLE_STYLE, ExpandableBlock } from "./ExpandableBlock";
import { splitSessionReferences } from "@/lib/session-reference-block";
import type { FileLinkTarget } from "@/lib/file-links";
import { ImagePreview } from "./ImagePreview";
import { ThinkingIcon } from "./ThinkingIcon";
import { FileText } from "./HighlightedText";
import { copyText } from "@/lib/clipboard";
import { useI18n } from "@/hooks/useI18n";
import type { Locale } from "@/lib/i18n/types";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useOffscreenCollapse } from "@/hooks/useOffscreenCollapse";
import { useFoldInPlace } from "@/hooks/useFoldInPlace";
import { ContextWindowContext } from "./context-window";
import { parseCompactionSummary } from "@/lib/compaction-summary";
import { endedWithContextRoom, getAssistantErrorMessage, getThinkingPreview, hasAssistantAnswer, isAssistantAborted, isAssistantTruncated, isEmptyThinkingBlock, splitThinkingPieces } from "@/lib/message-display";
import { imageSrc } from "@/lib/image-content";
import { restoreHistoryUploads } from "@/lib/composer-images";
import { stripAnsi } from "@/lib/ansi";
import { collapseTerminalOverwrites } from "@/lib/ansi-overwrite";
import { formatTurnDuration, recordedMs } from "@/lib/turn-duration";
import { TurnWrittenFiles } from "./TurnWrittenFiles";
import type { WrittenFile } from "@/lib/turn-written-files";
import { sliceText } from "@/lib/text-cut";
import { formatStepStart, toolCallStartTimes } from "@/lib/step-start";
import { toolClockMs, type ToolClock, type ToolClocks } from "@/lib/tool-clock";
import { blockRenderKey } from "@/lib/message-keys";
import { diffGapLabel, parseUnifiedPatch, unifiedDiffLines, type SplitDiffCell, type SplitDiffFile, type SplitDiffGap, type UnifiedDiffLine } from "@/lib/patch";
import { editPreviewFile } from "@/lib/edit-preview";
import { applyPatchPreviewToFiles, applyPatchResultHasFailures, extractApplyPatchPaths, getApplyPatchInputText, parseApplyPatchInput } from "@/lib/apply-patch";
import { isApplyPatchToolName, isEditToolName, isPowerShellToolName, isShellToolName, isWriteToolName } from "@/lib/tool-names";
import { readSnapshotOfCall, type ReadSnapshot } from "@/lib/read-snapshot";
import { isToolCallCollapsedByUser, isToolCallExpanded, rememberShellScroll, setToolCallExpanded, shellScrollTop } from "@/lib/tool-call-expansion";
import { isThinkingExpandedByDefault, isThinkingFolded, setThinkingFolded, THINKING_EXPANDED_EVENT } from "@/lib/thinking-expansion-preference";
import { resolveThinkingVisibleText, type ThinkingFlushCheckpoint } from "@/lib/thinking-flush";
import { parseSkillExpansion, skillExpansionToCommand } from "@/lib/slash-display";
import type { SubagentToolDetails } from "@/lib/subagent-extension";
import { CODEMODE_TOOL_NAME, codemodeCalls, codemodeScript, codemodeScriptPreview, stripCodemodeHeader } from "@/lib/codemode-view";
import { CodemodeCallList } from "./CodemodeToolView";
import { PowerShellOutput } from "./PowerShellOutput";
import { BashCommand } from "./BashCommand";
import { KeyValueTable } from "./KeyValueTable";
import { NestedToolCards, PluginToolCard } from "./PluginToolCard";
import { useWebCardForCall } from "./web-card-context";
import type { WebCardTool } from "@/lib/web-card-shell";
import { toolFieldsOfInput, toolInputPreview } from "@/lib/tool-fields";
import { relativeToRoot } from "@/lib/display-path";
import { parseStreamingJson } from "@earendil-works/pi-ai/utils/json-parse";
import { mcpToolLabel, prettyMcpResultText } from "@/lib/mcp-tool-display";
import { BgTaskNotificationView } from "./BgTaskNotificationView";
import { BG_TASK_KILLED_CUSTOM_TYPE, BG_TASK_NOTIFICATION_CUSTOM_TYPE, stripBgTaskNotificationPrefix } from "@/lib/bg-task-notification";
import { stripReportGuards } from "@/lib/report-guards";
import { stripSubagentNotificationPrefix } from "@/lib/subagent-notification";
import { streamRateKey, streamRateStart, streamTokensPerSecond, type StreamRateStart } from "@/lib/stream-token-rate";
import { formatNoticeTokens, getTranscriptNotices } from "@/lib/transcript-notices";
import { TRANSCRIPT_NOTICE_WARNING_COLOR, transcriptNoticeText } from "@/components/TranscriptNotices";
import type {
  AgentMessage,
  UserMessage,
  AssistantMessage,
  CustomMessage,
  ToolResultMessage,
  BashExecutionMessage,
  AssistantContentBlock,
  TextContent,
  ImageContent,
  ToolCallContent,
  ThinkingContent,
} from "@/lib/types";
import { isRecord } from "@/lib/is-record";
import { errorMessage } from "@/lib/errors";
import { formatClock } from "@/lib/clock-format";

// CJK chars ~1 token each (GLM/DeepSeek/GPT-o200k); other chars ~4 chars/token.
const CJK_PATTERN = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{2fa1f}\uac00-\ud7af]/u;
function estimateTokens(text: string): number {
  let cjk = 0;
  let rest = 0;
  for (const ch of text) {
    if (CJK_PATTERN.test(ch)) cjk++;
    else rest++;
  }
  return cjk + rest / 4;
}

interface TokenEstimateCacheEntry {
  text: string;
  tokens: number;
}

export function getTokenEstimateText(block: AssistantContentBlock): string | null {
  if (block.type === "text") return block.text;
  if (block.type === "thinking") return block.thinking;
  if (block.type === "toolCall") return block.rawInput ?? JSON.stringify(block.input ?? {}) ?? "";
  return null;
}

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}

function estimateUpdatedTokens(previous: TokenEstimateCacheEntry | undefined, text: string): number {
  if (!previous || !text.startsWith(previous.text)) return estimateTokens(text);

  let baseTokens = previous.tokens;
  let suffixStart = previous.text.length;
  // A streamed delta can complete a surrogate pair that was counted as two
  // non-CJK code points in the previous update.
  if (
    suffixStart > 0
    && suffixStart < text.length
    && isHighSurrogate(previous.text.charCodeAt(suffixStart - 1))
    && isLowSurrogate(text.charCodeAt(suffixStart))
  ) {
    baseTokens -= 1 / 4;
    suffixStart--;
  }
  return baseTokens + estimateTokens(text.slice(suffixStart));
}

const MAX_THINKING_CACHE_ENTRIES = 100;
const thinkingContentCache = new Map<string, Promise<string>>();

/**
 * Open, the thinking's lamp follows the reading down its own column, so long thinking
 * folds from anywhere in it (#2248). It stops under the stuck header of the Process
 * details around it, 24px tall at the scroller's edge; a sticky offset counts from
 * below the transcript's `pt-4`.
 */
const THINKING_TOGGLE_TOP = "calc(30px - var(--spacing) * 4)";

// Messages larger than this skip markdown rendering entirely. react-markdown +
// KaTeX + syntax highlighting on multi-hundred-KB payloads (e.g. pasted HAR or
// log dumps) freezes the browser main thread.
const MAX_MARKDOWN_CHARS = 100_000;

function formatMessageBytes(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)} MB`;
  if (n >= 1_000) return `${Math.round(n / 1_000)} KB`;
  return `${n} B`;
}

/**
 * MarkdownBody with an oversized-content guard: huge messages render as a
 * click-to-reveal plain-text <pre> instead of running the markdown pipeline.
 * `maxHeight` caps whichever of the two renders, scrolling inside it, so a
 * caller that caps its text never wraps a second scroll area around the
 * revealed <pre>'s own.
 */
function SafeMarkdownBody({ children, className, maxHeight, ...props }: React.ComponentProps<typeof MarkdownBody> & { maxHeight?: number }) {
  const { t } = useI18n();
  const [showRaw, setShowRaw] = useState(false);

  if (children.length <= MAX_MARKDOWN_CHARS) {
    const body = <MarkdownBody className={className} {...props}>{children}</MarkdownBody>;
    return maxHeight === undefined ? body : <div style={{ maxHeight, overflowY: "auto", minWidth: 0, "--stuck-top": "0px" } as CSSProperties}>{body}</div>;
  }
  if (!showRaw) {
    return (
      <button
        onClick={() => setShowRaw(true)}
        style={{
          display: "block",
          width: "100%",
          margin: "4px 0",
          padding: "7px 10px",
          border: "1px solid var(--border)",
          borderRadius: 6,
          background: "var(--bg-panel)",
          color: "var(--text-muted)",
          cursor: "pointer",
          fontSize: 12,
          textAlign: "left",
        }}
      >
        ⚠ {t("i18n.largeMessageReveal", { size: formatMessageBytes(children.length) })}
      </button>
    );
  }
  return (
    <div className={className} style={{ maxHeight: maxHeight ?? 420, overflow: "auto", fontSize: "calc(12px + var(--chat-font-size-offset, 0px))", lineHeight: 1.5 }}>
      <pre
        style={{
          margin: 0,
          padding: "8px 10px",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          fontFamily: "var(--font-mono)",
          color: "var(--text-muted)",
        }}
      >
        {children}
      </pre>
    </div>
  );
}

// Cap the user's text so an abnormally long message does not push the
// conversation off screen (#419); overflow scrolls inside that text. The cap
// sits on each piece of text, not the bubble: a quoted session and an expanded
// skill cap themselves, and one scroll area inside another left two scrollbars.
const USER_TEXT_MAX_HEIGHT = 300;

function loadThinkingContent(sessionId: string, entryId: string, blockIndex: number): Promise<string> {
  const key = `${sessionId}:${entryId}:${blockIndex}`;
  const cached = thinkingContentCache.get(key);
  if (cached) {
    thinkingContentCache.delete(key);
    thinkingContentCache.set(key, cached);
    return cached;
  }

  const request = fetch(
    `/api/sessions/${encodeURIComponent(sessionId)}/entries/${encodeURIComponent(entryId)}/thinking?blockIndex=${blockIndex}`,
  ).then(async (response) => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json() as { thinking?: unknown };
    if (typeof data.thinking !== "string") throw new Error("Invalid thinking response");
    return data.thinking;
  }).catch((error) => {
    thinkingContentCache.delete(key);
    throw error;
  });

  thinkingContentCache.set(key, request);
  if (thinkingContentCache.size > MAX_THINKING_CACHE_ENTRIES) {
    const oldestKey = thinkingContentCache.keys().next().value;
    if (oldestKey) thinkingContentCache.delete(oldestKey);
  }
  return request;
}

export type OpenSubagent = (sessionId: string, label: string, button: HTMLButtonElement) => void;

interface Props {
  message: AgentMessage;
  isStreaming?: boolean;
  /** A thought that has been said and moved on from is not rendered. */
  hideFinishedThinking?: boolean;
  toolResults?: Map<string, ToolResultMessage>;
  modelNames?: Record<string, string>;
  cwd?: string;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  onOpenSubagent?: OpenSubagent;
  /** A `read` call's result opens in a right-panel tab: the slice, not the file. */
  onOpenReadSnapshot?: (toolCallId: string, snapshot: ReadSnapshot) => void;
  writtenFiles?: WrittenFile[];
  turnDurationMs?: number;
  onRetry?: () => void;
  entryId?: string;
  /**
   * The message's React key: the identity a block's fold memory is keyed by. The
   * entry id is not it — a message of this run has none until the file is read
   * again, and every thinking block of that run would share one memory key.
   */
  messageKey?: string;
  searchBlock?: AssistantContentBlock;
  /** `message` as the composer takes it back: pi's /fork puts the forked message in the editor. */
  onFork?: (entryId: string, message: UserMessage) => void;
  forkEntryId?: string;
  forking?: boolean;
  onEditContent?: (message: UserMessage, entryId: string) => void;
  onCancelEdit?: () => void;
  isEditing?: boolean;
  showTimestamp?: boolean;
  prevTimestamp?: number;
  sessionId?: string;
  /**
   * Where this message's blocks sit in the stored message, when the caller shows
   * a slice of it. A turn is rendered as segments, so a part carries a block
   * range; deferred thinking is loaded by its stored index, and a part that
   * reported its own offsets would fetch the wrong block.
   */
  blockIndexOffset?: number;
  /**
   * This message is one part of a turn rendered as segments, or still streaming as
   * one. No part is the turn, so no part carries its footer: the token counts, the
   * time, Copy, the failure and the files the turn changed all belong to
   * `TurnFooter` and `AssistantNotice`, once where the turn ends — which need not be
   * where its last sentence is, e.g. when the user stopped the run mid-thinking and
   * the turn ends on a folded group.
   */
  isTurnPart?: boolean;
  /** The turn's last part: the one row of the turn's own metadata that is not in the footer. */
  isTurnTail?: boolean;
  /** Running tool calls' clocks, for the cards still waiting for their result message. */
  toolClocks?: ToolClocks;
  onCompact?: () => void;
  isCompacting?: boolean;
  compactError?: string | null;
}

export function getModelDisplayName(
  provider: string,
  responseModel: string,
  modelNames?: Record<string, string>,
): string {
  const normalizedProvider = provider.toLowerCase();
  const normalizedResponse = responseModel.toLowerCase();
  const configured = Object.entries(modelNames ?? {}).flatMap(([key, name]) => {
    const separator = key.indexOf(":");
    return separator > 0 && key.slice(0, separator).toLowerCase() === normalizedProvider
      ? [{ id: key.slice(separator + 1).toLowerCase(), name }]
      : [];
  });
  return configured.find((model) => model.id === normalizedResponse)?.name
    ?? configured.find((model) => normalizedResponse.endsWith(`/${model.id}`))?.name
    ?? Object.entries(modelNames ?? {}).find(([key]) => key.toLowerCase() === normalizedResponse)?.[1]
    ?? `${provider}/${responseModel}`;
}

export function formatTime(ts?: number, locale?: Locale): string | null {
  if (!ts) return null;
  if (locale) return formatClock(ts, locale);
  const d = new Date(ts);
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (isToday) return time;
  const date = d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() !== now.getFullYear() ? "numeric" : undefined });
  return `${date} ${time}`;
}

const MESSAGE_ACTION_STYLE: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 4,
  padding: "3px 8px", height: 22,
  background: "none", border: "none",
  borderRadius: 5,
  color: "var(--text-dim)",
  cursor: "pointer",
  fontSize: 11, fontWeight: 400,
  whiteSpace: "nowrap",
  // A selection that runs past the message leaves the label out (#2334).
  userSelect: "none",
  WebkitUserSelect: "none",
};

/** The way out inside a failed or cut-off reply's notice. */
const RECOVERY_BUTTON_STYLE: CSSProperties = {
  display: "block",
  marginTop: 8,
  padding: "3px 8px",
  border: "1px solid currentColor",
  borderRadius: 5,
  background: "transparent",
  color: "inherit",
  cursor: "pointer",
  font: "inherit",
};

/** A message's Copy action, the same on user, assistant and extension messages. */
export function MessageCopyButton({ text, iconLabel }: { text: string; iconLabel?: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    // A refused copy is silent: no "Copied", and the rejection is handled
    // so it never surfaces as an unhandled one (lib/clipboard.ts).
    copyText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }, () => {});
  };
  return (
    <button
      type="button"
      onClick={copy}
      title={iconLabel ?? t("i18n.copyMessage")}
      aria-label={iconLabel && (copied ? t("i18n.copied") : iconLabel)}
      className={iconLabel ? "shell-action" : "message-copy"}
      style={iconLabel ? undefined : {
        ...MESSAGE_ACTION_STYLE,
        color: copied ? "var(--accent)" : "var(--text-dim)",
      }}
      onMouseEnter={(e) => { if (!copied) e.currentTarget.style.color = "var(--accent)"; }}
      onMouseLeave={(e) => { if (!copied) e.currentTarget.style.color = "var(--text-dim)"; }}
    >
      {copied ? (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      ) : (
        <ActionIcon name="copy" />
      )}
      {!iconLabel && <span className="message-action-label" aria-live="polite">
        <span aria-hidden={copied}>{t("i18n.copy")}</span>
        <span aria-hidden={!copied}>{t("i18n.copied")}</span>
      </span>}
    </button>
  );
}

export function replaceUserMessageText(message: UserMessage, text: string): UserMessage {
  if (typeof message.content === "string") return { ...message, content: text };

  const content: Array<TextContent | ImageContent> = [];
  let replaced = false;
  for (const block of message.content) {
    if (block.type !== "text") {
      content.push(block);
      continue;
    }
    if (!replaced) {
      content.push({ ...block, text });
      replaced = true;
    }
  }
  if (!replaced) content.unshift({ type: "text", text });
  return { ...message, content };
}

/** Whether a message's tool calls read the same in both maps: a tool event changes the map, not every card. */
export function haveSameRelevantToolEntries<T>(
  message: AgentMessage,
  previous: ReadonlyMap<string, T> | undefined,
  next: ReadonlyMap<string, T> | undefined,
): boolean {
  if (previous === next || message.role !== "assistant") return true;
  for (const block of (message as AssistantMessage).content ?? []) {
    if (block.type === "toolCall" && previous?.get(block.toolCallId) !== next?.get(block.toolCallId)) {
      return false;
    }
  }
  return true;
}

export const MessageView = memo(function MessageView({ message, isStreaming, hideFinishedThinking, toolResults, toolClocks, modelNames, cwd, onOpenFile, onOpenSubagent, onOpenReadSnapshot, entryId, messageKey, searchBlock, onFork, forkEntryId, forking, onEditContent, onCancelEdit, isEditing, showTimestamp, prevTimestamp, sessionId, blockIndexOffset, isTurnPart, isTurnTail, writtenFiles, turnDurationMs, onRetry, onCompact, isCompacting, compactError }: Props) {
  if (message.role === "user") {
    return <UserMessageView message={message as UserMessage} cwd={cwd} sessionId={sessionId} onOpenFile={onOpenFile} entryId={entryId} onFork={onFork} forkEntryId={entryId ?? forkEntryId} forking={forking} onEditContent={onEditContent} onCancelEdit={onCancelEdit} isEditing={isEditing} />;
  }
  if (message.role === "assistant") {
    return <AssistantMessageView message={message as AssistantMessage} isStreaming={isStreaming} hideFinishedThinking={hideFinishedThinking} toolResults={toolResults} toolClocks={toolClocks} modelNames={modelNames} cwd={cwd} onOpenFile={onOpenFile} onOpenSubagent={onOpenSubagent} onOpenReadSnapshot={onOpenReadSnapshot} showTimestamp={showTimestamp} prevTimestamp={prevTimestamp} sessionId={sessionId} entryId={entryId} messageKey={messageKey} searchBlock={searchBlock} blockIndexOffset={blockIndexOffset} isTurnPart={isTurnPart} isTurnTail={isTurnTail} writtenFiles={writtenFiles} turnDurationMs={turnDurationMs} onRetry={onRetry} onCompact={onCompact} isCompacting={isCompacting} compactError={compactError} />;
  }
  if (message.role === "toolResult") {
    // Rendered inline under its toolCall — skip standalone rendering if paired
    return null;
  }
  if (message.role === "custom") {
    if ((message as CustomMessage).customType === "compaction") {
      return <CompactionMessageView message={message as CustomMessage} sessionId={sessionId} />;
    }
    return <CustomMessageView message={message as CustomMessage} cwd={cwd} sessionId={sessionId} onOpenFile={onOpenFile} />;
  }
  if (message.role === "bashExecution") {
    return <BashExecutionView message={message as BashExecutionMessage} sessionId={sessionId} />;
  }
  return null;
}, (prev, next) => {
  return prev.message === next.message
    && prev.isStreaming === next.isStreaming
    && haveSameRelevantToolEntries(prev.message, prev.toolResults, next.toolResults)
    && haveSameRelevantToolEntries(prev.message, prev.toolClocks, next.toolClocks)
    && prev.modelNames === next.modelNames
    && prev.cwd === next.cwd
    && prev.onOpenFile === next.onOpenFile
    && prev.onOpenSubagent === next.onOpenSubagent
    && prev.onOpenReadSnapshot === next.onOpenReadSnapshot
    && prev.entryId === next.entryId
    && prev.searchBlock === next.searchBlock
    && prev.onFork === next.onFork
    && prev.forkEntryId === next.forkEntryId
    && prev.forking === next.forking
    && prev.onEditContent === next.onEditContent
    && prev.onCancelEdit === next.onCancelEdit
    && prev.isEditing === next.isEditing
    && prev.showTimestamp === next.showTimestamp
    && prev.prevTimestamp === next.prevTimestamp
    && prev.hideFinishedThinking === next.hideFinishedThinking
    && prev.blockIndexOffset === next.blockIndexOffset
    && prev.isTurnPart === next.isTurnPart
    && prev.isTurnTail === next.isTurnTail
    && prev.writtenFiles === next.writtenFiles
    && prev.turnDurationMs === next.turnDurationMs
    && prev.sessionId === next.sessionId
    && prev.onRetry === next.onRetry
    && prev.onCompact === next.onCompact
    && prev.isCompacting === next.isCompacting
    && prev.compactError === next.compactError;
});

function UserMessageView({ message, cwd, sessionId, onOpenFile, entryId, onFork, forkEntryId, forking, onEditContent, onCancelEdit, isEditing }: {
  message: UserMessage;
  cwd?: string;
  sessionId?: string;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  entryId?: string;
  onFork?: (entryId: string, message: UserMessage) => void;
  forkEntryId?: string;
  forking?: boolean;
  onEditContent?: (message: UserMessage, entryId: string) => void;
  onCancelEdit?: () => void;
  isEditing?: boolean;
}) {
  const { t, locale } = useI18n();

  // Session files can hold `\r\n` or lone `\r` line endings (#680). Chrome renders
  // a lone `\r` as a space even in the pre-wrap raw-text view.
  // Copy uses this text too; the session file keeps the original endings.
  const content = (
    typeof message.content === "string"
      ? message.content
      : message.content
          .filter((b): b is TextContent => b.type === "text")
          .map((b) => b.text)
          .join("\n")
  ).replace(/\r\n?/g, "\n");

  // An invoked skill shows as its own collapsed block, as pi's TUI shows it;
  // the arguments after it are the user's own text.
  const skill = useMemo(() => parseSkillExpansion(content), [content]);
  // Copy and edit take it back as the command the user typed.
  const commandText = skill ? skillExpansionToCommand(content) : null;
  // A message that quoted other sessions carries their transcripts as
  // `<session-reference>` blocks (lib/session-reference.ts): each shows as one
  // collapsed line, so the conversation around it stays readable (#1716).
  const text = skill ? skill.args : content;
  const segments = useMemo(() => splitSessionReferences(text), [text]);

  const imageBlocks: ImageContent[] =
    typeof message.content === "string"
      ? []
      : message.content.filter((b): b is ImageContent => b.type === "image");

  const time = formatTime(message.timestamp, locale);
  const canFork = !!forkEntryId && !!onFork;
  const [menuSide, setMenuSide] = useState<"above" | "below" | null>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!menuSide) return;
    const dismiss = (event: Event) => {
      if (!actionsRef.current?.contains(event.target as Node)) setMenuSide(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setMenuSide(null);
      moreRef.current?.focus();
    };
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [menuSide]);
  const copyTarget = commandText ?? content;
  const editTarget = commandText ? replaceUserMessageText(message, commandText) : message;

  const restoreRequest = useRef<AbortController | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [restoreFailed, setRestoreFailed] = useState(false);
  useEffect(() => () => { restoreRequest.current?.abort(); }, [entryId, forkEntryId]);
  async function withUploads(action: (restored: UserMessage) => void) {
    if (!imageBlocks.some(img => "source" in img && typeof img.source.uploadBytes === "number")) return action(editTarget);
    if (restoreRequest.current) return;
    const controller = new AbortController();
    restoreRequest.current = controller;
    setRestoring(true);
    setRestoreFailed(false);
    try {
      const restored = await restoreHistoryUploads(editTarget, controller.signal);
      if (!controller.signal.aborted) action(restored);
    } catch {
      if (!controller.signal.aborted) setRestoreFailed(true);
    } finally {
      restoreRequest.current = null;
      setRestoring(false);
    }
  }

  const imageBlocksNode = imageBlocks.length > 0 && (
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
      {imageBlocks.map((img, i) => {
        const src = imageSrc(img);
        if (!src) return null;
        return (
          <ImagePreview key={i} src={src} style={{ maxWidth: "100%" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              loading="lazy"
              decoding="async"
              alt=""
              style={{ maxWidth: "min(240px, 100%)", maxHeight: 240, borderRadius: 8, objectFit: "contain", display: "block", border: "1px solid var(--nd-hairline)" }}
            />
          </ImagePreview>
        );
      })}
    </div>
  );
  const canEdit = !!entryId && !!onEditContent;
  const canCancelEdit = !!isEditing && !!onCancelEdit;

  return (
    <div
      className="chat-user-turn"
      style={{ marginBottom: 16, display: "flex", flexDirection: "column", alignItems: "flex-end" }}
    >
      <div className="chat-user-measure">
        <div className="chat-user-bubble" data-editing={isEditing || undefined}>
          <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
            {imageBlocksNode}
            {skill && (
              <ExpandableBlock
                label={t("chat.skillBlock")}
                title={<span dir="auto" style={{ ...EXPANDABLE_TITLE_STYLE, color: "var(--text)" }}>{skill.name}</span>}
              >
                <MarkdownBody className="markdown-user-message" keepLineBreaks cwd={cwd} sessionId={sessionId} onOpenFile={onOpenFile}>{skill.content}</MarkdownBody>
              </ExpandableBlock>
            )}
            {segments.map((segment, index) => (
              segment.kind === "reference"
                ? <SessionReferenceBlock key={`reference-${index}`} reference={segment} />
                : <SafeMarkdownBody key={`text-${index}`} className="markdown-user-message" maxHeight={USER_TEXT_MAX_HEIGHT} keepLineBreaks cwd={cwd} sessionId={sessionId} onOpenFile={onOpenFile}>{segment.text}</SafeMarkdownBody>
            ))}
          </div>
        </div>
      </div>

      {restoreFailed && <span role="alert">{t("files.imageLoadFailed")}</span>}
      {/* Bottom row: action buttons + timestamp */}
      <div className="message-user-footer" ref={actionsRef}>
        <button
          type="button"
          ref={moreRef}
          className="message-more"
          aria-label={t("sidebar.moreActions")}
          aria-expanded={!!menuSide}
          onClick={(event) => {
            if (menuSide) return setMenuSide(null);
            // The transcript ends above the composer, not at the viewport edge.
            const trigger = event.currentTarget;
            const bounds = trigger.closest(".overflow-y-auto")?.getBoundingClientRect();
            const rect = trigger.getBoundingClientRect();
            const above = rect.top - (bounds?.top ?? 0);
            const below = (bounds?.bottom ?? window.innerHeight) - rect.bottom;
            actionsRef.current?.style.setProperty("--menu-space", Math.max(above, below) + "px");
            setMenuSide(above > below ? "above" : "below");
          }}
        >
          <MoreIcon size={18} />
        </button>
        <div className="message-user-actions" data-side={menuSide} data-pinned={!!forking || canCancelEdit} style={{ userSelect: "none", WebkitUserSelect: "none" }}>
          <MessageCopyButton text={copyTarget} />
          {canEdit && !canCancelEdit && (
            <button
              disabled={restoring}
              onClick={() => { setMenuSide(null); void withUploads(restored => onEditContent!(restored, entryId!)); }}
              title={t("i18n.editFromHereTitle")}
              style={MESSAGE_ACTION_STYLE}
              onMouseEnter={(e) => { e.currentTarget.style.color = "var(--accent)"; }}
              onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-dim)"; }}
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="15 10 20 15 15 20" />
                <path d="M4 4v7a4 4 0 0 0 4 4h12" />
              </svg>
              <span className="message-action-label">{t("i18n.editFromHere")}</span>
            </button>
          )}
          {canCancelEdit && (
            <button
              type="button"
              onClick={() => { setMenuSide(null); onCancelEdit!(); }}
              title={t("i18n.cancel")}
              aria-label={t("i18n.cancel")}
              style={{ ...MESSAGE_ACTION_STYLE, color: "var(--accent)", fontWeight: 500 }}
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
              <span className="message-action-label">{t("i18n.cancel")}</span>
            </button>
          )}
          {canFork && (
            <button
              onClick={() => { setMenuSide(null); void withUploads(restored => onFork!(forkEntryId!, restored)); }}
              disabled={forking || restoring}
              title={forking ? t("i18n.creatingSession") : t("i18n.newSessionTitle")}
              style={{
                ...MESSAGE_ACTION_STYLE,
                color: forking ? "var(--accent)" : "var(--text-dim)",
                cursor: forking ? "not-allowed" : "pointer",
              }}
              onMouseEnter={(e) => { if (!forking) e.currentTarget.style.color = "var(--accent)"; }}
              onMouseLeave={(e) => { if (!forking) e.currentTarget.style.color = "var(--text-dim)"; }}
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <line x1="6" y1="3" x2="6" y2="15" />
                <circle cx="18" cy="6" r="3" />
                <circle cx="6" cy="18" r="3" />
                <path d="M18 9a9 9 0 0 1-9 9" />
              </svg>
              <span className="message-action-label">{forking ? t("i18n.creating") : t("i18n.newSession")}</span>
            </button>
          )}
        </div>
        {time && <span style={{ fontSize: 10, color: "var(--text-dim)" }}>{time}</span>}
      </div>
    </div>
  );
}

/**
 * How a response ends badly: a provider error, or an output limit that cut it off.
 * A turn's failure is its outcome, not one of its workings, so ChatWindow renders this
 * once under the turn's last segment, not inside a Process details group the user has
 * to open to find the reason it stopped (#906). It also renders under a whole message,
 * which is how the live tail and a message outside a segmented turn show it.
 */
export function AssistantNotice({ message, isStreaming, onCompact, isCompacting, compactError, onRetry }: {
  message: AssistantMessage;
  isStreaming?: boolean;
  onCompact?: () => void;
  isCompacting?: boolean;
  compactError?: string | null;
  onRetry?: () => void;
}) {
  const { t } = useI18n();
  const contextWindow = useContext(ContextWindowContext);
  const providerError = getAssistantErrorMessage(message, { isStreaming });
  const truncated = isAssistantTruncated(message, { isStreaming });
  const unanswered = !hasAssistantAnswer(message);
  const compactionHelps = truncated && unanswered && !endedWithContextRoom(message, contextWindow);
  if (!providerError && !truncated) return null;

  const alert = {
    padding: "7px 10px",
    border: "1px solid",
    borderRadius: 6,
    fontFamily: "var(--font-mono)",
    fontSize: 12,
    lineHeight: 1.5,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  } as const;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {providerError && (
        <div role="alert" style={{ ...alert, borderColor: "rgba(239,68,68,0.3)", background: "rgba(239,68,68,0.07)", color: "var(--danger)" }}>
          Error: {providerError}
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              style={{ display: "block", marginTop: 8, padding: "3px 8px", border: "1px solid currentColor", borderRadius: 5, background: "transparent", color: "inherit", cursor: "pointer", font: "inherit" }}
            >
              {t("chat.retryPrompt")}
            </button>
          )}
        </div>
      )}
      {truncated && (
        <div role="alert" style={{ ...alert, borderColor: "rgba(234,179,8,0.3)", background: "rgba(234,179,8,0.07)", color: "#ca8a04" }}>
          {t(!unanswered ? "chat.truncatedByOutputLimit"
            : compactionHelps ? "chat.truncatedWithoutAnswer" : "chat.truncatedByThinking")}
          {compactionHelps && onCompact && (
            <button
              type="button"
              onClick={() => onCompact()}
              disabled={isCompacting}
              style={{
                display: "block",
                marginTop: 8,
                padding: "3px 8px",
                border: "1px solid currentColor",
                borderRadius: 5,
                background: "transparent",
                color: "inherit",
                cursor: isCompacting ? "default" : "pointer",
                font: "inherit",
              }}
            >
              {t(isCompacting ? "chat.compacting" : "chat.compactContext")}
            </button>
          )}
          {compactionHelps && compactError && (
            <div style={{ marginTop: 8, color: "var(--danger)", whiteSpace: "pre-wrap" }}>{compactError}</div>
          )}
        </div>
      )}
    </div>
  );
}

export function AssistantMessageHeader({ modelName, estimatedTokens = 0, tps = null }: {
  modelName?: string;
  estimatedTokens?: number;
  tps?: number | null;
}) {
  const { t } = useI18n();
  const bg = tps !== null ? (tps >= 50 ? "#53b3cb" : tps >= 30 ? "#9bc53d" : tps >= 15 ? "#f9c22e" : "#e01a4f") : undefined;
  return (
    <div style={{ fontSize: 11, lineHeight: 1.5, minHeight: "calc(1.5em + 2px)", color: "var(--text-dim)", marginBottom: 4, display: "flex", alignItems: "center", gap: 6, fontVariantNumeric: "tabular-nums" }}>
      {modelName && <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{modelName}</span>}
      {estimatedTokens > 0 && (
        <span style={{ display: "flex", alignItems: "center", gap: 4, flexShrink: 0, whiteSpace: "nowrap", color: "var(--text)" }} title={t("i18n.estimatedTokens")}>
          <span style={{ display: "flex", alignItems: "center", gap: 2, fontSize: 11, fontWeight: 400 }}>
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="5" y1="1.5" x2="5" y2="8.5" /><polyline points="2 6 5 8.5 8 6" />
            </svg>
            <span>{estimatedTokens}</span>
          </span>
          {tps !== null && (
            // Room for `99.9 t/s` plus a pixel of glyph rounding; a faster rate widens it.
            <span style={{ marginLeft: 6, padding: "1px 6px", minWidth: "calc(8ch + 1px)", boxSizing: "content-box", textAlign: "center", borderRadius: 4, background: bg, color: "#fff", fontSize: 11, fontWeight: 400 }}>
              {tps.toFixed(1)} t/s
            </span>
          )}
        </span>
      )}
    </div>
  );
}

function AssistantMessageView({
  message,
  isStreaming,
  hideFinishedThinking,
  toolResults,
  toolClocks,
  modelNames,
  cwd,
  onOpenFile,
  onOpenSubagent,
  onOpenReadSnapshot,
  showTimestamp,
  prevTimestamp,
  sessionId,
  entryId,
  messageKey,
  searchBlock,
  writtenFiles,
  turnDurationMs,
  onRetry,
  blockIndexOffset,
  isTurnPart,
  isTurnTail,
  onCompact,
  isCompacting,
  compactError,
}: {
  message: AssistantMessage;
  isStreaming?: boolean;
  hideFinishedThinking?: boolean;
  toolResults?: Map<string, ToolResultMessage>;
  toolClocks?: ToolClocks;
  modelNames?: Record<string, string>;
  cwd?: string;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  onOpenSubagent?: OpenSubagent;
  onOpenReadSnapshot?: (toolCallId: string, snapshot: ReadSnapshot) => void;
  showTimestamp?: boolean;
  prevTimestamp?: number;
  sessionId?: string;
  entryId?: string;
  messageKey?: string;
  searchBlock?: AssistantContentBlock;
  writtenFiles?: WrittenFile[];
  turnDurationMs?: number;
  onRetry?: () => void;
  blockIndexOffset?: number;
  /** A part of a segmented turn shows no turn footer; see `Props.isTurnPart`. */
  isTurnPart?: boolean;
  /** The turn's last part, the one row of turn metadata a part may still show. */
  isTurnTail?: boolean;
  onCompact?: () => void;
  isCompacting?: boolean;
  compactError?: string | null;
}) {
  const { t, locale } = useI18n();
  // The time is the turn's, shown by `TurnFooter` at its end. On a part it would be
  // a lone stamp that moves down the turn as the run goes on and disappears when the
  // turn folds, exactly like the token counts did.
  const time = showTimestamp && !isTurnPart ? formatTime(message.timestamp, locale) : null;
  const blockItems = useMemo(() => {
    const content = message.content ?? [];
    return content
      .map((block, index) => ({ block, originalIndex: index + (blockIndexOffset ?? 0), isLast: index === content.length - 1 }))
      .filter(({ block, isLast }) => !(hideFinishedThinking && block.type === "thinking" && !isLast)
        // A thought is shown only while it is the last thing being written. The moment
        // anything follows it in the same response — a call, even one whose parameters
        // are still arriving — it has been said and moved on from, and it goes. A run's
        // steps are therefore never separated by a thought that is already over.
        && !isEmptyThinkingBlock(block, { isStreaming }));
  }, [message.content, isStreaming, blockIndexOffset, hideFinishedThinking]);
  const blocks = useMemo(() => blockItems.map(({ block }) => block), [blockItems]);
  const providerError = getAssistantErrorMessage(message, { isStreaming });
  const aborted = isAssistantAborted(message, { isStreaming });
  const truncated = isAssistantTruncated(message, { isStreaming });
  const streamStartRef = useRef<StreamRateStart | null>(null);
  const rateKey = streamRateKey(message);
  const streamRateKeyRef = useRef(rateKey);
  streamRateKeyRef.current = rateKey;
  const [tps, setTps] = useState<number | null>(null);
  const blockItemsRef = useRef(blockItems);
  blockItemsRef.current = blockItems;
  const tokenEstimateCacheRef = useRef<Map<number, TokenEstimateCacheEntry>>(new Map());
  const estimatedTokens = useMemo(() => {
    if (!isStreaming) {
      tokenEstimateCacheRef.current = new Map();
      return 0;
    }
    const nextCache = new Map<number, TokenEstimateCacheEntry>();
    let total = 0;
    for (const { block, originalIndex } of blockItems) {
      const text = getTokenEstimateText(block);
      if (text === null) continue;
      const tokens = estimateUpdatedTokens(tokenEstimateCacheRef.current.get(originalIndex), text);
      nextCache.set(originalIndex, { text, tokens });
      total += tokens;
    }
    tokenEstimateCacheRef.current = nextCache;
    return total;
  }, [blockItems, isStreaming]);
  const estimatedTokensRef = useRef(estimatedTokens);
  estimatedTokensRef.current = estimatedTokens;

  // Streaming-based timing for thinking blocks
  const blockStartTimesRef = useRef<Map<number, number>>(new Map());
  const [streamingDurations, setStreamingDurations] = useState<Map<number, number>>(new Map());

  // Thinking duration of a completed message: the whole response's generation time, which pi
  // records since 1.1 (`durationMs`, from the request's start). Older messages only have
  // timestamps: the time since the previous message.
  const messageDurationMs = message.role === "assistant" ? recordedMs(message.durationMs) : undefined;
  const thinkingDurationFromFile = useMemo<number | undefined>(() => {
    const ms = messageDurationMs ?? (message.timestamp && prevTimestamp ? message.timestamp - prevTimestamp : undefined);
    if (ms === undefined) return undefined;
    const secs = Math.round(ms / 1000);
    return secs > 0 ? secs : undefined;
  }, [messageDurationMs, message.timestamp, prevTimestamp]);

  // Tool call durations in milliseconds: the execution time pi records on each result since 1.1,
  // as the pi CLI's "Took" shows it. An older result only has timestamps, the result's minus this
  // message's (when its request started), which counts the model's generation too.
  const toolCallDurations = useMemo<Map<string, number>>(() => {
    const map = new Map<string, number>();
    if (!toolResults) return map;
    for (const [callId, result] of toolResults) {
      const ms = recordedMs(result.durationMs)
        ?? (result.timestamp && message.timestamp ? result.timestamp - message.timestamp : undefined);
      if (ms !== undefined && ms >= TOOL_DURATION_MIN_MS) map.set(callId, ms);
    }
    return map;
  }, [toolResults, message.timestamp]);
  // When each call started, for its duration's title (#2134).
  const toolCallStarts = useMemo(() => toolCallStartTimes(message, toolResults), [message, toolResults]);

  const textContent = useMemo(
    () => (isStreaming ? "" : blocks.filter((b): b is TextContent => b.type === "text").map((b) => b.text).join("\n")),
    [blocks, isStreaming],
  );
  // A part of a segmented turn shows none of this: a turn cut off mid-thinking
  // ends on a folded group, and a footer attached to a part would sit after some
  // sentence in the middle of it. `TurnFooter` renders once at the turn's end.
  const showsTurnFooter = !isTurnPart;

  const stats = message.usage ? formatUsage(message.usage) : [];
  // A stop leads the line it ended on: "Stopped · ↑1.2k ↓567". A turn's mark is
  // TurnFooter's, once at its end; this row is a message rendered on its own.
  if (aborted) stats.unshift({ text: t("chat.operationAborted") }, ...(stats.length > 0 ? [{ text: "·" }] : []));
  if (showsTurnFooter && turnDurationMs !== undefined) stats.push({ icon: "clock", text: formatTurnDuration(turnDurationMs, locale) });

  useEffect(() => {
    if (!isStreaming) {
      // Finalise any un-finished thinking block durations on stream end
      const now = new Date().getTime();
      setStreamingDurations((prev: Map<number, number>) => {
        const next = new Map(prev);
        for (const [idx, start] of blockStartTimesRef.current) {
          if (!next.has(idx)) next.set(idx, Math.round((now - start) / 1000));
        }
        return next;
      });
      streamStartRef.current = null;
      setTps(null);
      return;
    }
    const tick = () => {
      const items = blockItemsRef.current;
      const now = Date.now();

      // Record start time for each block the first time we see it
      items.forEach(({ originalIndex }) => {
        if (!blockStartTimesRef.current.has(originalIndex)) blockStartTimesRef.current.set(originalIndex, now);
      });

      // When a non-last block has a successor already started, finalise its duration
      setStreamingDurations((prev: Map<number, number>) => {
        let changed = false;
        const next = new Map(prev);
        for (let i = 0; i < items.length - 1; i++) {
          const originalIndex = items[i].originalIndex;
          const nextOriginalIndex = items[i + 1].originalIndex;
          if (!next.has(originalIndex) && blockStartTimesRef.current.has(originalIndex)) {
            const start = blockStartTimesRef.current.get(originalIndex)!;
            const nextStart = blockStartTimesRef.current.get(nextOriginalIndex) ?? now;
            next.set(originalIndex, Math.round((nextStart - start) / 1000));
            changed = true;
          }
        }
        return changed ? next : prev;
      });

      const tokens = estimatedTokensRef.current;
      if (tokens === 0) return;
      streamStartRef.current ??= streamRateStart(streamRateKeyRef.current, tokens, now);
      const rate = streamTokensPerSecond(streamStartRef.current, tokens, now);
      if (rate !== null) setTps(rate);
    };
    const id = setInterval(tick, 300);
    return () => clearInterval(id);
  }, [isStreaming]);

  // An empty turn is not a message: pi opens the entry before the model writes, and
  // the wrapper was a 16px box around an empty column, one per empty entry.
  if (blocks.length === 0 && !providerError && !truncated && !aborted) return null;

  return (
    <div
      data-message-role="assistant"
      data-entry-id={entryId}
      style={{ marginBottom: 16 }}
      className="message-action-host"
    >
      {/* Model label: one row per turn, on its last part. A part is not the turn, so the
          label a part used to repeat for every block run of the same entry belongs here. */}
      {(!isTurnPart || isTurnTail) && (
        <AssistantMessageHeader
          modelName={message.provider ? getModelDisplayName(message.provider, message.model, modelNames) : undefined}
          estimatedTokens={isStreaming ? Math.round(estimatedTokens) : 0}
          tps={isStreaming ? tps : null}
        />
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {/* Not keyed by the entry id: a message of this run gets one when the file is
            read again, and its blocks keep their state across that read (#1184). */}
        {blockItems.map(({ block, originalIndex }) => (
          <BlockView key={blockRenderKey(originalIndex)} block={block} searchTarget={block === searchBlock} toolResults={toolResults} toolsNotRun={aborted || providerError !== null} isStreaming={isStreaming} streamingDuration={streamingDurations.get(originalIndex) ?? (block.type === "thinking" ? thinkingDurationFromFile : undefined)} toolCallDurations={toolCallDurations} toolCallStarts={toolCallStarts} stepStartedAt={recordedMs(message.timestamp)} toolClocks={toolClocks} cwd={cwd} onOpenFile={onOpenFile} onOpenSubagent={onOpenSubagent} onOpenReadSnapshot={onOpenReadSnapshot} sessionId={sessionId} entryId={entryId} messageKey={messageKey} blockIndex={originalIndex} />
        ))}
      </div>

      {!isTurnPart && (providerError || truncated) && (
        <div style={{ marginTop: blocks.length > 0 ? 8 : 0 }}>
          <AssistantNotice message={message} isStreaming={isStreaming} onCompact={onCompact} isCompacting={isCompacting} compactError={compactError} onRetry={onRetry} />
        </div>
      )}

      {!isTurnPart && writtenFiles && writtenFiles.length > 0 && (
        <TurnWrittenFiles files={writtenFiles} onOpenFile={onOpenFile} />
      )}

      {/* The row is there when it has something to say. Left empty under a part of
          a turn, its margin alone pushed the next block away. */}
      {(showsTurnFooter && (message.usage || textContent || turnDurationMs !== undefined) || time) && !isStreaming && (
      <div style={{
        display: "flex", alignItems: "center", gap: 8, marginTop: 4,
      }}>
        {showsTurnFooter && stats.length > 0 && !isStreaming && (
          // One item per count: a single space at 11px ran them together. The
          // spaces stay in the text for copying; the flex gap draws the room.
          <div style={{ display: "flex", flexWrap: "wrap", columnGap: 7, fontSize: 11, color: "var(--text-dim)", fontVariantNumeric: "tabular-nums" }}>
            {stats.map((part, index) => (
              <Fragment key={index}>{index > 0 && " "}<UsagePart part={part} /></Fragment>
            ))}
          </div>
        )}
        {textContent && showsTurnFooter && !isStreaming && (
          <MessageCopyButton text={stripAnsi(textContent)} />
        )}
        {time && !isStreaming && (
          <span style={{ fontSize: 10, color: "var(--text-dim)", marginLeft: "auto", whiteSpace: "nowrap" }}>{time}</span>
        )}
      </div>
      )}
    </div>
  );
}

const BlockView = memo(function BlockView({ block, searchTarget, toolResults, toolsNotRun, isStreaming, streamingDuration, toolCallDurations, toolCallStarts, stepStartedAt, toolClocks, cwd, onOpenFile, onOpenSubagent, onOpenReadSnapshot, sessionId, entryId, messageKey, blockIndex }: { block: AssistantContentBlock; searchTarget?: boolean; toolResults?: Map<string, ToolResultMessage>; toolsNotRun?: boolean; isStreaming?: boolean; streamingDuration?: number; toolCallDurations?: Map<string, number>; toolCallStarts?: Map<string, number>; stepStartedAt?: number; toolClocks?: ToolClocks; cwd?: string; onOpenFile?: (filePath: string, target?: FileLinkTarget) => void; onOpenSubagent?: OpenSubagent; onOpenReadSnapshot?: (toolCallId: string, snapshot: ReadSnapshot) => void; sessionId?: string; entryId?: string; messageKey?: string; blockIndex: number }) {
  if (block.type === "text") {
    return <div data-message-text data-search-target={searchTarget || undefined}><TextBlock block={block as TextContent} isStreaming={isStreaming} cwd={cwd} sessionId={sessionId} onOpenFile={onOpenFile} /></div>;
  }
  if (block.type === "thinking") {
    return <ThinkingBlock block={block as ThinkingContent} duration={streamingDuration} startedAt={stepStartedAt} isStreaming={isStreaming} cwd={cwd} onOpenFile={onOpenFile} sessionId={sessionId} entryId={entryId} messageKey={messageKey} blockIndex={blockIndex} />;
  }
  if (block.type === "toolCall") {
    const tc = block as ToolCallContent;
    const result = toolResults?.get(tc.toolCallId);
    const duration = toolCallDurations?.get(tc.toolCallId);
    return <ToolCallBlock block={tc} result={result} notRun={toolsNotRun} duration={duration} startedAt={toolCallStarts?.get(tc.toolCallId)} clock={toolClocks?.get(tc.toolCallId)} cwd={cwd} onOpenFile={onOpenFile} onOpenSubagent={onOpenSubagent} onOpenReadSnapshot={onOpenReadSnapshot} />;
  }
  return null;
});

function TextBlock({ block, isStreaming, cwd, sessionId, onOpenFile }: { block: TextContent; isStreaming?: boolean; cwd?: string; sessionId?: string; onOpenFile?: (filePath: string, target?: FileLinkTarget) => void }) {
  // pi's TUI hands the text to the terminal, which draws a model's escape sequences as styling;
  // a browser would show them as raw "[38;5;5m" (#1753).
  return <SafeMarkdownBody isStreaming={isStreaming} cwd={cwd} sessionId={sessionId} onOpenFile={onOpenFile}>{stripAnsi(block.text)}</SafeMarkdownBody>;
}

export function ThinkingBlock({ block, duration, startedAt, isStreaming, cwd, onOpenFile, sessionId, entryId, messageKey, blockIndex }: {
  block: ThinkingContent;
  duration?: number;
  /** When the response started (its request `timestamp`), for the duration's title. */
  startedAt?: number;
  isStreaming?: boolean;
  cwd?: string;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  sessionId?: string;
  entryId?: string;
  messageKey?: string;
  blockIndex: number;
}) {
  const { t, locale } = useI18n();
  // A block the fold has already put away opens folded again: the preference is how it starts.
  const foldKey = `${sessionId ?? ""}:${messageKey ?? entryId ?? ""}:${blockIndex}`;
  const [expanded, setExpanded] = useState(() => isThinkingExpandedByDefault() && !isThinkingFolded(foldKey));
  const { ref: toggleRef, holdPlace } = useFoldInPlace<HTMLButtonElement>(expanded);
  const toggle = () => {
    if (expanded) holdPlace();
    // A block the reader opens is theirs again until it leaves the screen; one
    // they close by hand keeps whatever the fold remembered for it.
    if (!expanded) setThinkingFolded(foldKey, false);
    setExpanded(!expanded);
  };
  const fold = useCallback(() => {
    setThinkingFolded(foldKey, true);
    setExpanded(false);
  }, [foldKey]);
  const attachFolding = useOffscreenCollapse(expanded, fold);
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The block outlives a change of entry id (a message of this run gets its id
  // when the file is read again, #1184): what was loaded for another entry goes.
  const loadKey = `${sessionId}:${entryId}:${blockIndex}`;
  const [loadedKey, setLoadedKey] = useState(loadKey);
  if (loadedKey !== loadKey) {
    setLoadedKey(loadKey);
    setContent(null);
    setLoading(false);
    setError(null);
  }
  const tRef = useRef(t);
  tRef.current = t;
  // A streaming thought is released a paragraph at a time instead of a chunk at
  // a time: a half-written paragraph never renders as markdown, and the row
  // stops re-parsing on every chunk. The checkpoint lives outside React so a
  // re-render from elsewhere cannot reset what this block has already shown.
  //
  // The gate reads `block.thinking`, which is the preview text a deferred block
  // kept in the session file; its full body arrives separately as `content`, and
  // a block that is no longer streaming releases everything either way.
  const flushRef = useRef<ThinkingFlushCheckpoint | null>(null);
  const flushed = resolveThinkingVisibleText(block.thinking, isStreaming === true, flushRef.current);
  flushRef.current = flushed.checkpoint;
  const preview = getThinkingPreview(flushed.text);

  // Keep already-mounted blocks in sync when the preference changes.
  useEffect(() => {
    const onChange = () => setExpanded(isThinkingExpandedByDefault());
    window.addEventListener(THINKING_EXPANDED_EVENT, onChange);
    return () => window.removeEventListener(THINKING_EXPANDED_EVENT, onChange);
  }, []);

  // Load deferred history content whenever the block is expanded.
  // loadThinkingContent() memoizes in-flight promises and drops failed ones
  // from its cache, so re-running this effect is cheap and a failed load can
  // be retried by collapsing and expanding the block again.
  useEffect(() => {
    if (!expanded || !block.deferred || content !== null) return;
    if (!sessionId || !entryId) {
      setError(tRef.current("i18n.thinkingUnavailable"));
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    loadThinkingContent(sessionId, entryId, blockIndex)
      .then((value) => {
        if (!cancelled) {
          setContent(value);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(errorMessage(err));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, block.deferred, content, sessionId, entryId, blockIndex]);

  return (
    <div ref={attachFolding} data-thinking="" style={{
      display: "flex", alignItems: "flex-start", gap: 6, minWidth: 0,
      border: "1px solid var(--border)",
      borderRadius: 7,
      padding: "6px 10px",
      background: "var(--bg)",
      fontFamily: "var(--font-mono)",
      fontSize: "calc(11px + var(--chat-font-size-offset, 0px))",
      lineHeight: 1.5,
    }}>
      <button
        ref={toggleRef}
        type="button"
        aria-expanded={expanded}
        aria-label={`${t("i18n.thinking")}${preview ? `: ${preview}` : ""}`}
        title={t("i18n.thinking")}
        onClick={toggle}
        style={{
          ...(expanded ? { position: "sticky", top: THINKING_TOGGLE_TOP } : {}),
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          width: expanded ? 14 : "100%",
          flexShrink: expanded ? 0 : 1,
          minWidth: 0,
          minHeight: "1.5em",
          padding: 0,
          background: "transparent",
          border: "none",
          color: "var(--text-muted)",
          cursor: "pointer",
          font: "inherit",
          textAlign: "left",
        }}
      >
        <ThinkingIcon active={expanded} />
        {!expanded && (
          <span dir="auto" style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {preview ? <ReactMarkdown allowedElements={[]} unwrapDisallowed skipHtml>{preview}</ReactMarkdown> : "..."}
          </span>
        )}
      </button>
      {expanded && (
        <div
          style={{
            flex: 1,
            minWidth: 0,
            color: error ? "var(--danger)" : "var(--text-muted)",
            overflowWrap: "anywhere",
            unicodeBidi: "plaintext",
            textAlign: "start",
          }}
        >
          {loading || error ? (
            <span style={{ whiteSpace: "pre-wrap" }}>{loading ? t("i18n.loadingThinking") : error}</span>
          ) : (
            <SafeMarkdownBody
              className={`markdown-thinking${isStreaming ? " markdown-thinking-live" : ""}`}
              isStreaming={isStreaming}
              cwd={cwd}
              onOpenFile={onOpenFile}
              keepMathAsText
            >
              {/* Escapes stripped, as in TextBlock (#1753). */}
              {stripAnsi(block.deferred ? content ?? "" : flushed.text)}
            </SafeMarkdownBody>
          )}
        </div>
      )}
      {duration !== undefined && (
        <span title={startedAt !== undefined ? t("chat.stepStarted", { time: formatStepStart(startedAt, locale) }) : undefined} style={{ flexShrink: 0, color: "var(--text-dim)", fontVariantNumeric: "tabular-nums" }}>{duration}s</span>
      )}
    </div>
  );
}

function isSubagentToolDetails(value: unknown): value is SubagentToolDetails {
  if (!value || typeof value !== "object") return false;
  const details = value as Partial<SubagentToolDetails>;
  return details.kind === "pi-web-subagent" && typeof details.sessionId === "string";
}

/** Below this a tool card shows no time: it would read 0.0s on every quick read or search. */
const TOOL_DURATION_MIN_MS = 100;

/**
 * A shell `timeout` the process actually gets, or null when there is none to show.
 * The same guard `lib/project-command-env.ts` applies before forwarding the value to
 * pi exec: models write `timeout: 0` for "no limit", and that call runs with no
 * timeout at all — so printing `(timeout 0s)` here would claim a hard limit the
 * command does not have.
 */
function shellTimeoutSeconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/** A tool's run time as the pi CLI's "Took" writes it: 2.4s, then 3m 5s, then 1h 2m 5s. */
export function formatToolDuration(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const totalSeconds = Math.floor(seconds);
  const minutes = Math.floor(totalSeconds / 60);
  const remainder = totalSeconds % 60;
  if (minutes < 60) return `${minutes}m ${remainder}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${remainder}s`;
}

/**
 * A card's time before its result message: the run so far, redrawn each second as pi's TUI
 * redraws its `Elapsed`, then pi's measured time once the call ends. Its own state, so a tick
 * re-renders only this span.
 */
function ToolClockTime({ clock }: { clock: ToolClock }) {
  const running = "startedAt" in clock;
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(performance.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const ms = toolClockMs(clock, now);
  if (ms < TOOL_DURATION_MIN_MS) return null;
  return <span style={{ fontSize: 11, color: "var(--text-dim)", flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>{formatToolDuration(ms)}</span>;
}

function ToolFailureReason({ text, edit, shell }: {
  text: string; edit: boolean; shell: boolean;
}) {
  const { t } = useI18n();
  const sample = stripAnsi(text.slice(0, 8192));
  const mismatch = edit && /^Could not find the exact text\b/.test(sample);
  // Only summarize a test assertion with an adjacent pair of numeric values.
  const diff = shell && /^(?:bun test v|.*\(fail\) |[ \t]*FAIL\s)/m.test(sample)
    ? /^Expected:[ \t]*(-?\d{1,20}(?:\.\d{1,12})?)\r?\nReceived:[ \t]*(-?\d{1,20}(?:\.\d{1,12})?)\r?$/m.exec(sample) : null;
  const reason = mismatch ? t("chat.noExactMatch")
    : diff ? t("chat.testDifference", { expected: diff[1], received: diff[2] })
    : null;
  return reason && <div className="tool-failure-reason">{reason}</div>;
}

function FailureOutput({ text }: { text: string }) {
  return text.split(/(^(?:Received: [^\r\n]{1,100}|[ \t]*[1-9]\d* fail)\r?$)/m).map((part, i) =>
    i % 2 ? <strong className="tool-failure-value" key={i}>{part}</strong> : part);
}

// `resultFooter` is drawn under the result, so only while the card is expanded:
// what it offers acts on the result the reader is looking at.
// `notRun`: the message ended aborted or in an error, so pi ran none of its
// calls and no result will come (pi-agent-core's agent loop).
function ToolCallBlock({ block, result, notRun, duration, startedAt, clock, cwd, onOpenFile, onOpenSubagent, onOpenReadSnapshot, resultFooter, cancelled, exitCode }: { block: ToolCallContent; result?: ToolResultMessage; notRun?: boolean; duration?: number; startedAt?: number; clock?: ToolClock; cwd?: string; onOpenFile?: (filePath: string, target?: FileLinkTarget) => void; onOpenSubagent?: OpenSubagent; onOpenReadSnapshot?: (toolCallId: string, snapshot: ReadSnapshot) => void; resultFooter?: ReactNode; cancelled?: boolean; exitCode?: number }) {
  const { t, locale } = useI18n();
  // A web plugin's card (ADR 0008) takes the body's place; the header stays this card's.
  const webCard = useWebCardForCall(block.toolName, block.toolCallId);
  const [webCardFailed, setWebCardFailed] = useState(false);
  const onWebCardFailed = useCallback(() => setWebCardFailed(true), []);
  // A call that asks again after its card failed: the extension's panel takes that one too.
  const fallBackWebCard = webCard?.fallBack;
  const cardlessRequestId = webCardFailed ? webCard?.requestId : null;
  useEffect(() => {
    if (cardlessRequestId) fallBackWebCard?.(cardlessRequestId);
  }, [cardlessRequestId, fallBackWebCard]);
  const webCardStatus: WebCardTool["status"] = result ? (result.isError ? "error" : "done") : notRun ? "error" : "running";
  const webCardTool = useMemo<WebCardTool>(() => ({
    toolCallId: block.toolCallId,
    name: block.toolName,
    args: block.input,
    status: webCardStatus,
    ...(result ? { result: { content: result.content, details: result.details } } : {}),
  }), [block.toolCallId, block.toolName, block.input, webCardStatus, result]);
  // A pinned card is up from the start; the reader closing it is the only
  // thing that keeps it down (lib/tool-call-expansion.ts).
  const cardOpensOpen = webCard?.pin === true;
  const [expanded, setExpanded] = useState(() => isToolCallExpanded(block.toolCallId, { defaultOpen: cardOpensOpen }));
  const { ref: headerRef, holdPlace } = useFoldInPlace<HTMLDivElement>(expanded);
  const toggleExpanded = (event: React.MouseEvent<HTMLButtonElement>) => {
    const selection = shell && event.detail ? window.getSelection() : null;
    if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) return;
    const next = !expanded;
    if (!next) holdPlace();
    setToolCallExpanded(block.toolCallId, next);
    setExpanded(next);
  };
  // The session's card list can arrive after this call rendered, so a call that turns out
  // to be pinned opens as soon as the page knows it.
  useEffect(() => {
    if (!cardOpensOpen || expanded || isToolCallCollapsedByUser(block.toolCallId)) return;
    setExpanded(true);
  }, [block.toolCallId, cardOpensOpen, expanded]);
  const writtenFileText = getWrittenFileText(block);
  const inputStr = useMemo(() => writtenFileText ?? getToolCallInputText(block), [block, writtenFileText]);
  // A read's text and a write's take their file's colors, as in pi's TUI; an error does not.
  const filePath = toolFilePath(block);
  const readPath = block.toolName === "read" && !result?.isError ? filePath : null;
  const isStreamingInput = block.rawInput !== undefined;
  const isEditTool = isEditToolName(block.toolName);
  const resultDiff = result && !result.isError ? getResultDiff(result) : null;
  const resultDiffText = resultDiff?.text;
  const resultPatchPath = useMemo(() => singlePatchPath(resultDiffText), [resultDiffText]);
  const patchFiles = useMemo(() => getApplyPatchFiles(block, result), [block, result]);
  // An edit whose arguments are complete and whose result has not arrived yet:
  // the diff its edits make, until the result's own diff replaces it (#1625).
  // A call that will never run (its message aborted or failed) gets none: pi's
  // TUI gives it an error result instead of a preview.
  const editPreviewInput = expanded && isEditTool && !isStreamingInput && !result && !notRun ? block.input : null;
  const editPreview = useMemo(() => {
    const file = editPreviewInput === null ? null : editPreviewFile(editPreviewInput);
    return file ? [file] : null;
  }, [editPreviewInput]);
  const patchLabel = useMemo(
    () => (isApplyPatchToolName(block.toolName) ? summarizeApplyPatchInput(block) : null),
    [block],
  );
  // A script and the calls it made, instead of the input JSON. Streamed input is
  // still incomplete JSON and keeps the generic view.
  const codemodeCode = block.toolName === CODEMODE_TOOL_NAME && !isStreamingInput ? codemodeScript(block.input) : null;
  const codemode = codemodeCode === null ? null : { code: codemodeCode, ...codemodeCalls(result?.details) };
  // A running script's progress snapshot has calls but no content yet.
  const codemodeRunning = codemode !== null && result !== undefined && result.content.length === 0;
  // A shell command shows as itself — highlighted, not as input JSON — so its
  // tokens read as a command in the collapsed header as well as expanded.
  const shellInput = !isStreamingInput && isShellToolName(block.toolName) && block.input ? block.input : null;
  const shellCommand = typeof shellInput?.command === "string" ? shellInput.command : null;
  const shellTimeout = shellTimeoutSeconds(shellInput?.timeout);
  // What the tool was actually asked for, not only what it ran: with the
  // background-bash switch on, `run_in_background: true` hands the command over
  // immediately, and until now the only trace of it was the result text, which
  // needs the card expanded to be seen.
  const shellBackground = shellInput?.run_in_background === true;

  // Flat arguments read as facts, not as JSON (`lib/tool-fields.ts`): a read's path and span,
  // a write's path next to its text, a subagent's profile and prompt. Tools with a view of
  // their own keep it, and one nested value — an `edit`'s `edits[]`, an MCP argument holding
  // an object — takes the whole card back to the JSON: a row that drops a subtree hides it.
  // Input still streaming goes through pi's own partial parse, the arguments its TUI draws live.
  const toolFields =
    expanded && writtenFileText === null && codemode === null && patchFiles === null && shellCommand === null
      ? toolFieldsOfInput(isStreamingInput ? parseStreamingJson(block.rawInput) : block.input)
      : null;

  // `server/tool` instead of the registered `mcp__server__tool`, as pi's TUI shows it.
  const mcpLabel = mcpToolLabel(block.toolName, result?.details);

  // Result display
  const resultContent = result ? (codemode ? stripCodemodeHeader(result.content) : result.content) : [];
  const joinedResultText = result
    ? resultContent.filter((b): b is { type: "text"; text: string } => b.type === "text").map((b) => b.text).join("\n")
    : null;
  const resultText = mcpLabel && joinedResultText !== null ? prettyMcpResultText(joinedResultText) : joinedResultText;
  const resultImages = getMessageImages(resultContent);
  const resultIsEmpty = resultText === null ? false : (resultText.trim() === "(no output)" || resultText.trim() === "");
  const isError = (result?.isError ?? false)
    || (isApplyPatchToolName(block.toolName) && applyPatchResultHasFailures(result?.details));
  const subagent = isSubagentToolDetails(result?.details) ? result.details : null;
  const imageUnsupportedBy = readImageUnsupportedModel(block.toolName, result?.details);
  const codemodeCallCount = codemode ? codemode.calls.length + codemode.omitted : 0;
  const showWebCard = webCard !== null && !webCardFailed && !isStreamingInput;
  // Neutral until the call has its final result, as pi's TUI draws a call in
  // `toolPendingBg` until then: a running card read the same as a finished one (#2062).
  // A shell's live output is a partial result, so a ticking clock also means running.
  // A call that will never run keeps its old look.
  const pending = !isError && !notRun && (result === undefined || (clock !== undefined && "startedAt" in clock));
  const shell = shellCommand !== null;
  const status = shell && isError ? resultText?.match(SHELL_STATUS_RE) : null;
  const stopped = isError && (cancelled || status?.[1] === "Command aborted");
  const code = shell && isError ? exitCode ?? status?.[2] : undefined;
  const failed = isError && !stopped;
  const stateLabel = stopped ? t("chat.operationAborted") : code !== undefined ? t("bgTasks.exitCode", { code })
    : failed ? t("chat.toolFailed") : shell && pending ? t("agentSwitcher.status.running") : null;
  const divider = isError || pending || shell ? "1px solid var(--border)" : "1px solid rgba(34,197,94,0.2)";

  // A read call's result is a slice of a file worth the panel's width: the
  // header opens it there instead of unfolding the card. Anything the snapshot
  // cannot represent (images, an error, no result, streamed input) leaves the
  // card exactly as it was. See `lib/read-snapshot.ts`.
  const readSnapshot = onOpenReadSnapshot
    ? readSnapshotOfCall({
        toolName: block.toolName,
        input: block.input,
        resultText,
        isError,
        hasImages: resultImages.length > 0,
        streamingInput: isStreamingInput,
      })
    : null;
  // The body a snapshot replaces: what the read returned is what the panel shows.
  const showBody = readSnapshot === null && expanded;
  // A card the reader opened, folded once the whole card has left the screen. A card whose
  // content lives in the right panel, one a web card is waiting on an answer for, and a
  // pinned card are never folded.
  const foldCard = useCallback(() => {
    setToolCallExpanded(block.toolCallId, false);
    setExpanded(false);
  }, [block.toolCallId]);
  const attachFolding = useOffscreenCollapse(
    expanded && readSnapshot === null && !cardOpensOpen && (!webCard || webCard.requestId === null),
    foldCard,
  );
  const background = isError || pending || shell ? "var(--bg-subtle)" : "rgba(34,197,94,0.04)";

  return (
    <div
      ref={attachFolding}
      data-tool-call-id={block.toolCallId}
      data-transcript-card=""
      data-tool-state={isError ? "error" : pending ? "pending" : "done"}
      data-stopped={stopped || undefined}
      style={{
        borderRadius: 7,
        overflow: "clip",
        fontSize: 12,
        border: isError || pending || shell ? "1px solid var(--border)" : "1px solid rgba(34,197,94,0.25)",
        background,
      }}
    >
      {/* ── Tool call header ── */}
      <div
        ref={headerRef}
        className={`transcript-card-header${expanded ? " is-open" : ""}`}
        // Stuck over the body, the card's tint needs the page's color under it.
        style={{ display: "flex", alignItems: "stretch", minWidth: 0, background: expanded ? `linear-gradient(${background}, ${background}), var(--bg)` : undefined }}
      >
        <button
          onClick={readSnapshot ? () => onOpenReadSnapshot?.(block.toolCallId, readSnapshot) : toggleExpanded}
          title={readSnapshot ? t("readPanel.open") : !expanded ? shellCommand ?? undefined : undefined}
          aria-label={shellCommand && stateLabel ? `${shellCommand}, ${stateLabel}` : shellCommand ?? undefined}
          aria-expanded={readSnapshot ? undefined : expanded}
          style={{
            display: "flex",
            alignItems: shell ? "flex-start" : "center",
            gap: 7,
            flex: 1,
            minWidth: 0,
            padding: "6px 10px",
            background: "none",
            border: "none",
            color: "var(--text-muted)",
            cursor: "pointer",
            fontSize: 12,
            textAlign: "left",
          }}
        >
          {shellCommand === null && (
            <span
              className="tool-call-name"
              title={mcpLabel ? block.toolName : undefined}
              style={{ color: isError ? "var(--danger)" : pending ? "var(--text-muted)" : "var(--success)", fontFamily: "var(--font-mono)", fontWeight: 600, fontSize: 11, flexShrink: 0 }}
            >
              {mcpLabel ? (
                <>
                  <span style={{ fontWeight: 500, opacity: 0.75 }}>{mcpLabel.server}/</span>
                  {mcpLabel.tool}
                </>
              ) : block.toolName}
            </span>
          )}
          <span
            dir="auto"
            className={shell ? "shell-command" : undefined}
            style={{
              color: shell && expanded ? "var(--text-muted)" : "var(--text-dim)",
              fontFamily: "var(--font-mono)",
              fontSize: shell ? "calc(12px + var(--chat-font-size-offset, 0px))" : 11,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: shell && expanded ? "pre-wrap" : "nowrap",
              flex: 1,
              minWidth: 0,
            }}
          >
            {isStreamingInput
              ? t("chat.generatingToolInput")
              : shellCommand !== null
                ? <BashCommand command={shellCommand} />
                : (patchLabel ?? (codemode ? codemodeScriptPreview(codemode.code) : toolInputPreview(block.input, resultPatchPath, block.toolName, cwd)))}
            {shell && expanded && shellTimeout !== null && <span style={{ color: "var(--text-dim)" }}>{` (timeout ${shellTimeout}s)`}</span>}
            {shellBackground && expanded && <span style={{ color: "var(--text-dim)" }}> (background)</span>}
          </span>
          {shellBackground && !expanded && (
            <span style={{ fontSize: 11, color: "var(--text-dim)", flexShrink: 0 }}>(background)</span>
          )}
          {stateLabel && (
            <span className={failed ? "tool-status is-failure" : "tool-status"}>
              {failed && (
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" aria-hidden="true">
                  <circle cx="8" cy="8" r="6.4" /><path d="M8 4v5m0 1v2" />
                </svg>
              )}
              {stateLabel}
            </span>
          )}
          {codemodeCallCount > 0 && (
            <span style={{ fontSize: 11, color: "var(--text-dim)", flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>
              {codemodeCallCount === 1 ? t("codemode.callCountOne") : t("codemode.callCount", { count: codemodeCallCount })}
            </span>
          )}
          {duration !== undefined ? (
            <span title={startedAt !== undefined ? t("chat.stepStarted", { time: formatStepStart(startedAt, locale) }) : undefined} style={{ fontSize: 11, color: "var(--text-dim)", flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>{formatToolDuration(duration)}</span>
          ) : clock && (
            // Keyed by the start: a reconnect's replayed start gives a new one, and a stale tick would count from it.
            <ToolClockTime key={"startedAt" in clock ? clock.startedAt : "ended"} clock={clock} />
          )}
          {readSnapshot ? (
            // The panel's own outline: this click moves the content sideways, it
            // does not unfold anything here.
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }} aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="2" /><line x1="15" y1="3" x2="15" y2="21" />
            </svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--text-dim)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, marginTop: shell ? 4 : undefined, transform: expanded ? "rotate(180deg)" : "none", transition: "transform 0.15s" }}>
              <polyline points="2 3.5 5 6.5 8 3.5" />
            </svg>
          )}
        </button>
        {shell && <MessageCopyButton text={shellCommand} iconLabel={t("session.copy", { value: t("mcp.detail.command") })} />}
        {subagent && onOpenSubagent && (
          <button
            type="button"
            onClick={(event) => onOpenSubagent(subagent.sessionId, subagent.description || subagent.profile, event.currentTarget)}
            title={t("subagent.openTab")}
            aria-label={t("subagent.openTab")}
            style={{ width: 32, display: "grid", placeItems: "center", border: "none", borderLeft: "1px solid var(--border)", background: "none", color: "var(--text-muted)", cursor: "pointer", flexShrink: 0 }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="7" width="14" height="11" rx="2" /><path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4" /></svg>
          </button>
        )}
      </div>
      {expanded && isError && !stopped && (isEditTool || shell) && (
        <ToolFailureReason text={resultText ?? ""} edit={isEditTool} shell={shell} />
      )}

      <NestedToolCards parentCallId={block.toolCallId} divider={divider} />

      {/* ── A web plugin's card: shown expanded, and always while it waits on an answer ── */}
      {showWebCard && (expanded || webCard.requestId !== null) && (
        <div style={{ borderTop: divider, background: "var(--bg)" }}>
          <PluginToolCard
            sessionId={webCard.sessionId}
            cwd={webCard.cwd}
            tool={webCardTool}
            requestId={webCard.requestId}
            onAnswer={webCard.answer}
            onFallBack={webCard.fallBack}
            onFailed={onWebCardFailed}
          />
        </div>
      )}

      {!showWebCard && (<>
      {/* ── Expanded: input args (only when no richer view exists); a codemode script in place of its JSON ── */}
      {showBody && (isStreamingInput || !isEditTool || (!result && !notRun && !editPreview)) && !patchFiles && !shell && (
        toolFields ? (
          <div
            style={{
              padding: "6px 10px 8px",
              background: "var(--bg-subtle)",
              borderTop: divider,
            }}
          >
            <KeyValueTable
              rows={toolFields.map((field) => ({ label: field.key, value: field.value, multiline: field.multiline }))}
            />
          </div>
        ) : (
          <pre
            style={{
              margin: 0,
              padding: "8px 10px",
              color: "var(--text-muted)",
              fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
              lineHeight: 1.5,
              overflow: "auto",
              background: "var(--bg-subtle)",
              borderTop: divider,
              whiteSpace: "pre-wrap",
              wordBreak: "break-all",
            }}
          >
            {codemode
              ? codemode.code.replace(/\r/g, "").trimEnd()
              : writtenFileText !== null && filePath !== null
                ? <FileText text={writtenFileText} path={filePath} />
                : inputStr}
          </pre>
        )
      )}

      {/* ── Expanded: the calls a codemode script made ── */}
      {showBody && codemode && (
        <CodemodeCallList calls={codemode.calls} omitted={codemode.omitted} divider={divider} />
      )}

      {/* ── Expanded: result images ── */}
      {expanded && resultImages.length > 0 && <ResultImages images={resultImages} isError={isError} />}

      {/* ── The model saw a placeholder for the result's image: shown collapsed too, as pi's TUI does ── */}
      {imageUnsupportedBy && (
        <div
          data-image-unsupported-notice
          style={{
            padding: "6px 10px",
            color: TRANSCRIPT_NOTICE_WARNING_COLOR,
            fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
            lineHeight: 1.5,
            background: "var(--bg)",
            borderTop: "1px solid rgba(34,197,94,0.15)",
          }}
        >
          {t("chat.readImageUnsupported", { model: imageUnsupportedBy })}
        </div>
      )}

      {/* ── Expanded: a pending edit's diff, from its arguments ── */}
      {editPreview && (
        <div style={{ borderTop: divider, background: "var(--bg)" }}>
          <SplitFilesView files={editPreview} cwd={cwd} />
        </div>
      )}

      {/* ── Expanded: applied-patch split diff ── */}
      {showBody && patchFiles && (
        <div style={{ borderTop: divider, background: "var(--bg)" }}>
          <SplitFilesView files={patchFiles} cwd={cwd} />
        </div>
      )}

      {/* ── Paired result — only shown when expanded ── */}
      {showBody && result && patchFiles && isError && (
        <PairedResult
          text={resultText ?? ""}
          isEmpty={resultIsEmpty}
          isError={isError}
        />
      )}
      {showBody && result && !patchFiles && !codemodeRunning && (
        resultDiff ? (
          <PairedDiffResult
            diff={resultDiff}
            cwd={cwd}
          />
        ) : (!resultIsEmpty || resultImages.length === 0) && (
          // A subagent's result is its report, not a tool's raw output: it carries Markdown
          // written to be read, so it renders as Markdown at the card's own size.
          subagent && !resultIsEmpty
            ? <MarkdownResult text={resultText ?? ""} isError={isError} cwd={cwd} onOpenFile={onOpenFile} />
            : <PairedResult
                text={resultText ?? ""}
                isEmpty={resultIsEmpty}
                shellId={isShellToolName(block.toolName) ? block.toolCallId : undefined}
                powershell={isPowerShellToolName(block.toolName)}
                isError={isError}
                pending={pending}
                filePath={readPath}
              />
        )
      )}
      </>)}
      {expanded && result && resultFooter}
    </div>
  );
}

interface ResultDiff {
  text: string;
}

function PairedDiffResult({ diff, cwd }: {
  diff: ResultDiff;
  cwd?: string;
}) {
  return (
    <div
      style={{
        borderTop: "1px solid rgba(34,197,94,0.15)",
        background: "var(--bg)",
      }}
    >
      <SplitPatchView text={diff.text} cwd={cwd} />
    </div>
  );
}

// noToolHeader: no tool header names the file (a patch in a reply), so a
// one-file patch shows its --- / +++ paths above the columns when it has any.
export function SplitPatchView({ text, cwd, noToolHeader = false }: { text: string; cwd?: string; noToolHeader?: boolean }) {
  const files = useMemo(() => parseUnifiedPatch(text), [text]);
  if (!files) return <PatchTextView text={text} />;
  return <SplitFilesView files={files} cwd={cwd} noToolHeader={noToolHeader} />;
}

/** Two code columns side by side, or one column of patch lines. */
export type PatchDiffLayout = "split" | "stacked";

/**
 * The patch as the viewport can show it. Two columns need two code columns side
 * by side, which a phone does not have: there the same rows read as one column
 * — a removed line above the line that replaces it, each with its own number —
 * the way the file viewer's diff has always been drawn. See `unifiedDiffLines()`.
 */
function SplitFilesView({ files, cwd, noToolHeader = false }: { files: SplitDiffFile[]; cwd?: string; noToolHeader?: boolean }) {
  const layout: PatchDiffLayout = useIsMobile() ? "stacked" : "split";
  return <PatchDiffFiles files={files} layout={layout} cwd={cwd} noToolHeader={noToolHeader} />;
}

export function PatchDiffFiles({ files, layout, cwd, noToolHeader = false, maxHeight = 560 }: {
  files: SplitDiffFile[];
  layout: PatchDiffLayout;
  cwd?: string;
  noToolHeader?: boolean;
  /** The scroller's ceiling; the turn-changes panel fills its own panel instead. */
  maxHeight?: number | null;
}) {
  const { t } = useI18n();
  const multipleFiles = files.length > 1;
  const showHeader = (file: SplitDiffFile) => multipleFiles || (noToolHeader && Boolean(file.oldPath || file.newPath));
  /** A file header names the file from where the session runs, when it is under it. */
  const shown = (path: string) => relativeToRoot(path, cwd) ?? path;

  return (
    <div style={{ maxHeight: maxHeight ?? undefined, overflowY: maxHeight === null ? "visible" : "auto", overflowX: "hidden", background: "var(--bg)" }}>
      {files.map((file, fileIndex) => {
        const stackedPath = stackedFilePath(file);
        return (
        <div
          key={fileIndex}
          style={{
            minWidth: 0,
            borderTop: fileIndex === 0 ? "none" : "1px solid var(--border)",
            fontFamily: "var(--font-mono)",
            fontWeight: "var(--font-mono-weight)",
            fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
            lineHeight: 1.55,
          }}
        >
          {showHeader(file) && layout === "split" && (
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
                position: "sticky",
                top: 0,
                zIndex: 1,
                background: "var(--bg-panel)",
                borderBottom: "1px solid var(--border)",
              }}
            >
               {/* A missing path beside a present one is a file added or deleted. */}
               <SplitDiffHeader title={shown(file.oldPath || "") || t(file.newPath ? "i18n.newFile" : "i18n.before")} side="left" />
               <SplitDiffHeader title={shown(file.newPath || "") || t(file.oldPath ? "i18n.deletedFile" : "i18n.after")} side="right" />
            </div>
          )}

          {showHeader(file) && layout === "stacked" && stackedPath && (
            <div
              title={shown(stackedPath)}
              style={{
                position: "sticky",
                top: 0,
                zIndex: 1,
                padding: "5px 10px",
                color: "var(--text-dim)",
                background: "var(--bg-panel)",
                borderBottom: "1px solid var(--border)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {shown(stackedPath)}
            </div>
          )}

          {layout === "split" && (
          <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)" }}>
            {file.rows.map((row, rowIndex) => {
              if (row.type === "hunk") {
                return null;
              }
              if (row.type === "gap") {
                return <DiffGapRow key={rowIndex} gap={row} />;
              }

              return (
                <div key={rowIndex} style={{ display: "contents" }}>
                  <SplitDiffCellView cell={row.left} side="left" />
                  <SplitDiffCellView cell={row.right} side="right" />
                </div>
              );
            })}
          </div>
          )}

          {layout === "stacked" && unifiedDiffLines(file).map((line, lineIndex) => (
            line.type === "gap"
              ? <DiffGapRow key={lineIndex} gap={line} />
              : <StackedDiffLineView key={lineIndex} line={line} />
          ))}
        </div>
        );
      })}
    </div>
  );
}

/** Unchanged lines the patch leaves out between two hunks, across the whole width. */
function DiffGapRow({ gap }: { gap: SplitDiffGap }) {
  const { t } = useI18n();
  return (
    <div
      style={{
        gridColumn: "1 / -1",
        padding: "0 10px",
        color: "var(--text-dim)",
        background: "var(--bg-panel)",
        borderTop: "1px solid var(--border)",
        borderBottom: "1px solid var(--border)",
        userSelect: "none",
      }}
    >
      {gap.count === null ? "⋯" : `⋯ ${diffGapLabel(gap.count, t)}`}
    </div>
  );
}

/** The file a stacked section is named for: the new path, the one that survives, unless the file was deleted. */
function stackedFilePath(file: SplitDiffFile): string {
  if (file.newPath && file.newPath !== "/dev/null") return file.newPath;
  return file.oldPath || file.newPath || "";
}

function StackedDiffLineView({ line }: { line: UnifiedDiffLine }) {
  return (
    <SplitDiffCellView
      side="right"
      cell={{
        // One gutter, so a removed line keeps the old number and everything else the new one.
        lineNo: line.type === "removed" ? line.oldLineNo : line.newLineNo,
        text: line.text,
        type: line.type,
      }}
    />
  );
}


function SplitDiffHeader({ title, side }: { title: string; side: "left" | "right" }) {
  return (
    <div
      title={title}
      style={{
        padding: "5px 10px",
        color: "var(--text-dim)",
        borderRight: side === "left" ? "1px solid var(--border)" : "none",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      }}
    >
      {title}
    </div>
  );
}

function SplitDiffCellView({ cell, side }: { cell: SplitDiffCell; side: "left" | "right" }) {
  const bg =
    cell.type === "added"
      ? "var(--diff-added-bg)"
      : cell.type === "removed"
      ? "var(--diff-removed-bg)"
      : cell.type === "empty"
      ? "var(--bg-subtle)"
      : "transparent";
  const marker =
    cell.type === "added" ? "+" : cell.type === "removed" ? "-" : " ";
  const markerColor =
    cell.type === "added" ? "var(--success)" : cell.type === "removed" ? "var(--danger)" : "var(--text-dim)";

  return (
    <div
      style={{
        display: "flex",
        minWidth: 0,
        background: bg,
        borderRight: side === "left" ? "1px solid var(--border)" : "none",
      }}
    >
      <span
        className="file-diff-gutter"
        style={{
          width: 42,
          padding: "0 6px",
          textAlign: "right",
          color: "var(--text-dim)",
          userSelect: "none",
          background: "var(--bg-panel)",
          borderRight: "1px solid var(--border)",
          flexShrink: 0,
        }}
      >
        {cell.lineNo ?? ""}
      </span>
      <span
        className="file-diff-marker"
        style={{
          width: 18,
          padding: "0 5px",
          color: markerColor,
          userSelect: "none",
          fontWeight: cell.type === "context" || cell.type === "empty" ? 400 : 700,
          flexShrink: 0,
        }}
      >
        {marker}
      </span>
      <span
        style={{
          flex: 1,
          minWidth: 0,
          padding: "0 10px 0 0",
          color: cell.type === "empty" ? "var(--text-dim)" : "var(--text)",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
        }}
      >
        {cell.text || "\u00a0"}
      </span>
    </div>
  );
}

function PatchTextView({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);

  return (
    <div style={{ maxHeight: 520, overflowY: "auto", overflowX: "hidden", fontFamily: "var(--font-mono)", fontWeight: "var(--font-mono-weight)", fontSize: "calc(12px + var(--chat-font-size-offset, 0px))", lineHeight: 1.55, minWidth: 0 }}>
      {lines.map((line, i) => {
        const kind =
          line.startsWith("@@") ? "hunk" :
          line.startsWith("+") && !line.startsWith("+++") ? "added" :
          line.startsWith("-") && !line.startsWith("---") ? "removed" :
          "context";
        const bg =
          kind === "added" ? "var(--diff-added-bg)" :
          kind === "removed" ? "var(--diff-removed-bg)" :
          kind === "hunk" ? "rgba(96,165,250,0.12)" :
          "transparent";
        const color =
          kind === "added" ? "var(--success)" :
          kind === "removed" ? "var(--danger)" :
          kind === "hunk" ? "var(--accent)" :
          "var(--text)";

        return (
          <div
            key={i}
            style={{
              display: "flex",
              background: bg,
              borderLeft: kind === "added"
                ? "3px solid #22c55e"
                : kind === "removed"
                ? "3px solid #f87171"
                : kind === "hunk"
                ? "3px solid var(--accent)"
                : "3px solid transparent",
            }}
          >
            <span
              style={{
                width: 48,
                padding: "0 8px",
                color: "var(--text-dim)",
                background: "var(--bg-panel)",
                borderRight: "1px solid var(--border)",
                textAlign: "right",
                userSelect: "none",
                flexShrink: 0,
              }}
            >
              {i + 1}
            </span>
            <span style={{ padding: "0 10px", whiteSpace: "pre-wrap", overflowWrap: "anywhere", color }}>
              {line || "\u00a0"}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Split diff rows for an apply_patch-style tool call. Prefers the V4A patch document in the
 * call input; the extension's applied result preview holds the complete old/new file with
 * unchanged lines, so it is only a fallback when the call input is unavailable. One call may
 * hold several file operations — each becomes its own file section.
 */
function getApplyPatchFiles(block: ToolCallContent, result?: ToolResultMessage): SplitDiffFile[] | null {
  if (!isApplyPatchToolName(block.toolName)) return null;

  const fromInput = parseApplyPatchInput(getApplyPatchInputText(block.input, block.rawInput));
  if (fromInput) return fromInput;

  const details = result && !result.isError ? (result as ToolResultMessage & { details?: unknown }).details : undefined;
  if (isRecord(details)) {
    const fromPreview = applyPatchPreviewToFiles(details.preview);
    if (fromPreview) return fromPreview;
  }

  return null;
}

/** Header label listing the files targeted by an apply_patch call. */
function summarizeApplyPatchInput(block: ToolCallContent): string | null {
  const paths = extractApplyPatchPaths(getApplyPatchInputText(block.input, block.rawInput));
  if (paths.length === 0) return null;
  return sliceText(paths.join(", "), 0, 120);
}

function getResultDiff(result: ToolResultMessage): ResultDiff | null {
  const details = (result as ToolResultMessage & { details?: unknown }).details;
  if (!isRecord(details)) return null;

  const patch = typeof details.patch === "string" ? details.patch : null;
  if (patch) return { text: patch };

  const diff = typeof details.diff === "string" ? details.diff : null;
  if (diff) return { text: diff };

  return null;
}

/** The file a result's patch changed, when it changed exactly one. */
function singlePatchPath(text: string | undefined): string | null {
  if (!text) return null;
  const files = parseUnifiedPatch(text);
  return files?.length === 1 ? stackedFilePath(files[0]) || null : null;
}

/**
 * The model a `read` result says saw a placeholder instead of its image. pi 1.6 keeps this out of the
 * content the model gets and records it in `details.imageUnsupportedByModel` (#12131); its TUI read
 * renderer draws it under the card, collapsed or not.
 */
export function readImageUnsupportedModel(toolName: string, details: unknown): string | null {
  if (toolName !== "read" || !isRecord(details)) return null;
  const model = details.imageUnsupportedByModel;
  return typeof model === "string" && model !== "" ? model : null;
}

function ResultImages({ images, isError }: { images: ImageContent[]; isError: boolean }) {
  return (
    <div
      style={{
        display: "flex",
        gap: 8,
        flexWrap: "wrap",
        padding: "10px",
        background: "var(--bg)",
        borderTop: `1px solid ${isError ? "var(--border)" : "rgba(34,197,94,0.15)"}`,
      }}
    >
      {images.map((image, index) => {
        const src = imageSrc(image);
        if (!src) return null;
        return (
          <ImagePreview
            key={`${src}-${index}`}
            src={src}
            style={{ maxWidth: "100%" }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              alt=""
              loading="lazy"
              decoding="async"
              style={{
                display: "block",
                maxWidth: "min(100%, 720px)",
                maxHeight: 520,
                borderRadius: 6,
                objectFit: "contain",
                border: "1px solid var(--border)",
              }}
            />
          </ImagePreview>
        );
      })}
    </div>
  );
}

/**
 * A subagent's report in its tool card: Markdown rendered, because what the child wrote was
 * written to be read — headings, lists, tables and code fences included. The status line the
 * result opens with stays a paragraph of its own. The chat's own compact result styling is kept,
 * at the card's size rather than the answer's; see `.markdown-tool-result`.
 */
function MarkdownResult({ text, isError, cwd, onOpenFile }: {
  text: string;
  isError: boolean;
  cwd?: string;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
}) {
  return (
    <div
      style={{
        borderTop: `1px solid ${isError ? "var(--border)" : "rgba(34,197,94,0.15)"}`,
        background: "var(--bg)",
        padding: "8px 10px",
        maxHeight: 400,
        overflow: "auto",
        // A failed run's report keeps the card's error colour: the class sets the muted one.
        color: isError ? "var(--text)" : undefined,
      }}
    >
      <SafeMarkdownBody className="markdown-tool-result" cwd={cwd} onOpenFile={onOpenFile}>{text}</SafeMarkdownBody>
    </div>
  );
}

/**
 * A shell tool's closing line, which pi appends after a blank line when the command
 * did not exit 0 (`Command exited with code 1`, `Command aborted`, …).
 */
const SHELL_STATUS_RE =
  /(?:^|\r?\n\r?\n)(Command (?:exited with code (-?\d+)|aborted|timed out after [\d.]+ seconds|terminated without an exit code))\s*$/;

/** The output apart from that line: the command's own text, colours and all. */
function splitShellStatus(text: string): { body: string; status: string | null } {
  const match = SHELL_STATUS_RE.exec(text);
  if (!match) return { body: text, status: null };
  const status = match[1];
  const start = match.index + match[0].indexOf(status);
  // The blank line that separated the two is the status div's own spacing now.
  return { body: text.slice(0, start).replace(/\n+$/, ""), status };
}

function ShellLog({ id, output, pending, children }: {
  id: string;
  output: string;
  pending: boolean;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const log = useRef<HTMLDivElement>(null);
  const [aboveEnd, setAboveEnd] = useState(false);
  const remember = useCallback((el: HTMLDivElement) => {
    if (!el.clientHeight) return;
    setAboveEnd(rememberShellScroll(id, pending, el.scrollTop, el.scrollHeight - el.clientHeight));
  }, [id, pending]);

  useLayoutEffect(() => {
    const el = log.current!;
    const restore = () => {
      if (!el.clientHeight) return;
      el.scrollTop = shellScrollTop(id, pending, el.scrollHeight - el.clientHeight);
      remember(el);
    };
    restore();
    const observer = new ResizeObserver(restore);
    observer.observe(el);
    // The viewport stops growing at 400px; the content still grows with each chunk.
    observer.observe(el.firstElementChild!);
    return () => observer.disconnect();
  }, [id, pending, remember]);

  return (
    <div className="shell-log">
      <div ref={log} className="shell-scroll" onScroll={(event) => remember(event.currentTarget)}>
        <div>{children}</div>
      </div>
      {output && (
        <div>
          <MessageCopyButton text={output} iconLabel={t("session.copy", { value: t("session.output") })} />
          {aboveEnd && (
            <button type="button" className="shell-action" title={t("bgTasks.scrollToLatest")} aria-label={t("bgTasks.scrollToLatest")}
              onClick={() => {
                const el = log.current!;
                el.scrollTop = el.scrollHeight;
                remember(el);
              }}>
              ↓
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function PairedResult({ text, isEmpty, isError, shellId, powershell, pending = false, filePath = null }: {
  text: string;
  isEmpty: boolean;
  isError: boolean;
  /** A shell call: its output is what a terminal would have left on screen. */
  shellId?: string;
  /** This is a `powershell` call, whose output PowerShell coloured itself. */
  powershell?: boolean;
  /** A shell's live output, before the call's final result. */
  pending?: boolean;
  /** The file whose text this is, for its colors. */
  filePath?: string | null;
}) {
  const { t } = useI18n();
  // PowerShell supplies its own colours; keep its appended process status separate.
  const shell = shellId !== undefined;
  const shown = shell ? collapseTerminalOverwrites(text) : text;
  const split = powershell ? splitShellStatus(shown) : null;
  const body = split ? split.body : shown;
  const status = split ? split.status : null;
  const showPre = isEmpty || body !== "";
  const content = (
    <>
      {showPre && (
        <pre
          style={{
            margin: 0,
            padding: "8px 10px",
            color: isEmpty ? "var(--text-dim)" : isError ? "var(--text)" : "var(--text-muted)",
            fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
            lineHeight: 1.5,
            overflow: shell ? undefined : "auto",
            maxHeight: shell ? undefined : 400,
            background: "var(--bg)",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            wordBreak: shell ? "normal" : "break-all",
            fontStyle: isEmpty ? "italic" : "normal",
            opacity: isEmpty ? 0.6 : 1,
          }}
        >
          {isEmpty ? t("i18n.noOutput") : filePath !== null ? <FileText text={text} path={filePath} /> : powershell ? <PowerShellOutput text={body} succeeded={!isError} /> : shell && isError ? <FailureOutput text={body} /> : body}
        </pre>
      )}
      {status !== null && (
        <div
          style={{
            padding: showPre ? "0 10px 8px" : "8px 10px",
            background: "var(--bg)",
            color: status === "Command aborted" ? "var(--text-muted)" : "var(--danger)",
            fontFamily: "var(--font-mono)",
            fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
            lineHeight: 1.5,
            whiteSpace: "pre-wrap",
            wordBreak: "break-all",
          }}
        >
          {status}
        </div>
      )}
    </>
  );
  return (
    <div style={{
      borderTop: `1px solid ${isError || shell || pending ? "var(--border)" : "rgba(34,197,94,0.15)"}`,
      background: shell || isError ? "var(--bg)" : "var(--bg-subtle)",
    }}>
      {isError && !shell && !isEmpty && (
        <div className="tool-failure-output">
          <span>{t("session.output")}</span>
          <MessageCopyButton text={text} iconLabel={t("session.copy", { value: t("session.output") })} />
        </div>
      )}
      {shell ? (
        <ShellLog id={shellId} output={isEmpty ? "" : powershell ? stripAnsi(shown) : shown} pending={pending}>
          {content}
        </ShellLog>
      ) : content}
    </div>
  );
}

function CompactionMessageView({ message, sessionId }: { message: CustomMessage; sessionId?: string }) {
  const { t, locale } = useI18n();
  // Collapsed by default, as in pi's TUI: a summary can run to pages.
  const [expanded, setExpanded] = useState(false);
  const { ref: headerRef, holdPlace } = useFoldInPlace<HTMLButtonElement>(expanded);
  const summary = getMessageText(message.content);
  const time = formatTime(message.timestamp, locale);
  const tokensBefore = (message.details as { tokensBefore?: unknown } | undefined)?.tokensBefore;
  // pi's notices.compactionCosts (#1265): what the compaction billed, in its card.
  const costNotice = getTranscriptNotices(message).find((notice) => notice.kind === "summary_cost" && notice.source === "compaction");

  return (
    <div style={{ marginBottom: 16 }}>
      <div
        data-transcript-card=""
        style={{
          border: "1px solid var(--border)",
          borderRadius: 8,
          overflow: "clip",
          background: "var(--bg)",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "7px 10px",
            borderBottom: "1px solid var(--border)",
            background: "var(--bg-panel)",
            color: "var(--text-muted)",
          }}
        >
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 650 }}>
            compaction
          </span>
          {time && <span style={{ marginLeft: "auto", color: "var(--text-dim)", fontSize: 10 }}>{time}</span>}
        </div>

        <div style={{ padding: "11px 13px 12px" }}>
          <button
            ref={headerRef}
            type="button"
            aria-expanded={expanded}
            title={expanded ? t("i18n.collapse") : t("i18n.expand")}
            className={`transcript-card-header${expanded ? " is-open" : ""}`}
            onClick={() => {
              if (expanded) holdPlace();
              setExpanded((v) => !v);
            }}
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: 8,
              width: "100%",
              // Open, the text scrolls away under it: 6px of the gap below are its own.
              padding: expanded ? "0 0 6px" : 0,
              border: "none",
              background: "var(--bg)",
              color: "var(--text)",
              cursor: "pointer",
              font: "inherit",
              textAlign: "left",
            }}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, marginTop: 4, color: "var(--text-muted)", transform: expanded ? "rotate(90deg)" : "none", transition: "transform 0.15s" }}>
              <polyline points="4 2.5 7.5 6 4 9.5" />
            </svg>
            <span style={{ minWidth: 0 }}>
              <span style={{ display: "block", fontSize: "calc(15px + var(--chat-font-size-offset, 0px))", fontWeight: 700, lineHeight: 1.35 }}>
                {t("i18n.conversationCompacted")}
              </span>
              {typeof tokensBefore === "number" && Number.isFinite(tokensBefore) && (
                <span style={{ display: "block", marginTop: 3, color: "var(--text-muted)", fontSize: "calc(13px + var(--chat-font-size-offset, 0px))", lineHeight: 1.5 }}>
                  {t("i18n.compactedFromTokens", { tokens: tokensBefore.toLocaleString(locale) })}
                </span>
              )}
              {costNotice && (
                <span style={{ display: "block", marginTop: 2, color: TRANSCRIPT_NOTICE_WARNING_COLOR, fontSize: "calc(12px + var(--chat-font-size-offset, 0px))", lineHeight: 1.5 }}>
                  {transcriptNoticeText(t, costNotice)}
                </span>
              )}
            </span>
          </button>
          {expanded && <CompactionSummaryDetails summary={summary} sessionId={sessionId} />}
        </div>
      </div>
    </div>
  );
}

export function CompactionSummaryDetails({ summary, sessionId }: { summary: string; sessionId?: string }) {
  const { t } = useI18n();
  const parsedSummary = useMemo(() => parseCompactionSummary(summary), [summary]);

  return (
    // The card's own header is the one that sticks: its height varies, so a fence's
    // in here would have no fixed place under it.
    <div style={{ marginTop: 4, "--stuck-top": "auto" } as CSSProperties}>
      {parsedSummary.body ? (
        <MarkdownBody className="markdown-compaction-message" sessionId={sessionId}>{parsedSummary.body}</MarkdownBody>
      ) : (
         <span style={{ color: "var(--text-dim)", fontSize: 12 }}>{t("i18n.noSummary")}</span>
      )}
      <CompactionFileMetadata readFiles={parsedSummary.readFiles} modifiedFiles={parsedSummary.modifiedFiles} />
    </div>
  );
}

function CompactionFileMetadata({ readFiles, modifiedFiles }: { readFiles: string[]; modifiedFiles: string[] }) {
  const { t } = useI18n();
  const total = readFiles.length + modifiedFiles.length;
  if (total === 0) return null;

  const parts = [];
  if (readFiles.length > 0) parts.push(`${readFiles.length} read`);
  if (modifiedFiles.length > 0) parts.push(`${modifiedFiles.length} modified`);

  return (
    <details className="compaction-file-details">
       <summary>{t("i18n.fileContext", { details: parts.join(", ") })}</summary>
       {modifiedFiles.length > 0 && <CompactionFileList title={t("i18n.modifiedFiles")} files={modifiedFiles} />}
       {readFiles.length > 0 && <CompactionFileList title={t("i18n.readFiles")} files={readFiles} />}
    </details>
  );
}

function CompactionFileList({ title, files }: { title: string; files: string[] }) {
  return (
    <div className="compaction-file-section">
      <div className="compaction-file-title">{title}</div>
      <ul className="compaction-file-list">
        {files.map((file) => (
          <li key={file}>{file}</li>
        ))}
      </ul>
    </div>
  );
}

/** A collapsed custom message's one-line preview: its first 300 units, never half an emoji. */
export function customMessagePreview(text: string): string {
  return sliceText(text, 0, 300).replace(/\s+/g, " ").trim();
}

function CustomMessageView({ message, cwd, sessionId, onOpenFile }: { message: CustomMessage; cwd?: string; sessionId?: string; onOpenFile?: (filePath: string, target?: FileLinkTarget) => void }) {
  const { t, locale } = useI18n();
  // Expanded by default: pi's TUI always draws a displayed custom message in full.
  const [contentExpanded, setContentExpanded] = useState(true);
  const { ref: headerRef, holdPlace } = useFoldInPlace<HTMLDivElement>(contentExpanded);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const text = getMessageText(message.content);
  const images = getMessageImages(message.content);
  const hasDetails = message.details !== undefined;
  const detailsText = hasDetails ? safeJson(message.details) : "";
  const title = message.customType === BG_TASK_KILLED_CUSTOM_TYPE
    ? t("bgTasks.killedTitle")
    : formatCustomType(message.customType);
  const isBgTaskNotification = message.customType === BG_TASK_NOTIFICATION_CUSTOM_TYPE;
  // A batch of settled background reports is one queue element holding one text block per report.
  // It renders as one card per report — the card that report always had, named by its entry in
  // `details.reports`. A single card took every report's own header, collapse and copy away and
  // put a subagent report's model-only guard on the screen. The batch's type is spelled out here:
  // `lib/settled-report-note.ts` imports `node:crypto` and cannot be pulled into a component.
  const batchReports = (message.details as { kind?: string; reports?: { id?: string; customType?: string; details?: unknown }[] } | undefined)?.reports;
  const isSettledReportBatch = (message.details as { kind?: string } | undefined)?.kind === "pi-web-settled-reports";
  const batchBlocks = typeof message.content === "string"
    ? []
    : message.content
        .filter((block): block is TextContent => block.type === "text")
        .map((block) => block.text);
  const time = formatTime(message.timestamp, locale);
  const copyTarget = text || detailsText;

  // One card per report: the report's own custom type picks the body, its own `details` rides
  // along, and the header, the collapse and the copy are the ones that card always had. The
  // synthetic message is not a batch, so this terminates on the report's own type.
  if (isSettledReportBatch && batchBlocks.length > 0) {
    return (
      <>
        {batchBlocks.map((blockText, index) => (
          <CustomMessageView
            key={batchReports?.[index]?.id ?? index}
            message={{
              role: "custom",
              customType: batchReports?.[index]?.customType ?? message.customType,
              content: blockText,
              display: true,
              details: batchReports?.[index]?.details,
              timestamp: message.timestamp,
            }}
            cwd={cwd}
            onOpenFile={onOpenFile}
          />
        ))}
      </>
    );
  }

  // A withdrawn batch is still one custom message; with no report left it has nothing to show.
  if (isSettledReportBatch && batchBlocks.length === 0) return null;

  return (
    <div
      style={{ marginBottom: 16 }}
      className="message-action-host"
    >
      <div
        data-transcript-card=""
        style={{
          border: "1px solid var(--border)",
          borderRadius: 8,
          overflow: "clip",
          background: "var(--bg)",
        }}
      >
        <div
          ref={headerRef}
          className={`transcript-card-header${contentExpanded ? " is-open" : ""}`}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "7px 10px",
            borderBottom: contentExpanded ? "1px solid var(--border)" : "none",
            background: "var(--bg-panel)",
            color: "var(--text-muted)",
            fontSize: 12,
          }}
        >
          <button
            type="button"
            onClick={() => {
              if (contentExpanded) holdPlace();
              setContentExpanded((v) => !v);
            }}
            aria-expanded={contentExpanded}
            title={contentExpanded ? t("i18n.collapse") : t("i18n.expand")}
            style={{
              display: "flex",
              alignItems: "center",
              gap: 8,
              minWidth: 0,
              flex: 1,
              padding: 0,
              border: "none",
              background: "none",
              color: "inherit",
              cursor: "pointer",
              fontSize: "inherit",
              textAlign: "left",
            }}
          >
            <span style={{ color: "var(--text-muted)", fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 650, flexShrink: 0 }}>
              {title}
            </span>
            {!contentExpanded && text && (
              <span dir="auto" style={{ color: "var(--text-dim)", fontSize: 11, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
                {getCustomMessagePreview(text)}
              </span>
            )}
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="var(--text-dim)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, marginLeft: "auto", transform: contentExpanded ? "rotate(180deg)" : "none", transition: "transform 0.15s" }}>
              <polyline points="2 3.5 5 6.5 8 3.5" />
            </svg>
          </button>
        </div>

        {contentExpanded && (
          <>
            {/* A fence's header stops under the card's, 31px tall. */}
            <div style={{ padding: "6px 9px", "--stuck-top": "calc(var(--card-stuck-top, calc(var(--spacing) * -4)) + 31px)" } as CSSProperties}>
              {images.length > 0 && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: text ? 8 : 0 }}>
                  {images.map((img, i) => {
                    const src = imageSrc(img);
                    if (!src) return null;
                    return (
                      <ImagePreview key={i} src={src}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={src}
                          alt=""
                          style={{ maxWidth: 240, maxHeight: 240, borderRadius: 6, objectFit: "contain", display: "block", border: "1px solid var(--border)" }}
                        />
                      </ImagePreview>
                    );
                  })}
                </div>
              )}
              {text
                ? <BgTaskNotificationView
                    text={text}
                    fallback={isBgTaskNotification
                      ? <pre style={{ margin: 0, color: "var(--text-muted)", fontSize: 12, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{stripBgTaskNotificationPrefix(text)}</pre>
                      : <MarkdownBody className="markdown-custom-message" keepTextLayout cwd={cwd} sessionId={sessionId} onOpenFile={onOpenFile}>{stripSubagentNotificationPrefix(text)}</MarkdownBody>}
                  />
                : <span style={{ color: "var(--text-dim)", fontSize: 12 }}>{t("i18n.noMessage")}</span>}
            </div>

            {hasDetails && detailsExpanded && (
              <pre
                style={{
                  margin: 0,
                  padding: "9px 10px",
                  borderTop: "1px solid var(--border)",
                  background: "var(--bg)",
                  color: "var(--text-muted)",
                  fontSize: "calc(12px + var(--chat-font-size-offset, 0px))",
                  lineHeight: 1.5,
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  maxHeight: 360,
                  overflow: "auto",
                  fontFamily: "var(--font-mono)",
                }}
              >
                {detailsText}
              </pre>
            )}
          </>
        )}
      </div>

      {/* The row under an assistant reply: Copy on hover, the time at the end. */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
        {copyTarget && <MessageCopyButton text={copyTarget} />}
        {hasDetails && contentExpanded && (
          <button
            type="button"
            onClick={() => setDetailsExpanded((v) => !v)}
            aria-expanded={detailsExpanded}
            style={MESSAGE_ACTION_STYLE}
            onMouseEnter={(e) => { e.currentTarget.style.color = "var(--accent)"; }}
            onMouseLeave={(e) => { e.currentTarget.style.color = "var(--text-dim)"; }}
          >
            {detailsExpanded ? t("i18n.hideDetails") : t("i18n.showDetails")}
          </button>
        )}
        {time && <span style={{ fontSize: 10, color: "var(--text-dim)", marginLeft: "auto", whiteSpace: "nowrap" }}>{time}</span>}
      </div>
    </div>
  );
}

function getMessageText(content: CustomMessage["content"] | UserMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .filter((b): b is TextContent => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

function getMessageImages(content: CustomMessage["content"] | UserMessage["content"]): ImageContent[] {
  if (typeof content === "string") return [];
  return content.filter((b): b is ImageContent => b.type === "image");
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function getToolCallInputText(block: ToolCallContent): string {
  return block.rawInput ?? JSON.stringify(block.input, null, 2);
}

function formatCustomType(type: string): string {
  return type || "extension";
}

/**
 * The collapsed card's one-line preview of a custom message. A background report's first
 * paragraph is a guard for the model alone, so the preview reads the text with it taken back
 * off: the header is on screen like any body is. Both reports carry one — a background
 * command's and a subagent's — and neither belongs in a header.
 */
export function getCustomMessagePreview(text: string): string {
  const body = stripReportGuards(text);
  return sliceText(body, 0, 300).replace(/\s+/g, " ").trim();
}


export function formatUsage(usage: {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: { total: number };
}): StatPart[] {
  // pi's TUI footer: ↑1.2k ↓567 R8.9k W12, with its formatTokens().
  const parts: StatPart[] = [];
  if (usage.input) parts.push({ icon: "up", before: "↑", text: formatNoticeTokens(usage.input) });
  if (usage.output) parts.push({ icon: "down", before: "↓", text: formatNoticeTokens(usage.output) });
  if (usage.cacheRead) parts.push({ text: `R${formatNoticeTokens(usage.cacheRead)}` });
  if (usage.cacheWrite) parts.push({ text: `W${formatNoticeTokens(usage.cacheWrite)}` });
  if (usage.cost?.total) parts.push({ text: `$${usage.cost.total.toFixed(4)}` });
  return parts;
}

/** One count of the stats line; `before`/`after` are copied and read aloud, not shown. */
export interface StatPart {
  text: string;
  icon?: "up" | "down" | "clock";
  before?: string;
  after?: string;
}

// The turn's time is text in its own footer (components/TurnFooter.tsx), not a count here, so
// this holds the two arrows only: upstream draws the time with a clock glyph in its stats line.
const STAT_ICON_PATHS = {
  up: "M6 10.5V1.5M2.5 5 6 1.5 9.5 5",
  down: "M6 1.5v9M2.5 7 6 10.5 9.5 7",
  clock: "M6 3v3l2 1.2M6 10.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Z",
};

// Unseen but still text: font-size 0 stays in a copied selection, where a
// zero-width overflow box drops it and sr-only's absolute box adds a line break.
const HIDDEN_STAT_TEXT: CSSProperties = { fontSize: 0 };

// ↑ and ↓ come from whatever font has them: Segoe UI or a CJK fallback on
// Windows draws them small, heavy or off the baseline. The icons are drawn
// here instead; their text stays, zero-width, for copying and screen readers.
// Everything stays inline: a block or flex box would copy as a line break
// between the icon and its count.
export function UsagePart({ part }: { part: StatPart }) {
  if (!part.icon) return <span>{part.text}</span>;
  return (
    <span>
      {part.before && <span style={HIDDEN_STAT_TEXT}>{part.before}</span>}
      <svg
        width={9}
        height={9}
        viewBox="0 0 12 12"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
        style={{ display: "inline", verticalAlign: "-0.05em", marginRight: 1 }}
      >
        <path d={STAT_ICON_PATHS[part.icon]} />
      </svg>
      {part.text}
      {part.after && <span style={HIDDEN_STAT_TEXT}>{part.after}</span>}
    </span>
  );
}

function BashExecutionView({ message, sessionId }: { message: BashExecutionMessage; sessionId?: string }) {
  const { t } = useI18n();
  const [fullOutput, setFullOutput] = useState<string | null>(null);
  const [loadingFull, setLoadingFull] = useState(false);
  const [fullError, setFullError] = useState<string | null>(null);

  const isPending = !message.output && message.exitCode === undefined && !message.cancelled;
  const isError = message.cancelled || (message.exitCode !== undefined && message.exitCode !== 0);
  const fullOutputUrl = sessionId && message.fullOutputPath
    ? `/api/agent/${encodeURIComponent(sessionId)}/bash-output?path=${encodeURIComponent(message.fullOutputPath)}`
    : null;
  const fullShown = fullOutput !== null;
  const displayOutput = fullOutput ?? message.output;

  async function loadFullOutput() {
    if (!fullOutputUrl) return;
    setLoadingFull(true);
    setFullError(null);
    try {
      const res = await fetch(fullOutputUrl);
      const d = await res.json().catch(() => null) as { success?: boolean; data?: { output?: string } } | null;
      if (d?.success) {
        setFullOutput(d.data?.output ?? "");
      } else {
        // 413: past the inline limit, the download still streams it.
        setFullError(t(res.status === 413 ? "chat.fullOutputTooLarge" : "chat.fullOutputUnavailable"));
      }
    } catch {
      setFullError(t("chat.fullOutputUnavailable"));
    } finally {
      setLoadingFull(false);
    }
  }

  // Reuse the existing ToolCallBlock so user-run bash looks identical to an
  // agent-run bash tool call: same header, collapse behavior, result pane.
  // Synthesize an equivalent ToolCallContent + ToolResultMessage pair.
  const toolName = message.excludeFromContext ? "bash (local)" : "bash";
  const block: ToolCallContent = {
    type: "toolCall",
    toolCallId: `bash-${message.timestamp ?? ""}`,
    toolName,
    input: { command: message.command },
  };
  const result: ToolResultMessage | undefined = isPending
    ? undefined
    : {
        role: "toolResult",
        toolCallId: block.toolCallId,
        toolName,
        content: displayOutput ? [{ type: "text", text: displayOutput }] : [],
        isError,
        timestamp: message.timestamp,
      };

  // pi keeps the end of a long output (2000 lines or 50KB) and writes all of it
  // to a temp file. The card's result is that end, so the line under it says so
  // and offers the rest, or says why pi could not save it, as pi's
  // `bashTruncationNote()`. It sits inside the expanded card: loading the file
  // changes the text right above it.
  const linkStyle: CSSProperties = { color: "var(--accent)", fontSize: 11, textDecoration: "underline" };
  const truncationNote = fullError
    ?? (fullShown ? t("chat.fullOutputShown")
      : !fullOutputUrl && message.fullOutputError ? t("chat.fullOutputNotSaved", { error: message.fullOutputError })
      : t("chat.outputTruncated"));
  const fullOutputFooter = message.truncated ? (
    <div
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "baseline",
        gap: "2px 10px",
        padding: "5px 10px",
        fontSize: 11,
        color: "var(--text-dim)",
        borderTop: "1px solid var(--border)",
      }}
    >
      <span role="status">{truncationNote}</span>
      {fullOutputUrl && !fullShown && (
        <button
          type="button"
          onClick={loadFullOutput}
          disabled={loadingFull}
          style={{ ...linkStyle, background: "none", border: "none", cursor: loadingFull ? "default" : "pointer", padding: 0 }}
        >
          {loadingFull ? t("chat.loadingFullOutput") : t("chat.viewFullOutput")}
        </button>
      )}
      {fullOutputUrl && (
        <a href={`${fullOutputUrl}&download=1`} style={linkStyle}>
          {t("chat.downloadFullOutput")}
        </a>
      )}
    </div>
  ) : null;

  // No top margin: transcript rows keep their margins inside (useSkipOffscreenRows),
  // so the row above already ends in its gap.
  return (
    <div style={{ marginBottom: 6 }}>
      <ToolCallBlock block={block} result={result} resultFooter={fullOutputFooter} cancelled={message.cancelled} exitCode={message.exitCode} />
    </div>
  );
}

const WRITE_VIEW_KEYS = new Set(["path", "file_path", "content"]);

// A write's file text in place of its JSON: the header already shows the path.
// Streamed input is still incomplete JSON, and any other argument (a mode, a
// title) would vanish from this view, so those calls, and an empty file, keep
// the generic view.
function getWrittenFileText(block: ToolCallContent): string | null {
  if (block.rawInput !== undefined || !isWriteToolName(block.toolName)) return null;
  const { content } = block.input;
  if (typeof content !== "string" || content === "") return null;
  return Object.keys(block.input).every((key) => WRITE_VIEW_KEYS.has(key)) ? content : null;
}

/** The file a call names, as pi's `read` and `write` take it. */
function toolFilePath(block: ToolCallContent): string | null {
  const path = block.input?.file_path ?? block.input?.path;
  return typeof path === "string" && path !== "" ? path : null;
}
