"use client";

import { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import { useNoticeQueue } from "@/hooks/useNoticeQueue";
import { arrivingNotifications, RAIL_NOTIFICATION_EVENT_TYPE, type RailNotification, type RailNotificationEvent } from "@/lib/background-notifications";
import { stripAnsi } from "@/lib/ansi";
import { clampThinkingLevel } from "@/lib/thinking-levels";
import type {
  AgentMessage,
  BlockingExtensionUiRequest,
  ExtensionStatusItem,
  ExtensionUiRequest,
  ExtensionWidgetItem,
  SessionInfo,
  SessionTreeNode,
  ToolResultMessage,
  UserMessage,
  WebCardWait,
} from "@/lib/types";
import { isBlockingExtensionUiRequest } from "@/lib/browser-notifications";
import { normalizeToolCalls } from "@/lib/normalize";
import { AgentCommandError, agentStatusUrl, EXTENSION_REPORTED_CODE, isPromptRejectedError, sendAgentCommand } from "@/lib/agent-client";
import { createSideChat, SIDE_REFUSAL_MESSAGES } from "@/lib/side-chat-client";
import { missingCwdFromBody } from "@/lib/missing-cwd";
import { copyFailureMessage, linkFolderFailureMessage } from "@/lib/sidebar-actions";
import {
  deleteSessionViewSnapshot,
  getSessionViewSnapshot,
  runningWindowTooWide,
  setSessionViewSnapshot,
  snapshotCoversLoadedEntries,
  type SessionViewSnapshot,
} from "@/lib/session-view-cache";
import { sessionViewFlight, sessionViewReadUrl, snapshotOfSessionRead } from "@/lib/session-view-prefetch";
import { fromLoadedStart, HISTORY_PAGE_SIZE } from "@/lib/chat-lazy-load";
import type { EntryLabels } from "@/lib/entry-labels";
import { getUserMessageDraftImages, getUserMessageText, restoreHistoryUploads } from "@/lib/composer-images";
import { skillExpansionToCommand } from "@/lib/slash-display";
import { clearDraft, getDraft, holdStoredDraft, parkedNewSessionDraftKey, rekeyDraft, restoreDraftSubmission, setDraft, type ChatDraft } from "@/lib/draft-store";
import { getPreferredToolPreset, setPreferredToolPreset } from "@/lib/tool-preset-preference";
// `getPresetFromTools` is imported with the rest of this module's tool-presets
// names on purpose: a dynamic `import()` of the same module emits a chunk of its
// own, and a navigation that starts while it is in flight aborts the fetch —
// WebKit reports that as "Importing a module script failed", which the browser
// suite counts as an error.
import { workspaceKeyOf } from "@/lib/workspace-memory";
import { CONFIGURED_TOOL_PRESET, getPresetFromToolNames, getPresetFromTools, getToolNamesForPreset, type ToolEntry, type ToolPreset } from "@/lib/tool-presets";
import type { SessionStatsInfo } from "@/lib/pi-types";
import { mergeSessionStats, type SessionFileStats } from "@/lib/session-stats";
import { formatSessionSummary } from "@/lib/session-stats-format";
import { userMessageKey } from "@/lib/prompt-recovery";
import { carryMessageKeys, messageRenderKeys, withLiveUserEntryId, type DeliveredUserMessage } from "@/lib/message-keys";
import { createIdleMessageReads, entriesAfter } from "@/lib/idle-message-read";
import { withImageUrls } from "@/lib/live-images";
import { isBlankUserMessage, isHiddenCustomMessage } from "@/lib/message-display";
import {
  AgentEventConnection,
  canReleaseHiddenEventStream,
  SESSION_LEASE_TIMEOUT_MS,
  sessionLeaseShowsActivity,
  type SessionLeaseReply,
} from "@/lib/agent-event-connection";
import { HIDDEN_PAGE_GRACE_MS } from "@/hooks/usePageHidden";
import type { DebugClientLease, DebugClientSession, DebugEventConnectionSnapshot, DebugStreamCloseReason } from "@/lib/debug-types";
import { pageId, peekPageId, trackEventSource } from "@/lib/page-debug";
import type { TranslationParams } from "@/lib/i18n/types";
import { AGENT_EVENT_HEARTBEAT_MS, isNestedToolExecutionEvent, isSystemMessageEvent, toolResultFromExecutionEnd } from "@/lib/agent-event-wire";
import { runNotice } from "@/lib/notification-reply";
import { openEventStream } from "@/lib/shared-event-source";
import { createCustomUiInputQueue, type CustomUiInput } from "@/lib/custom-ui-input";
import { runStatePhase } from "@/lib/chat-phase-label";
import { getToolExecutionProgress } from "@/lib/tool-execution-progress";
import { CODEMODE_TOOL_NAME, getCodemodeProgress } from "@/lib/codemode-view";
import { updateExtensionWidgets } from "@/lib/extension-widgets";
import { createShownNotices, extensionErrorMessage } from "@/lib/startup-issues";
import { bareMcpOpensSettings } from "@/lib/mcp-command";
import { copyText } from "@/lib/clipboard";
import type { SettingsSection } from "@/lib/settings-navigation";
import { withTranscriptNotices, type TranscriptNotice } from "@/lib/transcript-notices";
import { applyToolClockEvent, endedToolClocks, NO_TOOL_CLOCKS, withoutToolClock, type ToolClocks } from "@/lib/tool-clock";
import {
  enqueueExtensionUiRequest,
  isPanelWebCardRequest,
  removeExtensionUiRequest,
  retainExtensionUiRequests,
  upsertExtensionUiRequest,
} from "@/lib/extension-ui-queue";
import {
  CHAT_SCROLL_REATTACH_TOLERANCE,
  CHAT_SCROLL_TAIL_TOLERANCE,
  CHAT_TAIL_FOLLOW_FRAME_MS,
  getLiveFollowAttached,
  getTailFollowScrollTop,
  shouldShowScrollToLatest,
} from "@/lib/chat-lazy-load";
import {
  createStreamingStore,
  type ClientAssistantMessageEvent,
} from "@/lib/streaming-message";

export interface SessionData {
  sessionId: string;
  filePath: string;
  totalActiveMs: number;
  tree: SessionTreeNode[];
  leafId: string | null;
  toolNames?: string[];
  /** Opaque freshness token for the session view cache (summary tree reads). */
  snapshotRevision?: string | null;
  /** "summary" when `tree` carries the body-free navigation format. */
  treeFormat?: "summary";
  /** pi's entry labels, by the id of the entry each marks; absent when the session has none. */
  labels?: EntryLabels;
  context: {
    messages: AgentMessage[];
    entryIds: string[];
    oldestEntryId: string | null;
    hasMore: boolean;
    turnsBefore: number;
    thinkingLevel: string;
    model: { provider: string; modelId: string } | null;
  };
  /** Cumulative usage over ALL session-file entries (incl. compacted history). */
  stats?: SessionFileStats;
  /** True when GET ?force=1 dropped a stale live wrapper and rebuilt from disk. */
  wrapperRebuilt?: boolean;
}

type AgentEvent = (import("@/lib/agent-events").AgentWireEvent | import("@/lib/agent-events").PiWebAgentEvent) & { type: string };

/** The answer to a read that named the revision on screen (`known`), while the session is still at it. */
type UnchangedSessionRead = Pick<SessionData, "sessionId" | "filePath" | "leafId" | "toolNames" | "snapshotRevision"> & { unchanged: true };

function sessionDataOfSnapshot(sid: string, cached: SessionViewSnapshot): SessionData {
  return {
    sessionId: sid,
    filePath: "",
    totalActiveMs: cached.totalActiveMs ?? 0,
    tree: cached.summaryTree as SessionData["tree"],
    leafId: cached.leafId,
    ...(cached.labels ? { labels: cached.labels } : {}),
    context: {
      messages: cached.messages,
      entryIds: cached.entryIds,
      oldestEntryId: cached.oldestEntryId,
      hasMore: cached.hasMore,
      turnsBefore: cached.turnsBefore,
      thinkingLevel: cached.thinkingLevel,
      model: cached.model,
    },
    stats: cached.stats as SessionData["stats"],
  };
}

interface CompactCommandResult {
  tokensBefore?: number;
  estimatedTokensAfter?: number;
}

interface LastAssistantTextResponse {
  text?: string;
}

type AgentStateResponse = {
  model?: { provider: string; id: string };
  contextUsage?: { percent: number | null; contextWindow: number; tokens: number | null } | null;
  /** Active time over the live wrapper's entries (the snapshot carries the same field). */
  totalActiveMs?: number;
  systemPrompt?: string;
  thinkingLevel?: string;
  isStreaming?: boolean;
  isPromptRunning?: boolean;
  isBashRunning?: boolean;
  isCompacting?: boolean;
  autoCompactionEnabled?: boolean;
  extensionStatuses?: ExtensionStatusItem[];
  extensionWidgets?: ExtensionWidgetItem[];
  extensionFooter?: string[] | null;
  extensionHeader?: string[] | null;
  editorSuggestion?: string | null;
  queuedMessages?: { steering?: string[]; followUp?: string[] } | null;
};

export interface QueuedMessages {
  steering: string[];
  followUp: string[];
}

/** One message Stop took out of pi's queue, still tagged with how it was meant to arrive. */
export interface QueuedAfterStop {
  text: string;
  behavior: "steer" | "followUp";
}

/** The messages without that one (by identity, its last occurrence); the same array when it is absent. */
function withoutMessage(messages: AgentMessage[], message: AgentMessage): AgentMessage[] {
  const index = messages.lastIndexOf(message);
  return index === -1 ? messages : [...messages.slice(0, index), ...messages.slice(index + 1)];
}

function isSlashCommandMessage(message: AgentMessage): boolean {
  return message.role === "user" && typeof message.content === "string" && message.content.trim().startsWith("/");
}

function countUserMessages(messages: readonly AgentMessage[], key: string): number {
  return messages.reduce((count, message) => (
    message.role === "user" && userMessageKey(message) === key ? count + 1 : count
  ), 0);
}

function normalizeQueuedMessages(q?: { steering?: string[]; followUp?: string[] } | null): QueuedMessages {
  return { steering: q?.steering ?? [], followUp: q?.followUp ?? [] };
}

/** What the wrapper's `abort` answers with: what pi's queue held at the moment of stopping
 * (a prompt parked behind a compaction comes back with the images it was sent with), and the
 * prompt it took back out of the transcript when the stopped run never answered it. */
type AbortCommandResult = {
  queuedMessages?: RecalledPrompts | null;
  retractedPrompt?: { entryId?: string; text?: string } | null;
};

/** Those texts in pi's own delivery order: steering leads, follow-ups wait behind it. */
function queuedAfterStop(result: AbortCommandResult | null | undefined): QueuedAfterStop[] {
  const queued = result?.queuedMessages;
  return [
    ...(queued?.steering ?? []).map((text) => ({ text, behavior: "steer" as const })),
    ...(queued?.followUp ?? []).map((text) => ({ text, behavior: "followUp" as const })),
  ];
}

type ExtensionUiDialogRequest = Extract<ExtensionUiRequest, { method: "select" | "confirm" | "input" | "editor" }>;
type ExtensionUiCustomRequest = Extract<ExtensionUiRequest, { method: "custom" }>;
export type { NoticeItem, NoticeType } from "@/lib/notice-queue";

export type AgentPhase =
  | { kind: "waiting_model" }
  | { kind: "running_command" }
  | { kind: "running_tools"; tools: { id: string; name: string; progress?: string }[] }
  | null;

export interface CompactResultInfo {
  reason: "manual" | "threshold" | "overflow" | "auto" | string;
  tokensBefore: number;
  estimatedTokensAfter: number;
}

export interface SlashCommandInfo {
  name: string;
  description?: string;
  source: "extension" | "prompt" | "skill";
  sourceInfo?: {
    path: string;
    source: string;
    scope: "user" | "project" | "temporary";
    origin: "package" | "top-level";
    baseDir?: string;
  };
}

export type BuiltinSlashCommandResult =
  | { handled: false }
  | { handled: true; message?: string; error?: string; action?: "openSessionStats" | "openSettings" | "compact" | "openSideChat" };

/**
 * A `!` command on its way into the transcript: running, or finished during a run, whose
 * result pi holds until the run ends (`recordBashResult`) and writes before `agent_settled`.
 * The first session read after the run's end has it, and the card goes then.
 */
export interface PendingBash {
  command: string;
  excludeFromContext: boolean;
  /** When it started, the card's identity (its expanded state is per card). */
  startedAt: number;
  /** What the command printed so far, the tail of the wrapper's `bash_output` snapshots; the result replaces it. */
  liveOutput?: string;
  result?: { output: string; exitCode?: number; cancelled?: boolean; truncated?: boolean; fullOutputPath?: string };
}

/** How a run ended, for the completion sound and notifications. */
export interface AgentEndInfo {
  /** The run was stopped (Esc, Stop, another client's abort), not finished: nothing to announce. */
  aborted: boolean;
  /** The run ended on an error (a refused key, a quota, retries used up): announced as such. */
  failed?: boolean;
  /** How the run's answer begins (runNotice()), for the notification. */
  reply?: string;
  /**
   * Subagents of this session are still at work and will report back with a run of their own:
   * the task is not done yet, so nothing to announce either (#1434).
   */
  subagentsActive?: boolean;
}

export interface UseAgentSessionOptions {
  session: SessionInfo | null;
  sessionRunning?: boolean;
  newSessionCwd: string | null;
  newSessionDraftKey: string | null;
  /** A run ended; `aborted` when it was stopped rather than finished (pi's `agent_settled.aborted`), `failed` when it ended on an error. */
  onAgentEnd?: (end: AgentEndInfo) => void;
  /** An extension's `ctx.shutdown()` ended this session's runtime, as pi quits. Its file may remain. */
  onSessionEnded?: (sessionId: string) => void;
  /** A top-level tool call finished; the files it touched may have changed. */
  onToolEnd?: (toolName: string) => void;
  onAttentionNeeded?: (request: BlockingExtensionUiRequest) => void;
  onSessionCreated?: (session: SessionInfo, sourceDraftKey: string) => void;
  /** A fork to open. `session` is its row when it may belong to another project (a fork into another folder). */
  onSessionForked?: (newSessionId: string, session?: SessionInfo) => void;
  onMissingFolderLinked?: () => void;
  /** `/side`: a side chat was forked from this session; open its tab. The
   *  prompt argument, if any, seeds the new chat's composer. */
  onSideSession?: (session: SessionInfo, prompt: string | null) => void;
  modelsRefreshKey?: number;
  chatInputRef?: React.RefObject<ChatInputHandle | null>;
  onBranchDataChange?: (tree: SessionTreeNode[], activeLeafId: string | null, onLeafChange: (leafId: string | null) => void, locked: boolean, labels: EntryLabels | undefined) => void;
  onSystemPromptChange?: (prompt: string | null) => void;
  onSystemToolsChange?: (tools: ToolEntry[] | null) => void;
  /** Registers an action that lazily starts the session and loads its prompt and tools. */
  onSystemInfoLoaderChange?: (loader: import("@/lib/chat-toolbar-feed").SystemInfoLoader | null) => void;
  /** Registers the debug panel's reader of this page's stream and lease: it reads refs only, never a request. */
  onDebugSnapshotReaderChange?: (reader: (() => DebugClientSession) | null) => void;
  onSessionStatsPanelOpen?: () => void;
  /** Opens Settings on a section; a bare `/mcp` the built-in MCP extension owns opens Settings › MCP. */
  onOpenSettings?: (section: SettingsSection) => void;
  setToolPreset?: (preset: ToolPreset) => void;
  deferInitialScroll?: boolean;
  /** The project a tool preset pick is remembered for (`workspaceKeyOf`); may still be the raw cwd for the first renders. */
  projectKey?: string | null;
  /** Whether the reader has scrolled up from the tail: a read then leaves the history above it loaded. */
  isReadingHistory?: () => boolean;
  /** A fresh composer's model and reasoning picks to start with: the composer it replaces had them. */
  initialNewSessionChoices?: NewSessionChoices | null;
  /** A fresh composer reports its own model and reasoning picks, on mount and as they change. */
  onNewSessionChoicesChange?: (choices: NewSessionChoices) => void;
  /** The page's translator, for the notices the hook writes itself. */
  t: (key: string, params?: TranslationParams) => string;
}

export type ThinkingLevelOption = "auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
type ConcreteThinkingLevel = Exclude<ThinkingLevelOption, "auto">;

/**
 * What a fresh composer was told to use instead of the automatic choice. The
 * bar above it moves the composer to another folder by remounting it; these
 * go along with the draft. (The tool preset needs no carrying: a pick is the
 * browser's preference, which every fresh composer starts from.)
 */
export interface NewSessionChoices {
  model: { provider: string; modelId: string } | null;
  thinkingLevel: ConcreteThinkingLevel | null;
}

function asConcreteThinkingLevel(value?: string | null): ConcreteThinkingLevel | null {
  if (!value || value === "auto") return null;
  return value as ConcreteThinkingLevel;
}

// Session id -> user entry being edited. ChatWindow remounts per session, so a
// pending edit lives here as long as that session's in-memory draft does.
const pendingHistoryEdits = new Map<string, string>();
// The target lives only in this page, so its draft text is never stored: after
// a reload the rewritten message would join the branch instead of forking it.
const historyEditDraftHolds = new Map<string, () => void>();

function setPendingHistoryEdit(sessionId: string, entryId: string | null): void {
  if (entryId) {
    pendingHistoryEdits.set(sessionId, entryId);
    if (!historyEditDraftHolds.has(sessionId)) historyEditDraftHolds.set(sessionId, holdStoredDraft(sessionId));
    return;
  }
  pendingHistoryEdits.delete(sessionId);
  historyEditDraftHolds.get(sessionId)?.();
  historyEditDraftHolds.delete(sessionId);
}

const PROMPT_SETTLE_INITIAL_DELAY_MS = 800;
const PROMPT_SETTLE_POLL_MS = 600;
const PROMPT_SETTLE_MAX_MS = 20_000;
const EVENT_STREAM_IDLE_GRACE_MS = 30_000;
const AGENT_STATE_RECONCILE_MS = 15_000;
const BASH_STATE_RECONCILE_MS = 1_000;
const EVENT_STREAM_READY_TIMEOUT_MS = 60_000;
const EVENT_STREAM_RECONNECT_DELAY_MS = 1_000;
const RECONNECT_NOTICE_DELAY_MS = 3_000;
const SESSION_LEASE_RENEW_INTERVAL_MS = 30_000;
// A ready stream silent for two and a half heartbeats is dead (AgentEventConnection reconnects).
const EVENT_STREAM_STALE_MS = AGENT_EVENT_HEARTBEAT_MS * 2.5;
type SessionLeaseOutcome = SessionLeaseReply | "unanswered" | null;
// This page's id, the `?holder=` of its event streams: lib/page-debug.ts.
export { peekPageId };
function sessionLeaseUrl(sid: string): string {
  return `/api/agent/${encodeURIComponent(sid)}/lease`;
}
// Retry temporary model-list failures without requiring a page refresh.
const MODELS_RETRY_DELAYS_MS = [2_000, 5_000, 10_000];
// A session's startup issues come with every stream it opens (lib/rpc-manager.ts): this page
// shows each once, through reconnects and returns to the session.
const isFirstNoticeShowing = createShownNotices();

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The browser asked for as little movement as it can give, so a follow lands where it is going. */
function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/** How much of the page before stays in view when a page key scrolls, in pixels. */
const PAGE_SCROLL_OVERLAP = 60;

/** How the run behind a `prompt_done` or `agent_settled` ended, as the wrapper marked it. */
function agentEndInfo(event: { aborted?: boolean; failed?: true; reply?: string; subagentsActive?: true }): AgentEndInfo {
  return {
    aborted: event.aborted === true,
    ...(event.failed === true ? { failed: true } : {}),
    ...(event.reply ? { reply: event.reply } : {}),
    ...(event.subagentsActive === true ? { subagentsActive: true } : {}),
  };
}

/** A footer's or header's lines as received: anything but a list of strings is no component. */
function frameLines(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((line) => typeof line === "string") ? value : null;
}

function readCompactResult(result: unknown, reason: string): CompactResultInfo | null {
  if (!result || typeof result !== "object") return null;
  const r = result as CompactCommandResult;
  if (typeof r.tokensBefore !== "number" || typeof r.estimatedTokensAfter !== "number") return null;
  return { reason, tokensBefore: r.tokensBefore, estimatedTokensAfter: r.estimatedTokensAfter };
}

export interface ChatInputHandle {
  insertText: (text: string) => void;
  setText: (text: string) => void;
  pasteText: (text: string) => void;
  insertIfEmpty: (content: string) => void;
  replaceMessage: (message: UserMessage) => void;
  prependText: (text: string) => void;
  addImages: (files: File[]) => void;
  rekeyDraft: (previousKey: string, nextKey: string) => void;
  restoreSubmission: (text: string, images?: Array<{ data: string; mimeType: string }>, targetDraftKey?: string) => void;
}

export interface AttachedImage {
  data: string;
  mimeType: string;
  previewUrl: string;
}

type SelectedModel = { provider: string; modelId: string };
type SubmittedImage = Pick<AttachedImage, "data" | "mimeType">;
/**
 * A normal send whose prompt request failed without the server's refusal (#1432):
 * what to give back should the server turn out never to have got it.
 */
type UnconfirmedSend = {
  runId: number;
  sid: string;
  message: string;
  images?: SubmittedImage[];
  draftKey: string | undefined;
  /** A fresh composer's: the cwd's parked draft, which the next fresh composer there takes back. */
  parkedDraftKey: string | null;
  /** The view's last saved entry when the prompt was sent: the prompt can only show up after it. */
  lastEntryIdAtSend: string | null;
  /** User messages with the same text the view already had after that entry (sent before, not saved yet when read). */
  sameTextAfterSend: number;
  /** The optimistic bubble, dropped with its text's return once a read shows the prompt is not there. */
  bubble: AgentMessage;
  /** userMessageKey() of the optimistic bubble: the user message the prompt becomes. */
  key: string;
  /** A slash command: an extension command or template need not become that user message. */
  command: boolean;
};
/** `clear_queue` and `abort`: queued texts and images. */
type RecalledPrompts = { steering?: string[]; followUp?: string[]; images?: Array<{ data: string; mimeType: string }> };
type ModelEntry = { id: string; name: string; provider: string; providerName: string };
type ModelsResponse = {
  models: Record<string, string>;
  modelList?: ModelEntry[];
  defaultModel?: SelectedModel | null;
  defaultThinkingLevel?: string | null;
  savedDefaultThinkingLevel?: string | null;
  thinkingLevels?: Record<string, string[]>;
  thinkingLevelMaps?: Record<string, Record<string, string | null>>;
  thinkingLevelPins?: Record<string, string>;
  modelError?: string;
  modelScopeWarnings?: string[];
  isScoped?: boolean;
  /** The asked folder is gone and the list came from the repo its worktree branched from (#1891). */
  missingCwd?: string;
};

type SlashCommandsResponse = {
  commands?: SlashCommandInfo[];
};

/** A session's state read with its history (`loadSession(…, includeState)`). */
type LoadedAgentState = { running: boolean; state?: AgentStateResponse };

/**
 * What a session read came to: its history `loaded` (with the state read, when asked for and
 * answered), the session `missing` (404), `stale` (the hook moved to another session while it
 * ran, or a newer read landed first), or an `error`. A caller that acts on a read having happened
 * checks `loaded`.
 */
type SessionLoad =
  | { status: "loaded"; agentState: LoadedAgentState | null }
  | { status: "missing" | "stale" | "error" };

/** How `loadSession()` reads: a forced fresh read, and whether a branch move may keep the paged window. */
type ReadOptions = {
  force?: boolean;
  /** False for a read that moves the branch: its window is the branch's, never the one paged in. */
  keepPagedWindow?: boolean;
};

// A switch away can unmount the caller before pi finishes moving the branch.
const pendingBranchMoves = new Map<string, Promise<{ cancelled?: boolean }>>();

export function useAgentSession(opts: UseAgentSessionOptions) {
  const {
    session, newSessionCwd, newSessionDraftKey, onAgentEnd, onSessionEnded, onToolEnd, onAttentionNeeded, onSessionCreated, onSessionForked, onMissingFolderLinked, onSideSession,
    modelsRefreshKey, onBranchDataChange, onSystemPromptChange, onSystemToolsChange, onSystemInfoLoaderChange, onSessionStatsPanelOpen,
    onOpenSettings, onDebugSnapshotReaderChange, isReadingHistory,
  } = opts;

  const isNew = session === null && newSessionCwd !== null;
  const initialChoices = isNew ? opts.initialNewSessionChoices ?? null : null;

  const [data, setData] = useState<SessionData | null>(null);
  const [loading, setLoading] = useState(!isNew);
  const [error, setError] = useState<string | null>(null);
  const [activeLeafId, setActiveLeafId] = useState<string | null>(null);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [activeToolResults, setActiveToolResults] = useState<Map<string, ToolResultMessage>>(new Map());
  // Running tool calls' clocks, on `performance.now()` (lib/tool-clock.ts).
  const [toolClocks, setToolClocks] = useState<ToolClocks>(NO_TOOL_CLOCKS);
  const [entryIds, setEntryIds] = useState<string[]>([]);
  // Entry ids that took over a run's message keys when the file was read again (lib/message-keys.ts).
  const [messageKeyAliases, setMessageKeyAliases] = useState<ReadonlyMap<string, string>>(() => new Map());
  // Entry ids of user messages sent during the run, for their "New session" only (withLiveUserEntryId()).
  const [liveUserEntryIds, setLiveUserEntryIds] = useState<ReadonlyMap<AgentMessage, string>>(() => new Map());
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [hasEarlierMessages, setHasEarlierMessages] = useState(false);
  const [earlierTurnCount, setEarlierTurnCount] = useState(0);
  // Outside React state: a streamed chunk must not re-render the whole chat (see StreamingStore).
  const [streamingStore] = useState(createStreamingStore);
  const dispatch = streamingStore.dispatch;
  const [agentRunning, setAgentRunning] = useState(false);
  const [bashRunning, setBashRunning] = useState(false);
  const [pendingBash, setPendingBash] = useState<PendingBash | null>(null);
  const [modelNames, setModelNames] = useState<Record<string, string>>({});
  const [modelList, setModelList] = useState<ModelEntry[]>([]);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  // The session's or composer's folder, once a route said it no longer exists (#1422).
  // Kept apart by source: a model list read from a removed worktree's main repo
  // succeeds, and must not clear what a refused prompt reported.
  const [modelsMissingCwd, setModelsMissingCwd] = useState<string | null>(null);
  const [promptMissingCwd, setPromptMissingCwd] = useState<string | null>(null);
  const missingCwd = promptMissingCwd ?? modelsMissingCwd;
  const [modelScopeWarnings, setModelScopeWarnings] = useState<string[]>([]);
  const [isModelScopeActive, setIsModelScopeActive] = useState(false);
  // Every available model, fetched only when the selector switches to "all" or the
  // shown model is outside the scope; null until then and after each loadModels.
  const [allModelList, setAllModelList] = useState<ModelEntry[] | null>(null);
  const allModelsLoadRef = useRef<object | null>(null);
  const [modelThinkingLevels, setModelThinkingLevels] = useState<Record<string, string[]>>({});
  const [modelThinkingLevelMaps, setModelThinkingLevelMaps] = useState<Record<string, Record<string, string | null>>>({});
  const [newSessionModel, setNewSessionModel] = useState<SelectedModel | null>(() => initialChoices?.model ?? null);
  const [newSessionDefaultModel, setNewSessionDefaultModel] = useState<SelectedModel | null>(null);
  const [toolPreset, setToolPreset] = useState<ToolPreset>(CONFIGURED_TOOL_PRESET);
  const [newSessionThinkingLevel, setNewSessionThinkingLevel] = useState<ConcreteThinkingLevel | null>(() => initialChoices?.thinkingLevel ?? null);
  const [newSessionDefaultThinkingLevel, setNewSessionDefaultThinkingLevelState] = useState<ConcreteThinkingLevel | null>(null);
  // The same, for a switch back to automatic to send once a pending start has answered.
  const newSessionDefaultThinkingLevelRef = useRef<ConcreteThinkingLevel | null>(null);
  const setNewSessionDefaultThinkingLevel = useCallback((level: ConcreteThinkingLevel | null) => {
    newSessionDefaultThinkingLevelRef.current = level;
    setNewSessionDefaultThinkingLevelState(level);
  }, []);
  const [savedDefaultThinkingLevel, setSavedDefaultThinkingLevel] = useState<ConcreteThinkingLevel | null>(null);
  const [currentThinkingOverride, setCurrentThinkingOverride] = useState<ConcreteThinkingLevel | null>(null);
  const [liveThinkingLevel, setLiveThinkingLevel] = useState<ConcreteThinkingLevel | null>(null);
  const [retryInfo, setRetryInfo] = useState<{ attempt: number; maxAttempts: number; errorMessage?: string } | null>(null);
  const [contextUsage, setContextUsage] = useState<{ percent: number | null; contextWindow: number; tokens: number | null } | null>(null);
  // Active time read from the live state, with the session it belongs to: the
  // panel's snapshot is older than the transcript on screen, and this is what
  // keeps the value current while a run appends entries (#1334).
  const [liveTotalActiveMs, setLiveTotalActiveMs] = useState<{ sessionId: string; value: number } | null>(null);
  const contextUsageRequestIdRef = useRef(0);
  // Highest request id whose reply was applied. A reply applies only when it
  // is newer, so a failed newer read never discards an older good one.
  const contextUsageAppliedIdRef = useRef(0);
  const [systemPrompt, setSystemPrompt] = useState<string | null>(null);
  const [forkingEntryId, setForkingEntryId] = useState<string | null>(null);
  const [currentModelOverride, setCurrentModelOverride] = useState<{ provider: string; modelId: string } | null>(null);
  const [liveModel, setLiveModel] = useState<{ provider: string; modelId: string } | null>(null);
  const [pendingModel, setPendingModel] = useState<{ provider: string; modelId: string } | null>(null);
  const [modelSwitching, setModelSwitching] = useState(false);
  const [isCompacting, setIsCompacting] = useState(false);
  const [autoCompactionEnabled, setAutoCompactionEnabled] = useState(true);
  const [compactError, setCompactError] = useState<string | null>(null);
  const [compactResult, setCompactResult] = useState<CompactResultInfo | null>(null);
  const [agentPhase, setAgentPhase] = useState<AgentPhase>(null);
  const [promptAnchorActive, setPromptAnchorActive] = useState(false);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [slashCommands, setSlashCommands] = useState<SlashCommandInfo[]>([]);
  const [slashCommandsLoading, setSlashCommandsLoading] = useState(false);
  const { notices, addNotice, dismissNotice, setNoticePaused } = useNoticeQueue();
  const [sessionStatsOverride, setSessionStatsOverride] = useState<SessionStatsInfo | null>(null);
  const [extensionDialogs, setExtensionDialogs] = useState<ExtensionUiDialogRequest[]>([]);
  const [extensionCustomUis, setExtensionCustomUis] = useState<ExtensionUiCustomRequest[]>([]);
  // Claimed custom requests whose web card gave up (ADR 0008): the extension's panel shows them.
  const [webCardFallbacks, setWebCardFallbacks] = useState<ReadonlySet<string>>(() => new Set());
  // Bumped when the event stream (re)connects: the session's runtime, and so its cards, may be new.
  const [webCardsRevision, setWebCardsRevision] = useState(0);
  const [extensionStatuses, setExtensionStatuses] = useState<ExtensionStatusItem[]>([]);
  const [extensionWidgets, setExtensionWidgets] = useState<ExtensionWidgetItem[]>([]);
  const [extensionFooter, setExtensionFooter] = useState<string[] | null>(null);
  const [extensionHeader, setExtensionHeader] = useState<string[] | null>(null);
  /** The next message an extension suggests in the empty composer. */
  const [editorSuggestion, setEditorSuggestion] = useState<string | null>(null);
  /** Dialogs and custom UIs open in the page: while any is, the session's stream stays. */
  const openExtensionUiCount = extensionDialogs.length + extensionCustomUis.length;
  /** Something was asked: a dialog, or the panel or web card a run opened and waits for. */
  const awaitsAnswer = extensionDialogs.length > 0 || extensionCustomUis.some((request) => !request.besideRun);
  /** What a state read or a page event says the extensions' displays are now. */
  const applyExtensionDisplays = useCallback((state: {
    extensionStatuses?: ExtensionStatusItem[] | null;
    extensionWidgets?: ExtensionWidgetItem[] | null;
    extensionFooter?: string[] | null;
    extensionHeader?: string[] | null;
    editorSuggestion?: string | null;
  }) => {
    if (state.extensionStatuses !== undefined) setExtensionStatuses(state.extensionStatuses ?? []);
    if (state.extensionWidgets !== undefined) setExtensionWidgets(state.extensionWidgets ?? []);
    if (state.extensionFooter !== undefined) setExtensionFooter(frameLines(state.extensionFooter));
    if (state.extensionHeader !== undefined) setExtensionHeader(frameLines(state.extensionHeader));
    if (state.editorSuggestion !== undefined) setEditorSuggestion(state.editorSuggestion || null);
  }, []);
  const [queuedMessages, setQueuedMessages] = useState<QueuedMessages>({ steering: [], followUp: [] });

  const eventConnectionRef = useRef<AgentEventConnection | null>(null);
  // Distinct outages on the same session must not inherit a visible notice.
  const [reconnectOutage, setReconnectOutage] = useState<{ sessionId: string } | null>(null);
  const [reconnectNotice, setReconnectNotice] = useState<{ sessionId: string } | null>(null);
  const eventStreamGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const eventStreamGraceGenerationRef = useRef(0);
  const eventStreamGraceActiveRef = useRef(false);
  // True while a hidden page has let go of the selected session's idle stream
  // (HTTP/1.1 allows a browser six connections per origin, shared by its tabs).
  const eventStreamReleasedRef = useRef(false);
  // Moves on each time a released stream is opened again, so the release
  // effect arms its grace anew for a page still hidden.
  const [eventStreamReattachCount, setEventStreamReattachCount] = useState(0);
  // The lease request in flight: the renewal tick and the release check share it.
  const leaseRequestRef = useRef<{ sid: string; promise: Promise<SessionLeaseOutcome> } | null>(null);
  const reattachEventStreamRef = useRef<(sid: string, reason: "visible" | "activity") => void>(() => {});
  // A stream that dropped and connected again missed every event sent meanwhile
  // (`AgentEventConnection`'s `onResumed`): the page reads what it missed, as a
  // released stream opened again does. Filled in below with the reattach.
  const readAfterStreamResumeRef = useRef<(sid: string) => void>(() => {});
  // What the debug panel reads (readDebugSnapshot below): written beside the
  // timers and requests they describe, read by nothing that decides anything.
  const leaseDebugRef = useRef<Pick<DebugClientLease, "renewStartedAt" | "inFlightSince" | "requests" | "unanswered" | "errors" | "last">>({
    renewStartedAt: null, inFlightSince: null, requests: 0, unanswered: 0, errors: 0, last: null,
  });
  const releaseDebugRef = useRef<{ count: number; lastAt: number | null }>({ count: 0, lastAt: null });
  const reattachDebugRef = useRef<DebugClientSession["reattached"]>({ count: 0, lastAt: null, lastReason: null });
  const hiddenReleaseDueAtRef = useRef<number | null>(null);
  const eventStreamGraceDueAtRef = useRef<number | null>(null);
  const isCompactingRef = useRef(false);
  const extensionUiCountRef = useRef(0);
  const footerColumnsRef = useRef<number | null>(null);
  const sessionIdRef = useRef<string | null>(session?.id ?? null);
  // The id commands go to, as state: a fresh composer's session has one before the page's
  // `session` does (its first prompt may still be out, held by a command's custom UI).
  const [commandSessionId, setCommandSessionId] = useState<string | null>(session?.id ?? null);
  const endedSessionRef = useRef<string | null>(null);
  const sessionPropIdRef = useRef<string | null>(session?.id ?? null);
  // False while the session carries no tool selection of its own, so its loadout
  // follows settings.json defaultTools and the picker must say so rather than
  // labelling it with whichever preset the resolved tools happen to match.
  const sessionToolsPinnedRef = useRef(false);
  const agentRunningRef = useRef(false);
  const sdkAgentActiveRef = useRef(false);
  const rpcPromptPendingRef = useRef(false);
  const notifiedPromptRunIdRef = useRef(-1);
  const bashRunningRef = useRef(false);
  /** The session read under way when a `!` result was held for the run's end (`PendingBash`). */
  const deferredBashReadSeqRef = useRef(0);
  const bashRecoveryIdRef = useRef(0);
  const handleAgentEventRef = useRef<((event: AgentEvent) => void) | null>(null);
  const initialScrollDoneRef = useRef(Boolean(opts.deferInitialScroll));
  const lastUserMsgRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollToUserRef = useRef(false);
  const isNearBottomRef = useRef(true);
  const previousScrollTopRef = useRef(0);
  const liveFollowFrameRef = useRef<number | null>(null);
  /** The frame the tail chase last ran on, so its ease sees the real frame length. */
  const tailFollowAtRef = useRef(0);
  const executeBashRef = useRef<(command: string, excludeFromContext: boolean) => Promise<void> | undefined>(undefined);
  const handleNavigateRef = useRef<((entryId: string) => Promise<boolean>) | undefined>(undefined);
  const resendAfterStopRef = useRef<((queued: QueuedAfterStop[]) => Promise<void>) | undefined>(undefined);
  const cancelBashStartRef = useRef<(() => void) | null>(null);
  const submittingRef = useRef<{ posted: boolean; stop: boolean } | null>(null);
  const handleAbortRef = useRef<(() => Promise<void>) | undefined>(undefined);
  // A streaming event can beat the POST response. Only the first acknowledgement owns Stop.
  const acknowledgePrompt = useCallback(() => {
    const submission = submittingRef.current;
    if (!submission?.posted) return;
    submittingRef.current = null;
    if (submission.stop) return handleAbortRef.current?.();
  }, []);
  // The last submitted text and images. Stop's retract re-enters the prompt from the session
  // file, which keeps only the text, so the images of the submission it matches come from here.
  const lastSubmissionRef = useRef<{ text: string; images?: SubmittedImage[] } | undefined>(undefined);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const ensuringNewSessionRef = useRef<Promise<string | null> | null>(null);
  // The command list as last loaded, and the get_commands request under way, if
  // any. A bare /mcp reads them to tell whose /mcp it is (handleBuiltinSlashCommand).
  // The generation moves on with every request and every clear, and only a request
  // still current writes its answer: one that set_tools outdated (or a newer request)
  // would otherwise put back the list of a session that is no longer there.
  const slashCommandsRef = useRef<SlashCommandInfo[]>([]);
  const slashCommandsLoadRef = useRef<Promise<SlashCommandInfo[] | null> | null>(null);
  const slashCommandsGenerationRef = useRef(0);
  const newSessionPromotedRef = useRef(false);
  const newSessionModelOverrideRef = useRef<SelectedModel | null>(initialChoices?.model ?? null);
  const thinkingLevelOverrideRef = useRef<ConcreteThinkingLevel | null>(initialChoices?.thinkingLevel ?? null);
  const thinkingLevelPinsRef = useRef<Record<string, string>>({});
  const defaultThinkingLevelRef = useRef<ConcreteThinkingLevel | null>(null);
  const promptRunIdRef = useRef(0);
  const optimisticUserMessageKeyRef = useRef<string | null>(null);
  // The optimistic bubble itself, set with its key.
  const optimisticUserMessageRef = useRef<AgentMessage | null>(null);
  // The last user message_end shown, until the wrapper's user_message_entry names its entry.
  const deliveredUserMessageRef = useRef<DeliveredUserMessage | null>(null);
  // The run whose prompt the server is known to have got: one of its events
  // (agent_start, prompt_done, queue_update, its user message) arrived, maybe
  // before its request failed. Later ones clear the unconfirmed record itself.
  const landedPromptRunIdRef = useRef<number | null>(null);
  const unconfirmedSendRef = useRef<UnconfirmedSend | null>(null);
  // The context the newest session read found, and the order its request
  // started in: only a read started after the run settled can settle it.
  const sessionReadSeqRef = useRef(0);
  // Reads started up to this one predate a run's end (invalidateSessionReads()).
  const readsBeforeRunEndRef = useRef(0);
  // Filled in once `loadSession` exists: a read that returns after a run ended hops back into it.
  const loadSessionRef = useRef<(sid: string, showLoading?: boolean, includeState?: boolean, options?: ReadOptions) => Promise<SessionLoad>>(async () => ({ status: "error" }));
  const lastReadContextRef = useRef<{ sid: string; seq: number; messages: AgentMessage[]; entryIds: string[] } | null>(null);
  const lastReadStateRef = useRef<{ sid: string; seq: number } | null>(null);
  const markPromptLanded = useCallback(() => {
    landedPromptRunIdRef.current = promptRunIdRef.current;
    if (unconfirmedSendRef.current?.runId === promptRunIdRef.current) unconfirmedSendRef.current = null;
  }, []);
  const modelSwitchPendingRef = useRef(false);
  // Counts a model or level pick made here as it starts and as it lands: a state read started
  // before either must not put the earlier model or level back (`syncLiveModel(state, picks)`).
  const modelPicksRef = useRef(0);
  const draftKeyAliasesRef = useRef(new Map<string, string>());
  const sessionHookMountedRef = useRef(true);
  // In-flight session reads, keyed by session id (or force:<id> for fresh reads).
  const loadFlightsRef = useRef(new Map<string, Promise<SessionLoad>>());
  // Latest settled view state, readable from the unmount cleanup without
  // re-subscribing it. Assigned every render like sessionPropIdRef below.
  const dataRef = useRef<SessionData | null>(null);
  const messagesRef = useRef<AgentMessage[]>([]);
  const entryIdsRef = useRef<string[]>([]);
  // The server revision of the history window on screen: a cache restore or an
  // applied read sets it. The view cache can hold a snapshot this chat never
  // showed (a sidebar read-ahead landing after the chat mounted), so a read is
  // compared against this, not against the cache.
  const shownRevisionRef = useRef<{ sid: string; revision: string } | null>(null);
  const activeLeafIdRef = useRef<string | null>(null);
  const historyCursorRef = useRef<string | null>(null);
  const hasEarlierMessagesRef = useRef(false);
  const earlierTurnCountRef = useRef(0);

  sessionPropIdRef.current = session?.id ?? null;
  dataRef.current = data;
  messagesRef.current = messages;
  entryIdsRef.current = entryIds;
  activeLeafIdRef.current = activeLeafId;
  historyCursorRef.current = historyCursor;
  hasEarlierMessagesRef.current = hasEarlierMessages;
  earlierTurnCountRef.current = earlierTurnCount;
  const isReadingHistoryRef = useRef<() => boolean>(() => !isNearBottomRef.current);
  isReadingHistoryRef.current = isReadingHistory ?? (() => !isNearBottomRef.current);
  isCompactingRef.current = isCompacting;
  extensionUiCountRef.current = openExtensionUiCount;

  // Whether the page wants the stream of `sid` open: the connection asks it
  // before each (re)connect, the debug reader to show it.
  const wantsEventStream = useCallback((sid: string) => (
    sessionHookMountedRef.current
    && endedSessionRef.current !== sid
    && sessionIdRef.current === sid
    && (
      agentRunningRef.current
      || eventStreamGraceActiveRef.current
      || (sessionPropIdRef.current === sid && !eventStreamReleasedRef.current)
    )
  ), []);

  if (!eventConnectionRef.current) {
    eventConnectionRef.current = new AgentEventConnection({
      createSource: (sid) => trackEventSource(
        "agent",
        openEventStream(`/api/agent/${encodeURIComponent(sid)}/events?holder=${encodeURIComponent(pageId())}&outputDeltas=1&deferImages=1`),
        sid,
      ),
      onEvent: (event) => handleAgentEventRef.current?.(event as AgentEvent),
      shouldMaintain: wantsEventStream,
      onRetryingChange: (sid) => setReconnectOutage(sid === null ? null : { sessionId: sid }),
      readinessTimeoutMs: EVENT_STREAM_READY_TIMEOUT_MS,
      reconnectDelayMs: EVENT_STREAM_RECONNECT_DELAY_MS,
      staleAfterMs: EVENT_STREAM_STALE_MS,
      onUnexpectedError: (error) => {
        console.error("Failed to maintain the agent event stream:", error);
      },
      // A dropped stream lost every event sent until it reconnected: a tool's
      // result, whole assistant messages, a run that settled.
      onResumed: (sid) => {
        if (sessionHookMountedRef.current && sessionIdRef.current === sid) readAfterStreamResumeRef.current(sid);
      },
    });
  }

  // The stream may be shared by several tabs. Each tab waits for three
  // uninterrupted seconds in the foreground before it shows a warning.
  const retrying = reconnectOutage?.sessionId === session?.id ? reconnectOutage : null;
  useEffect(() => {
    if (!retrying) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const restart = () => {
      clearTimeout(timer);
      setReconnectNotice(null);
      if (document.visibilityState !== "hidden") {
        timer = setTimeout(() => setReconnectNotice(retrying), RECONNECT_NOTICE_DELAY_MS);
      }
    };
    restart();
    document.addEventListener("visibilitychange", restart);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", restart);
    };
  }, [retrying]);
  const showReconnectNotice = retrying !== null && reconnectNotice === retrying;

  const setToolPresetState = opts.setToolPreset ?? setToolPreset;
  const existingSessionId = session?.id;

  // The tool preset is remembered per project (#2204). A fresh composer's project can be known only
  // after its first renders (a worktree's key is its cwd until the sidebar's listing answers): what
  // was picked meanwhile is remembered for the real project too, else that project's pick is shown.
  // An existing session shows the pick only until its own selection has loaded, so it reads it once.
  const presetProjectKey = opts.projectKey ?? (session ? workspaceKeyOf(session) : newSessionCwd);
  const presetProjectKeyRef = useRef(presetProjectKey);
  const pickedToolPresetRef = useRef<ToolPreset | null>(null);
  useLayoutEffect(() => {
    presetProjectKeyRef.current = presetProjectKey;
    if (!presetProjectKey) return;
    if (pickedToolPresetRef.current) {
      setPreferredToolPreset(presetProjectKey, pickedToolPresetRef.current);
      return;
    }
    // A session started, or starting, has the preset the composer showed then.
    if (!isNew || sessionIdRef.current || ensuringNewSessionRef.current) return;
    setToolPresetState(getPreferredToolPreset(presetProjectKey));
  }, [isNew, presetProjectKey, setToolPresetState]);
  useLayoutEffect(() => {
    if (!existingSessionId || newSessionPromotedRef.current || !presetProjectKeyRef.current) return;
    setToolPresetState(getPreferredToolPreset(presetProjectKeyRef.current));
  }, [existingSessionId, setToolPresetState]);

  const onNewSessionChoicesChange = opts.onNewSessionChoicesChange;
  useEffect(() => {
    if (isNew) onNewSessionChoicesChange?.({ model: newSessionModel, thinkingLevel: newSessionThinkingLevel });
  }, [isNew, newSessionModel, newSessionThinkingLevel, onNewSessionChoicesChange]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const container = scrollContainerRef.current;
    if (!container) return;
    // Scroll the chat container itself instead of scrolling a sentinel element
    // into view: that propagates to every scrollable ancestor, and on mobile
    // the keyboard-shifted document layer visibly jumps the whole app while
    // streaming content follows the tail.
    container.scrollTo({ top: container.scrollHeight, behavior });
    previousScrollTopRef.current = container.scrollTop;
  }, []);

  /**
   * Follow the tail, a frame at a time: a message landing or one more thought released
   * slides the content up over a few frames instead of snapping it by a card's height.
   * The chase re-reads the tail every frame, so a run still writing costs the one
   * scroll per frame it cost before, and it gives the frame back when it lands.
   * `liveFollowFrameRef` is the handle the places that place the viewport cancel to.
   */
  const followTail = useCallback(() => {
    if (prefersReducedMotion()) {
      scrollToBottom("instant");
      return;
    }
    // A chase already owns the frame, and its handle is the one the places that place the
    // viewport cancel: a second one would overwrite it and keep chasing on its own.
    if (liveFollowFrameRef.current !== null) return;
    // A chase that starts now takes its first frame as nominal; a frame the chase
    // scheduled itself is measured against the one before it.
    tailFollowAtRef.current = 0;
    const step = () => {
      const container = scrollContainerRef.current;
      // No viewport to chase: give the frame back, or the handle outlives the chase.
      if (!container) {
        tailFollowAtRef.current = 0;
        liveFollowFrameRef.current = null;
        return;
      }
      const now = performance.now();
      const frameMs = tailFollowAtRef.current > 0
        ? now - tailFollowAtRef.current
        : CHAT_TAIL_FOLLOW_FRAME_MS;
      tailFollowAtRef.current = now;
      const targetTop = Math.max(0, container.scrollHeight - container.clientHeight);
      const nextTop = getTailFollowScrollTop(
        container.scrollTop,
        targetTop,
        container.clientHeight,
        frameMs,
      );
      // The commanded position decides the landing, not the read-back: a browser that
      // rounds scrollTop would otherwise never be reported as having arrived.
      container.scrollTo({ top: nextTop, behavior: "instant" });
      previousScrollTopRef.current = container.scrollTop;
      if (nextTop >= targetTop) {
        tailFollowAtRef.current = 0;
        liveFollowFrameRef.current = null;
        return;
      }
      liveFollowFrameRef.current = requestAnimationFrame(step);
    };
    step();
  }, [scrollToBottom]);

  /** The "scroll to latest" button: back to the tail, following what streams there from now on. */
  const scrollToLatest = useCallback(() => {
    // The reader asked for the tail, so the follow attaches now: left to the scroll events it
    // would not, since a smooth scroll ends where the bottom was when it started, and a reply
    // that grew meanwhile leaves it short of the reattach tolerance.
    isNearBottomRef.current = true;
    followTail();
  }, [followTail]);

  /** The composer's PageUp and PageDown: a page of the transcript, less a few lines kept in view. */
  const scrollByPage = useCallback((direction: "up" | "down") => {
    const container = scrollContainerRef.current;
    if (!container) return;
    const page = Math.max(1, container.clientHeight - PAGE_SCROLL_OVERLAP);
    container.scrollTo({ top: container.scrollTop + (direction === "up" ? -page : page), behavior: "instant" });
  }, []);

  const currentModel = currentModelOverride ?? liveModel ?? data?.context.model ?? pendingModel ?? null;
  const displayModel = isNew
    ? (newSessionModel ?? newSessionDefaultModel)
    : currentModel ?? (data?.context.messages.length === 0 ? newSessionDefaultModel : null);
  const contextThinkingLevel = asConcreteThinkingLevel(
    data?.context.thinkingLevel && data.context.thinkingLevel !== "off"
      ? data.context.thinkingLevel
      : null,
  );
  const currentThinkingLevel = currentThinkingOverride ?? liveThinkingLevel ?? contextThinkingLevel;
  // A level the session has yet to start with shows as pi will run it on the shown model: a
  // level the model does not offer (a `null` in its thinkingLevelMap) moves to the nearest one
  // it does (#1986). A live session's level is already pi's.
  const displayModelLevels = displayModel
    ? modelThinkingLevels[`${displayModel.provider}:${displayModel.modelId}`]
    : undefined;
  const startingThinkingLevel = (level: ConcreteThinkingLevel | null) =>
    level && displayModelLevels ? clampThinkingLevel(level, displayModelLevels) : level;
  const displayThinkingLevel = isNew
    ? startingThinkingLevel(newSessionThinkingLevel ?? newSessionDefaultThinkingLevel)
    : currentThinkingLevel ?? (data?.context.messages.length === 0 ? startingThinkingLevel(newSessionDefaultThinkingLevel) : null);
  const composerDraftKey = session?.id ?? newSessionDraftKey ?? undefined;

  const syncLiveModel = useCallback((state?: AgentStateResponse, picks?: number) => {
    if (picks !== undefined && picks !== modelPicksRef.current) return;
    setLiveModel(state?.model
      ? { provider: state.model.provider, modelId: state.model.id }
      : null);
    if (state?.thinkingLevel !== undefined) {
      setLiveThinkingLevel(asConcreteThinkingLevel(state.thinkingLevel));
    }
  }, []);

  const resolveComposerDraftKey = useCallback((key: string | undefined) => {
    if (!key) return undefined;
    let resolved = key;
    const visited = new Set<string>();
    while (!visited.has(resolved)) {
      visited.add(resolved);
      const next = draftKeyAliasesRef.current.get(resolved);
      if (!next) break;
      resolved = next;
    }
    return resolved;
  }, []);

  const restoreSubmission = useCallback((
    text: string,
    images: Array<{ data: string; mimeType: string }> | undefined,
    targetDraftKey: string | undefined,
  ) => {
    const draftImages = images?.map(({ data, mimeType }) => ({ data, mimeType }));
    const destinationDraftKey = resolveComposerDraftKey(targetDraftKey);
    if (
      !sessionHookMountedRef.current
      && !newSessionPromotedRef.current
      && targetDraftKey === newSessionDraftKey
    ) return;
    const input = opts.chatInputRef?.current;
    if (input) {
      input.restoreSubmission(text, draftImages, destinationDraftKey);
    } else if (destinationDraftKey) {
      restoreDraftSubmission(destinationDraftKey, text, draftImages);
    }
  }, [newSessionDraftKey, opts.chatInputRef, resolveComposerDraftKey]);

  // Editing a past message only prefills the composer; the branch moves when it is sent,
  // so cancelling or reloading never hides the rest of the conversation.
  const [editEntryId, setEditEntryId] = useState(() => {
    const sid = session?.id;
    if (sid && !getDraft(sid)) setPendingHistoryEdit(sid, null);
    return (sid && pendingHistoryEdits.get(sid)) || null;
  });
  const setEdit = useCallback((entryId: string | null) => {
    if (!session?.id) return;
    setPendingHistoryEdit(session.id, entryId);
    setEditEntryId(entryId);
  }, [session?.id]);
  const handleEditContent = useCallback((message: UserMessage, entryId: string) => {
    if (!session?.id) return;
    opts.chatInputRef?.current?.replaceMessage(message);
    setEdit(entryId);
  }, [opts.chatInputRef, session?.id, setEdit]);
  const cancelEdit = useCallback(() => setEdit(null), [setEdit]);

  const sessionStats = useMemo(() => {
    // Active time is a monotone sum over the session's entries, so of the two
    // readings the larger one is the newer one: the live state leads while a run
    // appends entries behind the panel's snapshot, and the snapshot leads after
    // a compaction or a reload, which install a newer one without reading the
    // state (#1334).
    const snapshotActiveMs = data?.totalActiveMs;
    const liveActiveMs = liveTotalActiveMs && liveTotalActiveMs.sessionId === data?.sessionId
      ? liveTotalActiveMs.value
      : undefined;
    const totalActiveMs = snapshotActiveMs === undefined && liveActiveMs === undefined
      ? undefined
      : Math.max(snapshotActiveMs ?? 0, liveActiveMs ?? 0);
    if (sessionStatsOverride) {
      return {
        ...sessionStatsOverride,
        totalActiveMs,
        ...(contextUsage ? { contextUsage } : {}),
      };
    }
    const fileStats = data?.stats;
    const stats = mergeSessionStats(fileStats, data?.context.messages ?? [], messages);
    if (stats.tokens.total === 0 && messages.length === 0 && !fileStats) return null;
    return {
      sessionFile: data?.filePath || undefined,
      sessionId: sessionIdRef.current ?? session?.id ?? "",
      sessionName: session?.name,
      ...stats,
      totalActiveMs,
      ...(contextUsage ? { contextUsage } : {}),
    } satisfies SessionStatsInfo;
  }, [messages, sessionStatsOverride, contextUsage, liveTotalActiveMs, data?.sessionId, data?.context.messages, data?.filePath, data?.totalActiveMs, data?.stats, session?.id, session?.name]);

  const applyLiveUsage = useCallback((state: AgentStateResponse | undefined, sid: string, runId: number, requestId: number) => {
    if (!sessionHookMountedRef.current || sessionIdRef.current !== sid
      || promptRunIdRef.current !== runId || requestId <= contextUsageAppliedIdRef.current) return false;
    contextUsageAppliedIdRef.current = requestId;
    if (state?.contextUsage !== undefined) setContextUsage(state.contextUsage ?? null);
    if (typeof state?.totalActiveMs === "number") setLiveTotalActiveMs({ sessionId: sid, value: state.totalActiveMs });
    return true;
  }, []);

  const refreshContextUsage = useCallback(async (sid: string, options?: { model?: boolean }) => {
    const runId = promptRunIdRef.current;
    const requestId = ++contextUsageRequestIdRef.current;
    const picks = modelPicksRef.current;
    try {
      const res = await fetch(agentStatusUrl(sid));
      if (!res.ok) return;
      const data = await res.json() as { state?: AgentStateResponse };
      // The newest usage read only; a reply without a runtime knows no model and must not blank it.
      if (applyLiveUsage(data.state, sid, runId, requestId) && options?.model && data.state) syncLiveModel(data.state, picks);
    } catch {
      // A later message or the running-state poll retries the usage read.
    }
  }, [applyLiveUsage, syncLiveModel]);

  const rereadAfterRunEnd = (sid: string, showLoading: boolean, includeState: boolean, options?: ReadOptions) => (
    loadSessionRef.current(sid, showLoading, includeState, options) as Promise<SessionLoad>
  );

  // A run's end makes every read already out stale: the end's own read, and any
  // caller after it, must not share one started before (the reconnect's read,
  // #2070). Those still out read again when they return.
  const invalidateSessionReads = (sid: string) => {
    readsBeforeRunEndRef.current = sessionReadSeqRef.current;
    loadFlightsRef.current.delete(sid);
    loadFlightsRef.current.delete(`force:${sid}`);
  };

  const loadSession = useCallback(async (sid: string, showLoading = false, includeState = false, options?: ReadOptions) => {
    // Single-flight: concurrent reads for the same session (mount + SSE settle +
    // reconcile) share one request unless the caller forces a fresh read.
    const flightKey = options?.force ? `force:${sid}` : sid;
    const inflight = options?.force ? undefined : loadFlightsRef.current.get(flightKey);
    if (inflight) return inflight;
  const flight = (async (): Promise<SessionLoad> => {
    let messagesLoaded = false;
    let answered = false;
    const readSeq = ++sessionReadSeqRef.current;
    // The forced mount read can finish after a reconnect's. Only a newer read that landed
    // supersedes it, not one pending or failed. History and state apart: most reads ask for no
    // state, and one of those landing first must not cost the chat the state only this one reads.
    const superseded = (landed: { sid: string; seq: number } | null) => landed?.sid === sid && landed.seq > readSeq;
    // pi writes a `!` result held during a run before the run settles: a read
    // started once the run is over has it, and the card that showed it goes.
    const afterRun = !agentRunningRef.current;
    const readState = async (): Promise<SessionLoad> => {
      if (!includeState) return { status: "loaded", agentState: null };

      try {
        const runId = promptRunIdRef.current;
        const usageRequestId = ++contextUsageRequestIdRef.current;
        const stateRes = await fetch(`/api/sessions/${encodeURIComponent(sid)}/state`);
        if (!stateRes.ok) throw new Error(`HTTP ${stateRes.status}`);
        const agentState = await stateRes.json() as LoadedAgentState;
        if (sessionIdRef.current !== sid) return { status: "stale" };
        // Taken before the run's end, it would show that run as still going.
        if (readSeq <= readsBeforeRunEndRef.current) return await rereadAfterRunEnd(sid, false, includeState);
        if (superseded(lastReadStateRef.current)) return { status: "stale" };
        lastReadStateRef.current = { sid, seq: readSeq };

        const liveState = agentState.state;
        syncLiveModel(liveState);
        if (liveState) {
          applyLiveUsage(liveState, sid, runId, usageRequestId);
          if (liveState.systemPrompt !== undefined) setSystemPrompt(liveState.systemPrompt ?? null);
          applyExtensionDisplays(liveState);
          if (liveState.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(liveState.queuedMessages));
          if (liveState.autoCompactionEnabled !== undefined) setAutoCompactionEnabled(liveState.autoCompactionEnabled ?? true);
        } else if (!agentState.running) {
          setQueuedMessages({ steering: [], followUp: [] });
        }
        return { status: "loaded", agentState };
      } catch (e) {
        console.error("Failed to load agent state:", e);
        return { status: "loaded", agentState: null };
      }
    };
    try {
      if (showLoading) setLoading(true);
      const move = pendingBranchMoves.get(sid);
      if (move) await move.catch(() => undefined);
      // For a reader up in the history the read goes below what is loaded (fromLoadedStart()), so it
      // must reach back past what a run added since: messages with no entry id yet. A window counts
      // user and assistant messages only.
      const added = isReadingHistoryRef.current?.()
        ? messagesRef.current.slice(entryIdsRef.current.length).filter(({ role }) => role === "user" || role === "assistant").length
        : 0;
      // The view on screen came from the cache a moment ago: the read then only has to say so.
      const onScreen = options?.force && !added && messagesRef.current.length === entryIdsRef.current.length ? getSessionViewSnapshot(sid) : null;
      const known = onScreen && shownRevisionRef.current?.sid === sid && shownRevisionRef.current.revision === onScreen.revision ? onScreen : null;
      const res = await fetch(sessionViewReadUrl(sid, options?.force, added ? HISTORY_PAGE_SIZE + added : undefined, known?.revision));
      if (!sessionHookMountedRef.current || sessionIdRef.current !== sid) return { status: "stale" };
      if (res.status === 404) {
        if (superseded(lastReadContextRef.current)) return { status: "stale" };
        if (showLoading) {
          setData(null);
          setActiveLeafId(null);
          setMessages([]);
          setEntryIds([]);
          setHistoryCursor(null);
          setHasEarlierMessages(false);
          setEarlierTurnCount(0);
          setError(null);
          shownRevisionRef.current = null;
        }
        deleteSessionViewSnapshot(sid);
        return { status: "missing" };
      }
      if (!res.ok) {
        // Above 500 a proxy says that the server behind it does not answer.
        answered = res.status <= 500;
        throw new Error(`HTTP ${res.status}`);
      }
      const read = await res.json() as SessionData | UnchangedSessionRead;
      const { unchanged, ...rest } = read as UnchangedSessionRead;
      const d: SessionData = known && unchanged
        ? { ...sessionDataOfSnapshot(sid, known), treeFormat: "summary", ...rest }
        : read as SessionData;
      answered = true;
      if (!sessionHookMountedRef.current || sessionIdRef.current !== sid) return { status: "stale" };
      // A run ended while this read was out: its snapshot lacks the run's last
      // messages, so read again rather than show it.
      if (readSeq <= readsBeforeRunEndRef.current) return await rereadAfterRunEnd(sid, showLoading, includeState, options);
      if (d.wrapperRebuilt) {
        closeEvents("rebuilt");
        maintainEventsConnected(sid);
      }
      if (superseded(lastReadContextRef.current)) return await readState();
      lastReadContextRef.current = { sid, seq: readSeq, messages: d.context.messages, entryIds: d.context.entryIds ?? [] };
      // Freshness check: when the window on screen has the disk's revision,
      // keep any history the user already paged in instead of collapsing back
      // to the fresh 50-entry window. The state hooks then only need the
      // server's tree/leaf/stats — never a history reset. With new entries it
      // does collapse, so a chat left open does not grow with every run, but
      // not under a reader who scrolled up: they would lose their place.
      const cached = getSessionViewSnapshot(sid);
      const freshEntryIds = d.context.entryIds ?? [];
      // A read-ahead can fill the cache after this read started but before it
      // returned. That snapshot is not the window on screen: reusing the still
      // empty refs would replace the response with an empty chat. Only an
      // already rendered window may be preserved.
      const windowRendered = Boolean(cached
        && entryIdsRef.current.length > 0
        && snapshotCoversLoadedEntries(cached, entryIdsRef.current));
      // Metadata can change the revision without changing the transcript. A shared
      // ancestor is not enough: the fresh messages must end the displayed window.
      const offset = entryIdsRef.current.length - freshEntryIds.length;
      const sameRevision = Boolean(windowRendered
        && d.snapshotRevision
        && (cached?.revision === d.snapshotRevision || d.treeFormat === "summary")
        && freshEntryIds.length > 0 && offset >= 0
        && freshEntryIds.every((id, index) => id === entryIdsRef.current[offset + index]));
      // An optimistic bubble sits above the entries the file has: the window
      // shown is not the file's, so the matching revision is not "unchanged".
      const hasUnbackedMessages = messagesRef.current.length !== entryIdsRef.current.length;
      const revisionUnchanged = Boolean(options?.keepPagedWindow !== false
        && sameRevision && !hasUnbackedMessages);
      // A command that writes nothing to the session leaves its bubble with no
      // entry to match, and the revision never moves. While the send still
      // owns settlement, this read keeps the bubble instead of replacing the
      // window with what the file has — the drop is the send's own to make.
      const keepPendingBubble = Boolean(options?.keepPagedWindow !== false
        && sameRevision && hasUnbackedMessages
        && ((unconfirmedSendRef.current?.sid === sid && unconfirmedSendRef.current.runId === promptRunIdRef.current)
          || optimisticUserMessageKeyRef.current !== null));
      shownRevisionRef.current = d.snapshotRevision ? { sid, revision: d.snapshotRevision } : null;
      const loaded = {
        messages: messagesRef.current,
        entryIds: entryIdsRef.current,
        oldestEntryId: historyCursorRef.current,
        hasMore: hasEarlierMessagesRef.current,
        turnsBefore: earlierTurnCountRef.current,
      };
      const preserveLoaded = revisionUnchanged || keepPendingBubble;
      const view: SessionData = preserveLoaded
        ? { ...d, context: { ...d.context, ...loaded } }
        : isReadingHistoryRef.current?.() ? { ...d, context: fromLoadedStart(d.context, loaded) } : d;
      setData(view);
      setActiveLeafId(d.leafId);
      if (revisionUnchanged) {
        // Refresh the cached snapshot with the newest leaf/tree/stats while
        // preserving the wider loaded window.
        setSessionViewSnapshot({
          sessionId: sid,
          revision: d.snapshotRevision!,
          messages: messagesRef.current,
          entryIds: entryIdsRef.current,
          leafId: d.leafId,
          oldestEntryId: historyCursorRef.current,
          hasMore: hasEarlierMessagesRef.current,
          turnsBefore: earlierTurnCountRef.current,
          summaryTree: d.treeFormat === "summary" ? d.tree : cached?.summaryTree,
          ...(d.labels ? { labels: d.labels } : {}),
          thinkingLevel: d.context.thinkingLevel,
          model: d.context.model,
          stats: d.stats,
          totalActiveMs: d.totalActiveMs,
          loadedEntryIds: entryIdsRef.current,
        });
      } else if (!keepPendingBubble) {
        const next = { messages: view.context.messages, entryIds: view.context.entryIds ?? [] };
        setMessageKeyAliases((aliases) => carryMessageKeys({ ...loaded, aliases }, next));
        // The read has their entry ids in `entryIds`.
        setLiveUserEntryIds(new Map());
        messagesRef.current = next.messages;
        entryIdsRef.current = next.entryIds;
        setMessages(next.messages);
        setEntryIds(next.entryIds);
        setHistoryCursor(view.context.oldestEntryId);
        setHasEarlierMessages(view.context.hasMore);
        setEarlierTurnCount(view.context.turnsBefore ?? 0);
      }
      // Tool-preset state is independent of the view cache: it must be applied
      // on every read, cached window or not (#700).
      sessionToolsPinnedRef.current = d.toolNames !== undefined;
      setToolPresetState(d.toolNames !== undefined ? getPresetFromToolNames(d.toolNames) : CONFIGURED_TOOL_PRESET);
      setCurrentModelOverride((current) => modelSwitchPendingRef.current ? current : null);
      setCurrentThinkingOverride(null);
      setError(null);
      const readSnapshot = preserveLoaded ? null : snapshotOfSessionRead(sid, view);
      if (readSnapshot) setSessionViewSnapshot(readSnapshot);
      if (!includeState && d.context.thinkingLevel && d.context.thinkingLevel !== "off") {
        setLiveThinkingLevel(asConcreteThinkingLevel(d.context.thinkingLevel));
      }

      messagesLoaded = true;
      if (afterRun && readSeq > deferredBashReadSeqRef.current) setPendingBash((pending) => (pending?.result ? null : pending));
      // A reconnect can supply the first usable history while the mount is still waiting.
      setLoading(false);
      return await readState();
    } catch (e) {
      if (superseded(lastReadContextRef.current)) return { status: "stale" };
      // No answer (a page back before the network, a server restarting) says nothing about the
      // session: the chat on screen stays, and is read again once the server can be reached. The
      // error takes the chat's place only if Pi Web did answer, or while nothing is shown yet.
      if (!answered && sessionIdRef.current === sid) eventConnectionRef.current?.readAgain(sid);
      if (answered || (!dataRef.current && messagesRef.current.length === 0)) setError(String(e));
      else console.error("Failed to read the session:", e);
      return { status: "error" };
    } finally {
      if (showLoading && !messagesLoaded) setLoading(false);
    }
    })();
    loadFlightsRef.current.set(flightKey, flight);
    flight.finally(() => {
      if (loadFlightsRef.current.get(flightKey) === flight) loadFlightsRef.current.delete(flightKey);
    });
    return flight;
  }, [applyLiveUsage, setToolPresetState, syncLiveModel]);

  loadSessionRef.current = loadSession;

  const loadContext = useCallback(async (sid: string, leafId: string | null, before?: string | null, options?: { tail?: number; through?: string; signal?: AbortSignal }) => {
    const startLeaf = activeLeafIdRef.current;
    try {
      const params = new URLSearchParams({ deferThinking: "1", deferMedia: "1", deferUploads: "1" });
      if (leafId) params.set("leafId", leafId);
      // Page upward: ask the server for the `tail` ancestors preceding `before`,
      // then prepend them. Omitting `before` fetches the most-recent `tail`.
      if (before) params.set("before", before);
      if (options?.tail) params.set("tail", String(options.tail));
      if (options?.through) params.set("through", options.through);
      const url = `/api/sessions/${encodeURIComponent(sid)}/context?${params}`;
      const res = await fetch(url, { signal: options?.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // No context: `through` is not on this branch.
      const { context: page } = await res.json() as { context: SessionData["context"] | null };
      if (sessionIdRef.current !== sid || options?.signal?.aborted || !sessionHookMountedRef.current || !page) return;
      if (before && (startLeaf !== activeLeafIdRef.current || before !== historyCursorRef.current)) return;
      setHistoryCursor(page.oldestEntryId);
      setHasEarlierMessages(page.hasMore);
      setEarlierTurnCount(page.turnsBefore ?? 0);
      setData((prev) => {
        if (!prev || prev.sessionId !== sid) return prev;
        const context = before ? {
          ...prev.context,
          messages: [...page.messages, ...prev.context.messages],
          entryIds: [...page.entryIds, ...prev.context.entryIds],
          oldestEntryId: page.oldestEntryId,
          hasMore: page.hasMore,
          turnsBefore: page.turnsBefore,
        } : page;
        return { ...prev, context };
      });
      if (before) {
        // Older page: prepend so scroll position stays anchored.
        setMessages((prev) => [...page.messages, ...prev]);
        setEntryIds((prev) => [...page.entryIds, ...prev]);
        // Record the paged-in ids in the cached view so the unmount check
        // (`snapshotCoversLoadedEntries`) keeps the wider window instead of
        // dropping the snapshot.
        const addedEntryIds = page.entryIds ?? [];
        const snapshot = getSessionViewSnapshot(sid);
        if (snapshot && addedEntryIds.length > 0) {
          setSessionViewSnapshot({
            ...snapshot,
            loadedEntryIds: [...addedEntryIds, ...snapshot.loadedEntryIds],
          });
        }
      } else {
        setMessages(page.messages);
        setEntryIds(page.entryIds ?? []);
      }
      return page;
    } catch (e) {
      if (!options?.signal?.aborted) console.error("Failed to load context:", e);
    }
  }, []);

  const loadTools = useCallback(async (sid: string) => {
    try {
      const tools = await sendAgentCommand<ToolEntry[]>(sid, { type: "get_tools" });
      if (!tools || !sessionHookMountedRef.current || sessionIdRef.current !== sid) return null;
      setToolPresetState(sessionToolsPinnedRef.current ? getPresetFromTools(tools) : CONFIGURED_TOOL_PRESET);
      onSystemToolsChange?.(tools);
      return tools;
    } catch (e) {
      console.error("Failed to load tools:", e);
      return null;
    }
  }, [onSystemToolsChange, setToolPresetState]);

  const promoteNewSession = useCallback((messageCount = 0, firstMessage = "(no messages)") => {
    const sid = sessionIdRef.current;
    if (!isNew || !newSessionCwd || !sid || newSessionPromotedRef.current) return;
    newSessionPromotedRef.current = true;
    const provisionalDraftKey = newSessionDraftKey;
    if (!provisionalDraftKey) return;
    if (provisionalDraftKey !== sid) {
      draftKeyAliasesRef.current.set(provisionalDraftKey, sid);
      const input = opts.chatInputRef?.current;
      if (input) input.rekeyDraft(provisionalDraftKey, sid);
      else rekeyDraft(provisionalDraftKey, sid);
    }
    onSessionCreated?.({
      id: sid,
      path: "",
      cwd: newSessionCwd,
      name: undefined,
      created: new Date().toISOString(),
      modified: new Date().toISOString(),
      messageCount,
      firstMessage,
      transient: true,
    }, provisionalDraftKey);
  }, [isNew, newSessionCwd, newSessionDraftKey, onSessionCreated, opts.chatInputRef]);

  // The model and reasoning level a fresh composer's session started with, unless the user
  // picked others since `selectedModel` / `selectedThinkingLevel` were read.
  const applyNewSessionStartState = useCallback((
    state: { model?: SelectedModel | null; thinkingLevel?: string },
    selectedModel: SelectedModel | null,
    selectedThinkingLevel: ConcreteThinkingLevel | null,
  ) => {
    if (state.model && newSessionModelOverrideRef.current === selectedModel) {
      setPendingModel(state.model);
      if (!selectedModel) setNewSessionDefaultModel(state.model);
    }
    if (state.thinkingLevel && thinkingLevelOverrideRef.current === selectedThinkingLevel) {
      setLiveThinkingLevel(asConcreteThinkingLevel(state.thinkingLevel));
      if (!selectedThinkingLevel) {
        setNewSessionDefaultThinkingLevel(asConcreteThinkingLevel(state.thinkingLevel));
      }
    }
  }, [setNewSessionDefaultThinkingLevel]);

  const ensureNewSession = useCallback(async () => {
    if (sessionIdRef.current) return sessionIdRef.current;
    if (!isNew || !newSessionCwd) return sessionIdRef.current;
    if (ensuringNewSessionRef.current) return ensuringNewSessionRef.current;

    const promise = (async () => {
      // Only send explicit user overrides. The server resolves the current
      // enabledModels scope atomically with AgentSession construction.
      const selectedModel = newSessionModelOverrideRef.current;
      const selectedThinkingLevel = thinkingLevelOverrideRef.current;
      if (selectedModel) setPendingModel(selectedModel);
      // Undefined means the user never overrode the loadout: omit the field entirely
      // so pi resolves settings.json defaultTools instead of being pinned to ours (#700).
      const toolNames = getToolNamesForPreset(toolPreset);
      sessionToolsPinnedRef.current = toolNames !== undefined;
      const res = await fetch("/api/agent/new", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd: newSessionCwd,
          type: "ensure_session",
          ...(toolNames !== undefined ? { toolNames } : {}),
          ...(selectedModel ? { provider: selectedModel.provider, modelId: selectedModel.modelId } : {}),
          ...(selectedThinkingLevel
            ? { thinkingLevel: selectedThinkingLevel }
            : {}),
        }),
      });
      if (!res.ok) {
        // The server's reason (a project folder that no longer exists, a model Chat only
        // cannot load) beats a bare status.
        const body = await res.json().catch(() => null) as { error?: unknown } | null;
        const message = typeof body?.error === "string" ? body.error : `HTTP ${res.status}`;
        const cwdGone = missingCwdFromBody(body);
        throw cwdGone ? new AgentCommandError(message, res.status, undefined, undefined, cwdGone) : new Error(message);
      }
      const result = await res.json() as {
        sessionId: string;
        model?: SelectedModel | null;
        thinkingLevel?: ThinkingLevelOption;
      };
      const realId = result.sessionId;
      sessionIdRef.current = realId;
      setCommandSessionId(realId);
      applyNewSessionStartState(result, selectedModel, selectedThinkingLevel);
      return realId;
    })();

    ensuringNewSessionRef.current = promise;
    try {
      return await promise;
    } finally {
      ensuringNewSessionRef.current = null;
    }
  }, [applyNewSessionStartState, isNew, newSessionCwd, toolPreset]);

  // Opening the System or Tools panel may initialize an otherwise dormant
  // session. This is deliberately a non-prompt command: it creates no message
  // or model run, but lets users inspect the exact prompt before sending one.
  const loadSystemInfo = useCallback(async () => {
    const sid = sessionIdRef.current ?? await ensureNewSession();
    if (!sid) return "both" as const;

    const [state, tools] = await Promise.all([
      sendAgentCommand<AgentStateResponse>(sid, { type: "get_state" }).catch(() => null),
      loadTools(sid),
    ]);
    if (!sessionHookMountedRef.current || sessionIdRef.current !== sid) return;
    if (!state) return tools ? "system" as const : "both" as const;
    syncLiveModel(state);
    setSystemPrompt(state.systemPrompt ?? "");
    if (!tools) return "tools" as const;
  }, [ensureNewSession, loadTools, syncLiveModel]);

  const replaceSlashCommands = useCallback((commands: SlashCommandInfo[]) => {
    slashCommandsRef.current = commands;
    setSlashCommands(commands);
  }, []);

  // The session's tools changed (set_tools may have rebuilt it as Chat only): forget the
  // list and the request under way, so the next reader asks the session as it is now.
  const clearSlashCommands = useCallback(() => {
    slashCommandsGenerationRef.current += 1;
    slashCommandsLoadRef.current = null;
    replaceSlashCommands([]);
  }, [replaceSlashCommands]);

  // An extension's session_start may wait on a dialog, which only the event stream shows (#1678),
  // and get_commands waits for session_start. A fresh composer has no stream (a prompt and a `!`
  // command open one themselves), so it holds one while the request is out, and lets go of it
  // after, as before, unless something in the page still needs it. A selected session keeps its own.
  const withSessionStartStream = useCallback(async <T,>(sid: string, request: () => Promise<T>): Promise<T> => {
    const fresh = sessionPropIdRef.current === null && sessionHookMountedRef.current;
    if (fresh) void eventConnectionRef.current?.ensureConnected(sid).catch(() => {});
    try {
      return await request();
    } finally {
      if (
        fresh
        && sessionPropIdRef.current === null
        && sessionIdRef.current === sid
        && extensionUiCountRef.current === 0
        && !agentRunningRef.current
        && !bashRunningRef.current
      ) {
        eventConnectionRef.current?.close("grace_end");
      }
    }
  }, []);

  // Null when get_commands failed, which an empty list (a Chat-only session's) must not be mistaken for.
  const requestSlashCommands = useCallback((): Promise<SlashCommandInfo[] | null> => {
    const generation = ++slashCommandsGenerationRef.current;
    const current = () => slashCommandsGenerationRef.current === generation;
    const load = (async () => {
      const sid = sessionIdRef.current ?? await ensureNewSession();
      if (!sid) {
        if (current()) replaceSlashCommands([]);
        return [] as SlashCommandInfo[];
      }
      setSlashCommandsLoading(true);
      try {
        const data = await withSessionStartStream(sid, () => sendAgentCommand<SlashCommandsResponse>(sid, { type: "get_commands" }));
        const commands = data?.commands ?? [];
        if (current()) replaceSlashCommands(commands);
        return commands;
      } catch (e) {
        console.error("Failed to load slash commands:", e);
        if (current()) replaceSlashCommands([]);
        return null;
      } finally {
        // A newer request under way keeps the palette's "Loading" until it answers.
        if (current() || !slashCommandsLoadRef.current) setSlashCommandsLoading(false);
      }
    })();
    slashCommandsLoadRef.current = load;
    const settle = () => {
      if (slashCommandsLoadRef.current === load) slashCommandsLoadRef.current = null;
    };
    load.then(settle, settle);
    return load;
  }, [ensureNewSession, replaceSlashCommands, withSessionStartStream]);

  const loadSlashCommands = useCallback(async () => (await requestSlashCommands()) ?? [], [requestSlashCommands]);

  const requestArgumentCompletions = useCallback(async (name: string, prefix: string, signal: AbortSignal) => {
    const sid = sessionIdRef.current ?? await ensureNewSession();
    if (!sid || signal.aborted || sid !== sessionIdRef.current) return null;
    const data = await withSessionStartStream(sid, () => sendAgentCommand<Array<{ value: string; label: string; description?: string }> | null>(sid, {
      type: "get_argument_completions",
      name,
      prefix,
    }, { signal }));
    return signal.aborted || sid !== sessionIdRef.current ? null : data;
  }, [ensureNewSession, withSessionStartStream]);

  // The list a bare /mcp is decided by: the request under way (the palette starts
  // one as "/mcp" is typed, often still unanswered at Enter), else the list already
  // loaded, else a new request. Null when it cannot be read: guessing would either
  // swallow another extension's /mcp or send one Settings should have taken.
  const slashCommandsForMcp = useCallback(async (): Promise<SlashCommandInfo[] | null> => {
    const pending = slashCommandsLoadRef.current;
    const known = slashCommandsRef.current;
    if (!pending && known.length > 0) return known;
    const loaded = await (pending ?? requestSlashCommands()).catch(() => null);
    return loaded ?? (known.length > 0 ? known : null);
  }, [requestSlashCommands]);

  const cancelEventStreamGrace = useCallback(() => {
    eventStreamGraceGenerationRef.current += 1;
    eventStreamGraceActiveRef.current = false;
    eventStreamGraceDueAtRef.current = null;
    if (eventStreamGraceTimerRef.current) {
      clearTimeout(eventStreamGraceTimerRef.current);
      eventStreamGraceTimerRef.current = null;
    }
  }, []);

  // `reason` only labels the close for the debug panel.
  const closeEvents = useCallback((reason?: DebugStreamCloseReason) => {
    eventConnectionRef.current?.close(reason);
  }, []);

  const ensureEventsConnected = useCallback((sid: string) => (
    eventConnectionRef.current!.ensureConnected(sid)
  ), []);

  const maintainEventsConnected = useCallback((sid: string) => {
    eventConnectionRef.current!.maintain(sid);
  }, []);

  // Keep the selected session's stream open even while its agent is idle. The
  // session itself stays alive on the page's lease renewals (below), which stop
  // if the browser disappears.
  useEffect(() => {
    const sid = session?.id;
    if (!sid) return;
    // React Strict Mode re-runs every effect after a simulated unmount, in
    // declaration order. The mount-only effect below flips this ref to false
    // in its cleanup and only restores it when it re-runs *after* this one,
    // so without re-asserting it here shouldMaintain() refuses the connection
    // and the selected session never opens its event stream.
    sessionHookMountedRef.current = true;
    eventStreamReleasedRef.current = false;
    maintainEventsConnected(sid);
    return () => {
      if (sessionIdRef.current === sid) eventConnectionRef.current?.close("deselected");
    };
  }, [maintainEventsConnected, session?.id]);

  // One lease request: it resets the session's idle countdown (renewIdleTimer())
  // and reports what is under way there (SessionLeaseReply). A reply that does
  // not come within SESSION_LEASE_TIMEOUT_MS, or no network, is "unanswered";
  // an error reply is null.
  const requestLease = useCallback((sid: string): Promise<SessionLeaseOutcome> => {
    const pending = leaseRequestRef.current;
    if (pending?.sid === sid) return pending.promise;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), SESSION_LEASE_TIMEOUT_MS);
    const request: { sid: string; promise: Promise<SessionLeaseOutcome> } = { sid, promise: Promise.resolve(null) };
    request.promise = (async (): Promise<SessionLeaseOutcome> => {
      let httpStatus: number | null = null;
      let result: SessionLeaseOutcome = null;
      const startedAt = Date.now();
      leaseDebugRef.current.inFlightSince = startedAt;
      leaseDebugRef.current.requests += 1;
      try {
        const response = await fetch(sessionLeaseUrl(sid), { method: "POST", cache: "no-store", signal: controller.signal });
        httpStatus = response.status;
        result = response.ok ? await response.json() as SessionLeaseReply : null;
        return result;
      } catch (error) {
        // Timed out (queued behind open streams) or no network. A body that is no
        // JSON counts as an error reply.
        result = controller.signal.aborted || error instanceof TypeError ? "unanswered" : null;
        return result;
      } finally {
        clearTimeout(timeout);
        if (leaseRequestRef.current === request) leaseRequestRef.current = null;
        // The debug panel's record of it; whatever the reply holds, it cannot throw from here.
        try {
          const lease = leaseDebugRef.current;
          const at = Date.now();
          const outcome = result === "unanswered" ? "unanswered" : result === null ? "error" : "reply";
          if (outcome === "unanswered") lease.unanswered += 1;
          if (outcome === "error") lease.errors += 1;
          const reply = typeof result === "object" && result !== null ? result : null;
          lease.inFlightSince = null;
          lease.last = {
            at,
            durationMs: Math.max(0, at - startedAt),
            outcome,
            httpStatus,
            reply: reply && {
              running: reply.running === true,
              awaitingInput: reply.awaitingInput === true,
              subagentsActive: reply.subagentsActive === true,
            },
          };
        } catch {}
      }
    })();
    leaseRequestRef.current = request;
    return request.promise;
  }, []);

  // Nothing this page is doing needs the selected session's event stream: no run, no `!`
  // command, no compaction, no open extension dialog. A hidden page may then let it go — each
  // stream holds a browser connection, and over HTTP/1.1 a few background tabs exhaust the six
  // per origin, so every other request (Settings, message sync) queues in the browser until a
  // tab closes (#1283).
  const eventStreamIdle = !agentRunning && !bashRunning && !isCompacting && openExtensionUiCount === 0;
  useEffect(() => {
    const sid = session?.id;
    if (!sid || !eventStreamIdle) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const releasable = () => (
      !disposed
      && document.visibilityState === "hidden"
      && !eventStreamReleasedRef.current
      && sessionIdRef.current === sid
      && sessionPropIdRef.current === sid
      && !agentRunningRef.current
      && !bashRunningRef.current
    );
    // The grace ends with a lease request, and the stream closes only if its reply shows
    // nothing under way (canReleaseHiddenEventStream(): a run another tab started, an
    // extension dialog, a subagent whose end starts a turn here). The check repeats each
    // grace while the page stays hidden.
    const check = async () => {
      timer = null;
      hiddenReleaseDueAtRef.current = null;
      if (!releasable()) return;
      const reply = await requestLease(sid);
      if (!releasable()) return;
      if (!canReleaseHiddenEventStream(reply)) {
        arm();
        return;
      }
      eventStreamReleasedRef.current = true;
      releaseDebugRef.current = { count: releaseDebugRef.current.count + 1, lastAt: Date.now() };
      closeEvents("released");
    };
    // A run that settles while hidden re-arms this effect, so the grace starts again — which
    // also covers extension follow-ups right after prompt_done.
    const arm = () => {
      if (timer !== null) return;
      timer = setTimeout(() => void check(), HIDDEN_PAGE_GRACE_MS);
      hiddenReleaseDueAtRef.current = Date.now() + HIDDEN_PAGE_GRACE_MS;
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        arm();
      } else if (timer) {
        clearTimeout(timer);
        timer = null;
        hiddenReleaseDueAtRef.current = null;
      }
    };
    if (document.visibilityState === "hidden") arm();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      hiddenReleaseDueAtRef.current = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [closeEvents, eventStreamIdle, eventStreamReattachCount, requestLease, session?.id]);

  const respondToExtensionUi = useCallback(async (
    request: ExtensionUiDialogRequest,
    response: { value: string } | { confirmed: boolean } | { cancelled: true },
  ) => {
    const sid = sessionIdRef.current;
    setExtensionDialogs((queue) => removeExtensionUiRequest(queue, request.id));
    if (!sid) return;
    try {
      await sendAgentCommand(sid, {
        type: "extension_ui_response",
        id: request.id,
        ...response,
      });
    } catch (e) {
      console.error("Failed to send extension UI response:", e);
      return;
    }
    // A fresh composer heard its model from /api/agent/new, which may have answered while a
    // session_start handler waited on this dialog (#1678); the handler may pick the model next.
    // get_state answers once session_start has finished (or waits on another dialog).
    if (sessionPropIdRef.current !== null) return;
    const selectedModel = newSessionModelOverrideRef.current;
    const selectedThinkingLevel = thinkingLevelOverrideRef.current;
    try {
      const state = await sendAgentCommand<AgentStateResponse>(sid, { type: "get_state" });
      if (!sessionHookMountedRef.current || sessionIdRef.current !== sid || sessionPropIdRef.current !== null) return;
      applyNewSessionStartState({
        model: state.model ? { provider: state.model.provider, modelId: state.model.id } : null,
        thinkingLevel: state.thinkingLevel,
      }, selectedModel, selectedThinkingLevel);
      // Extensions may have changed the prompt the System panel shows as session_start went on.
      if (state.systemPrompt !== undefined) setSystemPrompt(state.systemPrompt);
    } catch {
      // The composer keeps the model it shows; the first run's state corrects it.
    }
  }, [applyNewSessionStartState]);

  // Esc on the suggested message: the server remembers it, for a reload and the other pages.
  const dismissEditorSuggestion = useCallback(async (text: string) => {
    setEditorSuggestion(null);
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "dismiss_editor_suggestion", text });
    } catch (e) {
      console.error("Failed to dismiss the suggested message:", e);
    }
  }, []);

  const [queueCustomUiInput] = useState(createCustomUiInputQueue);
  const sendCustomUiInput = useCallback((input: CustomUiInput) => {
    const sid = sessionIdRef.current;
    if (sid) queueCustomUiInput(sid, input);
  }, [queueCustomUiInput]);

  const sendExtensionCustomInput = useCallback((request: ExtensionUiCustomRequest, data: string) => {
    sendCustomUiInput({ type: "extension_ui_input", id: request.id, data });
  }, [sendCustomUiInput]);

  // The panel's width in terminal cells, and its height for a fullscreen one: the component
  // renders again to fit them.
  const resizeExtensionCustomUi = useCallback(async (requestId: string, columns: number, rows?: number) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, {
        type: "extension_ui_resize",
        id: requestId,
        columns,
        ...(rows === undefined ? {} : { rows }),
      });
    } catch (e) {
      console.error("Failed to send extension custom UI size:", e);
    }
  }, []);

  const sendFooterColumns = useCallback(async (columns: number) => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "extension_footer_resize", columns });
    } catch (e) {
      console.error("Failed to send extension footer size:", e);
    }
  }, []);

  // The custom footer's width in terminal cells: the footer renders again to fit it.
  const resizeExtensionFooter = useCallback(async (columns: number) => {
    footerColumnsRef.current = columns;
    await sendFooterColumns(columns);
  }, [sendFooterColumns]);

  // A web card's `done(value)` or `cancel()` (ADR 0008): the server settles the claimed request.
  const answerWebCard = useCallback((requestId: string, value: unknown) => {
    sendCustomUiInput({ type: "custom_ui_result", id: requestId, value });
  }, [sendCustomUiInput]);

  // A command card's `send(message)`: the server hands it to the extension's `onMessage`.
  const messageWebCard = useCallback((requestId: string, message: unknown) => {
    sendCustomUiInput({ type: "custom_ui_message", id: requestId, message });
  }, [sendCustomUiInput]);

  const fallBackWebCard = useCallback((requestId: string) => {
    setWebCardFallbacks((previous) => previous.has(requestId) ? previous : new Set(previous).add(requestId));
  }, []);

  const translateRef = useRef(opts.t);
  translateRef.current = opts.t;
  const translate = useCallback((key: string, params?: TranslationParams) => translateRef.current(key, params), []);
  // A steer or follow-up whose request failed without the server's refusal (the
  // network dropped, a proxy answered) may still have been accepted. Its text
  // goes back to the composer all the same (restoreSubmission merges it in front
  // of anything typed since) and is never sent again on its own; this notice
  // says the send is unconfirmed rather than failed.
  const addUnconfirmedSendNotice = useCallback(() => {
    addNotice({ type: "warning", message: translate("chat.sendUnconfirmed") });
  }, [addNotice, translate]);

  // The text is back in the composer and the prompt is not in the transcript: its bubble
  // goes, from the view and from the session's cached view. A read of a file the prompt never
  // changed keeps the view's messages (the snapshot revision is the same), so it would never
  // drop the bubble itself.
  const dropUnconfirmedBubble = useCallback((pending: UnconfirmedSend) => {
    if (sessionHookMountedRef.current) {
      messagesRef.current = withoutMessage(messagesRef.current, pending.bubble);
      setMessages((prev) => withoutMessage(prev, pending.bubble));
    }
    const snapshot = getSessionViewSnapshot(pending.sid);
    if (snapshot?.messages.includes(pending.bubble)) {
      setSessionViewSnapshot({ ...snapshot, messages: withoutMessage(snapshot.messages, pending.bubble) });
    }
  }, []);
  // A normal send keeps its bubble while unconfirmed (#1432). Once the server is idle, a
  // session read started after that settles it: the prompt arrived only if the read shows it,
  // one more user message with its text past the view's last saved entry at the send than the
  // view already had there. Any of the run's events clears the record first
  // (markPromptLanded()).
  const settleUnconfirmedSend = useCallback((sid: string, runId: number, readSeqBefore: number) => {
    const pending = unconfirmedSendRef.current;
    if (!pending || pending.runId !== runId || pending.sid !== sid) return;
    unconfirmedSendRef.current = null;
    const read = lastReadContextRef.current;
    const reread = read?.sid === sid && read.seq > readSeqBefore ? read : null;
    // Where the read goes past the send's last entry; -1 when that entry fell out of its window.
    const start = !reread ? -1
      : pending.lastEntryIdAtSend === null ? 0
        : reread.entryIds.indexOf(pending.lastEntryIdAtSend) + 1 || -1;
    if (reread && start >= 0) {
      const sameText = countUserMessages(reread.messages.slice(start), pending.key);
      if (sameText > pending.sameTextAfterSend) return;
    }
    restoreSubmission(pending.message, pending.images, pending.draftKey);
    // A failed read leaves the view stale: the bubble stays with "could not confirm".
    if (reread) dropUnconfirmedBubble(pending);
    // The notice says how it went: not received when the read ends on the send's entry,
    // otherwise unconfirmed — a read that moved on (messages the view had not saved, or more
    // than its window), a failed read, or a command, whose prompt need not become that message.
    addNotice(reread && !pending.command && start === reread.entryIds.length
      ? { type: "error", message: translate("chat.sendNotReceived") }
      : { type: "warning", message: translate("chat.sendUnconfirmed") });
  }, [addNotice, dropUnconfirmedBubble, restoreSubmission, translate]);
  // The hook unmounts (a session switch) with a send still unconfirmed: nothing here will
  // settle it, so its text goes back unless one of the run's events cleared the record. With
  // the stream closed, a prompt that did arrive is given back too, without a notice. The
  // cached view loses the bubble: coming back, a read of an unchanged file keeps that view,
  // and a changed one replaces it with the prompt if it did arrive.
  const releaseUnconfirmedSend = useCallback(() => {
    const pending = unconfirmedSendRef.current;
    unconfirmedSendRef.current = null;
    if (!pending) return;
    // A fresh composer's text goes to its cwd's parked draft: that session has no row and no
    // draft of its own until a prompt reaches it (getRpcSessionInfos()).
    if (pending.parkedDraftKey) {
      const images = pending.images?.map(({ data, mimeType }) => ({ data, mimeType }));
      restoreDraftSubmission(pending.parkedDraftKey, pending.message, images);
    } else {
      restoreSubmission(pending.message, pending.images, pending.draftKey);
    }
    dropUnconfirmedBubble(pending);
  }, [dropUnconfirmedBubble, restoreSubmission]);
  const releaseUnconfirmedSendRef = useRef(releaseUnconfirmedSend);
  releaseUnconfirmedSendRef.current = releaseUnconfirmedSend;

  const handleExtensionUiRequest = useCallback((request: ExtensionUiRequest) => {
    if (isBlockingExtensionUiRequest(request)) onAttentionNeeded?.(request);

    switch (request.method) {
      case "select":
      case "confirm":
      case "input":
      case "editor":
        setExtensionDialogs((queue) => enqueueExtensionUiRequest(queue, request));
        break;
      case "notify": {
        if (request.id && !isFirstNoticeShowing(request.id)) break;
        addNotice({
          id: request.id,
          message: stripAnsi(request.message),
          type: request.notifyType ?? "info",
        });
        break;
      }
      case "setStatus":
        setExtensionStatuses((prev) => {
          const rest = prev.filter((item) => item.key !== request.statusKey);
          return request.statusText !== undefined
            ? [...rest, { key: request.statusKey, text: request.statusText }]
            : rest;
        });
        break;
      case "setWidget":
        setExtensionWidgets((prev) => updateExtensionWidgets(
          prev,
          request.widgetKey,
          request.widgetLines,
          request.widgetPlacement,
        ));
        break;
      case "setTitle":
        if (request.title) document.title = stripAnsi(request.title);
        break;
      case "set_editor_text":
        // pi's editor setText(): the draft is replaced (an empty text clears it).
        opts.chatInputRef?.current?.setText(stripAnsi(request.text));
        break;
      case "custom":
        setExtensionCustomUis((queue) => request.closed
          ? removeExtensionUiRequest(queue, request.id)
          : upsertExtensionUiRequest(queue, request));
        break;
    }
  }, [addNotice, onAttentionNeeded, opts.chatInputRef]);

  const settleUiStage = useCallback(() => {
    const wasRunning = agentRunningRef.current;
    agentRunningRef.current = false;
    submittingRef.current = null;
    setAgentRunning(false);
    setAgentPhase(null);
    setRetryInfo(null);
    setActiveToolResults(new Map());
    setToolClocks(NO_TOOL_CLOCKS);
    dispatch({ type: "end" });
    return wasRunning;
  }, [dispatch]);

  const notifyPromptStage = useCallback((runId: number, end: AgentEndInfo = { aborted: false }) => {
    if (notifiedPromptRunIdRef.current === runId) return false;
    notifiedPromptRunIdRef.current = runId;
    onAgentEnd?.(end);
    return true;
  }, [onAgentEnd]);

  const scheduleEventStreamClose = useCallback((sid: string) => {
    if (sessionPropIdRef.current === sid) {
      cancelEventStreamGrace();
      return;
    }
    cancelEventStreamGrace();
    eventStreamGraceActiveRef.current = true;
    const generation = eventStreamGraceGenerationRef.current;

    const checkServerIdle = async () => {
      if (
        generation !== eventStreamGraceGenerationRef.current
        || sessionIdRef.current !== sid
        || !eventStreamGraceActiveRef.current
      ) return;

      try {
        const res = await fetch(agentStatusUrl(sid));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json() as { running?: boolean; state?: AgentStateResponse };
        if (
          generation !== eventStreamGraceGenerationRef.current
          || sessionIdRef.current !== sid
          || !eventStreamGraceActiveRef.current
        ) return;

        const state = data.state;
        syncLiveModel(state);
        const promptActive = Boolean(data.running && state && (state.isStreaming || state.isPromptRunning));
        if (promptActive) {
          eventStreamGraceActiveRef.current = false;
          eventStreamGraceTimerRef.current = null;
          eventStreamGraceDueAtRef.current = null;
          sdkAgentActiveRef.current = Boolean(state?.isStreaming);
          rpcPromptPendingRef.current = Boolean(state?.isPromptRunning);
          agentRunningRef.current = true;
          setAgentRunning(true);
          setAgentPhase((prev) => runStatePhase(prev, Boolean(state?.isStreaming)));
          return;
        }

        if (data.running && state?.isCompacting) {
          setIsCompacting(true);
          eventStreamGraceTimerRef.current = setTimeout(() => void checkServerIdle(), PROMPT_SETTLE_POLL_MS);
          eventStreamGraceDueAtRef.current = Date.now() + PROMPT_SETTLE_POLL_MS;
          return;
        }

        eventStreamGraceActiveRef.current = false;
        eventStreamGraceTimerRef.current = null;
        eventStreamGraceDueAtRef.current = null;
        closeEvents("grace_end");
      } catch {
        // Keep the stream alive while state cannot be verified.
        if (
          generation !== eventStreamGraceGenerationRef.current
          || sessionIdRef.current !== sid
          || !eventStreamGraceActiveRef.current
        ) return;
        eventStreamGraceTimerRef.current = setTimeout(() => void checkServerIdle(), PROMPT_SETTLE_POLL_MS);
        eventStreamGraceDueAtRef.current = Date.now() + PROMPT_SETTLE_POLL_MS;
      }
    };

    eventStreamGraceTimerRef.current = setTimeout(() => void checkServerIdle(), EVENT_STREAM_IDLE_GRACE_MS);
    eventStreamGraceDueAtRef.current = Date.now() + EVENT_STREAM_IDLE_GRACE_MS;
  }, [cancelEventStreamGrace, closeEvents, syncLiveModel]);

  const finishPromptWithoutStream = useCallback(async (sid: string | null = sessionIdRef.current, runId = promptRunIdRef.current) => {
    // Bail out before loadSession too: a stale finish for a previous run
    // must not overwrite the messages of the run currently streaming.
    if (promptRunIdRef.current !== runId) return;
    const readSeqBefore = sessionReadSeqRef.current;
    // The server is idle: drop an active optimistic bubble on reload unless an
    // unconfirmed send still owns settlement via settleUnconfirmedSend().
    const ownsUnconfirmedSend = unconfirmedSendRef.current?.sid === sid && unconfirmedSendRef.current.runId === runId;
    if (!ownsUnconfirmedSend && optimisticUserMessageKeyRef.current !== null) {
      optimisticUserMessageKeyRef.current = null;
      optimisticUserMessageRef.current = null;
      if (sid) invalidateSessionReads(sid);
    }
    try {
      if (sid) await loadSession(sid);
    } finally {
      if (promptRunIdRef.current !== runId) return;
      // The server is idle: an unconfirmed send of this run either is in the
      // read just made or never arrived.
      if (sid) settleUnconfirmedSend(sid, runId, readSeqBefore);
      const promptWasPending = rpcPromptPendingRef.current;
      const agentWasActive = sdkAgentActiveRef.current;
      rpcPromptPendingRef.current = false;
      sdkAgentActiveRef.current = false;
      optimisticUserMessageKeyRef.current = null;
      optimisticUserMessageRef.current = null;
      const wasRunning = settleUiStage();
      // The end came by no event: the reply just read says what the server's notification does.
      const end: AgentEndInfo = { aborted: false, ...runNotice(messagesRef.current.at(-1)) };
      if (promptWasPending) {
        notifyPromptStage(runId, end);
      } else if (agentWasActive && wasRunning) {
        onAgentEnd?.(end);
      }
      if (sid) scheduleEventStreamClose(sid);
    }
  }, [loadSession, notifyPromptStage, onAgentEnd, scheduleEventStreamClose, settleUiStage, settleUnconfirmedSend]);

  const waitForPromptSettlement = useCallback(async (sid: string, runId?: number) => {
    await delay(PROMPT_SETTLE_INITIAL_DELAY_MS);
    const startedAt = Date.now();

    while (agentRunningRef.current && Date.now() - startedAt < PROMPT_SETTLE_MAX_MS) {
      if (runId !== undefined && promptRunIdRef.current !== runId) return;
      try {
        const res = await fetch(agentStatusUrl(sid));
        if (res.ok) {
          const data = await res.json() as { running?: boolean; state?: AgentStateResponse };
          const state = data.state;
          syncLiveModel(state);
          if (!data.running || !state || (!state.isStreaming && !state.isPromptRunning)) {
            await finishPromptWithoutStream(sid, runId);
            return;
          }
        }
      } catch {
        // SSE remains the primary completion path.
      }
      await delay(PROMPT_SETTLE_POLL_MS);
    }
  }, [finishPromptWithoutStream, syncLiveModel]);

  const waitForBashSettlement = useCallback(async (sid: string) => {
    const recoveryId = bashRecoveryIdRef.current + 1;
    bashRecoveryIdRef.current = recoveryId;

    while (
      bashRunningRef.current
      && bashRecoveryIdRef.current === recoveryId
      && sessionIdRef.current === sid
    ) {
      await delay(BASH_STATE_RECONCILE_MS);
      try {
        const res = await fetch(agentStatusUrl(sid));
        if (!res.ok) continue;
        const data = await res.json() as { state?: AgentStateResponse };
        syncLiveModel(data.state);
        if (data.state?.isBashRunning) continue;

        await loadSession(sid);
        if (bashRecoveryIdRef.current !== recoveryId || sessionIdRef.current !== sid) return;
        bashRunningRef.current = false;
        setBashRunning(false);
        setPendingBash(null);
        return;
      } catch {
        // Keep polling while the page is mounted; network recovery is transparent.
      }
    }
  }, [loadSession, syncLiveModel]);

  // Reconcile client streaming state with the server. When SSE events are
  // missed (network drop, mobile tab backgrounded, half-open connection),
  // agent_end never arrives and the UI stays in streaming state forever.
  // If the server reports idle while we still think it's running, finish
  // through the same settlement path used by non-streaming prompts.
  const reconcileAgentState = useCallback(async (sid: string) => {
    if (!agentRunningRef.current || sessionIdRef.current !== sid) return;
    const runId = promptRunIdRef.current;
    const submitting = submittingRef.current;
    const usageRequestId = ++contextUsageRequestIdRef.current;
    try {
      const res = await fetch(agentStatusUrl(sid));
      if (!res.ok) return;
      const data = await res.json() as { running?: boolean; state?: AgentStateResponse };
      // A slow response can straddle a run boundary (previous run finished
      // and the user already started the next one while this request was in
      // flight) — everything in it is stale, drop it.
      if (sessionIdRef.current !== sid || promptRunIdRef.current !== runId) return;
      const state = data.state;
      applyLiveUsage(state, sid, runId, usageRequestId);
      syncLiveModel(state);
      // Mirror compaction state unconditionally: a missed compaction_end
      // would otherwise leave the "Stop compaction" UI stuck. No state
      // (wrapper destroyed) means nothing is compacting.
      setIsCompacting(state?.isCompacting ?? false);
      setAutoCompactionEnabled(state?.autoCompactionEnabled ?? true);
      setQueuedMessages(normalizeQueuedMessages(state?.queuedMessages));
      const busy = data.running && state
        && (state.isStreaming || state.isPromptRunning || state.isCompacting);
      if (busy) {
        if (state.isStreaming || state.isPromptRunning) void acknowledgePrompt();
        sdkAgentActiveRef.current = Boolean(state.isStreaming);
        rpcPromptPendingRef.current = Boolean(state.isPromptRunning);
        return;
      }
      // An idle snapshot taken before admission cannot settle a prompt, even if its ACK
      // overtook the snapshot on the way back.
      if (submitting) return;
      if (!agentRunningRef.current) return;
      if (state) {
        applyExtensionDisplays(state);
        // The poll leaves the prompt out: read the one the run ended with once, as agent_end does.
        fetch(`/api/agent/${encodeURIComponent(sid)}`)
          .then((r) => r.ok ? r.json() : null)
          .then((d: { state?: AgentStateResponse } | null) => {
            if (!d || !sessionHookMountedRef.current || sessionIdRef.current !== sid) return;
            if (d.state?.systemPrompt !== undefined) setSystemPrompt(d.state.systemPrompt ?? null);
          })
          .catch(() => {});
      }
      await finishPromptWithoutStream(sid, runId);
    } catch {
      // Network still down — the next poll / visibility / online tick retries.
    }
  }, [acknowledgePrompt, applyExtensionDisplays, applyLiveUsage, finishPromptWithoutStream, syncLiveModel]);

  // Recovery net for missed SSE events: while the agent is running, verify
  // against the server periodically and whenever the tab returns to the
  // foreground or the network comes back.
  useEffect(() => {
    if (!agentRunning) return;
    const reconcile = () => {
      // Read the ref on every tick: for brand-new sessions the id is
      // assigned only after ensure_session returns.
      const sid = sessionIdRef.current;
      if (sid) void reconcileAgentState(sid);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") reconcile();
    };
    const interval = setInterval(reconcile, AGENT_STATE_RECONCILE_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", reconcile);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", reconcile);
    };
  }, [agentRunning, reconcileAgentState]);

  useEffect(() => {
    agentRunningRef.current = agentRunning;
  }, [agentRunning]);

  /**
   * A message an extension posted while idle: the branch's newest entries (a
   * tail read) appended after the loaded window, so the pages the reader loaded
   * above stay. A read that does not reach back to the window's last entry, or a
   * window holding messages no entry backs, takes the full read.
   */
  const idleMessageReadWanted = useCallback((sid: string) => (
    sessionHookMountedRef.current && sessionIdRef.current === sid && !agentRunningRef.current
  ), []);
  // The leaf an append moved the view to. activeLeafId stays the last full
  // read's, as the tree the navigator finds it in does; /clone copies this one
  // while the view still ends with that append and no read moved the leaf.
  const appendedLeafRef = useRef<{ base: string | null; lastEntryId: string; leafId: string } | null>(null);
  // A `!` command's record a tail read found before the command's own read.
  const idleReadAfterBashRef = useRef<string | null>(null);
  const readIdleMessages = useCallback(async (sid: string) => {
    // `tail` counts user and assistant entries: 1 reads from the newest of them to the leaf.
    const params = new URLSearchParams({ deferThinking: "1", deferMedia: "1", deferUploads: "1", tail: "1" });
    const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}/context?${params}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { context, leafId } = await res.json() as { context: SessionData["context"]; leafId?: string | null };
    // A run started meanwhile shows its own messages, and its end reads them all.
    if (!idleMessageReadWanted(sid)) return;
    // The window as it is now: a read that landed meanwhile started after the
    // message, so nothing follows its last entry then.
    const anchor = entryIdsRef.current.at(-1);
    const anchorMessage = messagesRef.current.at(-1);
    const added = anchor !== undefined && messagesRef.current.length === entryIdsRef.current.length
      ? entriesAfter(anchor, { messages: context.messages, entryIds: context.entryIds ?? [] })
      : null;
    if (!added) {
      await loadSession(sid);
      return;
    }
    if (added.entryIds.length === 0) return;
    // A `!` command's record ahead of the command's own read would show beside its
    // pending card: that read shows it, and this one comes again after the command.
    if (bashRunningRef.current && added.messages.some((message) => message.role === "bashExecution")) {
      idleReadAfterBashRef.current = sid;
      return;
    }
    // The refs move with the state: a read landing before the render appends after these.
    entryIdsRef.current = [...entryIdsRef.current, ...added.entryIds];
    messagesRef.current = [...messagesRef.current, ...added.messages];
    setEntryIds((prev) => (prev.at(-1) === anchor ? [...prev, ...added.entryIds] : prev));
    setMessages((prev) => (prev.at(-1) === anchorMessage ? [...prev, ...added.messages] : prev));
    if (leafId) appendedLeafRef.current = { base: activeLeafIdRef.current, lastEntryId: added.entryIds.at(-1)!, leafId };
    // The cached view covers them too, or the unmount drops it (snapshotCoversLoadedEntries()).
    // Its revision stays the old one, so coming back still reads the session.
    const snapshot = getSessionViewSnapshot(sid);
    if (snapshot) setSessionViewSnapshot({ ...snapshot, loadedEntryIds: [...snapshot.loadedEntryIds, ...added.entryIds] });
  }, [idleMessageReadWanted, loadSession]);
  const readIdleMessagesRef = useRef(readIdleMessages);
  readIdleMessagesRef.current = readIdleMessages;
  const idleMessageReadsRef = useRef<((sid: string) => void) | null>(null);
  idleMessageReadsRef.current ??= createIdleMessageReads({
    pendingReads: (sid) => [loadFlightsRef.current.get(sid), loadFlightsRef.current.get(`force:${sid}`)],
    read: (sid) => readIdleMessagesRef.current(sid),
    wanted: idleMessageReadWanted,
    onError: (error) => console.error("Failed to read a message sent while idle:", error),
  });

  // The rail's rows for results that have not reached the transcript: pushed by the server as they
  // settle, seeded from the `connected` event a page gets when its stream opens. No polling.
  const [railReports, setRailReports] = useState<RailNotification[]>(() => []);

  const handleAgentEvent = useCallback((event: AgentEvent) => {
    if (endedSessionRef.current) return;
    switch (event.type) {
      case "session_ended": {
        const sid = sessionIdRef.current;
        if (!sid || event.sessionId !== sid) return;
        // The owner leaves the session (a fresh composer, or the tab closes) and this view
        // unmounts; until then nothing reconnects, which would start the runtime again.
        endedSessionRef.current = sid;
        cancelEventStreamGrace();
        eventConnectionRef.current?.close();
        deleteSessionViewSnapshot(sid);
        onSessionEnded?.(sid);
        return;
      }
      case "session_replaced": {
        // An extension command's ctx.newSession() (#2155): the page goes to the new session as
        // after a fork, the composer's draft with it; this session closes once the command ends.
        const sid = sessionIdRef.current;
        if (!sid || event.sessionId !== sid || typeof event.newSessionId !== "string" || !event.newSessionId) return;
        endedSessionRef.current = sid;
        cancelEventStreamGrace();
        closeEvents();
        const input = opts.chatInputRef?.current;
        if (input) input.rekeyDraft(sid, event.newSessionId);
        else rekeyDraft(sid, event.newSessionId);
        onSessionForked?.(event.newSessionId);
        return;
      }
      case "connected": {
        dispatch({ type: "end" });
        setRailReports(arrivingNotifications(Array.isArray(event.pendingReports) ? event.pendingReports : []));
        setWebCardsRevision((revision) => revision + 1);
        if (footerColumnsRef.current !== null) void sendFooterColumns(footerColumnsRef.current);
        if (Array.isArray(event.pendingExtensionUiIds)) {
          // The server replays what it still holds right after this event.
          const pending = new Set(event.pendingExtensionUiIds as string[]);
          setExtensionDialogs((queue) => retainExtensionUiRequests(queue, pending));
          setExtensionCustomUis((queue) => retainExtensionUiRequests(queue, pending));
        }
        // The replay that follows brings each running call's start with its elapsed time.
        setToolClocks(endedToolClocks);
        if (event.isStreaming === true) {
          void acknowledgePrompt();
          cancelEventStreamGrace();
          sdkAgentActiveRef.current = true;
          agentRunningRef.current = true;
          setAgentRunning(true);
          // The server replays every tool call still running right after this
          // event, so start from none: a call that ended while the stream was
          // down must not stay listed.
          setAgentPhase({ kind: "waiting_model" });
        }
        // Opening the stream is what resumes an idle-reaped session, so the
        // mount's state read may have found no runtime: no usage to show, and
        // not the model pi fell back to or a saved level the file shows as auto.
        if (sessionIdRef.current) void refreshContextUsage(sessionIdRef.current, { model: true });
        break;
      }
      case RAIL_NOTIFICATION_EVENT_TYPE: {
        const pushed = event as unknown as RailNotificationEvent;
        const report = pushed.report;
        if (!report || typeof report.id !== "string") return;
        setRailReports((rows) => {
          const key = `${report.kind}:${report.id}`;
          const rest = rows.filter((row) => `${row.kind}:${row.id}` !== key);
          if (pushed.state === "withdrawn") {
            // Taken, not erased: the row stays as `已取走` for the buffer, then leaves on its own.
            const taken = rows.find((row) => `${row.kind}:${row.id}` === key);
            return taken ? [...rest, { ...taken, consumed: true, consumedAtMs: Date.now() }] : rest;
          }
          const row = arrivingNotifications([{ ...report }])[0];
          return row ? [...rest, row] : rest;
        });
        return;
      }
      case "agent_start":
        void acknowledgePrompt();
        markPromptLanded();
        cancelEventStreamGrace();
        sdkAgentActiveRef.current = true;
        agentRunningRef.current = true;
        setAgentRunning(true);
        setAgentPhase({ kind: "waiting_model" });
        // A retry's wait is over once its run starts, as pi's TUI shows it: the
        // successful auto_retry_end comes only with the retry's first complete
        // reply, which can stream for minutes.
        setRetryInfo(null);
        dispatch({ type: "start" });
        break;
      case "agent_end":
        // One logical prompt can emit multiple agent_end events before retrying,
        // compacting, or continuing messages queued by extension handlers.
        // Keep the stream open until prompt_done/agent_settled and the idle grace.
        if (!agentRunningRef.current) break;
        setAgentPhase(null);
        setRetryInfo(null);
        dispatch({ type: "end" });
        if (sessionIdRef.current) {
          const sid = sessionIdRef.current;
          invalidateSessionReads(sid);
          const runId = promptRunIdRef.current;
          const usageRequestId = ++contextUsageRequestIdRef.current;
          loadSession(sid);
          fetch(`/api/agent/${encodeURIComponent(sid)}`)
            .then((r) => r.ok ? r.json() : null)
            .then((d: { state?: AgentStateResponse } | null) => {
              if (!d || !sessionHookMountedRef.current || sessionIdRef.current !== sid || promptRunIdRef.current !== runId) return;
              syncLiveModel(d.state);
              applyLiveUsage(d.state, sid, runId, usageRequestId);
              if (d.state?.systemPrompt !== undefined) setSystemPrompt(d.state.systemPrompt ?? null);
              if (d.state) applyExtensionDisplays(d.state);
              // Aborted turns can leave messages queued in pi (delivered with the
              // next turn); dead wrapper (no state) means the queue is gone.
              setQueuedMessages(normalizeQueuedMessages(d.state?.queuedMessages));
            })
            .catch(() => {});
        }
        break;
      case "agent_settled": {
        const agentWasActive = sdkAgentActiveRef.current;
        sdkAgentActiveRef.current = false;
        if (!agentWasActive || rpcPromptPendingRef.current) break;

        const sid = sessionIdRef.current;
        const wasRunning = settleUiStage();
        setIsCompacting(false);
        if (sid) {
          // agent_end already let go of the older reads, and the read it started
          // came after the end: only with none since does one predate it.
          if (sessionReadSeqRef.current === readsBeforeRunEndRef.current) invalidateSessionReads(sid);
          void loadSession(sid);
          scheduleEventStreamClose(sid);
        }
        if (wasRunning) {
          onAgentEnd?.(agentEndInfo(event));
        }
        break;
      }
      case "prompt_done":
        {
          markPromptLanded();
          const runId = promptRunIdRef.current;
          const promptWasPending = rpcPromptPendingRef.current;
          rpcPromptPendingRef.current = false;
          const hadOptimisticBubble = optimisticUserMessageKeyRef.current !== null;
          const pendingBubble = hadOptimisticBubble ? optimisticUserMessageRef.current : null;
          optimisticUserMessageKeyRef.current = null;
          optimisticUserMessageRef.current = null;
          const firstNotification = notifyPromptStage(runId, agentEndInfo(event));
          if (!promptWasPending && !firstNotification) break;

          if (pendingBubble && isSlashCommandMessage(pendingBubble)) {
            messagesRef.current = withoutMessage(messagesRef.current, pendingBubble);
            setMessages((prev) => withoutMessage(prev, pendingBubble));
          }

          const sid = sessionIdRef.current;
          if (sid) {
            if (hadOptimisticBubble) invalidateSessionReads(sid);
            void loadSession(sid);
          }
          // An extension-injected agent may already have started before the
          // command's prompt_done. Keep that active stage visible and let its
          // agent_settled event perform the next completion transition.
          if (!sdkAgentActiveRef.current) {
            settleUiStage();
            if (sid) scheduleEventStreamClose(sid);
          }
        }
        break;
      case "prompt_error":
        addNotice({ type: "error", message: (event.errorMessage as string | undefined) ?? "Command failed" });
        break;
      case "extension_error":
        addNotice({
          type: "error",
          message: extensionErrorMessage(event.extensionPath, (event.error as string | undefined) ?? "Extension command failed"),
        });
        break;
      case "message_start":
      case "message_update": {
        // Ignore streaming events arriving after this run already finished
        // (e.g. SSE data buffered while the tab was frozen, flushed after
        // reconcile) — they would resurrect a ghost streaming bubble.
        if (!agentRunningRef.current) break;
        // Transcript system messages (prompt and tool loadout) are filtered
        // server-side; keep them out of the chat should one arrive.
        if (isSystemMessageEvent(event)) break;
        if (event.type === "message_start") {
          const msg = event.message as AgentMessage | undefined;
          if (msg?.role === "user") break;
          if (msg?.role === "assistant") {
            dispatch({ type: "snapshot", message: msg });
            if (msg.content.length > 0) setAgentPhase(null);
          } else if (msg) {
            setAgentPhase(null);
          }
        } else {
          const delta = event.assistantMessageEvent as ClientAssistantMessageEvent | undefined;
          if (delta) {
            dispatch({ type: "delta", event: delta });
            if (delta.type !== "toolcall_start" && delta.type !== "toolcall_delta") {
              setAgentPhase(null);
            }
          }
        }
        // Live-follow the streaming output only when the user is already near
        // the bottom of the message list. If they scrolled up, leave them there.
        if (!pendingScrollToUserRef.current && isNearBottomRef.current && liveFollowFrameRef.current === null) {
          // Defer the scroll so React has time to update the DOM with the new
          // streaming content; otherwise scrollIntoView may target stale layout.
          liveFollowFrameRef.current = requestAnimationFrame(() => {
            liveFollowFrameRef.current = null;
            if (isNearBottomRef.current) followTail();
          });
        }
        break;
      }
      case "user_message_entry": {
        // The entry pi appended for the user message_end just before (#1746).
        let delivered = deliveredUserMessageRef.current;
        deliveredUserMessageRef.current = null;
        // Its images came without their data: a message with no bubble of this page's own (a
        // steer, another page's prompt) can load them now that its entry has a name.
        const shown = delivered?.messages.at(-1);
        const sid = sessionIdRef.current;
        if (delivered && sid && shown?.role === "user" && event.timestamp === delivered.timestamp) {
          const loadable = withImageUrls(shown, sid, event.entryId);
          if (loadable !== shown) {
            delivered = { ...delivered, messages: [...delivered.messages, loadable] };
            setMessages((prev) => (prev.includes(shown) ? prev.map((message) => (message === shown ? loadable : message)) : prev));
          }
        }
        setLiveUserEntryIds((ids) => withLiveUserEntryId(ids, delivered, event));
        break;
      }
      case "tool_result_entry": {
        const sid = sessionIdRef.current;
        if (!sid) break;
        setMessages((prev) => {
          const index = prev.findLastIndex((message) => message.role === "toolResult" && message.toolCallId === event.toolCallId);
          const loadable = index < 0 ? null : withImageUrls(prev[index], sid, event.entryId);
          return loadable && loadable !== prev[index] ? [...prev.slice(0, index), loadable, ...prev.slice(index + 1)] : prev;
        });
        break;
      }
      case "message_end": {
        // Same late-event guard: after reconcile finished this run,
        // loadSession already loaded this message from the session file —
        // appending it again would duplicate it.
        if (!agentRunningRef.current) {
          // An extension's sendMessage({ display: true }) while idle (a timer, a
          // watcher): pi appends it to the session before this event, so a session
          // read (the live wrapper's SessionManager) shows it, as pi's TUI prints it at once.
          const idle = event.message as { role?: AgentMessage["role"]; display?: boolean } | undefined;
          if (idle?.role === "custom" && !isHiddenCustomMessage(idle) && sessionIdRef.current) {
            idleMessageReadsRef.current?.(sessionIdRef.current);
          }
          break;
        }
        if (isSystemMessageEvent(event)) break;
        const completed = event.message as AgentMessage | undefined;
        // Nothing to show, and not the prompt the bubble waits for: `/context`
        // starts such a run while its own bubble is up (#2222).
        if (!completed || isBlankUserMessage(completed)) break;
        if (completed && completed.role === "user") {
          // Delivered steering/follow-up messages surface here as user
          // messages. The run's initial prompt also emits one, but handleSend
          // already appended it optimistically. Consume only the still-adjacent
          // optimistic bubble; later same-text queue deliveries must render.
          const delivered = normalizeToolCalls(completed);
          const deliveredKey = userMessageKey(delivered);
          const optimisticKey = optimisticUserMessageKeyRef.current;
          const bubble = optimisticKey === deliveredKey ? optimisticUserMessageRef.current : null;
          optimisticUserMessageKeyRef.current = null;
          optimisticUserMessageRef.current = null;
          deliveredUserMessageRef.current = { timestamp: delivered.timestamp, messages: bubble ? [bubble, delivered] : [delivered] };
          // While the run's own bubble waits, a delivered user message is its prompt.
          if (optimisticKey) markPromptLanded();
          setMessages((prev) => {
            const last = prev[prev.length - 1];
            if (optimisticKey && last?.role === "user" && userMessageKey(last) === optimisticKey) {
              return optimisticKey === deliveredKey
                ? prev
                : [...prev.slice(0, -1), delivered];
            }
            return [...prev, delivered];
          });
        } else if (completed) {
          // pi's notices.* (#1265): the wrapper sends them beside the message.
          const notices = Array.isArray(event.transcriptNotices) ? event.transcriptNotices as TranscriptNotice[] : undefined;
          setMessages((prev) => [...prev, withTranscriptNotices(normalizeToolCalls(completed), notices)]);
          if (completed.role === "toolResult") {
            const callId = (completed as ToolResultMessage).toolCallId;
            setToolClocks((prev) => withoutToolClock(prev, callId));
            setActiveToolResults((prev) => {
              if (!prev.has(callId)) return prev;
              const next = new Map(prev);
              next.delete(callId);
              return next;
            });
          }
          if (completed.role === "assistant") {
            const sid = sessionIdRef.current;
            if (sid) void refreshContextUsage(sid);
          }
        }
        dispatch({ type: "end" });
        setAgentPhase({ kind: "waiting_model" });
        break;
      }
      case "tool_execution_start": {
        // A call a tool made itself (a codemode script's) belongs to its
        // parent's card; listed here it would show as a top-level running tool,
        // and a call cut off by its script can end after the parent did.
        if (isNestedToolExecutionEvent(event)) break;
        const id = event.toolCallId as string;
        const name = event.toolName as string;
        const startedAt = performance.now();
        setToolClocks((prev) => applyToolClockEvent(prev, event, startedAt));
        setAgentPhase((prev) => {
          const tools = prev?.kind === "running_tools" ? [...prev.tools] : [];
          if (!tools.some((t) => t.id === id)) tools.push({ id, name });
          return { kind: "running_tools", tools };
        });
        break;
      }
      case "tool_execution_update": {
        if (isNestedToolExecutionEvent(event)) break;
        const id = event.toolCallId as string;
        const name = event.toolName as string;
        const partialResult = event.partialResult as Partial<ToolResultMessage> | undefined;
        const content = partialResult?.content;
        // Live output for shells; for codemode, the calls its script has made so far.
        if ((name === "bash" || name === "powershell" || name === CODEMODE_TOOL_NAME) && Array.isArray(content)) {
          setActiveToolResults((prev) => {
            const next = new Map(prev);
            next.set(id, {
              role: "toolResult",
              toolCallId: id,
              toolName: name,
              content,
              isError: partialResult?.isError,
              details: partialResult?.details,
            });
            return next;
          });
        }
        const progress = name === CODEMODE_TOOL_NAME
          ? getCodemodeProgress(event.partialResult)
          : getToolExecutionProgress(event.partialResult);
        setAgentPhase((prev) => {
          const tools = prev?.kind === "running_tools" ? [...prev.tools] : [];
          const existing = tools.find((tool) => tool.id === id);
          const updated = {
            id,
            name: name || existing?.name || "tool",
            progress: progress ?? existing?.progress,
          };
          return {
            kind: "running_tools",
            tools: [...tools.filter((tool) => tool.id !== id), updated],
          };
        });
        break;
      }
      case "tool_execution_end": {
        if (isNestedToolExecutionEvent(event)) break;
        const id = event.toolCallId as string;
        onToolEnd?.(event.toolName as string);
        const endedAt = performance.now();
        setToolClocks((prev) => applyToolClockEvent(prev, event, endedAt));
        const result = toolResultFromExecutionEnd(event);
        setActiveToolResults((prev) => {
          if (!result && !prev.has(id)) return prev;
          const next = new Map(prev);
          if (result) next.set(id, result);
          else next.delete(id);
          return next;
        });
        setAgentPhase((prev) => {
          if (prev?.kind !== "running_tools") return prev;
          const tools = prev.tools.filter((t) => t.id !== id);
          if (tools.length === 0) return { kind: "waiting_model" };
          return { kind: "running_tools", tools };
        });
        break;
      }
      case "queue_update":
        markPromptLanded();
        setQueuedMessages({
          steering: [...((event.steering as string[] | undefined) ?? [])],
          followUp: [...((event.followUp as string[] | undefined) ?? [])],
        });
        break;
      case "auto_retry_start":
        setRetryInfo({ attempt: event.attempt as number, maxAttempts: event.maxAttempts as number, errorMessage: event.errorMessage as string | undefined });
        break;
      case "auto_retry_end":
        setRetryInfo(null);
        break;
      // A compaction's or branch summary's summarizer call failed and waits to try
      // again, on the same retry budget as a turn: pi's TUI shows the error and the
      // countdown, here the retry banner does for the wait, as for a turn's retry.
      case "summarization_retry_scheduled":
        setRetryInfo({ attempt: event.attempt as number, maxAttempts: event.maxAttempts as number, errorMessage: event.errorMessage as string | undefined });
        break;
      case "summarization_retry_attempt_start":
      case "summarization_retry_finished":
        setRetryInfo(null);
        break;
      case "auto_compaction_start":
      case "compaction_start":
        setIsCompacting(true);
        setCompactError(null);
        setCompactResult(null);
        break;
      case "auto_compaction_end":
      case "compaction_end":
        setIsCompacting(false);
        // pi sends summarization_retry_finished first; a stream down for that
        // retry missed it, and its banner would stay above an idle composer.
        setRetryInfo(null);
        if (event.errorMessage) {
          setCompactError(event.errorMessage as string);
          setCompactResult(null);
        } else if (!event.aborted) {
          setCompactResult(readCompactResult(event.result, (event.reason as string | undefined) ?? "auto"));
          if (sessionIdRef.current) {
            loadSession(sessionIdRef.current);
            // What is left is unknown until the next reply; the old figure is not it.
            void refreshContextUsage(sessionIdRef.current);
          }
        }
        break;
      case "bash_output": {
        // The wrapper's snapshot of a running `!` command's output tail.
        const output = event.output;
        if (!bashRunningRef.current || typeof output !== "string") break;
        // A slow stream may still carry the previous command's last snapshot.
        setPendingBash((pending) => (
          pending && !pending.result && pending.command === event.command ? { ...pending, liveOutput: output } : pending
        ));
        break;
      }
      case "editor_paste":
        if (typeof event.text === "string") opts.chatInputRef?.current?.pasteText(stripAnsi(event.text));
        break;
      case "extension_footer":
        applyExtensionDisplays({ extensionFooter: event.lines });
        break;
      case "extension_editor_suggestion":
        applyExtensionDisplays({ editorSuggestion: event.text });
        break;
      case "extension_displays":
        applyExtensionDisplays(event);
        break;
      case "extension_header":
        applyExtensionDisplays({ extensionHeader: event.lines });
        break;
      case "extension_ui_request":
        handleExtensionUiRequest(event as ExtensionUiRequest);
        break;
      case "extension_ui_closed":
        setExtensionDialogs((queue) => removeExtensionUiRequest(queue, event.id as string));
        break;
    }
  }, [acknowledgePrompt, addNotice, applyExtensionDisplays, applyLiveUsage, opts.chatInputRef, cancelEventStreamGrace, closeEvents, dispatch, followTail, handleExtensionUiRequest, loadSession, markPromptLanded, notifyPromptStage, onAgentEnd, onSessionEnded, onSessionForked, onToolEnd, refreshContextUsage, scheduleEventStreamClose, sendFooterColumns, settleUiStage, syncLiveModel]);
  handleAgentEventRef.current = handleAgentEvent;

  /** `branchFrom`: the user entry this prompt replaces, on a branch of its own. */
  const handleSend = useCallback(async (message: string, images?: SubmittedImage[], branchFrom = editEntryId) => {
    const trimmedMessage = message.trim();
    if (!trimmedMessage && !images?.length) return;
    const isBashCommand = !images?.length && trimmedMessage.startsWith("!");
    // A `!` command may run beside a run, as in pi's TUI; one at a time.
    if (bashRunningRef.current || (agentRunningRef.current && !isBashCommand)) {
      // pi's TUI says why a second command waits.
      if (bashRunningRef.current && isBashCommand) addNotice({ type: "warning", message: translate("chat.bashAlreadyRunning") });
      restoreSubmission(message, images, composerDraftKey);
      return;
    }
    if (branchFrom) {
      // Navigate and prompt are two RPCs: a prompt rejected after navigating
      // keeps the new leaf until the server can apply both atomically.
      setEdit(null);
      if (!(await handleNavigateRef.current?.(branchFrom))) {
        setEdit(branchFrom);
        restoreSubmission(message, images, composerDraftKey);
        return;
      }
    }
    const isSlashCommandPrompt = !images?.length && trimmedMessage.startsWith("/");

    if (isBashCommand) {
      const isExcluded = trimmedMessage.startsWith("!!");
      const bashCmd = (isExcluded ? trimmedMessage.slice(2) : trimmedMessage.slice(1)).trim();
      if (!bashCmd) {
        restoreSubmission(message, images, composerDraftKey);
        return;
      }
      await executeBashRef.current?.(bashCmd, isExcluded);
      return;
    }

    const promptRunId = promptRunIdRef.current + 1;
    cancelEventStreamGrace();
    rpcPromptPendingRef.current = true;
    const submission = { posted: false, stop: false };
    submittingRef.current = submission;

    const imageBlocks = images?.map((img) => ({ type: "image" as const, source: { type: "base64" as const, media_type: img.mimeType, data: img.data } }));
    const userMsg: AgentMessage = {
      role: "user",
      content: imageBlocks?.length
        ? [...(message.trim() ? [{ type: "text" as const, text: message }] : []), ...imageBlocks]
        : message,
      timestamp: Date.now(),
    };
    // What the view holds before the bubble: its last saved entry, and the same
    // text already sent since (the run messages the stream added), for #1432.
    const userKey = userMessageKey(userMsg);
    const savedViewIds = entryIdsRef.current;
    const lastEntryIdAtSend = savedViewIds.at(-1) ?? null;
    const sameTextAfterSend = countUserMessages(messagesRef.current.slice(savedViewIds.length), userKey);
    messagesRef.current = [...messagesRef.current, userMsg];
    setMessages((prev) => [...prev, userMsg]);
    optimisticUserMessageKeyRef.current = userKey;
    optimisticUserMessageRef.current = userMsg;
    // Stop's retract puts this submission back in the composer. Images live only in the browser,
    // so the ones it can re-attach are the ones submitted with this text.
    lastSubmissionRef.current = { text: message, images };
    promptRunIdRef.current = promptRunId;
    agentRunningRef.current = true;
    setAgentRunning(true);
    setAgentPhase(isSlashCommandPrompt ? { kind: "running_command" } : { kind: "waiting_model" });
    dispatch({ type: "start" });
    pendingScrollToUserRef.current = true;
    setPromptAnchorActive(true);

    // A queued prompt (parked behind compaction, or queued into a run) is not a
    // sent message yet: the queue rows show it, and the transcript shows it when
    // the flush delivers it. Drop the optimistic bubble for it.
    const dropOptimisticUserMessage = () => {
      messagesRef.current = withoutMessage(messagesRef.current, userMsg);
      setMessages((prev) => {
        const index = prev.lastIndexOf(userMsg);
        return index === -1 ? prev : [...prev.slice(0, index), ...prev.slice(index + 1)];
      });
      optimisticUserMessageKeyRef.current = null;
      optimisticUserMessageRef.current = null;
    };
    const piImages = images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
    let sentSessionId: string | null = null;
    const postPrompt = async (sid: string) => {
      submission.posted = true;
      const reply = sendAgentCommand<{ queued?: boolean }>(sid, {
        type: "prompt",
        message,
        ...(piImages?.length ? { images: piImages } : {}),
      });
      if (submission.stop) void reconcileAgentState(sid);
      const queuedAck = await reply;
      if (queuedAck?.queued) dropOptimisticUserMessage();
    };

    try {
      if (isNew && newSessionCwd) {
        const selectedModel = newSessionModel;
        const existingSid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
        const sid = existingSid ?? await ensureNewSession();

        if (!sid) throw new Error("Unable to create a session for the prompt");
        sentSessionId = sid;
        if (selectedModel) {
          setPendingModel(selectedModel);
          if (existingSid) {
            await sendAgentCommand(sid, { type: "set_model", provider: selectedModel.provider, modelId: selectedModel.modelId });
          }
        }
        // Switching sessions unmounts this composer and closes its stream. The
        // prompt still goes out, so the new session runs and gets its sidebar
        // row instead of losing the submitted text (#1146).
        if (sessionHookMountedRef.current) {
          await ensureEventsConnected(sid).catch((error) => {
            if (sessionHookMountedRef.current) throw error;
          });
        }
        await postPrompt(sid);
        promoteNewSession(1, message);
      } else if (session) {
        sentSessionId = session.id;
        await ensureEventsConnected(session.id);
        await postPrompt(session.id);
      } else {
        throw new Error("No active session for the prompt");
      }
      if (submittingRef.current === submission) await acknowledgePrompt();
      setPromptMissingCwd(null);
      if (isSlashCommandPrompt && sentSessionId) {
        void waitForPromptSettlement(sentSessionId, promptRunId);
      }
    } catch (e) {
      console.error("Failed to send message:", e);
      if (promptRunIdRef.current !== promptRunId) return;
      const definitivelyRejected = !submission.posted || isPromptRejectedError(e);
      // A transport/proxy failure after dispatch is ambiguous: the server may
      // have accepted the prompt before the response was lost. Keep SSE alive
      // and the bubble until server state confirms the run is idle; the text
      // goes back only if the server never got it (settleUnconfirmedSend).
      // Nothing is sent again (#1432).
      if (!definitivelyRejected && sentSessionId) {
        if (submittingRef.current === submission) void acknowledgePrompt();
        if (landedPromptRunIdRef.current !== promptRunId) {
          unconfirmedSendRef.current = {
            runId: promptRunId,
            sid: sentSessionId,
            message,
            images,
            draftKey: composerDraftKey,
            parkedDraftKey: isNew && newSessionCwd ? parkedNewSessionDraftKey(newSessionCwd) : null,
            lastEntryIdAtSend,
            sameTextAfterSend,
            bubble: userMsg,
            key: userKey,
            command: isSlashCommandPrompt,
          };
          if (!sessionHookMountedRef.current) releaseUnconfirmedSend();
        }
        void waitForPromptSettlement(sentSessionId, promptRunId);
        return;
      }
      submittingRef.current = null;
      rpcPromptPendingRef.current = false;
      messagesRef.current = withoutMessage(messagesRef.current, userMsg);
      setMessages((prev) => withoutMessage(prev, userMsg));
      // A folder that no longer exists never reached the model: the composer's
      // banner names it (translated) instead of the server's English notice.
      if (e instanceof AgentCommandError && e.missingCwd) setPromptMissingCwd(e.missingCwd);
      else addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
      restoreSubmission(message, images, composerDraftKey);
      optimisticUserMessageKeyRef.current = null;
      optimisticUserMessageRef.current = null;
      // Rejection only describes this submission. Another tab or an event we
      // missed may still have a real run active for the same session, so keep
      // its SSE connection until server state says the wrapper is idle.
      if (sentSessionId && submission.posted) {
        void reconcileAgentState(sentSessionId);
        return;
      }
      // A prompt that never left the page leaves it as idle as before the send:
      // no server proof is needed, and none comes while the server is away. The
      // open session's stream keeps reconnecting, so a run another tab started
      // still shows (`connected`).
      agentRunningRef.current = false;
      if (!session) closeEvents("send_failed");
      setAgentRunning(false);
      setAgentPhase(null);
      dispatch({ type: "end" });
    }
  }, [acknowledgePrompt, isNew, newSessionCwd, newSessionModel, session, ensureNewSession, ensureEventsConnected, promoteNewSession, waitForPromptSettlement, addNotice, releaseUnconfirmedSend, cancelEventStreamGrace, closeEvents, composerDraftKey, dispatch, reconcileAgentState, restoreSubmission, editEntryId, setEdit, translate, setPendingModel]);

  const retryingRef = useRef(false);
  /** Sends the last user message again as it was: "Edit from here" and Send in one step (#2466). */
  const handleRetry = useCallback(async () => {
    const index = messagesRef.current.findLastIndex((message) => message.role === "user");
    const message = messagesRef.current[index];
    const entryId = entryIdsRef.current[index];
    if (message?.role !== "user" || !entryId || retryingRef.current) return;
    retryingRef.current = true;
    try {
      let restored: UserMessage;
      try {
        restored = await restoreHistoryUploads(message, new AbortController().signal);
      } catch {
        addNotice({ type: "error", message: translate("files.imageLoadFailed") });
        return;
      }
      // Another session, a run or a newer message took the place meanwhile.
      if (!sessionHookMountedRef.current || agentRunningRef.current || entryIdsRef.current[index] !== entryId) return;
      const text = getUserMessageText(restored);
      await handleSend(skillExpansionToCommand(text) ?? text, getUserMessageDraftImages(restored), entryId);
    } finally {
      retryingRef.current = false;
    }
  }, [addNotice, handleSend, translate]);

  const executeBash = useCallback(async (command: string, excludeFromContext: boolean) => {
    if (bashRunningRef.current) return;
    const inputText = `${excludeFromContext ? "!!" : "!"}${command}`;
    bashRunningRef.current = true;
    const startedAt = Date.now();
    setPendingBash({ command, excludeFromContext, startedAt });
    setBashRunning(true);
    let deferred: PendingBash | null = null;
    let cancelled = false;
    const finish = () => {
      cancelBashStartRef.current = null;
      bashRunningRef.current = false;
      setPendingBash(deferred);
      setBashRunning(false);
      const idleRead = idleReadAfterBashRef.current;
      idleReadAfterBashRef.current = null;
      if (idleRead) idleMessageReadsRef.current?.(idleRead);
    };
    cancelBashStartRef.current = () => {
      cancelled = true;
      finish();
      restoreSubmission(inputText, undefined, composerDraftKey);
    };
    try {
      const sid = sessionIdRef.current ?? session?.id ?? await ensureNewSession();
      if (cancelled) return;
      if (!sid) throw new Error("Unable to create a session for the shell command");
      // A `user_bash` handler's dialog (ctx.ui.confirm…) reaches the page only
      // through the stream, which a fresh composer has not opened yet. The
      // output streams through it too; without one it comes at the end.
      await ensureEventsConnected(sid).catch(() => {});
      if (cancelled) return;
      cancelBashStartRef.current = null;
      const result = await sendAgentCommand<PendingBash["result"]>(sid, {
        type: "bash",
        command,
        excludeFromContext,
      });
      if (agentRunningRef.current && result) {
        // pi writes it once the run ends; the card shows the output until then.
        deferred = { command, excludeFromContext, startedAt, result };
        // Only a read started after this one may take the card away.
        deferredBashReadSeqRef.current = sessionReadSeqRef.current;
      } else {
        await loadSession(sid);
        promoteNewSession(1, inputText);
      }
    } catch (e) {
      if (cancelled) return;
      console.error("Failed to execute shell command:", e);
      // A handler's error showed already, as the runner's extension_error.
      if (!(e instanceof AgentCommandError && e.code === EXTENSION_REPORTED_CODE)) {
        addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
      }
      restoreSubmission(inputText, undefined, composerDraftKey);
    } finally {
      if (!cancelled) finish();
    }
  }, [addNotice, composerDraftKey, ensureEventsConnected, ensureNewSession, loadSession, promoteNewSession, restoreSubmission, session]);
  executeBashRef.current = executeBash;

  // A `!` result held for the run's end (`PendingBash.result`): pi wrote it before the run
  // settled, so a read started now has it and the card goes (`afterRun`). A fresh read:
  // prompt_done and finishPromptWithoutStream() read before they settle, and any read
  // would join the one agent_end started while the run went on.
  const heldBashResult = pendingBash?.result;
  useEffect(() => {
    if (agentRunning || !heldBashResult) return;
    const sid = sessionIdRef.current;
    if (sid) void loadSession(sid, false, false, { force: true });
  }, [agentRunning, heldBashResult, loadSession]);


  /** Recall's and Stop's queued texts and images, back in the composer. */
  const restoreRecalledPrompts = useCallback((recalled: RecalledPrompts | null | undefined) => {
    const text = [...(recalled?.steering ?? []), ...(recalled?.followUp ?? [])].join("\n\n");
    if (recalled?.images?.length) restoreSubmission(text, recalled.images, composerDraftKey);
    else if (text) opts.chatInputRef?.current?.prependText(text);
  }, [composerDraftKey, opts.chatInputRef, restoreSubmission]);

  const handleAbort = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (agentRunningRef.current && submittingRef.current) {
      submittingRef.current.stop = true;
      if (sid && submittingRef.current.posted) void reconcileAgentState(sid);
      return;
    }
    if (!agentRunningRef.current && cancelBashStartRef.current) {
      cancelBashStartRef.current();
      return;
    }
    if (!sid) return;
    const reportFailure = (e: unknown) => {
      if (sessionHookMountedRef.current && sessionIdRef.current === sid) {
        addNotice({ type: "error", message: translate("bgTasks.stopFailed", { error: e instanceof Error ? e.message : String(e) }) });
      }
    };
    // Beside a run, Stop stops the run first, as Esc does in pi's TUI; the command next.
    if (bashRunningRef.current && !agentRunningRef.current) {
      try {
        await sendAgentCommand(sid, { type: "abort_bash" });
      } catch (e) {
        reportFailure(e);
      }
      return;
    }
    try {
      const result = await sendAgentCommand<AbortCommandResult | null>(sid, { type: "abort" });
      const queued = queuedAfterStop(result);
      if (queued.length > 0) {
        // The queue is empty server-side and pi's `queue_update` may not reach us while SSE is
        // down, so clear the composer's queued rows here as handleRecallQueue does.
        setQueuedMessages({ steering: [], followUp: [] });
        if (!sessionHookMountedRef.current || sessionIdRef.current !== sid) return;
        // A parked prompt's images come back with the batch, and nothing ties an image to one
        // of these texts any more, so the whole batch goes to the composer rather than being
        // resent as text that lost its attachments.
        if (result?.queuedMessages?.images?.length) {
          restoreRecalledPrompts(result.queuedMessages);
          return;
        }
        // pi's Stop puts these texts in the editor for the user to resend; pi-web sends them
        // itself, so a steer its author wrote before stopping gets its answer instead of
        // sitting in the composer or being swallowed by the run that was stopping.
        await resendAfterStopRef.current?.(queued);
        return;
      }
      // Nothing was queued, so Stop's own target is the prompt of the run just stopped. pi's
      // navigate_tree moved the leaf back over that prompt, so it and the empty reply under it
      // are out of the transcript and out of the model's context; pi's CLI hands the text to the
      // editor and pi-web puts it in the composer, then reads the session at the moved leaf.
      const retracted = result?.retractedPrompt;
      if (!retracted || !sessionHookMountedRef.current || sessionIdRef.current !== sid) return;
      const submitted = lastSubmissionRef.current;
      const images = submitted && submitted.text.trim() === (retracted.text ?? "").trim()
        ? submitted.images?.map(({ data, mimeType }) => ({ data, mimeType }))
        : undefined;
      // The same read a branch switch asks for: `?force=1` is for a disk the pi CLI moved, and
      // this leaf moved inside the live wrapper, which answers the read itself.
      await loadSession(sid);
      // The words go to the composer on screen, so let it answer with its own draft key: a
      // fresh session's promotion rekeys the stored draft (`promoteNewSession`), and a key
      // captured in this closure is the old one from that moment on.
      const text = retracted.text ?? "";
      if (!text.trim() && !images?.length) return;
      const input = opts.chatInputRef?.current;
      if (input) input.restoreSubmission(text, images);
      else restoreDraftSubmission(sessionIdRef.current ?? sid, text, images);
    } catch (e) {
      reportFailure(e);
    }
  }, [addNotice, loadSession, opts.chatInputRef, reconcileAgentState, restoreRecalledPrompts, translate]);
  handleAbortRef.current = handleAbort;

  /** `draft` is what the new session's composer starts with: the forked message, as pi's /fork leaves it in the editor. */
  const handleFork = useCallback(async (entryId: string, draft?: ChatDraft) => {
    if (bashRunningRef.current) return;
    const sid = sessionIdRef.current;
    if (!sid) return;
    setForkingEntryId(entryId);
    try {
      const result = await sendAgentCommand<{ cancelled?: boolean; newSessionId?: string }>(sid, {
        type: "fork",
        entryId,
      });
      const { cancelled, newSessionId } = result ?? {};
      if (!cancelled && newSessionId) {
        if (draft) setDraft(newSessionId, draft);
        onSessionForked?.(newSessionId);
      }
    } catch (e) {
      console.error("Fork failed:", e);
      addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setForkingEntryId(null);
    }
  }, [addNotice, onSessionForked]);

  /**
   * pi's Fork for a session whose folder is gone (pi 1.5.2): the whole session
   * copied into `cwd`, a folder that exists (POST /api/sessions/[id]/fork
   * `{ cwd }`), then opened. The draft goes along, as the refused prompt was
   * given back to it. Resolves to an error to show, or null.
   */
  const forkIntoCwd = useCallback(async (cwd: string): Promise<string | null> => {
    const sid = sessionIdRef.current;
    if (!sid) return translate("sidebar.forkNotFound");
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}/fork`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd }),
      });
      const data = await res.json().catch(() => ({})) as { sessionId?: string; session?: SessionInfo; code?: string; error?: string };
      if (!res.ok || !data.sessionId || !data.session) {
        const { key, params } = copyFailureMessage(data.code, data.error ?? `HTTP ${res.status}`);
        return translate(key, params);
      }
      const input = opts.chatInputRef?.current;
      if (input) input.rekeyDraft(sid, data.sessionId);
      else rekeyDraft(sid, data.sessionId);
      onSessionForked?.(data.sessionId, data.session);
      return null;
    } catch (e) {
      return translate("sidebar.copyFailed", { error: e instanceof Error ? e.message : String(e) });
    }
  }, [onSessionForked, opts.chatInputRef, translate]);
  const canForkMissingCwd = Boolean(missingCwd) && !isNew && Boolean(session?.id)
    && session?.relation?.kind !== "subagent" && session?.relation?.kind !== "side";

  /**
   * The project was moved to `cwd`: its old path becomes a link there (POST
   * /api/sessions/[id]/moved-folder), so every session of the project goes on
   * under its own id (#2569). Resolves to an error to show, or null.
   */
  const linkMissingCwd = useCallback(async (cwd: string): Promise<string | null> => {
    const sid = sessionIdRef.current;
    if (!sid) return translate("sidebar.forkNotFound");
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(sid)}/moved-folder`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { code?: string; error?: string; path?: string };
        const { key, params } = linkFolderFailureMessage(data, `HTTP ${res.status}`);
        return translate(key, params);
      }
      onMissingFolderLinked?.();
      return null;
    } catch (e) {
      return translate("chat.cwdMissingLinkFailed", { error: e instanceof Error ? e.message : String(e) });
    }
  }, [onMissingFolderLinked, translate]);
  // A removed worktree was not moved: only Fork is for it.
  const canLinkMissingCwd = canForkMissingCwd && !session?.isWorktree;

  const handleNavigate = useCallback(async (entryId: string, rememberBranch = false): Promise<boolean> => {
    if (bashRunningRef.current) return false;
    const sid = sessionIdRef.current;
    if (!sid || pendingBranchMoves.has(sid)) return false;
    const move = sendAgentCommand<{ cancelled?: boolean }>(sid, {
      type: "navigate_tree",
      targetId: entryId,
      ...(rememberBranch ? { rememberBranch: true } : {}),
    });
    pendingBranchMoves.set(sid, move);
    try {
      const result = await move;
      if (result?.cancelled) return false;
      deleteSessionViewSnapshot(sid);
      if (!sessionHookMountedRef.current || sessionIdRef.current !== sid) return false;
      invalidateSessionReads(sid);
      // The branch moved: its window is what the reader is shown, not the one paged in under
      // the branch they left.
      await loadSession(sid, false, false, { keepPagedWindow: false });
      return sessionIdRef.current === sid;
    } catch (e) {
      console.error("Failed to navigate:", e);
      if (sessionHookMountedRef.current && sessionIdRef.current === sid) setError(String(e));
      return false;
    } finally {
      pendingBranchMoves.delete(sid);
    }
  }, [loadSession]);
  handleNavigateRef.current = handleNavigate;

  const handleLeafChange = useCallback(async (leafId: string | null) => {
    // pi refuses navigate_tree mid-run: it moves the one leaf the running agent
    // appends to. Switching only the view would render the live run under
    // another branch, so the switch waits for the run like the server does.
    if (bashRunningRef.current || agentRunningRef.current || isCompacting) return;
    if (leafId) await handleNavigate(leafId, true);
  }, [isCompacting, handleNavigate]);

  const handleModelChange = useCallback(async (provider: string, modelId: string) => {
    if (isNew) {
      const selectedModel = { provider, modelId };
      newSessionModelOverrideRef.current = selectedModel;
      setNewSessionModel(selectedModel);
      setPendingModel(selectedModel);
      // The new model's automatic level, which a pick hides until it goes back to automatic.
      setNewSessionDefaultThinkingLevel(
        asConcreteThinkingLevel(thinkingLevelPinsRef.current[`${provider}/${modelId}`]) ?? defaultThinkingLevelRef.current,
      );
      const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
      if (!sid) return;
      // A session already started behind the composer (a `/` menu, the System panel) runs the
      // level a start with these picks would: pi's set_model takes the new model's own level or
      // the default instead, while the composer still showed the pick (#1986).
      const stillShown = () => sessionHookMountedRef.current && sessionIdRef.current === sid
        && newSessionModelOverrideRef.current === selectedModel;
      try {
        await sendAgentCommand(sid, { type: "set_model", provider, modelId });
        if (!stillShown()) return;
        // Read once pi has switched: a level picked meanwhile may have reached it first.
        const startLevel = thinkingLevelOverrideRef.current
          ?? asConcreteThinkingLevel(thinkingLevelPinsRef.current[`${provider}/${modelId}`]);
        if (startLevel) {
          await sendAgentCommand(sid, { type: "set_thinking_level", level: startLevel });
        } else {
          // Without a pick or pin the composer shows the level pi took, as a start's answer does.
          const res = await fetch(agentStatusUrl(sid)).catch(() => null);
          const d = res?.ok ? await res.json().catch(() => null) as { state?: { thinkingLevel?: string } } | null : null;
          const level = asConcreteThinkingLevel(d?.state?.thinkingLevel);
          if (level && stillShown() && thinkingLevelOverrideRef.current === null) setNewSessionDefaultThinkingLevel(level);
        }
      } catch (e) {
        console.error("Failed to set model:", e);
      }
      return;
    }
    const sid = sessionIdRef.current;
    if (!sid || modelSwitchPendingRef.current) return;
    const target = { provider, modelId };
    const previousOverride = currentModelOverride;
    modelSwitchPendingRef.current = true;
    modelPicksRef.current += 1;
    setCurrentModelOverride(target);
    setModelSwitching(true);
    // A switch during a run applies from the run's next model request, as the
    // reasoning level does. Reading the file then would swap the run's messages
    // under the stream, so take the model and level from the live state; the
    // run's end reads the file.
    const midRun = agentRunningRef.current || bashRunningRef.current;
    const syncLiveState = async () => {
      const res = await fetch(agentStatusUrl(sid)).catch(() => null);
      const d = res?.ok ? await res.json().catch(() => null) as { state?: AgentStateResponse } | null : null;
      if (d?.state && sessionHookMountedRef.current && sessionIdRef.current === sid) syncLiveModel(d.state);
    };
    try {
      const selected = await sendAgentCommand<{ provider: string; id: string }>(sid, { type: "set_model", provider, modelId });
      setLiveModel({ provider: selected.provider, modelId: selected.id });
      modelSwitchPendingRef.current = false;
      if (midRun) {
        setCurrentModelOverride(null);
        await syncLiveState();
      } else {
        // Pi persists model_change synchronously. Reload the canonical session so
        // the model, thinking level, and active leaf all advance together.
        await loadSession(sid);
      }
    } catch (e) {
      console.error("Failed to set model:", e);
      modelSwitchPendingRef.current = false;
      setCurrentModelOverride(previousOverride);
      addNotice({
        type: "error",
        message: `Failed to switch model: ${e instanceof Error ? e.message : String(e)}`,
      });
      // A failed response can still follow a server-side write (for example, a
      // dropped connection), so let the server settle the displayed model.
      if (midRun) await syncLiveState();
      else await loadSession(sid, false, true);
    } finally {
      modelSwitchPendingRef.current = false;
      modelPicksRef.current += 1;
      setModelSwitching(false);
    }
  }, [addNotice, currentModelOverride, isNew, loadSession, setNewSessionDefaultThinkingLevel, setNewSessionModel, syncLiveModel]);

  /**
   * Manual compaction (the Compact button and `/compact`). Never awaited by a
   * caller that holds the composer: the compact POST is blocking and lasts the
   * whole compaction, and `runBuiltinCommand` keeps the composer's fieldset
   * disabled until the command resolves. The compaction reports itself — the
   * Compacting status, Stop compaction, the result banner and its error.
   */
  /** Resolves false when the compaction failed. */
  const handleCompact = useCallback(async (customInstructions?: string): Promise<boolean> => {
    const sid = sessionIdRef.current;
    if (!sid || isCompacting) return true;
    setIsCompacting(true);
    setCompactError(null);
    setCompactResult(null);
    try {
      const result = await sendAgentCommand<CompactCommandResult>(sid, {
        type: "compact",
        ...(customInstructions ? { customInstructions } : {}),
      });
      setCompactResult(readCompactResult(result, "manual"));
      // Keep the composer mounted: a loading screen would discard its focus
      // and selection while the user is writing the next prompt.
      if ((await loadSession(sid)).status === "loaded") promoteNewSession();
      return true;
    } catch (e) {
      setCompactError(e instanceof Error ? e.message : String(e));
      setCompactResult(null);
      return false;
    } finally {
      setIsCompacting(false);
    }
  }, [isCompacting, loadSession, promoteNewSession]);

  // The banner otherwise stays until the next compaction, e.g. "Nothing to compact".
  const dismissCompactError = useCallback(() => setCompactError(null), []);

  const loadModels = useCallback(async (signal?: AbortSignal) => {
    const modelCwd = newSessionCwd ?? session?.cwd ?? "";
    const modelsUrl = modelCwd ? `/api/models?cwd=${encodeURIComponent(modelCwd)}` : "/api/models";
    let d: ModelsResponse;
    let cwdGone: string | null = null;
    try {
      const res = await fetch(modelsUrl, signal ? { signal } : undefined);
      if (!res.ok) {
        let detail = "";
        try {
          const body: unknown = await res.json();
          if (body && typeof body === "object" && "error" in body && typeof body.error === "string") {
            detail = body.error;
          }
          cwdGone = missingCwdFromBody(body);
        } catch (e) {
          if (e instanceof DOMException && e.name === "AbortError") throw e;
          // Non-JSON error responses fall back to the HTTP status.
        }
        throw new Error(detail || `Failed to load models (HTTP ${res.status})`);
      }
      d = await res.json() as ModelsResponse;
      signal?.throwIfAborted();
    } catch (e) {
      if (!signal?.aborted && !(e instanceof DOMException && e.name === "AbortError")) {
        // A moved or deleted project folder is not a model problem (#1422).
        setModelsMissingCwd(cwdGone);
        setModelError(cwdGone ? null : e instanceof Error ? e.message : String(e));
        setModelsLoaded(true);
      }
      throw e;
    }
    setModelsLoaded(true);
    setModelsMissingCwd(typeof d.missingCwd === "string" && d.missingCwd ? d.missingCwd : null);
    setModelNames(d.models);
    setModelError(d.modelError ?? null);
    setModelScopeWarnings(d.modelScopeWarnings ?? []);
    setIsModelScopeActive(Boolean(d.isScoped));
    // The maps below replace the ones loadAllModels merged into: load that list again.
    setAllModelList(null);
    allModelsLoadRef.current = null;
    setModelThinkingLevels(d.thinkingLevels ?? {});
    setModelThinkingLevelMaps(d.thinkingLevelMaps ?? {});
    const nextModelList = d.modelList ?? [];
    setModelList(nextModelList);
    const displayDefaultModel = d.defaultModel
      ? nextModelList.find((m) => m.id === d.defaultModel?.modelId && m.provider === d.defaultModel?.provider)
      : undefined;
    setNewSessionDefaultModel(displayDefaultModel
      ? { provider: displayDefaultModel.provider, modelId: displayDefaultModel.id }
      : null);
    thinkingLevelPinsRef.current = d.thinkingLevelPins ?? {};
    defaultThinkingLevelRef.current = asConcreteThinkingLevel(d.defaultThinkingLevel);
    setSavedDefaultThinkingLevel(asConcreteThinkingLevel(d.savedDefaultThinkingLevel));
    if (isNew && !sessionIdRef.current) {
      // A picked model this folder does not offer (one carried over from the
      // composer this one replaced, or since scoped out) goes back to automatic.
      // An empty list offers nothing to compare with (a failed load answers
      // with one): the pick stays. An active scope does not wipe out an
      // intentionally selected unscoped model.
      const picked = newSessionModelOverrideRef.current;
      const kept = picked && (nextModelList.length === 0
        || Boolean(d.isScoped)
        || nextModelList.some((m) => m.provider === picked.provider && m.id === picked.modelId));
      if (picked && !kept) {
        newSessionModelOverrideRef.current = null;
        setNewSessionModel(null);
      }
      // The first listed model is not necessarily the runtime's automatic choice.
      // An `enabledModels` pattern may pin a thinking level (`anthropic/*:high`).
      // Like pi, apply it to the model a new session starts with.
      const startModel = kept ? picked : displayDefaultModel && { provider: displayDefaultModel.provider, modelId: displayDefaultModel.id };
      const pinned = startModel && d.thinkingLevelPins?.[`${startModel.provider}/${startModel.modelId}`];
      if (thinkingLevelOverrideRef.current === null) {
        setNewSessionDefaultThinkingLevel(
          asConcreteThinkingLevel(pinned) ?? defaultThinkingLevelRef.current,
        );
      }
    }
  }, [isNew, newSessionCwd, session?.cwd, setNewSessionDefaultThinkingLevel]);

  // pi's /model "all" scope: names and reasoning levels of models outside
  // `enabledModels` join the maps, so a picked unscoped model shows them too.
  const loadAllModels = useCallback(() => {
    if (allModelsLoadRef.current) return;
    const load = {};
    allModelsLoadRef.current = load;
    const modelCwd = newSessionCwd ?? session?.cwd ?? "";
    fetch(`/api/models?scope=all${modelCwd ? `&cwd=${encodeURIComponent(modelCwd)}` : ""}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load models (HTTP ${res.status})`);
        const d = await res.json() as ModelsResponse;
        if (allModelsLoadRef.current !== load) return;
        setModelNames((prev) => ({ ...d.models, ...prev }));
        setModelThinkingLevels((prev) => ({ ...d.thinkingLevels, ...prev }));
        setModelThinkingLevelMaps((prev) => ({ ...d.thinkingLevelMaps, ...prev }));
        setAllModelList(d.modelList ?? []);
      })
      .catch((e) => {
        if (allModelsLoadRef.current !== load) return;
        allModelsLoadRef.current = null;
        addNotice({ type: "error", message: e instanceof Error ? e.message : String(e) });
      });
  }, [addNotice, newSessionCwd, session?.cwd]);

  useEffect(() => {
    if (!isModelScopeActive || !displayModel || allModelList) return;
    if (modelList.some((m) => m.provider === displayModel.provider && m.id === displayModel.modelId)) return;
    loadAllModels();
  }, [allModelList, displayModel, isModelScopeActive, loadAllModels, modelList]);

  // Picking a model or reasoning level is session-scoped, as in the TUI. The
  // selectors' star is the explicit Ctrl+S equivalent: it saves the global
  // default new sessions start with and also selects it for this chat.
  const saveDefaultPreferences = useCallback(async (
    edit: { provider: string; modelId: string } | { thinkingLevel: ConcreteThinkingLevel },
  ) => {
    const cwd = newSessionCwd ?? session?.cwd;
    const res = await fetch("/api/models/default", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...(cwd ? { cwd } : {}), ...edit }),
    });
    if (res.ok) return;
    let detail = "";
    try {
      const body: unknown = await res.json();
      if (body && typeof body === "object" && "error" in body && typeof body.error === "string") detail = body.error;
    } catch {
      // Non-JSON error responses fall back to the HTTP status.
    }
    throw new Error(detail || `HTTP ${res.status}`);
  }, [newSessionCwd, session?.cwd]);

  const reloadModelsQuietly = useCallback(() => {
    // The star already updated the marker; a failed refresh keeps the old list.
    loadModels().catch(() => {});
  }, [loadModels]);

  const handleSetDefaultModel = useCallback(async (provider: string, modelId: string) => {
    try {
      await saveDefaultPreferences({ provider, modelId });
    } catch (e) {
      addNotice({ type: "error", message: `Failed to save default model: ${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    addNotice({ type: "success", message: `Default model: ${provider}/${modelId}` });
    setNewSessionDefaultModel({ provider, modelId });
    if (displayModel?.provider !== provider || displayModel?.modelId !== modelId) {
      await handleModelChange(provider, modelId);
    }
    reloadModelsQuietly();
  }, [addNotice, displayModel, handleModelChange, reloadModelsQuietly, saveDefaultPreferences]);


  /**
   * Fork this session into a side chat and open its tab: `/btw`, the only way
   * in. `prompt` is its first message, `name` what to call it instead of that
   * message's first line. Answers the refusal to show, or null.
   */
  const startSideChat = useCallback(async (prompt: string | null, name?: string): Promise<string | null> => {
    // The route refuses these too; a tab has nowhere to open another tab from.
    const relationKind = opts.session?.relation?.kind;
    if (relationKind === "side" || relationKind === "subagent") return translate(SIDE_REFUSAL_MESSAGES[relationKind]);
    // Unlike the other built-ins, no ensureNewSession(): forking a session
    // that does not exist yet has nothing to inherit.
    const sourceId = sessionIdRef.current;
    if (!sourceId) return translate("sideChat.error.noSession");
    const result = await createSideChat(sourceId, translate, name);
    if ("error" in result) return result.error;
    onSideSession?.(result.session, prompt);
    return null;
  }, [onSideSession, opts.session?.relation?.kind, translate]);

  const handleBuiltinSlashCommand = useCallback(async (text: string): Promise<BuiltinSlashCommandResult> => {
    if (!text.startsWith("/")) return { handled: false };
    const match = text.match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);
    if (!match) return { handled: false };

    const [, commandName, rawArgs = ""] = match;
    const args = rawArgs.trim();
    const sid = sessionIdRef.current ?? await ensureNewSession();
    const complete = (result: BuiltinSlashCommandResult): BuiltinSlashCommandResult => {
      if (!result.handled) return result;
      if (result.error) {
        addNotice({ type: "error", message: result.error });
      } else if (!result.action) {
        // A command that opens a panel says nothing: the panel is the answer.
        addNotice({ type: "success", message: result.message ?? "Command completed" });
      }
      return result;
    };

    try {
      switch (commandName) {
        case "compact": {
          if (!sid || isCompacting) return complete({ handled: true, error: "No active session to compact" });
          // Detached on purpose. This must resolve now: runBuiltinCommand holds
          // the composer's fieldset disabled until the command resolves, and the
          // compact POST blocks for the whole compaction, which read as an input
          // box that stopped taking text until the session was switched away and
          // back. The compaction reports itself (Compacting status, Stop
          // compaction, result banner, error), so no completion notice here.
          // A failed compaction gives its instructions back, as the awaited command
          // left them in the composer.
          void handleCompact(args || undefined).then((compacted) => {
            if (!compacted && args) opts.chatInputRef?.current?.prependText(`/compact ${args}`);
          });
          return complete({ handled: true, action: "compact" });
        }

        case "auto-compact": {
          if (!sid) return complete({ handled: true, error: "No active session" });
          // Read the live wrapper (this POST starts it if idle) so the toggle
          // follows settings.json, not the React default of `true`.
          const liveState = await sendAgentCommand<AgentStateResponse>(sid, { type: "get_state" });
          const nextEnabled = !(liveState?.autoCompactionEnabled ?? true);
          await sendAgentCommand(sid, {
            type: "set_auto_compaction",
            enabled: nextEnabled,
          });
          setAutoCompactionEnabled(nextEnabled);
          return complete({
            handled: true,
            message: nextEnabled
              ? "Auto-compaction enabled"
              : "Auto-compaction disabled",
          });
        }

        case "reload": {
          if (!sid) return complete({ handled: true, error: "No active session to reload" });
          await sendAgentCommand(sid, { type: "reload" });
          await Promise.all([
            loadSession(sid, false, true),
            loadTools(sid),
            loadSlashCommands(),
            loadModels(),
          ]);
          return complete({ handled: true, message: "Reloaded session resources" });
        }

        case "name": {
          if (!sid) return complete({ handled: true, error: "No active session to name" });
          if (!args) return complete({ handled: true, error: "Usage: /name <name>" });
          await sendAgentCommand(sid, { type: "set_session_name", name: args });
          if ((await loadSession(sid)).status === "loaded") promoteNewSession();
          return complete({ handled: true, message: `Session renamed to ${args}` });
        }

        case "session": {
          if (!sid) return complete({ handled: true, error: "No active session" });
          if (!onSessionStatsPanelOpen) return complete({ handled: true, message: formatSessionSummary(sessionStats, translate) });
          const stats = await sendAgentCommand<SessionStatsInfo>(sid, { type: "get_session_stats" });
          if (stats) {
            setSessionStatsOverride(stats);
          }
          onSessionStatsPanelOpen();
          return complete({ handled: true, action: "openSessionStats" });
        }

        case "mcp": {
          // Only a bare /mcp, and only when pi's built-in MCP extension owns it or
          // nothing does (lib/mcp-command.ts): another extension's /mcp is sent as
          // before, and so is every subcommand, since `/mcp login`, `logout` and
          // `reconnect` act on this session's own connections. Returning before
          // onSend leaves no "/mcp" bubble and no sidebar row for a new chat; a
          // streaming run is not touched.
          if (args || !onOpenSettings) return { handled: false };
          const commands = await slashCommandsForMcp();
          if (!commands || !bareMcpOpensSettings(commands)) return { handled: false };
          onOpenSettings("mcp");
          return complete({ handled: true, action: "openSettings" });
        }

        case "copy": {
          if (!sid) return complete({ handled: true, error: "No active session" });
          const data = await sendAgentCommand<LastAssistantTextResponse>(sid, { type: "get_last_assistant_text" });
          const textToCopy = data?.text ?? "";
          if (!textToCopy) return complete({ handled: true, error: "No assistant message to copy" });
          // copyText falls back to execCommand where navigator.clipboard is
          // missing: a page served over plain HTTP from a LAN address.
          await copyText(textToCopy);
          return complete({ handled: true, message: "Copied last assistant message" });
        }

        case "clone": {
          if (!sid) return complete({ handled: true, error: "No active session to clone" });
          if (agentRunningRef.current || bashRunningRef.current) {
            return complete({ handled: true, error: "Cannot clone while the session is running" });
          }
          const appended = appendedLeafRef.current;
          const result = await sendAgentCommand<{ cancelled?: boolean; byExtension?: boolean; newSessionId?: string }>(sid, {
            type: "clone",
            leafId: appended?.base === activeLeafId && appended.lastEntryId === entryIdsRef.current.at(-1)
              ? appended.leafId
              : activeLeafId,
          });
          // A `session_before_fork` handler said no: as pi's /clone, nothing more is said
          // (the handler tells why, if it wants to).
          if (result?.cancelled && result.byExtension) return { handled: true };
          if (result?.cancelled || !result?.newSessionId) {
            return complete({ handled: true, error: "Cannot clone an empty or unsaved session" });
          }
          const completed = complete({ handled: true, message: "Cloned current session branch" });
          onSessionForked?.(result.newSessionId);
          return completed;
        }

        case "btw": {
          const error = await startSideChat(args || null);
          return complete(error ? { handled: true, error } : { handled: true, action: "openSideChat" });
        }

        default:
          return { handled: false };
      }
    } catch (e) {
      return complete({ handled: true, error: e instanceof Error ? e.message : String(e) });
    }
  }, [activeLeafId, addNotice, ensureNewSession, handleCompact, isCompacting, loadModels, loadSession, loadSlashCommands, loadTools, promoteNewSession, onOpenSettings, onSessionForked, onSessionStatsPanelOpen, opts.chatInputRef, sessionStats, slashCommandsForMcp, startSideChat, translate]);

  // Let AgentSession.prompt decide atomically whether to queue against the
  // current run or start a new turn if it settled while the request was in
  // flight. Direct steer/followUp calls can strand a message in an idle queue.
  const sendStreamingPrompt = useCallback(async (
    message: string,
    behavior: "steer" | "followUp",
    images?: AttachedImage[],
  ): Promise<boolean> => {
    const sid = sessionIdRef.current;
    const restore = () => restoreSubmission(message, images, composerDraftKey);
    // A pending history edit must branch when sent, never join the current run.
    if (editEntryId) {
      restore();
      return false;
    }
    if (!sid) {
      restore();
      addNotice({ type: "error", message: "No active session for the queued message" });
      return false;
    }
    const piImages = images?.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
    try {
      await sendAgentCommand(sid, {
        type: "prompt",
        message,
        streamingBehavior: behavior,
        ...(piImages?.length ? { images: piImages } : {}),
      });
    } catch (e) {
      console.error("Failed to submit streaming prompt:", e);
      // A steer or follow-up has no bubble standing for it, so its text comes
      // back at once, with a notice that says whether the send failed outright
      // or is only unconfirmed (#1432).
      restore();
      if (e instanceof AgentCommandError && e.missingCwd) {
        setPromptMissingCwd(e.missingCwd);
        return false;
      }
      const rejected = isPromptRejectedError(e);
      if (rejected) {
        addNotice({
          type: "error",
          message: e instanceof Error ? e.message : String(e),
        });
      } else {
        addUnconfirmedSendNotice();
      }
      return !rejected;
    }
    return true;
  }, [addNotice, addUnconfirmedSendNotice, composerDraftKey, editEntryId, restoreSubmission]);

  // The messages Stop took out of pi's queue get the run their author meant: the first starts
  // it and the rest queue onto it, exactly the paths a hand-typed message takes, in order.
  const resendAfterStop = useCallback(async (queued: QueuedAfterStop[]) => {
    for (const { text, behavior } of queued) {
      // A text that never went out (a history edit waiting to branch, a refused prompt) is
      // back in the composer; the ones behind it stay there rather than start a run alone.
      if (!await sendStreamingPrompt(text, behavior)) break;
    }
  }, [sendStreamingPrompt]);
  resendAfterStopRef.current = resendAfterStop;

  const handleSteer = useCallback(async (message: string, images?: AttachedImage[]) => {
    await sendStreamingPrompt(message, "steer", images);
  }, [sendStreamingPrompt]);

  const handlePromptWithStreamingBehavior = useCallback(async (
    message: string,
    behavior: "steer" | "followUp",
    images?: AttachedImage[],
  ) => {
    await sendStreamingPrompt(message, behavior, images);
  }, [sendStreamingPrompt]);

  const handleFollowUp = useCallback(async (message: string, images?: AttachedImage[]) => {
    await sendStreamingPrompt(message, "followUp", images);
  }, [sendStreamingPrompt]);

  const handleAbortCompaction = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "abort_compaction" });
    } catch (e) {
      console.error("Failed to abort compaction:", e);
    }
  }, []);

  const handleRecallQueue = useCallback(async () => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    try {
      const result = await sendAgentCommand<RecalledPrompts>(sid, { type: "clear_queue" });
      // clearQueue also emits an empty queue_update, but that only reaches us
      // while SSE is connected — clear locally so idle recalls update the UI.
      setQueuedMessages({ steering: [], followUp: [] });
      restoreRecalledPrompts(result);
    } catch (e) {
      console.error("Failed to recall queued messages:", e);
      addNotice({ type: "error", message: "Failed to recall queued messages" });
    }
  }, [addNotice, restoreRecalledPrompts]);

  const handleThinkingLevelChange = useCallback(async (level: ThinkingLevelOption) => {
    if (level === "auto") {
      thinkingLevelOverrideRef.current = null;
      setNewSessionThinkingLevel(null);
      setCurrentThinkingOverride(null);
      if (!isNew) return;
      // A session already started behind the composer still runs the earlier pick: it gets the
      // automatic level the composer now shows, as a start without a pick would (#1986).
      const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
      const automatic = newSessionDefaultThinkingLevelRef.current;
      if (!sid || !automatic || !sessionHookMountedRef.current || sessionIdRef.current !== sid
        || thinkingLevelOverrideRef.current !== null) return;
      await sendAgentCommand(sid, { type: "set_thinking_level", level: automatic })
        .catch((e) => console.error("Failed to set thinking level:", e));
      return;
    }
    if (isNew) {
      thinkingLevelOverrideRef.current = level;
      setNewSessionThinkingLevel(level);
    } else {
      setCurrentThinkingOverride(level);
      modelPicksRef.current += 1;
    }
    const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
    if (!sid) return;
    try {
      await sendAgentCommand(sid, { type: "set_thinking_level", level });
      modelPicksRef.current += 1;
      if (sessionHookMountedRef.current && sessionIdRef.current === sid) {
        setLiveThinkingLevel(level);
        setCurrentThinkingOverride(null);
      }
    } catch (e) {
      console.error("Failed to set thinking level:", e);
      setCurrentThinkingOverride(null);
    }
  }, [isNew]);

  const handleSetDefaultThinkingLevel = useCallback(async (level: ConcreteThinkingLevel) => {
    try {
      await saveDefaultPreferences({ thinkingLevel: level });
    } catch (e) {
      addNotice({ type: "error", message: `Failed to save default reasoning level: ${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    addNotice({ type: "success", message: `Default reasoning level: ${level}` });
    setSavedDefaultThinkingLevel(level);
    if (displayThinkingLevel !== level) await handleThinkingLevelChange(level);
    reloadModelsQuietly();
  }, [addNotice, displayThinkingLevel, handleThinkingLevelChange, reloadModelsQuietly, saveDefaultPreferences]);

  const handleToolPresetChange = useCallback(async (preset: ToolPreset) => {
    const toolNames = getToolNamesForPreset(preset);
    pickedToolPresetRef.current = preset;
    if (presetProjectKeyRef.current) setPreferredToolPreset(presetProjectKeyRef.current, preset);
    setToolPresetState(preset);
    const sid = sessionIdRef.current ?? await ensuringNewSessionRef.current;
    if (!sid) {
      sessionToolsPinnedRef.current = toolNames !== undefined;
      return;
    }
    try {
      // Omitting toolNames retracts the session's pin so it follows the configured
      // defaults again; the server rebuilds the session to resolve them.
      const result = await sendAgentCommand<{ sessionId?: string; recreated?: boolean }>(sid, {
        type: "set_tools",
        ...(toolNames !== undefined ? { toolNames } : {}),
      });
      sessionToolsPinnedRef.current = toolNames !== undefined;
      const activeSessionId = result?.sessionId ?? sid;
      if (activeSessionId !== sid || result?.recreated) {
        cancelEventStreamGrace();
        closeEvents("set_tools");
        // The old wrapper cancels its pending extension UI only after its stream has
        // closed, so those close events never arrive; drop the requests here instead
        // of leaving them queued in front of the new wrapper's.
        setExtensionDialogs([]);
        setExtensionCustomUis([]);
        setWebCardFallbacks(new Set());
        sessionIdRef.current = activeSessionId;
        if (result?.recreated && sessionPropIdRef.current === activeSessionId) {
          maintainEventsConnected(activeSessionId);
        }
      }
      clearSlashCommands();
      applyExtensionDisplays({ extensionStatuses: [], extensionWidgets: [], extensionFooter: null, extensionHeader: null, editorSuggestion: null });
      const [state] = await Promise.all([
        sendAgentCommand<AgentStateResponse>(activeSessionId, { type: "get_state" }),
        loadTools(activeSessionId),
      ]);
      if (sessionHookMountedRef.current && sessionIdRef.current === activeSessionId) {
        setSystemPrompt(state.systemPrompt ?? "");
        syncLiveModel(state);
        // A tool change that kept the wrapper kept its extensions' displays too, and no event
        // will repeat them: the cleared ones come back from the state.
        applyExtensionDisplays(state);
      }
    } catch (e) {
      console.error("Failed to set tools:", e);
    }
  }, [applyExtensionDisplays, cancelEventStreamGrace, clearSlashCommands, closeEvents, loadTools, maintainEventsConnected, setToolPresetState, syncLiveModel]);

  const scrollToMessage = useCallback((element: HTMLElement, viewportOffset = 16) => {
    const container = scrollContainerRef.current;
    if (!container) return;
    if (liveFollowFrameRef.current !== null) {
      cancelAnimationFrame(liveFollowFrameRef.current);
      liveFollowFrameRef.current = null;
    }
    initialScrollDoneRef.current = true;
    pendingScrollToUserRef.current = false;
    isNearBottomRef.current = false;
    setPromptAnchorActive(false);
    container.scrollTo({
      top: element.getBoundingClientRect().top
        - container.getBoundingClientRect().top
        + container.scrollTop
        - viewportOffset,
      behavior: "instant",
    });
    previousScrollTopRef.current = container.scrollTop;
  }, []);

  const scrollUserMsgToTop = useCallback(() => {
    const container = scrollContainerRef.current;
    const el = lastUserMsgRef.current;
    if (!container || !el) return;
    const elAbsTop = el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const targetTop = Math.min(Math.max(0, elAbsTop - 16), maxScrollTop);

    if (liveFollowFrameRef.current !== null) {
      cancelAnimationFrame(liveFollowFrameRef.current);
      liveFollowFrameRef.current = null;
    }
    isNearBottomRef.current = true;
    previousScrollTopRef.current = targetTop;
    container.scrollTo({ top: targetTop, behavior: "auto" });
  }, []);

  const handleScrollPositionChange = useCallback(() => {
    const container = scrollContainerRef.current;
    if (container) {
      const { scrollTop, clientHeight, scrollHeight } = container;
      const isAgentRunning = agentRunningRef.current;
      const wasAttached = isNearBottomRef.current;
      const isAttached = getLiveFollowAttached(
        wasAttached,
        previousScrollTopRef.current,
        scrollTop,
        clientHeight,
        scrollHeight,
        isAgentRunning
          ? CHAT_SCROLL_REATTACH_TOLERANCE
          : CHAT_SCROLL_TAIL_TOLERANCE,
      );
      isNearBottomRef.current = isAttached;
      previousScrollTopRef.current = scrollTop;
      if (!wasAttached && isAttached && isAgentRunning) {
        followTail();
      } else if (!isAttached && liveFollowFrameRef.current !== null) {
        cancelAnimationFrame(liveFollowFrameRef.current);
        liveFollowFrameRef.current = null;
      }
      // The chase owns the scroll while it runs: the viewport is on its way to the tail,
      // so the button that jumps there must not blink on for those frames.
      const shouldShow = liveFollowFrameRef.current === null
        && shouldShowScrollToLatest(scrollTop, clientHeight, scrollHeight);
      setShowScrollToBottom((previous) => (previous === shouldShow ? previous : shouldShow));
    }
  }, [followTail]);

  // What a session read with its state (`loadSession(…, includeState)`) says is
  // under way on the server: a run or command, a `!` command, a compaction. The
  // mount and a hidden page's return show it the same way.
  const applyLoadedAgentState = useCallback((sid: string, agentState: LoadedAgentState | null) => {
    if (agentState?.running) {
      loadTools(sid);
      if (agentState.state?.isStreaming || agentState.state?.isPromptRunning) {
        sdkAgentActiveRef.current = Boolean(agentState.state.isStreaming);
        rpcPromptPendingRef.current = Boolean(agentState.state.isPromptRunning);
        agentRunningRef.current = true;
        setAgentRunning(true);
        setAgentPhase((prev) => runStatePhase(prev, agentState.state?.isStreaming === true));
        dispatch({ type: "resume" });
        if (!agentState.state.isStreaming && agentState.state.isPromptRunning) {
          void waitForPromptSettlement(sid, promptRunIdRef.current);
        }
      }
      if (agentState.state?.isBashRunning) {
        bashRunningRef.current = true;
        setBashRunning(true);
        void waitForBashSettlement(sid);
      }
    }
    if (agentState?.state) {
      if (agentState.state.isCompacting !== undefined) setIsCompacting(agentState.state.isCompacting);
      if (agentState.state.systemPrompt !== undefined) setSystemPrompt(agentState.state.systemPrompt ?? null);
      applyExtensionDisplays(agentState.state);
      if (agentState.state.queuedMessages !== undefined) setQueuedMessages(normalizeQueuedMessages(agentState.state.queuedMessages));
    }
  }, [applyExtensionDisplays, dispatch, loadTools, waitForBashSettlement, waitForPromptSettlement]);

  // A released stream opened again, or a dropped one reconnected: read what it
  // missed (a run another tab, a device or an extension started or finished,
  // statuses), shown as the mount shows it. `connected` resumes a streaming run
  // and replays pending extension dialogs, so their completion and attention
  // notifications reach the page as if it had never let go. Nothing is resent.
  readAfterStreamResumeRef.current = (sid: string) => {
    void loadSession(sid, false, true).then((load) => {
      if (!sessionHookMountedRef.current || sessionIdRef.current !== sid) return;
      const agentState = load.status === "loaded" ? load.agentState : null;
      applyLoadedAgentState(sid, agentState);
      // A run that settled while the stream was down sent its end to nobody:
      // confirm with a fresh status read, then settle it as a missed end would.
      const live = agentState?.running && (agentState.state?.isStreaming || agentState.state?.isPromptRunning);
      if (load.status === "loaded" && !live && agentRunningRef.current) void waitForPromptSettlement(sid, promptRunIdRef.current);
    });
  };

  // The same, for a stream this page let go of (hidden page, or a grace end) and
  // now takes up again; `maintainEventsConnected` opens it.
  reattachEventStreamRef.current = (sid: string, reason: "visible" | "activity") => {
    if (!eventStreamReleasedRef.current || endedSessionRef.current === sid) return;
    eventStreamReleasedRef.current = false;
    reattachDebugRef.current = { count: reattachDebugRef.current.count + 1, lastAt: Date.now(), lastReason: reason };
    setEventStreamReattachCount((count) => count + 1);
    if (!sessionHookMountedRef.current || sessionIdRef.current !== sid || sessionPropIdRef.current !== sid) return;
    maintainEventsConnected(sid);
    readAfterStreamResumeRef.current(sid);
  };

  // The page keeps its selected session alive with a lease renewal every
  // SESSION_LEASE_RENEW_INTERVAL_MS, each one resetting the session's idle
  // countdown, whether or not it holds the event stream: a hidden page lets go
  // of the stream (#1283), not of the session, so the idle wrapper and an
  // extension's timer in it live on. A released page
  // reads each reply and opens the stream again as soon as something is under
  // way (sessionLeaseShowsActivity()); one that comes back opens it at once. A
  // dead stream is the connection's heartbeat watchdog's to notice.
  useEffect(() => {
    const sid = session?.id;
    if (!sid) return;
    let disposed = false;
    const leaseDebug = leaseDebugRef.current;
    const renew = async () => {
      const reply = await requestLease(sid);
      if (disposed || document.visibilityState !== "hidden") return;
      if (sessionLeaseShowsActivity(reply)) reattachEventStreamRef.current(sid, "activity");
    };
    void renew();
    const interval = setInterval(() => void renew(), SESSION_LEASE_RENEW_INTERVAL_MS);
    leaseDebug.renewStartedAt = Date.now();
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      reattachEventStreamRef.current(sid, "visible");
      // A frozen background page renewed nothing; coming back renews at once.
      void renew();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      disposed = true;
      clearInterval(interval);
      leaseDebug.renewStartedAt = null;
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [requestLease, session?.id]);

  // A cached view is restored before the first paint. In a layout effect: a
  // passive one runs after the browser painted the "Loading session..." frame
  // whenever the mount did not come from a discrete event (a sidebar pick that
  // waited for its read, lib/session-view-prefetch.ts; a restore). Only the
  // settled history fields are restored — no streaming, queue, or run state —
  // and the background read below remains authoritative.
  const restoredFromCacheRef = useRef(false);
  const restoreCachedView = (cached: SessionViewSnapshot) => {
    if (!session) return;
    if (pendingBranchMoves.has(session.id)) return;
    restoredFromCacheRef.current = true;
    shownRevisionRef.current = { sid: session.id, revision: cached.revision };
    setData(sessionDataOfSnapshot(session.id, cached));
    activeLeafIdRef.current = cached.leafId;
    messagesRef.current = cached.messages;
    entryIdsRef.current = cached.entryIds;
    historyCursorRef.current = cached.oldestEntryId;
    hasEarlierMessagesRef.current = cached.hasMore;
    earlierTurnCountRef.current = cached.turnsBefore;
    setActiveLeafId(cached.leafId);
    setMessages(cached.messages);
    setEntryIds(cached.entryIds);
    setHistoryCursor(cached.oldestEntryId);
    setHasEarlierMessages(cached.hasMore);
    setEarlierTurnCount(cached.turnsBefore);
    setError(null);
    setLoading(false);
  };
  useLayoutEffect(() => {
    if (!session) return;
    sessionIdRef.current = session.id;
    const cached = getSessionViewSnapshot(session.id);
    if (cached) restoreCachedView(cached);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load session on mount
  useEffect(() => {
    sessionHookMountedRef.current = true;
    let mounted = true;
    // Usage reads started before a remount are stale.
    contextUsageAppliedIdRef.current = contextUsageRequestIdRef.current;
    if (session) {
      const sid = session.id;
      sessionIdRef.current = sid;
      const read = () => loadSession(sid, !restoredFromCacheRef.current, true, { force: true }).then((load) => {
        applyLoadedAgentState(sid, load.status === "loaded" ? load.agentState : null);
      });
      // A pick that stopped waiting for its prefetch (SELECT_WAIT_MS) leaves that read under way:
      // its window shows when it lands, instead of downloading it again behind the forced read.
      const flight = restoredFromCacheRef.current ? undefined : sessionViewFlight(sid);
      if (flight) {
        void flight.then(() => {
          if (!mounted || sessionIdRef.current !== sid) return;
          const landed = !restoredFromCacheRef.current && messagesRef.current.length === 0 ? getSessionViewSnapshot(sid) : null;
          if (landed) restoreCachedView(landed);
          void read();
        });
      } else {
        void read();
      }
    }
    return () => {
      sessionHookMountedRef.current = false;
      mounted = false;
      const abandonedDraftKey = isNew ? newSessionDraftKey : null;
      if (abandonedDraftKey) {
        queueMicrotask(() => {
          if (!sessionHookMountedRef.current && !newSessionPromotedRef.current) {
            clearDraft(abandonedDraftKey);
          }
        });
      }
      // Persist the settled view of the outgoing session so switching back can
      // restore it instantly. Only when the cached window still covers every
      // entry the UI has loaded (paged-in history included).
      const sid = sessionIdRef.current;
      const currentData = dataRef.current;
      if (sid && !pendingBranchMoves.has(sid) && currentData && currentData.sessionId === sid && currentData.snapshotRevision) {
        const existing = getSessionViewSnapshot(sid);
        const entryIds = entryIdsRef.current;
        const coverable = !existing || snapshotCoversLoadedEntries(existing, entryIds);
        // Coming back to the end of a long run takes the prefetch of its last page instead
        // (runningWindowTooWide()). A reader further up keeps the pages they were in.
        const tooWide = agentRunningRef.current && !isReadingHistoryRef.current?.()
          && runningWindowTooWide(messagesRef.current);
        if (coverable && !tooWide) {
          setSessionViewSnapshot({
            sessionId: sid,
            revision: currentData.snapshotRevision,
            messages: messagesRef.current,
            entryIds: entryIdsRef.current,
            leafId: activeLeafIdRef.current,
            oldestEntryId: historyCursorRef.current,
            hasMore: hasEarlierMessagesRef.current,
            turnsBefore: earlierTurnCountRef.current,
            summaryTree: currentData.tree,
            ...(currentData.labels ? { labels: currentData.labels } : {}),
            thinkingLevel: currentData.context.thinkingLevel,
            model: currentData.context.model,
            stats: currentData.stats,
            totalActiveMs: currentData.totalActiveMs,
            loadedEntryIds: entryIdsRef.current,
          });
        } else {
          deleteSessionViewSnapshot(sid);
        }
      }
      // After the snapshot above, so the bubble of a send given back leaves it.
      releaseUnconfirmedSendRef.current();
      bashRecoveryIdRef.current += 1;
      cancelEventStreamGrace();
      closeEvents();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    onSystemPromptChange?.(systemPrompt);
  }, [systemPrompt, onSystemPromptChange]);

  useEffect(() => {
    onSystemInfoLoaderChange?.(loadSystemInfo);
    return () => onSystemInfoLoaderChange?.(null);
  }, [loadSystemInfo, onSystemInfoLoaderChange]);

  // The debug panel's view of this page's stream and lease, read on its own
  // clock. Refs and plain copies only: it requests, opens, arms and renders nothing.
  const readDebugSnapshot = useCallback((): DebugClientSession => {
    let connection: DebugEventConnectionSnapshot | null = null;
    try {
      // A connection built before a hot reload may lack snapshot().
      connection = eventConnectionRef.current?.snapshot?.() ?? null;
    } catch {
      connection = null;
    }
    const sid = sessionIdRef.current;
    const lease = leaseDebugRef.current;
    const reattached = reattachDebugRef.current;
    return {
      pageId: peekPageId(),
      sessionId: sid,
      selectedSessionId: sessionPropIdRef.current,
      mounted: sessionHookMountedRef.current,
      wantsStream: sid !== null && wantsEventStream(sid),
      connection,
      released: { active: eventStreamReleasedRef.current, ...releaseDebugRef.current },
      reattached: { ...reattached },
      hiddenReleaseDueAt: hiddenReleaseDueAtRef.current,
      hiddenGraceMs: HIDDEN_PAGE_GRACE_MS,
      graceDueAt: eventStreamGraceDueAtRef.current,
      run: {
        agentRunning: agentRunningRef.current,
        bashRunning: bashRunningRef.current,
        compacting: isCompactingRef.current,
        dialogs: extensionUiCountRef.current,
      },
      lease: {
        renewIntervalMs: SESSION_LEASE_RENEW_INTERVAL_MS,
        renewStartedAt: lease.renewStartedAt,
        inFlightSince: lease.inFlightSince,
        requests: lease.requests,
        unanswered: lease.unanswered,
        errors: lease.errors,
        last: lease.last && { ...lease.last, reply: lease.last.reply && { ...lease.last.reply } },
      },
    };
  }, [wantsEventStream]);

  useEffect(() => {
    onDebugSnapshotReaderChange?.(readDebugSnapshot);
    return () => onDebugSnapshotReaderChange?.(null);
  }, [readDebugSnapshot, onDebugSnapshotReaderChange]);

  const branchSwitchLocked = agentRunning || bashRunning || isCompacting;
  useEffect(() => {
    if (!onBranchDataChange) return;
    onBranchDataChange(data?.tree ?? [], activeLeafId, handleLeafChange, branchSwitchLocked, data?.labels);
  }, [data?.tree, data?.labels, activeLeafId, handleLeafChange, branchSwitchLocked, onBranchDataChange]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    previousScrollTopRef.current = container.scrollTop;
    container.addEventListener("scroll", handleScrollPositionChange, { passive: true });
    return () => {
      container.removeEventListener("scroll", handleScrollPositionChange);
    };
  }, [messages.length, loading, handleScrollPositionChange]);

  useEffect(() => {
    if (!agentRunning) setPromptAnchorActive(false);
  }, [agentRunning]);

  useLayoutEffect(() => {
    if (messages.length > 0) {
      if (pendingScrollToUserRef.current) {
        pendingScrollToUserRef.current = false;
        initialScrollDoneRef.current = true;
        scrollUserMsgToTop();
      } else if (!initialScrollDoneRef.current) {
        initialScrollDoneRef.current = true;
        scrollToBottom("instant");
      } else if (!agentRunningRef.current && isNearBottomRef.current) {
        followTail();
      }
    }
  }, [messages.length, agentRunning, followTail, scrollToBottom, scrollUserMsgToTop]);

  // Load the model list with bounded retries; loadModels exposes each failure.
  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          await loadModels(controller.signal);
          return;
        } catch (e) {
          if (controller.signal.aborted) return;
          if (e instanceof DOMException && e.name === "AbortError") return;
          if (attempt >= MODELS_RETRY_DELAYS_MS.length) return;
          await delay(MODELS_RETRY_DELAYS_MS[attempt]);
          if (controller.signal.aborted) return;
        }
      }
    })();
    return () => controller.abort();
  }, [loadModels, modelsRefreshKey]);

  useEffect(() => {
    if (!compactResult) return;
    const t = setTimeout(() => setCompactResult(null), 6000);
    return () => clearTimeout(t);
  }, [compactResult]);

  useEffect(() => {
    setSessionStatsOverride(null);
  }, [messages.length, contextUsage?.tokens, contextUsage?.percent, contextUsage?.contextWindow]);

  const thinkingLevel: ThinkingLevelOption = displayThinkingLevel ?? "auto";
  // The head of each queue is on screen; the rest wait behind it.
  const extensionDialog = extensionDialogs[0] ?? null;
  const waitingExtensionDialogCount = Math.max(0, extensionDialogs.length - 1);
  // A request a tool call's web card answers stays off the panel queue unless its card gave
  // up. A command's card takes the panel's place, or a right-panel tab.
  const panelCustomUis = useMemo(
    () => extensionCustomUis.filter((request) => !request.webCard || !("toolCallId" in request.webCard) || webCardFallbacks.has(request.id)),
    [extensionCustomUis, webCardFallbacks],
  );
  const webCardWaits = useMemo(() => {
    const waits = new Map<string, WebCardWait>();
    for (const request of extensionCustomUis) {
      const card = request.webCard;
      if (card && "toolCallId" in card && !webCardFallbacks.has(request.id)) {
        const { toolCallId, nestedTool } = card;
        waits.set(toolCallId, { requestId: request.id, ...(nestedTool ? { nestedTool } : {}) });
      }
    }
    return waits;
  }, [extensionCustomUis, webCardFallbacks]);
  // A long-lived one, a command's card placed in the panel (a game the agent plays in turn),
  // opens in a right-panel tab beside the chat; the others wait on the person in the
  // extension panel.
  const waitingCustomUis = useMemo(() => panelCustomUis.filter((request) => !isPanelWebCardRequest(request)), [panelCustomUis]);
  const longLivedCustomUis = useMemo(() => panelCustomUis.filter(isPanelWebCardRequest), [panelCustomUis]);
  const messageKeys = useMemo(
    () => messageRenderKeys(entryIds, messages.length, messageKeyAliases),
    [entryIds, messages.length, messageKeyAliases],
  );

  return {
    // State
    data, loading, error, activeLeafId, messages, activeToolResults, toolClocks, entryIds, messageKeys, liveUserEntryIds, historyCursor, hasEarlierMessages, earlierTurnCount, streamingStore,
    agentRunning, modelNames, modelList, modelsLoading: !modelsLoaded, modelsListed: modelsLoaded, reloadModels: reloadModelsQuietly, modelError, missingCwd, canForkMissingCwd, canLinkMissingCwd, showReconnectNotice, modelScopeWarnings, isModelScopeActive, allModelList, modelThinkingLevels, modelThinkingLevelMaps, newSessionModel, toolPreset, thinkingLevel,
    retryInfo, contextUsage, systemPrompt, forkingEntryId,
    isCompacting, compactError, compactResult, currentModel, displayModel, modelSwitching, sessionStats, autoCompactionEnabled,
    slashCommands, slashCommandsLoading, queuedMessages,
    notices, awaitsAnswer, extensionDialog, waitingExtensionDialogCount, waitingCustomUis, longLivedCustomUis, extensionStatuses, extensionWidgets, extensionFooter, extensionHeader, editorSuggestion, respondToExtensionUi, sendExtensionCustomInput, resizeExtensionCustomUi, resizeExtensionFooter, dismissEditorSuggestion,
    webCardWaits, webCardFallbacks, webCardsRevision, answerWebCard, messageWebCard, fallBackWebCard, commandSessionId,
    isAutoModelSelection: isNew && newSessionModel === null,
    isAutoThinkingSelection: isNew && newSessionThinkingLevel === null,
    defaultModel: newSessionDefaultModel,
    savedDefaultThinkingLevel,
    agentPhase,
    isNew,
    editEntryId,
    showScrollToBottom,
    // Refs
    sessionIdRef, agentRunningRef, scrollContainerRef,
    lastUserMsgRef, pendingScrollToUserRef, initialScrollDoneRef, promptAnchorActive,
    // Actions
    handleSend, handleRetry, handleAbort, startSideChat, handleFork, forkIntoCwd, linkMissingCwd, handleNavigate, handleModelChange,
    handleCompact, handleSteer, handleFollowUp, handlePromptWithStreamingBehavior, handleAbortCompaction,
    dismissCompactError,
    handleRecallQueue,
    handleBuiltinSlashCommand,
    handleEditContent,
    // Present only while a history edit is pending.
    cancelEdit: editEntryId ? cancelEdit : undefined,
    addNotice,
    dismissNotice,
    setNoticePaused,
    handleToolPresetChange, handleThinkingLevelChange, handleSetDefaultModel, handleSetDefaultThinkingLevel, loadTools, loadSlashCommands, requestArgumentCompletions, loadAllModels, setActiveLeafId, setData, setMessages, loadContext,
    dispatch, setAgentRunning, setForkingEntryId,
    scrollToBottom, scrollToLatest, scrollByPage, scrollUserMsgToTop, scrollToMessage,
    bashRunning, pendingBash, railReports,
    // Subscriptions
    handleAgentEventRef,
  };
}
