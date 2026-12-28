import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
  createAgentSessionFromServices,
  createAgentSessionServices,
  getAgentDir,
  initTheme,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import type { AgentSessionLike } from "./pi-types.ts";
import {
  subagentNotificationText,
  subagentToolDetails,
  type ResumeSubagentRequest,
  type StartSubagentRequest,
  type SubagentExecution,
  type SubagentExtensionRuntime,
} from "./subagent-extension.ts";
import {
  readSubagentRun,
  resolveSubagentProfile,
  SUBAGENT_META_TYPE,
  SUBAGENT_STATUS_TYPE,
  SUBAGENT_RESULT_TYPE,
  selectSubagentExtensionTools,
  settleOrphanedSubagentStatus,
  configuredPackageRoots,
  subagentContextFilesOverride,
  subagentExtensionLoaderOptions,
  subagentToolOptions,
  withSubagentExtensionTools,
  type SubagentListEntry,
  type SubagentMetadata,
  type SubagentResultMetadata,
  type SubagentRunInfo,
} from "./subagents.ts";
import type { SessionEntry, SessionInfo } from "./types.ts";
import { refusal } from "./errors.ts";
import { readSessionToolSelection } from "./session-tool-selection.ts";
import type { DebugParentNotification, DebugSubagentRun } from "./debug-types.ts";
import { buildSubagentPromptPlan, serializeParentContext } from "./subagent-prompt.ts";
import { appendSystemPromptSources } from "./append-system-prompt.ts";
import { createSubagentSkillsBinding } from "./subagent-skills.ts";
import { getProjectTrustStatus } from "./project-trust.ts";
import { createSubagentCodemodeExtension, createSubagentMcpExtensions } from "./builtin-extensions.ts";
import {
  createProjectCommandShellExtensions,
  isProjectCommandExtensionPath,
  preferUserProjectCommandExtensions,
} from "./project-command-env.ts";
import type { McpHost } from "./mcp-host.ts";
import { createSubagentMcpPolicyExtension, isReadOnlySelection, isWriteCapableTool } from "./mcp-read-only-policy.ts";
import { createOmitEmptyToolsExtension } from "./omit-empty-tools.ts";
import { createBashCommandNormalizeExtension } from "./bash-command-normalize.ts";
import { createShellFrameCollapseExtension } from "./shell-frame-collapse.ts";
import { createSubagentCompactionGuardExtension } from "./subagent-compaction-guard.ts";
import { resolveShellTools } from "./powershell-settings.ts";
import { isBuiltInSubagentsEnabled, readSubagentSettings } from "./subagent-settings.ts";
import { pendingTitleFrom } from "./pending-notifications.ts";
import { subagentFetchHint } from "./get-result-tool.ts";
import type { SettledReportHandoff, SettledReportSink } from "./settled-report-note.ts";
import { SETTLED_REPORTS_CUSTOM_TYPE } from "./settled-report.ts";
import { SubagentQueue } from "./subagent-queue.ts";
import { isShortSessionId, shortSessionId } from "./session-short-id.ts";
import { addWorktree, isWorktreeRoot, removeWorktree } from "./worktree.ts";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { writeUnflushedSession } from "./session-file-write.ts";
import { isThinkingLevel } from "./thinking-levels.ts";
import { buildSubagentProgress, messageText, projectRunMessages, type SubagentActiveTool, type SubagentProgress } from "./subagent-progress.ts";

interface HostSession {
  readonly inner: AgentSessionLike;
  readonly sessionFile: string;
  readonly cwd: string;
  isAlive(): boolean;
  isRunning(): boolean;
  /** The tool calls running now (`AgentSessionWrapper`). */
  getActiveTools?(): readonly SubagentActiveTool[];
  waitUntilReady(): Promise<void>;
  waitForCompactionContinuation?(): Promise<void> | undefined;
  /**
   * Connect the session's MCP servers before a run prompts the SDK session directly, past the
   * wrapper's `send()`; false when Stop or `signal` ended the wait and the run must not start.
   */
  prepareMcpForRun?(signal: AbortSignal): Promise<boolean>;
}

export interface SubagentRuntimeDependencies {
  getSession(sessionId: string): HostSession | undefined;
  registerSession(
    inner: AgentSessionLike,
    options?: { exactSystemPrompt?: () => string; chatOnly?: boolean; mcpHost?: McpHost },
  ): HostSession | void;
  /** `parentModelRuntime`: a child's, so it reopens on the runtime it was spawned on. */
  reopenSession(sessionId: string, sessionFile: string, options?: { parentModelRuntime?: ModelRuntime }): Promise<HostSession>;
  resolveSessionPath(sessionId: string): Promise<string | null>;
  /** Every session whose id ends in `short`, for the 8-character form reports show. */
  findSessionIdsByShortId?(short: string): Promise<readonly string[]>;
  invalidateSessionList(): void;
  /** The session catalogue `list_subagent_runs` reads; live runs are overlaid on it. */
  listSessions?(): Promise<readonly SessionInfo[]>;
  isBuiltInSubagentsEnabled?(): boolean;
  /** Where a settled run's report is queued for its parent; a caller with no sink only loses the batch. */
  settledReports?: SettledReportSink;
}

export interface SubagentController {
  readonly extensionRuntime: SubagentExtensionRuntime;
  /** The full id for an 8-character one; anything else is returned as given. Throws when it is ambiguous. */
  resolveSessionId(sessionId: string): Promise<string>;
  get(sessionId: string): Promise<SubagentRunInfo | null>;
  steer(sessionId: string, message: string): Promise<void>;
  abort(sessionId: string): Promise<void>;
  /**
   * A prompt sent to a child's own chat, outside `Agent` / `resume`: adopt it as a run so its
   * status and result are recorded and its parent is told when it finishes.
   */
  beginDirectPrompt(sessionId: string, task: string): DirectSubagentPromptRun | undefined;
  /** A turn in a child's own chat ended: settles the run a restart cut off, if that is what the file holds. */
  settleDirectTurn(sessionId: string, aborted: boolean): void;
  /** Stop in a child's own chat: the mark lives on the run, not on the wrapper's current send. */
  markRunStopped(sessionId: string, handedOver: boolean): void;
}

/** A run adopted from a prompt sent to a child's own chat: the run and the call that finishes it. */
export interface DirectSubagentPromptRun {
  run: SubagentRunInfo;
  finish(outcome: { aborted?: boolean; error?: string }): Promise<SubagentRunInfo>;
}

type StoredSubagentExecution = {
  run: SubagentRunInfo;
  completion: Promise<SubagentRunInfo>;
  abortRequested: boolean;
  /** The abort came from the child chat's Stop, not from this session's parent. */
  stoppedByUser?: boolean;
  /** That Stop took queued messages back to the child's chat, which sends them as the next run. */
  abortHandedOver?: boolean;
  /** Set once the turn limit ends the run; later steering is refused instead of starting another turn. */
  turnLimitReached?: boolean;
  /** Set once the run has spent its turn budget, so its wrap-up turn is the last one it may take. */
  turnsUsed?: boolean;
  cancelQueued?: () => boolean;
  /** Ends the wait for the child's MCP servers before its prompt (`prepareChildMcp()`). */
  mcpWait?: AbortController;
  /**
   * Settles a run adopted from the child's own chat whose Stop arrived, so the next prompt typed
   * there can take the run map's slot without waiting for that run's `finish()`.
   */
  settleStopped?: () => void;
  /**
   * When this run (or resume) entered the run map, for the debug panel: a resumed run keeps the
   * first run's `createdAt`. Absent on a run stored before a hot reload.
   */
  dispatchedAt?: number;
  /** What `getProgress()` reads, set once the run leaves the queue: its session, where its entries begin, and when. */
  progress?: { manager: SessionManager; from: number; startedAt: number };
};

/** A run's completion `notifyParent()` is delivering; `since` is absent on one added before a hot reload. */
type ParentNotification = Pick<SubagentRunInfo, "sessionId" | "parentSessionId" | "completedAt"> & { since?: number };

declare global {
  var __piSubagentRuns: Map<string, StoredSubagentExecution> | undefined;
  var __piSubagentResultCollectors: Map<string, Set<ResultCollector>> | undefined;
  var __piSubagentQueue: SubagentQueue<SubagentRunInfo> | undefined;
  var __piSubagentConsumedResults: Map<string, string> | undefined;
  var __piSubagentParentNotifications: Set<ParentNotification> | undefined;
}
const SUBAGENT_CONTEXT_LIMIT = 50_000;

/**
 * A run prompts the SDK session its wrapper held at dispatch. The wrapper is idle while the run
 * waits in the queue, and one closed meanwhile (a project trust rebuild; the idle timer spares a
 * session with a run in the map) has disposed it: pi then persists none of the run's messages and
 * `lastAssistantStop()` reads no error, so a failed request read as completed with no output (#1590).
 */
const CLOSED_BEFORE_RUN = "Subagent session was closed before its run started. Start a new subagent instead.";

/** How often a delivery waits to see whether the parent's run has ended. */
const PARENT_IDLE_POLL_MS = 200;

const TURN_LIMIT_INSTRUCTION = "You have reached your turn limit. You no longer have access to any tools. Answer now from the context you already have: your final answer or report, in full.";
/** Sent when the tool-less wrap-up turn produced no words at all, for one more attempt. */
const EMPTY_ANSWER_INSTRUCTION = "You did not provide an answer. You still have no access to any tools. Give your final answer now, from the context you already have.";
/** Tells a resumed child its tools are back, as a system message the chat does not render. */
const TOOLS_RESTORED_INSTRUCTION = "Your tool access has been fully restored. You may call tools again.";

/** Whether an assistant message carries words, as opposed to only thinking or tool calls. */
function turnHasText(message: { content: readonly { type: string; text?: string }[] }): boolean {
  return message.content.some((block) => block.type === "text" && (block.text ?? "").trim().length > 0);
}

/**
 * How the last model request ended when `prompt()` resolved anyway: pi records a provider
 * failure, or a request stopped from the child's own chat, on the assistant message.
 */
function lastAssistantStop(sessionManager: { getEntries?: () => unknown }): { aborted?: true; error?: string } | undefined {
  const entries = sessionManager.getEntries?.();
  if (!Array.isArray(entries)) return undefined;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i] as { type?: unknown; message?: { role?: unknown; stopReason?: unknown; errorMessage?: unknown } };
    if (entry?.type !== "message" || entry.message?.role !== "assistant") continue;
    if (entry.message.stopReason === "aborted") return { aborted: true };
    if (entry.message.stopReason !== "error") return undefined;
    return { error: typeof entry.message.errorMessage === "string" && entry.message.errorMessage ? entry.message.errorMessage : "Provider returned an error" };
  }
  return undefined;
}

/**
 * A run's report: every answer the run appended that ended without tool calls, joined, plus its
 * last message however it ended. A steer arriving as the child writes its answer starts another
 * turn, whose reply alone used to replace the report (#1726). Messages are read as pi projects
 * them, so an omitted or rewritten one counts as pi shows it. See docs/agents/subagents.md.
 */
function runResultText(sessionManager: { getEntries?: () => unknown }, from: number): string | undefined {
  const entries = sessionManager.getEntries?.();
  if (!Array.isArray(entries)) return undefined;
  const messages = projectRunMessages(entries, from).filter((message) => message.role === "assistant");
  let last = messages.length - 1;
  // `getLastAssistantText()` passes over a request stopped before any output.
  while (last >= 0 && messages[last].stopReason === "aborted" && Array.isArray(messages[last].content) &&
    (messages[last].content as unknown[]).length === 0) last -= 1;
  const texts = messages.flatMap((message, index) => {
    const answer = index === last || (message.stopReason !== "error" && message.stopReason !== "aborted" &&
      !(Array.isArray(message.content) && message.content.some((block: { type?: unknown }) => block?.type === "toolCall")));
    const text = answer ? messageText(message) : "";
    return text ? [text] : [];
  });
  return texts.length ? texts.join("\n\n") : undefined;
}

function turnLimitError(turnLimit: number, undelivered: readonly string[]): string {
  const error = `Subagent reached its turn limit (${turnLimit}) without completing the task.`;
  if (undelivered.length === 0) return error;
  return `${error} These queued messages were not delivered:\n${undelivered.map((text) => `- ${text}`).join("\n")}`;
}

/**
 * A child with `mcp: on` connects its servers before its prompt, as a prompt sent to the wrapper
 * does. The parent's Stop and `abort()` end the wait through `stored.mcpWait`, the child's own
 * Stop through the wrapper; either way the run is aborted before it starts.
 */
async function prepareChildMcp(session: HostSession | void, stored: StoredSubagentExecution): Promise<void> {
  if (!session?.prepareMcpForRun) return;
  const controller = new AbortController();
  stored.mcpWait = controller;
  try {
    if (stored.abortRequested) controller.abort();
    if (await session.prepareMcpForRun(controller.signal)) return;
  } finally {
    stored.mcpWait = undefined;
  }
  stored.abortRequested = true;
  throw new Error("Stopped while connecting MCP servers");
}

function getSubagentRuns(): Map<string, StoredSubagentExecution> {
  if (!globalThis.__piSubagentRuns) globalThis.__piSubagentRuns = new Map();
  return globalThis.__piSubagentRuns;
}

/** How long a notification waits for an in-flight `get_result` of its own run. */
const RESULT_COLLECTION_GRACE_MS = 2_000;

/**
 * `get_result` calls currently in flight, by subagent session id. A background run that
 * settles while its parent sits inside that call must not also be announced: the parent is handed
 * the same text as a tool result within the poll interval, so the notification would only wake a
 * second turn to repeat it. This call is the one thing worth waiting for; waiting for the parent
 * to fall idle is what delivered forty-minute-old reports in a burst.
 */
function getResultCollectors(): Map<string, Set<ResultCollector>> {
  if (!globalThis.__piSubagentResultCollectors) globalThis.__piSubagentResultCollectors = new Map();
  return globalThis.__piSubagentResultCollectors;
}

/** One in-flight `get_result`, with the handle that ends it. */
type ResultCollector = { done: Promise<void>; end: () => void };

/** Announce that a `get_result` for `sessionId` is running; the returned fn ends it. */
export function beginSubagentResultCollection(sessionId: string): () => void {
  const collectors = getResultCollectors();
  let finish = () => {};
  const done = new Promise<void>((resolve) => { finish = resolve; });
  const collector: ResultCollector = { done, end: () => {} };
  collector.end = () => {
    const set = collectors.get(sessionId);
    if (set) {
      set.delete(collector);
      if (set.size === 0) collectors.delete(sessionId);
    }
    finish();
  };
  const open = collectors.get(sessionId) ?? new Set<ResultCollector>();
  collectors.set(sessionId, open);
  open.add(collector);
  return collector.end;
}

/** Resolve when every in-flight collection for `sessionId` has ended, or once `timeoutMs` passes. */
export async function awaitSubagentResultCollection(sessionId: string, timeoutMs: number): Promise<void> {
  const open = [...(getResultCollectors().get(sessionId) ?? [])].map((collector) => collector.done);
  if (open.length === 0) return;
  await Promise.race([
    Promise.all(open),
    new Promise<void>((resolve) => { setTimeout(resolve, timeoutMs); }),
  ]);
}

/**
 * Take a run out of the run map unless a newer run of that session took its place; true when it
 * was still there. Runs call it from `finally` too: a throw before the result entry is written (a
 * session file append failing) must not leave it there, where it would read as running and keep
 * `hasUnsettledSubagentRun()` true for its parent until the server restarts.
 */
function dropSubagentRun(sessionId: string, stored: StoredSubagentExecution): boolean {
  const runs = getSubagentRuns();
  if (runs.get(sessionId) !== stored) return false;
  runs.delete(sessionId);
  return true;
}

/**
 * Runs whose completion `notifyParent()` is still delivering: the run has left the
 * run map, but the parent's turn starts only once the parent is ready and idle. An entry leaves
 * as soon as that turn starts, since the parent is running from then on.
 */
function getParentNotifications(): Set<ParentNotification> {
  globalThis.__piSubagentParentNotifications ??= new Set();
  return globalThis.__piSubagentParentNotifications;
}

/**
 * Runs that can still start a turn in their parent: those in the run map, and notifications
 * not yet delivered whose result the parent has not collected with `get_result`
 * (`deliverParentNotification()` drops a collected one without a turn).
 */
function unsettledSubagentRuns(): ParentNotification[] {
  const consumed = getConsumedSubagentResults();
  // A foreground run whose Agent wait expired notifies too, so collecting any terminal run
  // can suppress its report.
  return [
    ...[...getSubagentRuns().values()].map((stored) => stored.run),
    ...[...getParentNotifications()].filter((run) => !run.completedAt || consumed.get(run.sessionId) !== run.completedAt),
  ];
}

/**
 * Whether a subagent run under this session, at any depth, is still unsettled: its end can
 * start a turn there (`notifyParent()`, `triggerTurn`). A run counts from dispatch until its
 * result is written (the run map), then until the turn its parent notification triggers starts,
 * or the delivery is dropped or fails.
 */
export function hasUnsettledSubagentRun(sessionId: string): boolean {
  // A hidden page keeps the session's event stream while this holds (#1283), and a main
  // session's run that ends meanwhile announces no completion: the turn a report starts
  // decides that (#1434).
  return subagentFamily(sessionId, unsettledSubagentRuns()).size > 1;
}

/** `sessionId` and every session under it, at any depth, by the rows' direct parents. */
function subagentFamily(sessionId: string, runs: readonly Pick<SubagentRunInfo, "sessionId" | "parentSessionId">[]): Set<string> {
  const family = new Set([sessionId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const run of runs) {
      if (!family.has(run.parentSessionId) || family.has(run.sessionId)) continue;
      family.add(run.sessionId);
      grew = true;
    }
  }
  return family;
}

/**
 * The run map and the parent notifications for the debug panel: every row, or with a session id
 * the rows under it at any depth (the family `hasUnsettledSubagentRun()` walks). States, flags and
 * times only, never a task, a result, an error or a path. It reads the tables as they are: nothing
 * is created, cancelled or aborted.
 */
export function subagentDebugSnapshot(sessionId?: string): { runs: DebugSubagentRun[]; notifications: DebugParentNotification[] } {
  const stored = [...(globalThis.__piSubagentRuns?.values() ?? [])];
  const pending = [...(globalThis.__piSubagentParentNotifications ?? [])];
  const family = sessionId === undefined
    ? undefined
    : subagentFamily(sessionId, [...stored.map((entry) => entry.run), ...pending]);
  const under = (row: Pick<SubagentRunInfo, "parentSessionId">) => !family || family.has(row.parentSessionId);
  return {
    runs: stored.filter((entry) => under(entry.run)).map((entry) => ({
      sessionId: entry.run.sessionId,
      parentSessionId: entry.run.parentSessionId,
      status: typeof entry.run.status === "string" ? entry.run.status : "unknown",
      profile: typeof entry.run.profile === "string" && entry.run.profile ? entry.run.profile : null,
      background: entry.run.runInBackground === true,
      resumed: entry.run.resumed === true,
      dispatchedAt: typeof entry.dispatchedAt === "number" ? entry.dispatchedAt : null,
      abortRequested: entry.abortRequested === true,
      mcpWaiting: Boolean(entry.mcpWait),
    })),
    notifications: pending.filter(under).map((row) => ({
      sessionId: row.sessionId,
      parentSessionId: row.parentSessionId,
      since: typeof row.since === "number" ? row.since : null,
    })),
  };
}

/** Every session `hasUnsettledSubagentRun()` holds for: the parents of the unsettled runs. */
export function getSessionIdsWithUnsettledSubagentRuns(): string[] {
  return [...new Set(unsettledSubagentRuns().map((run) => run.parentSessionId))];
}

function getSubagentQueue(): SubagentQueue<SubagentRunInfo> {
  if (!globalThis.__piSubagentQueue) globalThis.__piSubagentQueue = new SubagentQueue();
  return globalThis.__piSubagentQueue;
}

/** A concurrency limit changed in settings reaches the runs already waiting. */
export function applySubagentMaxConcurrent(limit: number): void {
  getSubagentQueue().setLimit(limit);
}

type SubagentRunIdentity = Pick<SubagentRunInfo, "sessionId" | "completedAt">;

/**
 * Runs whose terminal result the parent already collected with `get_result`, keyed
 * by subagent session ID and holding the collected run's `completedAt`. Each session holds at
 * most one entry.
 */
function getConsumedSubagentResults(): Map<string, string> {
  // A hot reload can leave the pre-#987 Set on globalThis; replace it rather than call Map methods on it.
  if (!(globalThis.__piSubagentConsumedResults instanceof Map)) globalThis.__piSubagentConsumedResults = new Map();
  return globalThis.__piSubagentConsumedResults;
}

function recordResultConsumed(run: SubagentRunIdentity): void {
  // A terminal run without `completedAt` (interrupted) never notifies, so there is nothing to drop.
  //
  // The mark names the run, not just the session: `resume` reruns the same session ID, and a
  // parent that polls *after* a run's notification was delivered leaves a mark nothing
  // consumes, so a bare session ID would let it swallow the next run's notification (#987).
  // `resume` deliberately does not clear the entry: the parent can collect a run and resume it
  // in the same turn while that run's notification is still held, and the mark must keep
  // suppressing it.
  if (!run.completedAt) return;
  getConsumedSubagentResults().set(run.sessionId, run.completedAt);
}

/** Take the mark only when it names this very run; a mark left by an earlier run is ignored. */
function takeResultConsumed(run: SubagentRunIdentity): boolean {
  const consumed = getConsumedSubagentResults();
  if (!run.completedAt || consumed.get(run.sessionId) !== run.completedAt) return false;
  consumed.delete(run.sessionId);
  return true;
}

/**
 * A run lives in `getSubagentRuns()` from dispatch until its result entry is written, so a
 * persisted `running` / `queued` status reaching `get()` without that entry (and without a running
 * wrapper) was left by a process that stopped mid-run and will never be finished. Report it as
 * `interrupted` so `get_result({ wait: true })` returns instead of polling forever, and
 * `resume` can pick the session up again.
 */
function settleOrphanedRun(run: SubagentRunInfo): SubagentRunInfo {
  return { ...run, status: settleOrphanedSubagentStatus(run.status) };
}

/** The status of a run this process still holds, so a listing does not have to guess from its file. */
export function getLiveSubagentStatus(sessionId: string): SubagentRunInfo["status"] | undefined {
  return getSubagentRuns().get(sessionId)?.run.status;
}

function findSubagentModel(runtime: ModelRuntime, reference: string) {
  const slash = reference.indexOf("/");
  // `provider/modelId` is a hint, as in pi's `--model`: the whole text may also be one provider's
  // own id that contains a slash (`zai/glm-5` on a gateway, OpenRouter's `anthropic/...` ids).
  const named = slash > 0 ? runtime.getModel(reference.slice(0, slash), reference.slice(slash + 1)) : undefined;
  if (named) return named;
  const matches = runtime.getModels().filter((model) => model.id === reference);
  if (matches.length > 1) throw new Error(`Subagent model is ambiguous; use provider/modelId: ${reference}`);
  return matches[0];
}

/**
 * Reads a model reference as pi's `--model` does: `provider/modelId` or a bare id, optionally
 * followed by `:<thinking level>`. The whole reference is tried first, so an id that itself
 * contains a colon (`qwen3:8b`) still matches; a suffix that is no thinking level never matches.
 */
export function parseSubagentModel(runtime: ModelRuntime, value: string | undefined) {
  if (!value?.trim()) return undefined;
  const requested = value.trim();
  const exact = findSubagentModel(runtime, requested);
  if (exact) return { model: exact };
  const colon = requested.lastIndexOf(":");
  const level = requested.slice(colon + 1);
  if (colon > 0 && isThinkingLevel(level)) {
    const model = findSubagentModel(runtime, requested.slice(0, colon));
    if (model) return { model, thinkingLevel: level };
  }
  throw new Error(`Subagent model not found: ${requested}`);
}

/**
 * A session pinned to a read-only tool selection (the Read-only preset) keeps `Agent`, so it
 * refuses a child whose tools can write files or run commands: the child would do what the
 * pin keeps the parent from doing. Read-only profiles (explore, plan) and chat-only ones run.
 */
function refuseWriteCapableChild(parentContext: StartSubagentRequest["parentContext"], name: string, tools: () => readonly string[]): void {
  const selection = readSessionToolSelection(parentContext.sessionManager.getEntries());
  if (!isReadOnlySelection(selection)) return;
  // Looked up only under a read-only pin, so other parents never ask a reopened child for its tools.
  const writing = tools().filter(isWriteCapableTool);
  if (writing.length === 0) return;
  throw new Error(`This session uses a read-only tool selection, so it cannot run the "${name}" subagent, whose tools can change files or run commands (${writing.join(", ")}). Use a read-only profile such as "explore" or "plan", or switch the session to a preset that allows changes.`);
}

/**
 * Worktree isolation creates a new git branch and checkout on disk, mutating the repository even
 * when the child profile itself only has read-only tools.
 */
function refuseReadOnlyWorktreeIsolation(parentContext: StartSubagentRequest["parentContext"]): void {
  const selection = readSessionToolSelection(parentContext.sessionManager.getEntries());
  if (!isReadOnlySelection(selection)) return;
  throw new Error("This session uses a read-only tool selection, so it cannot create a git worktree for an isolated subagent. Omit isolation: \"worktree\", or switch the session to a preset that allows changes.");
}
function parentContextText(parent: HostSession): string {
  return serializeParentContext(parent.inner.sessionManager.buildSessionContext().messages, SUBAGENT_CONTEXT_LIMIT);
}

/**
 * pi creates a session file only once a user or assistant message exists, so a run that ended
 * before its prompt reached the model (stopped while queued or connecting MCP servers, a provider
 * without credentials) held its metadata and result in memory only: once its idle wrapper was
 * released, `get_result` and `resume` answered `Subagent not found` and the session left
 * the sidebar. Write the file at dispatch; `setSessionFile()` reloads it, so pi appends every entry.
 */
function persistChildSession(sessionManager: SessionManager): void {
  const sessionFile = sessionManager.getSessionFile();
  if (!sessionFile || existsSync(sessionFile)) return;
  if (!writeUnflushedSession(sessionManager, sessionFile)) return;
  sessionManager.setSessionFile(sessionFile);
}

async function cleanupWorktree(
  parentCwd: string,
  worktree: { path: string; branch: string } | undefined,
): Promise<string | undefined> {
  if (!worktree) return undefined;
  try {
    await removeWorktree(parentCwd, worktree.path);
    return undefined;
  } catch (error) {
    return `Worktree retained at ${worktree.path}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/**
 * Queues the "your tools are back" notice as a system message, so it reaches the model with the
 * next request. A system role rather than a user one: `lib/session-reader.ts` filters those out of
 * what the chat renders, so no card appears for what is only the runtime talking to the model.
 */
function announceToolsRestored(session: HostSession | void): void {
  const agent = session?.inner.agent as {
    steer?: (message: { role: "system"; content: string; timestamp: number }) => void;
  };
  agent?.steer?.({ role: "system", content: TOOLS_RESTORED_INSTRUCTION, timestamp: Date.now() });
}

interface TurnLimiter {
  /** The error the run failed with, or undefined when the limit did not end it. */
  error(): string | undefined;
  /** Whether this run took the child's tools away, which a resumed child is told was undone. */
  toolsWithheld(): boolean;
  /** Puts back the hook, the steering mode and the tools the run started with. */
  restore(): void;
}

/**
 * Counts a run's turns at the SDK's awaited `finishTurn` boundary and ends the run at the budget.
 * Each run counts from zero, so a `resume` gets the profile's whole budget again rather than the
 * remainder of the run before it. The wrap-up turn is sent with no tools at all, so its one request
 * can only write an answer; one that stops without words gets a second such attempt, and a second
 * silence ends the run as the limit being reached.
 */
function installTurnLimiter(
  session: AgentSession,
  stored: StoredSubagentExecution,
  turnLimit: number | undefined,
  activeTools: readonly string[],
): TurnLimiter | undefined {
  if (!turnLimit) return undefined;
  let turnCount = 0;
  let maxTurnsReached = false;
  let toolsWithheld = false;
  let undelivered: string[] = [];
  const previousFinishTurn = session.agent.finishTurn;
  const previousSteeringMode = session.agent.steeringMode;
  // Finalized events retain the SDK's terminate hint; tool-result messages do not.
  const terminatingTools = new Set<string>();
  const unsubscribeTools = session.subscribe((event) => {
    if (event.type === "tool_execution_end" && event.result?.terminate === true) {
      terminatingTools.add(event.toolCallId);
    }
  });
  const endAtTurnLimit = (): { action: "end" } => {
    maxTurnsReached = true;
    stored.turnLimitReached = true;
    // AgentSession starts another run for anything still queued, past an `end`
    // decision, so the limit holds only once the queues are empty.
    const { steering, followUp } = session.clearQueue();
    undelivered = [...undelivered, ...steering, ...followUp];
    return { action: "end" };
  };
  session.agent.finishTurn = async (turn, signal) => {
    const decision = (await previousFinishTurn?.(turn, signal)) ?? undefined;
    const toolsContinue = turn.toolResults.some((message) => !terminatingTools.has(message.toolCallId));
    terminatingTools.clear();
    turnCount += 1;
    if (signal?.aborted || decision?.action === "end" ||
      turn.message.stopReason === "error" || turn.message.stopReason === "aborted") return decision;
    // A settled report queued for this parent is not a reason to work on: it is a batch of
    // finished tasks' results, which this fork delivers as one message and lets a later turn
    // read, so a child at its limit answers its wrap-up turn and is woken by the report after
    // it, rather than failing the run for a turn the report bought (#1727).
    const queuedToAnswer = session.agent.peekQueuedMessages()
      .some((message) => (message as { customType?: string } | undefined)?.customType !== SETTLED_REPORTS_CUSTOM_TYPE);
    const needsAnotherTurn = toolsContinue || decision?.action === "continue" || queuedToAnswer;
    // A turn past the budget that stopped without a word still owes an answer. The tools
    // are gone by then, so the retry is one more request and nothing else; a second
    // silence ends the run as the limit being reached.
    if (!needsAnotherTurn && turnCount > turnLimit && !turnHasText(turn.message)) {
      if (turnCount === turnLimit + 1) {
        session.agent.steeringMode = "all";
        await session.steer(EMPTY_ANSWER_INSTRUCTION);
        return { action: "continue" };
      }
      return endAtTurnLimit();
    }
    if (!needsAnotherTurn || turnCount < turnLimit) return decision;
    if (turnCount >= turnLimit + 1) return endAtTurnLimit();
    // The budget is spent: the next turn is the wrap-up one, and nothing may be handed to this
    // run after it, so a settled report waits for the run to end (#1727).
    stored.turnsUsed = true;
    // The wrap-up turn takes the tools away, so its one request can only answer: a model
    // that keeps working would spend it on more tool calls and answer nothing. A profile
    // with no tools has none to take, and a resumed one is told nothing was taken.
    if (activeTools.length > 0) {
      session.setActiveToolsByName([]);
      toolsWithheld = true;
    }
    // The awaited SDK boundary delivers the instruction before the wrap-up request.
    // In one-at-a-time mode a steer queued earlier would take the wrap-up turn and
    // leave the instruction for later, so that turn takes everything queued.
    session.agent.steeringMode = "all";
    await session.steer(TURN_LIMIT_INSTRUCTION);
    return decision;
  };
  return {
    error: () => (maxTurnsReached ? turnLimitError(turnLimit, undelivered) : undefined),
    toolsWithheld: () => toolsWithheld,
    restore: () => {
      session.agent.finishTurn = previousFinishTurn;
      session.agent.steeringMode = previousSteeringMode;
      // The wrapper outlives the run, so a session the user prompts directly keeps its tools.
      if (toolsWithheld) session.setActiveToolsByName([...activeTools]);
      unsubscribeTools();
    },
  };
}

/**
 * Writes a settled run's result entry, which `readSubagentRun()` reads back, and returns the run as
 * recorded. An isolated run's entry keeps whether its worktree path still exists now, which decides
 * what the parent is told about it, live and read back alike (#1202): a checkout removed during
 * the run is gone though git's removal then failed, and a resumed run removes nothing.
 */
function recordResult(sessionManager: SessionManager, run: SubagentRunInfo): SubagentRunInfo {
  const recorded = run.worktreePath ? { ...run, worktreeExists: existsSync(run.worktreePath) } : run;
  const entry: SubagentResultMetadata = {
    version: 1,
    status: recorded.status as SubagentResultMetadata["status"],
    completedAt: recorded.completedAt!,
    ...(recorded.result ? { result: recorded.result } : {}),
    ...(recorded.error ? { error: recorded.error } : {}),
    ...(recorded.worktreeCleanupError ? { worktreeCleanupError: recorded.worktreeCleanupError } : {}),
    ...(recorded.worktreeExists !== undefined ? { worktreeExists: recorded.worktreeExists } : {}),
    ...(recorded.toolsWithheld ? { toolsWithheld: true } : {}),
    ...(recorded.stoppedBy ? { stoppedBy: recorded.stoppedBy } : {}),
  };
  sessionManager.appendCustomEntry(SUBAGENT_RESULT_TYPE, entry);
  return recorded;
}

export function createSubagentController(
  dependencies: SubagentRuntimeDependencies,
): SubagentController {
  async function start(request: StartSubagentRequest): Promise<SubagentExecution> {
    const enabled = dependencies.isBuiltInSubagentsEnabled ?? isBuiltInSubagentsEnabled;
    if (!enabled()) throw new Error("Pi Web built-in sub-agents are disabled");
    const parentSessionId = request.parentContext.sessionManager.getSessionId();
    const parent = dependencies.getSession(parentSessionId);
    if (!parent?.isAlive()) throw new Error("Parent session is no longer available");
    if (!parent.sessionFile) throw new Error("Parent session must be persisted before starting a subagent");

    let isolatedWorktree: { path: string; branch: string } | undefined;
    try {
      const profile = resolveSubagentProfile(parent.cwd, request.profile);
      if (!profile) throw new Error(`Unknown or disabled subagent profile: ${request.profile}`);
      const runInBackground = request.runInBackground ?? profile.runInBackground;
      const isolation = profile.isolation === "off" ? undefined : request.isolation ?? profile.isolation;
      const parentModelRuntime = (parent.inner as unknown as { modelRuntime: ModelRuntime }).modelRuntime;
      refuseWriteCapableChild(request.parentContext, profile.name, () => profile.tools);
      if (isolation === "worktree") {
        refuseReadOnlyWorktreeIsolation(request.parentContext);
        // Match /api/worktrees (#1972): worktree creation checks out the enclosing repository,
        // auto-allows the checkout as a file root, and inherits the parent folder's project trust.
        if (await isWorktreeRoot(parent.cwd) === false) {
          throw new Error("Worktree isolation can only be used from a repository or worktree root");
        }
        isolatedWorktree = await addWorktree(parent.cwd, `pi-web-agent-${randomUUID().slice(0, 8)}`);
      }
      const childCwd = isolatedWorktree?.path ?? parent.cwd;
      const inheritContext = profile.inheritContext;
      // `parseProfileFile` already floors a positive profile `max_turns`, so it is an integer or absent.
      const turnLimit = profile.maxTurns;

      const agentDir = getAgentDir();
      // The child runs on the decision its own folder resolves, as pi's `--approve` /
      // `--no-approve` decide a run: read once here, never written. Created trusted by
      // default, a child that loads no resources read the project settings of a folder
      // never trusted; an isolated run's throwaway worktree has no decision of its own,
      // so `getProjectTrustStatus()` takes the one its repository has.
      const projectTrusted = getProjectTrustStatus(childCwd, agentDir).trusted;
      const settingsManager = SettingsManager.create(childCwd, agentDir, { projectTrusted });
      const inheritedParentContext = inheritContext
        ? `The following is the active conversation context from the parent session. Use it only as background for the delegated task:\n${parentContextText(parent)}`
        : undefined;
      const promptPlan = buildSubagentPromptPlan({
        profileSystemPrompt: profile.systemPrompt,
        tools: profile.tools,
        loadSkills: profile.loadSkills,
        loadExtensions: profile.loadExtensions,
        promptMode: profile.promptMode,
        task: request.task,
        inheritedParentContext,
      });
      const parentCodemodeEnabled = parent.inner.getActiveToolNames().includes("codemode");
      const wantsCodemode = profile.codemode === "on"
        || (profile.codemode === "inherit" && parentCodemodeEnabled);
      if (promptPlan.chatOnly && profile.codemode === "on") {
        throw new Error("Code mode cannot be enabled for a chat-only subagent profile");
      }
      // A chat-only profile remains chat-only when inheritance is selected. An explicit `on`
      // is rejected above so it cannot silently grant a script capability to tools:none.
      const codemodeEnabled = !promptPlan.chatOnly && wantsCodemode;
      if (promptPlan.chatOnly && profile.mcp === "on") {
        throw new Error("MCP cannot be enabled for a chat-only subagent profile");
      }
      const mcpEnabled = profile.mcp === "on";
      const chatOnly = promptPlan.chatOnly;
      const { appendSystemPrompt, delegatedTask } = promptPlan;
      const skillsBinding = createSubagentSkillsBinding({
        loadSkills: profile.loadSkills,
        skills: profile.skills,
        exactSystemPrompt: promptPlan.exactSystemPrompt,
      });
      const codemodeExtension = codemodeEnabled
        ? await createSubagentCodemodeExtension({
            agentDir,
            cwd: childCwd,
            projectTrusted: () => settingsManager.isProjectTrusted(),
          })
        : undefined;
      // The policy reads the child's tools once they are resolved below.
      const mcpScope: { tools: readonly string[]; allExtensionTools?: boolean } = { tools: [] };
      const mcp = mcpEnabled
        ? await createSubagentMcpExtensions({
            agentDir,
            cwd: childCwd,
            projectTrusted: () => settingsManager.isProjectTrusted(),
            codemode: codemodeEnabled,
          })
        : undefined;
      const projectCommandExtensions = chatOnly
        ? []
        : createProjectCommandShellExtensions({
            cwd: childCwd,
            settings: settingsManager,
            // Extension tools are discovered only after the loader runs. Either
            // shell name can then resolve to the other built-in, so prepare both
            // inactive adapters. Only activeTools below grants shell access.
            tools: profile.loadExtensions
              ? ["bash", "powershell"]
              : resolveShellTools(profile.tools, settingsManager.getDefaultTools()),
          });
      const extensionFactories = [
        createSubagentCompactionGuardExtension(),
        createOmitEmptyToolsExtension(),
        // The child runs in its own directory — an isolated run in a throwaway worktree —
        // and pi's own bash executes there, so the `cd` rule stands on the child's cwd, and
        // a frame collapse that lives in the tool would run nowhere.
        // A chat-only profile has no shell tool and loads nothing.
        ...(chatOnly
          ? []
          : [
              createBashCommandNormalizeExtension({
                cwd: childCwd,
                caseInsensitivePaths: process.platform === "win32",
              }),
              createShellFrameCollapseExtension(),
            ]),
        ...(codemodeExtension ? [codemodeExtension] : []),
        ...(mcp ? [...mcp.extensions, createSubagentMcpPolicyExtension(() => mcpScope)] : []),
        ...(skillsBinding.loaderOptions.extensionFactories ?? []),
        ...projectCommandExtensions,
      ];
      const baseExtensionLoaderOptions = subagentExtensionLoaderOptions(
        { ...profile, mcp: mcpEnabled },
        configuredPackageRoots(childCwd, agentDir, settingsManager),
      );
      const extensionsOverride = projectCommandExtensions.length > 0
        ? (base: Parameters<typeof preferUserProjectCommandExtensions>[0]) => preferUserProjectCommandExtensions(
            baseExtensionLoaderOptions.extensionsOverride ? baseExtensionLoaderOptions.extensionsOverride(base) : base,
          )
        : baseExtensionLoaderOptions.extensionsOverride;
      if (!chatOnly) initTheme();
      const services = await createAgentSessionServices({
        cwd: childCwd,
        agentDir,
        modelRuntime: parentModelRuntime,
        settingsManager,
        resourceLoaderOptions: {
          ...baseExtensionLoaderOptions,
          ...(extensionsOverride ? { extensionsOverride } : {}),
          ...skillsBinding.loaderOptions,
          ...(extensionFactories.length > 0 ? { extensionFactories } : {}),
          noPromptTemplates: true,
          noThemes: true,
          // Off, with the override below: a child reads the project's own context files and
          // none of the folders above it, where a session reads the global file and every
          // ancestor's too.
          noContextFiles: false,
          agentsFilesOverride: subagentContextFilesOverride(childCwd),
          ...(chatOnly || promptPlan.exactSystemPrompt !== undefined
            ? {
                systemPrompt: " ",
                systemPromptOverride: () => undefined,
              }
            : {}),
          // Passing this list switches the loader's own APPEND_SYSTEM.md discovery off, so the
          // child names the same file the main session reads ahead of the profile's prompt.
          appendSystemPrompt: [
            ...appendSystemPromptSources(childCwd, agentDir, projectTrusted),
            ...appendSystemPrompt,
          ],
        },
      });

      if (codemodeEnabled && !services.resourceLoader.getExtensions().extensions.some((extension) => extension.tools.has("codemode"))) {
        throw new Error("Code mode is unavailable: builtin:codemode was not registered");
      }

      // `ext:` selectors that `disallowed_tools` cancels out leave an empty list, which admits none.
      const allExtensionTools = profile.loadExtensions && profile.extensionTools === undefined;
      // Pi Web's host shell extensions stand in for built-in bash/powershell (ADR 0001), not user extensions.
      const loadedExtensions = services.resourceLoader.getExtensions().extensions
        .filter((extension) => !isProjectCommandExtensionPath(extension.path));
      const extensionToolNames = profile.loadExtensions
        ? profile.extensionTools !== undefined
          ? selectSubagentExtensionTools(
            loadedExtensions,
            profile.extensionTools,
            profile.disallowedExtensionTools,
          )
          : loadedExtensions.flatMap((extension) => [...extension.tools.keys()])
        : [];
      const activeTools = resolveShellTools(
        withSubagentExtensionTools(profile.tools, extensionToolNames),
        settingsManager.getDefaultTools(),
      );
      if (codemodeEnabled && !activeTools.includes("codemode")) activeTools.push("codemode");
      mcpScope.tools = activeTools;
      mcpScope.allExtensionTools = allExtensionTools;

      const sessionManager = isolatedWorktree
        ? SessionManager.create(childCwd, undefined, { parentSession: parent.sessionFile })
        : SessionManager.create(parent.cwd, undefined, { parentSession: parent.sessionFile });
      const createdAt = new Date().toISOString();
      const metadata: SubagentMetadata = {
        version: 1,
        parentSessionId,
        parentSessionPath: parent.sessionFile,
        parentToolCallId: request.parentToolCallId,
        profile: profile.name,
        description: request.description.trim() || profile.displayName,
        task: request.task,
        runInBackground,
        createdAt,
        resourceSnapshot: {
          version: 1,
          appendSystemPrompt: [...appendSystemPrompt],
          tools: [...activeTools],
          ...(codemodeEnabled ? { codemode: true as const } : {}),
          ...(mcpEnabled ? { mcp: true as const } : {}),
          loadSkills: profile.loadSkills,
          ...(profile.skills !== undefined ? { skills: [...profile.skills] } : {}),
          loadExtensions: profile.loadExtensions,
          ...(allExtensionTools ? { allExtensionTools: true } : {}),
          ...(profile.extensions !== undefined ? { extensions: [...profile.extensions] } : {}),
          ...(promptPlan.exactSystemPrompt !== undefined ? { exactSystemPrompt: promptPlan.exactSystemPrompt } : {}),
        },
        ...(isolatedWorktree ? { worktreePath: isolatedWorktree.path, worktreeBranch: isolatedWorktree.branch } : {}),
      };
      sessionManager.appendCustomEntry(SUBAGENT_META_TYPE, metadata);
      sessionManager.appendSessionInfo(metadata.description);

      // A `:level` suffix travels with its model. As with pi's `--thinking` over `--model x:level`,
      // the profile's own `thinking` beats a suffix on the profile's model, while a call naming
      // a model with a suffix chose both for this run.
      const callModel = parseSubagentModel(parentModelRuntime, request.model);
      const profileModel = callModel ? undefined : parseSubagentModel(parentModelRuntime, profile.model);
      const thinking = callModel?.thinkingLevel
        ?? profile.thinking
        ?? profileModel?.thinkingLevel
        ?? parent.inner.agent.state?.thinkingLevel;
      if (thinking && !isThinkingLevel(thinking)) {
        throw new Error(`Invalid subagent thinking level: ${thinking}`);
      }
      const parentModel = parent.inner.model as ReturnType<ModelRuntime["getModel"]>;
      const { session: inner } = await createAgentSessionFromServices({
        services,
        sessionManager,
        model: (callModel ?? profileModel)?.model ?? parentModel,
        ...(thinking ? { thinkingLevel: thinking as ThinkingLevel } : {}),
        ...subagentToolOptions({ tools: activeTools, allExtensionTools, mcp: mcpEnabled }),
      });
      persistChildSession(sessionManager);
      skillsBinding.setActiveToolsGetter(() => inner.getActiveToolNames());
      const childSession = dependencies.registerSession(inner, {
        ...(skillsBinding.getExactSystemPrompt !== undefined
          ? { exactSystemPrompt: skillsBinding.getExactSystemPrompt }
          : {}),
        chatOnly,
        ...(mcp?.mcpHost ? { mcpHost: mcp.mcpHost } : {}),
      });

      const initialRun: SubagentRunInfo = {
        sessionId: inner.sessionId,
        sessionPath: inner.sessionFile ?? sessionManager.getSessionFile() ?? "",
        parentSessionId,
        parentToolCallId: request.parentToolCallId,
        profile: profile.name,
        description: metadata.description,
        task: request.task,
        runInBackground,
        status: "queued",
        createdAt,
        ...(isolatedWorktree ? { worktreePath: isolatedWorktree.path, worktreeBranch: isolatedWorktree.branch } : {}),
      };

      let resolveCompletion!: (run: SubagentRunInfo) => void;
      const completion = new Promise<SubagentRunInfo>((resolve) => { resolveCompletion = resolve; });
      const stored: StoredSubagentExecution = {
        run: initialRun,
        completion,
        abortRequested: false,
        dispatchedAt: Date.now(),
      };
      getSubagentRuns().set(initialRun.sessionId, stored);
      request.onUpdate?.(initialRun);
      dependencies.invalidateSessionList();

      const handleParentAbort = () => {
        stored.abortRequested = true;
        if (stored.run.status === "queued") stored.cancelQueued?.();
        else if (stored.mcpWait) stored.mcpWait.abort();
        else void inner.abort();
      };
      if (!runInBackground) {
        if (request.signal?.aborted) handleParentAbort();
        else request.signal?.addEventListener("abort", handleParentAbort, { once: true });
      }

      const runToResult = async (): Promise<SubagentRunInfo> => {
        /**
         * A stop in the child's own chat that took queued messages back: its chat sends them as
         * the next run, so this run goes on and settles wherever that one ends. An isolated run's
         * checkout is removed when it stops, so there the stop stays an end.
         */
        const handsOver = () =>
          stored.stoppedByUser === true && stored.abortHandedOver === true && !isolatedWorktree;
        /** Who stopped this run, for the report an end of it leaves the parent. */
        const userStop = (): Pick<SubagentRunInfo, "stoppedBy" | "abortHandedOver"> =>
          stored.stoppedByUser === true
            ? { stoppedBy: "user", ...(handsOver() ? { abortHandedOver: true } : {}) }
            : {};
        // Reached only when the abort fires while the run is being queued, before `cancelQueued`
        // is set; a run aborted later in the queue ends in `finishQueuedAbort`.
        if (stored.abortRequested) {
          const cleanupError = await cleanupWorktree(parent.cwd, isolatedWorktree);
          const result = recordResult(sessionManager, {
            ...initialRun,
            ...(stored.stoppedByUser ? { stoppedBy: "user" } : {}),
            status: "aborted",
            completedAt: new Date().toISOString(),
            ...(cleanupError ? { worktreeCleanupError: cleanupError } : {}),
          });
          stored.run = result;
          request.onUpdate?.(result);
          getSubagentRuns().delete(stored.run.sessionId);
          dependencies.invalidateSessionList();
          return result;
        }
        stored.run = { ...stored.run, status: "running" };
        sessionManager.appendCustomEntry(SUBAGENT_STATUS_TYPE, { version: 1, status: "running" });
        request.onUpdate?.(stored.run);
        dependencies.invalidateSessionList();
        const limiter = installTurnLimiter(inner, stored, turnLimit, activeTools);
        let result: SubagentRunInfo;
        const runStart = sessionManager.getEntries().length;
        // What `getProgress()` reads: where this run's entries begin and when it started.
        stored.progress = { manager: sessionManager, from: runStart, startedAt: Date.now() };
        try {
          // A profile's `mcp: on` connects this child's own mcp.json servers before
          // its first prompt (the parent's host does not cover a child).
          if (childSession && !childSession.isAlive()) throw new Error(CLOSED_BEFORE_RUN);
          await prepareChildMcp(childSession, stored);
          // The skill catalog goes out as its own turn, ahead of the task. Left in the
          // `<skills>` system-prompt section it is skipped, and the agent then guesses a
          // skill path or searches the filesystem for one.
          const skillCatalogMessage = skillsBinding.getSkillCatalogMessage();
          if (skillCatalogMessage) await inner.prompt(skillCatalogMessage, { source: "rpc" });
          await inner.prompt(delegatedTask, { source: "rpc" });
          const continuation = childSession?.waitForCompactionContinuation?.();
          if (continuation) await continuation;
          const text = runResultText(sessionManager, runStart);
          const stop = stored.abortRequested ? undefined : lastAssistantStop(sessionManager);
          const aborted = stored.abortRequested || stop?.aborted === true;
          const errorMessage = aborted ? undefined : stop?.error ?? limiter?.error();
          result = {
            ...initialRun,
            ...(aborted ? userStop() : {}),
            status: aborted ? "aborted" : errorMessage ? "failed" : "completed",
            completedAt: new Date().toISOString(),
            ...(text ? { result: text } : {}),
            ...(errorMessage ? { error: errorMessage } : {}),
          };
        } catch (error) {
          const text = runResultText(sessionManager, runStart);
          const aborted = stored.abortRequested || request.signal?.aborted;
          result = {
            ...initialRun,
            ...(aborted ? userStop() : {}),
            status: aborted ? "aborted" : "failed",
            completedAt: new Date().toISOString(),
            ...(text ? { result: text } : {}),
            ...(!aborted
              ? { error: error instanceof Error ? error.message : String(error) }
              : {}),
          };
        } finally {
          limiter?.restore();
          request.signal?.removeEventListener("abort", handleParentAbort);
        }

        const handedOver = result.abortHandedOver === true;
        const cleanupError = handedOver ? undefined : await cleanupWorktree(parent.cwd, isolatedWorktree);
        if (cleanupError) result = { ...result, worktreeCleanupError: cleanupError };
        if (limiter?.toolsWithheld()) result = { ...result, toolsWithheld: true };
        // A handed-over stop is not an end: the status entry keeps saying `running`, for the run
        // the child's chat sends next, and `notifyParent()` says nothing about this segment.
        if (!handedOver) result = recordResult(sessionManager, result);
        stored.run = result;
        request.onUpdate?.(result);
        getSubagentRuns().delete(stored.run.sessionId);
        dependencies.invalidateSessionList();
        return result;
      };
      const execute = async (): Promise<SubagentRunInfo> => {
        try {
          return await runToResult();
        } finally {
          if (dropSubagentRun(initialRun.sessionId, stored)) dependencies.invalidateSessionList();
        }
      };

      const finishQueuedAbort = async () => {
        if (stored.run.status !== "queued") return;
        try {
          const result: SubagentRunInfo = {
            ...initialRun,
            ...(stored.stoppedByUser ? { stoppedBy: "user" as const } : {}),
            status: "aborted",
            completedAt: new Date().toISOString(),
          };
          const cleanupError = await cleanupWorktree(parent.cwd, isolatedWorktree);
          const finalResult = recordResult(sessionManager, cleanupError ? { ...result, worktreeCleanupError: cleanupError } : result);
          stored.run = finalResult;
          request.onUpdate?.(finalResult);
          getSubagentRuns().delete(stored.run.sessionId);
          dependencies.invalidateSessionList();
          resolveCompletion(finalResult);
        } finally {
          // A status write that throws (a full disk) must not leave the run in the map: it
          // reads as running, and holds its parent's completion notification forever (#1434).
          if (dropSubagentRun(initialRun.sessionId, stored)) dependencies.invalidateSessionList();
        }
      };
      let queued: ReturnType<SubagentQueue<SubagentRunInfo>["enqueue"]>;
      try {
        queued = getSubagentQueue().enqueue(
          parentSessionId,
          readSubagentSettings().maxConcurrent,
          execute,
          (state) => {
            if (state === "queued") {
              sessionManager.appendCustomEntry(SUBAGENT_STATUS_TYPE, { version: 1, status: "queued" });
            }
            request.onUpdate?.({ ...stored.run, status: state });
            stored.run = { ...stored.run, status: state };
            dependencies.invalidateSessionList();
          },
          finishQueuedAbort,
        );
      } catch (error) {
        request.signal?.removeEventListener("abort", handleParentAbort);
        if (dropSubagentRun(initialRun.sessionId, stored)) dependencies.invalidateSessionList();
        throw error;
      }
      stored.cancelQueued = queued.cancel;
      if (stored.abortRequested) queued.cancel();
      void queued.promise.then(resolveCompletion, (error) => {
        if (dropSubagentRun(initialRun.sessionId, stored)) dependencies.invalidateSessionList();
        resolveCompletion({ ...initialRun, status: "failed", completedAt: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) });
      });

      return { run: stored.run, completion: stored.completion };
    } catch (error) {
      if (isolatedWorktree) {
        try { await removeWorktree(parent.cwd, isolatedWorktree.path); } catch { /* preserve setup failure and avoid force deletion */ }
      }
      throw error;
    }
  }

  async function resume(request: ResumeSubagentRequest): Promise<SubagentExecution> {
    const enabled = dependencies.isBuiltInSubagentsEnabled ?? isBuiltInSubagentsEnabled;
    if (!enabled()) throw new Error("Pi Web built-in sub-agents are disabled");
    const sessionId = await resolveSessionId(request.sessionId);
    const parentSessionId = request.parentContext.sessionManager.getSessionId();
    const existing = await get(sessionId);
    if (!existing) throw new Error(`Subagent not found: ${request.sessionId}`);
    if (existing.parentSessionId !== parentSessionId) throw new Error("Subagent does not belong to this parent session");
    if (existing.status === "running" || existing.status === "queued") throw new Error("Subagent is already running");
    const parent = dependencies.getSession(parentSessionId);
    if (!parent?.isAlive()) throw new Error("Parent session is no longer available");
    const sessionPath = existing.sessionPath || await dependencies.resolveSessionPath(sessionId);
    if (!sessionPath) throw new Error(`Subagent session file not found: ${request.sessionId}`);
    let wrapper = dependencies.getSession(sessionId);
    if (!wrapper?.isAlive()) {
      const parentModelRuntime = (parent.inner as unknown as { modelRuntime?: ModelRuntime }).modelRuntime;
      wrapper = await dependencies.reopenSession(sessionId, sessionPath, parentModelRuntime ? { parentModelRuntime } : undefined);
    }
    if (!wrapper.isAlive()) throw new Error("Subagent session is no longer available");
    if (wrapper.isRunning()) throw new Error("Subagent is already running");
    // Checked again after the awaits above: two parallel `resume` calls of one child both read it
    // settled, and the second would replace the first's stored run and prompt the session twice.
    // Nothing below awaits before dispatchRun() stores this run.
    if (getSubagentRuns().has(request.sessionId)) throw new Error("Subagent is already running");
    refuseWriteCapableChild(request.parentContext, existing.profile, () => wrapper.inner.getActiveToolNames());
    // The run prompts the SDK session directly, past the wrapper's `send()`, so refuse here as
    // `send()` does: an isolated child's worktree is removed when its run ends, and a run in the
    // missing folder would only let the model's tools fail (and `write` recreate it outside git).
    // The error reaches the model, so it also says what to do instead.
    if (!existsSync(wrapper.cwd)) throw new Error(`Directory does not exist: ${wrapper.cwd}. Start a new subagent instead.`);

    const runInBackground = request.runInBackground ?? existing.runInBackground;
    const initialRun: SubagentRunInfo = {
      ...existing,
      parentToolCallId: request.parentToolCallId,
      task: request.task,
      description: request.description.trim() || existing.description,
      runInBackground,
      status: "queued",
      completedAt: undefined,
      result: undefined,
      error: undefined,
      // Resume removes no worktree: this run's result says only whether it is still there.
      worktreeCleanupError: undefined,
      worktreeExists: undefined,
      // A new run withholds no tools until its own turn limit says otherwise.
      toolsWithheld: undefined,
      // Who stopped an earlier run says nothing about this one.
      stoppedBy: undefined,
      resumed: true,
    };
    const manager = wrapper.inner.sessionManager;
    // A spawn names the child after its description; a resume with a new one renames it (#1735),
    // through `setSessionName()` as pi's `/name` does, since the wrapper holds the session.
    const resumedDescription = request.description.trim();
    if (resumedDescription && resumedDescription !== manager.getSessionName()) {
      wrapper.inner.setSessionName(resumedDescription);
    }
    let resolveCompletion!: (run: SubagentRunInfo) => void;
    const completion = new Promise<SubagentRunInfo>((resolve) => { resolveCompletion = resolve; });
    const stored: StoredSubagentExecution = { run: initialRun, completion, abortRequested: false, dispatchedAt: Date.now() };
    getSubagentRuns().set(sessionId, stored);
    request.onUpdate?.(initialRun);
    dependencies.invalidateSessionList();
    const handleParentAbort = () => {
      stored.abortRequested = true;
      if (stored.run.status === "queued") stored.cancelQueued?.();
      else if (stored.mcpWait) stored.mcpWait.abort();
      else void wrapper!.inner.abort();
    };
    if (!runInBackground) {
      if (request.signal?.aborted) handleParentAbort();
      else request.signal?.addEventListener("abort", handleParentAbort, { once: true });
    }

    const runToResult = async (): Promise<SubagentRunInfo> => {
      if (stored.abortRequested) {
        const result = recordResult(manager, { ...initialRun, status: "aborted", completedAt: new Date().toISOString() });
        stored.run = result;
        request.onUpdate?.(result);
        getSubagentRuns().delete(stored.run.sessionId);
        dependencies.invalidateSessionList();
        resolveCompletion(result);
        return result;
      }
      stored.run = { ...stored.run, status: "running" };
      manager.appendCustomEntry(SUBAGENT_STATUS_TYPE, { version: 1, status: "running" });
      request.onUpdate?.(stored.run);
      dependencies.invalidateSessionList();
      const limiter = (wrapper!.inner as unknown as { agent?: unknown }).agent
        ? installTurnLimiter(
            wrapper!.inner as unknown as AgentSession,
            stored,
            resolveSubagentProfile(wrapper!.cwd, existing.profile)?.maxTurns,
            wrapper!.inner.getActiveToolNames?.() ?? [],
          )
        : undefined;
      let result: SubagentRunInfo;
      // Earlier runs' messages are on the same branch; only this run's answers are its result.
      const runStart = manager.getEntries().length;
      // What `getProgress()` reads: where this run's entries begin and when it started.
      stored.progress = { manager, from: runStart, startedAt: Date.now() };
      try {
        if (!wrapper!.isAlive()) throw new Error(CLOSED_BEFORE_RUN);
        await prepareChildMcp(wrapper, stored);
        // The run that ended at its limit told the child it had no tools, and that line stays in
        // its transcript. Say the tools are back before the task, or the model reads its own
        // history and stays quiet.
        if (existing.toolsWithheld) announceToolsRestored(wrapper);
        await wrapper!.inner.prompt(request.task, { source: "rpc" });
        const continuation = wrapper!.waitForCompactionContinuation?.();
        if (continuation) await continuation;
        const text = runResultText(manager, runStart);
        const stop = stored.abortRequested ? undefined : lastAssistantStop(manager);
        const aborted = stored.abortRequested || stop?.aborted === true;
        const errorMessage = aborted ? undefined : stop?.error ?? limiter?.error();
        result = {
          ...initialRun,
          status: aborted ? "aborted" : errorMessage ? "failed" : "completed",
          completedAt: new Date().toISOString(),
          ...(text ? { result: text } : {}),
          ...(errorMessage ? { error: errorMessage } : {}),
        };
      } catch (error) {
        const text = runResultText(manager, runStart);
        result = {
          ...initialRun,
          status: stored.abortRequested || request.signal?.aborted ? "aborted" : "failed",
          completedAt: new Date().toISOString(),
          ...(text ? { result: text } : {}),
          ...(!stored.abortRequested && !request.signal?.aborted ? { error: error instanceof Error ? error.message : String(error) } : {}),
        };
      } finally {
        limiter?.restore();
        request.signal?.removeEventListener("abort", handleParentAbort);
      }
      if (limiter?.toolsWithheld()) result = { ...result, toolsWithheld: true };
      result = recordResult(manager, result);
      stored.run = result;
      request.onUpdate?.(result);
      getSubagentRuns().delete(stored.run.sessionId);
      dependencies.invalidateSessionList();
      return result;
    };
    const execute = async (): Promise<SubagentRunInfo> => {
      try {
        return await runToResult();
      } finally {
        if (dropSubagentRun(request.sessionId, stored)) dependencies.invalidateSessionList();
      }
    };
    const finishQueuedAbort = () => {
      if (stored.run.status !== "queued") return;
      try {
        const result = recordResult(manager, { ...initialRun, status: "aborted", completedAt: new Date().toISOString() });
        stored.run = result;
        request.onUpdate?.(result);
        getSubagentRuns().delete(stored.run.sessionId);
        dependencies.invalidateSessionList();
        resolveCompletion(result);
      } finally {
        // As in `start()`: the throw must not leave the run held (#1434).
        if (dropSubagentRun(request.sessionId, stored)) dependencies.invalidateSessionList();
      }
    };
    let queued: ReturnType<SubagentQueue<SubagentRunInfo>["enqueue"]>;
    try {
      queued = getSubagentQueue().enqueue(parentSessionId, readSubagentSettings().maxConcurrent, execute, (state) => {
        if (state === "queued") manager.appendCustomEntry(SUBAGENT_STATUS_TYPE, { version: 1, status: "queued" });
        stored.run = { ...stored.run, status: state };
        request.onUpdate?.(stored.run);
        dependencies.invalidateSessionList();
      }, finishQueuedAbort);
    } catch (error) {
      request.signal?.removeEventListener("abort", handleParentAbort);
      if (dropSubagentRun(request.sessionId, stored)) dependencies.invalidateSessionList();
      throw error;
    }
    stored.cancelQueued = queued.cancel;
    if (stored.abortRequested) queued.cancel();
    void queued.promise.then(resolveCompletion, (error) => {
      if (dropSubagentRun(request.sessionId, stored)) dependencies.invalidateSessionList();
      resolveCompletion({ ...initialRun, status: "failed", completedAt: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) });
    });
    return { run: stored.run, completion };
  }

  function beginDirectPrompt(sessionId: string, task: string): DirectSubagentPromptRun | undefined {
    // A live run already owns this child: the prompt joins it (steering, follow-up) and the
    // run's own completion records the result. One already stopped is settled here instead, or
    // the prompt now starting a turn would have no run of its own and the list would keep the
    // stopped run's status. A stop that handed its queue to the chat is how the next run arrives.
    const live = getSubagentRuns().get(sessionId);
    if (live) {
      if (live.abortRequested && live.settleStopped) live.settleStopped();
      else if (!live.abortRequested || !live.abortHandedOver) return undefined;
    }
    const wrapper = dependencies.getSession(sessionId);
    if (!wrapper?.isAlive()) return undefined;
    const manager = wrapper.inner.sessionManager;
    const existing = readSubagentRun(
      manager.getEntries() as unknown as SessionEntry[],
      sessionId,
      wrapper.sessionFile,
    );
    if (!existing) return undefined;

    const initialRun: SubagentRunInfo = {
      ...existing,
      ...(task.trim() ? { task } : {}),
      // From the parent's side nobody is waiting on this prompt: it was typed in the child's
      // own chat, so its result is collected or announced like any background run's.
      runInBackground: true,
      status: "running",
      completedAt: undefined,
      result: undefined,
      error: undefined,
      worktreeCleanupError: undefined,
      worktreeExists: undefined,
      stoppedBy: undefined,
      abortHandedOver: undefined,
      resumed: true,
    };
    let resolveCompletion!: (run: SubagentRunInfo) => void;
    const completion = new Promise<SubagentRunInfo>((resolve) => { resolveCompletion = resolve; });
    const stored: StoredSubagentExecution = { run: initialRun, completion, abortRequested: false };
    let settled = false;
    // One settlement per run: the run map moves on to the next prompt typed into this chat, and
    // the stopping run's own `finish()` arrives after that.
    const settle = (outcome: { aborted?: boolean; error?: string }): SubagentRunInfo => {
      if (settled) return stored.run;
      settled = true;
      const text = wrapper.inner.getLastAssistantText()?.trim();
      const stop = outcome.aborted || stored.abortRequested ? undefined : lastAssistantStop(manager);
      const aborted = Boolean(outcome.aborted || stored.abortRequested || stop?.aborted);
      const message = aborted ? undefined : stop?.error ?? outcome.error;
      // A stop that took the chat's queued messages back is not an end: the chat sends them as
      // the next run, which records its own result and tells the parent when it does.
      const handedOver = aborted && stored.abortHandedOver === true;
      const settledRun: SubagentRunInfo = {
        ...initialRun,
        status: aborted ? "aborted" : message ? "failed" : "completed",
        completedAt: new Date().toISOString(),
        ...(handedOver ? { abortHandedOver: true } : {}),
        ...(aborted && stored.stoppedByUser ? { stoppedBy: "user" as const } : {}),
        ...(text ? { result: text } : {}),
        ...(message ? { error: message } : {}),
      };
      const result = handedOver ? settledRun : recordResult(manager, settledRun);
      stored.run = result;
      // Only this run's own slot: a newer run of this child may already hold it.
      if (dropSubagentRun(sessionId, stored)) dependencies.invalidateSessionList();
      resolveCompletion(result);
      // The user chatted with the child directly, so its parent was not waiting on this run
      // and must be told when it settles. Recorded first: a slow parent must not hold the
      // child's status back.
      void notifyParent(result).catch((error) => {
        console.error(
          `[pi-web] failed to deliver subagent completion for ${sessionId}:`,
          error instanceof Error ? error.message : error,
        );
      });
      return result;
    };
    stored.settleStopped = () => { settle({ aborted: true }); };
    getSubagentRuns().set(sessionId, stored);
    manager.appendCustomEntry(SUBAGENT_STATUS_TYPE, { version: 1, status: "running" });
    dependencies.invalidateSessionList();

    return {
      run: initialRun,
      async finish(outcome) {
        return settle(outcome);
      },
    };
  }

  /**
   * An 8-character id is the tail of a UUIDv7 — the only part that differs between sessions — so it
   * resolves to the one subagent whose id ends in it. Only that form is shortened: a full id, and a
   * test's fake one, pass through untouched. Duplicates are refused rather than guessed between.
   */
  async function resolveSessionId(input: string): Promise<string> {
    const trimmed = input.trim();
    if (!isShortSessionId(trimmed)) return trimmed;
    const wanted = trimmed.toLowerCase();
    const matches = new Set<string>();
    for (const { run } of getSubagentRuns().values()) {
      if (shortSessionId(run.sessionId) === wanted) matches.add(run.sessionId);
    }
    for (const sessionId of await (dependencies.findSessionIdsByShortId?.(wanted) ?? [])) {
      // A subagent report is what carries the short form; a main session that happens to share the
      // tail is not what the model is asking about.
      if (await get(sessionId)) matches.add(sessionId);
    }
    const found = [...matches];
    // Nothing matched: the caller's own not-found answer names what the model typed.
    if (found.length <= 1) return found[0] ?? trimmed;
    throw new Error(`Subagent id "${wanted}" matches more than one run: ${found.join(", ")}. Use the full session id.`);
  }

  async function get(sessionId: string): Promise<SubagentRunInfo | null> {
    sessionId = await resolveSessionId(sessionId);
    const stored = getSubagentRuns().get(sessionId);
    if (stored) return stored.run;
    const wrapper = dependencies.getSession(sessionId);
    if (wrapper?.isAlive()) {
      const run = readSubagentRun(
        wrapper.inner.sessionManager.getEntries(),
        sessionId,
        wrapper.sessionFile,
      );
      if (run && wrapper.isRunning()) return { ...run, status: "running" };
      if (run) return settleOrphanedRun(run);
    }
    const sessionPath = await dependencies.resolveSessionPath(sessionId);
    if (!sessionPath) return null;
    const manager = SessionManager.open(sessionPath);
    const run = readSubagentRun(manager.getEntries(), sessionId, sessionPath);
    return run && settleOrphanedRun(run);
  }

  /**
   * Every subagent this parent delegated, newest activity first by the caller's ordering. The
   * session index is the only record that survives a restart; the live map covers a run dispatched
   * before the index refreshed, and its status wins over a file that still says queued or running.
   */
  async function list(parentSessionId: string): Promise<SubagentListEntry[]> {
    const rows = new Map<string, SubagentListEntry>();
    if (dependencies.listSessions) {
      let sessions: readonly SessionInfo[] = [];
      try {
        sessions = await dependencies.listSessions();
      } catch {
        // The live runs are still worth answering with when the catalogue cannot be read.
      }
      for (const session of sessions) {
        if (session.relation?.kind !== "subagent" || session.relation.parentSessionId !== parentSessionId) continue;
        rows.set(session.id, {
          sessionId: session.id,
          profile: session.relation.profile,
          status: session.relation.status,
          updatedAt: session.modified,
          description: session.relation.description,
        });
      }
    }
    for (const { run } of getSubagentRuns().values()) {
      if (run.parentSessionId !== parentSessionId) continue;
      rows.set(run.sessionId, {
        sessionId: run.sessionId,
        profile: run.profile,
        status: run.status,
        updatedAt: run.completedAt ?? run.createdAt,
        description: run.description,
      });
    }
    return [...rows.values()];
  }

  /** A live turn is the only thing a steer can join; a settled child continues through resume. */
  async function steerRefusal(sessionId: string): Promise<string> {
    const run = await get(sessionId);
    const short = shortSessionId(sessionId);
    if (!run) return `Subagent not found: ${short}`;
    return `Subagent ${short} is not running (${run.status}). Continue it with Agent: { resume: "${short}", prompt: "<instruction>", description: "<label>" }.`;
  }

  /**
   * How far a running run has come, for the session that started it only. Reading it changes
   * nothing: the result stays uncollected, so the completion report still arrives.
   */
  function getProgress(sessionId: string, parentSessionId: string): SubagentProgress | undefined {
    const stored = getSubagentRuns().get(sessionId);
    if (!stored?.progress || stored.run.status !== "running" || stored.run.parentSessionId !== parentSessionId) return undefined;
    return buildSubagentProgress({
      entries: stored.progress.manager.getEntries(),
      from: stored.progress.from,
      activeTools: dependencies.getSession(sessionId)?.getActiveTools?.() ?? [],
      elapsedMs: Date.now() - stored.progress.startedAt,
    });
  }

  async function steer(sessionId: string, message: string): Promise<void> {
    sessionId = await resolveSessionId(sessionId);
    const wrapper = dependencies.getSession(sessionId);
    if (!wrapper?.isAlive() || !wrapper.isRunning()) throw refusal(await steerRefusal(sessionId), 409);
    if (getSubagentRuns().get(sessionId)?.turnLimitReached) throw refusal("Subagent reached its turn limit and is stopping; resume it to continue", 409);
    if (!message.trim()) throw refusal("Steering message is required", 400);
    await wrapper.inner.steer(message.trim());
  }

  async function notifyParent(run: SubagentRunInfo): Promise<void> {
    // A stop that handed its queued messages to the child's next run is not an end: the child
    // goes on, so its parent hears nothing about this segment and nothing enters the pending
    // index. The report the next run writes is the one that reaches it.
    if (run.abortHandedOver) return;
    const pending = { sessionId: run.sessionId, parentSessionId: run.parentSessionId, completedAt: run.completedAt, since: Date.now() };
    const notifications = getParentNotifications();
    notifications.add(pending);
    try {
      await deliverParentNotification(run, {
        sent: () => notifications.delete(pending),
        // A send the parent refused handed nothing over, so the report is owed again until one
        // lands: the entry goes back, and a family in that window announces nothing.
        refused: () => { notifications.add(pending); },
      });
    } finally {
      notifications.delete(pending);
    }
  }

  /**
   * The parent collected this run's result: the mark stops a notification still on its way, and the
   * batch a settled run already queued loses its report. Both matter — the mark alone only decides
   * delivery that has not happened yet, while a parent that polls after the run settled would
   * otherwise read the same result twice, once as a tool result and once as its notification.
   */
  function markResultConsumed(run: SubagentRunInfo): void {
    recordResultConsumed(run);
    if (!run.completedAt) return;
    dependencies.settledReports?.withdraw(run.parentSessionId, "subagent", run.sessionId);
  }

  async function deliverParentNotification(run: SubagentRunInfo, handoff: SettledReportHandoff): Promise<void> {
    if (takeResultConsumed(run)) return;
    let parent = dependencies.getSession(run.parentSessionId);
    if (!parent?.isAlive()) {
      const sessionFile = await dependencies.resolveSessionPath(run.parentSessionId);
      if (!sessionFile) throw new Error(`Parent session not found: ${run.parentSessionId}`);
      parent = await dependencies.reopenSession(run.parentSessionId, sessionFile);
    }
    await parent.waitUntilReady();
    // A parent that has spent its turn budget cannot be handed work its run may not do: the
    // report waits for that run to end and reaches the parent as the turn pi starts for it, as
    // an idle parent's does, instead of buying a turn past the limit (#1727).
    while (parent.isAlive() && parent.isRunning() && getSubagentRuns().get(run.parentSessionId)?.turnsUsed) {
      await new Promise((resolve) => setTimeout(resolve, PARENT_IDLE_POLL_MS));
    }
    // Queued the moment the run settles, not held until the parent looks idle: a parent that runs
    // on for forty minutes delivered a burst of stale reports at the end of it. The one thing
    // still worth waiting for is a `get_result` in flight for *this* run, which is about
    // to give the parent the same text as a tool result; that wait is bounded by the call.
    await awaitSubagentResultCollection(run.sessionId, RESULT_COLLECTION_GRACE_MS);
    if (takeResultConsumed(run)) return;
    if (!parent.isAlive()) throw new Error(`Parent session is no longer available: ${run.parentSessionId}`);
    // The report joins the batch already in the parent's queue: several subagents finishing
    // together reach the model as one message, not one message each. A parent already running
    // stands for this result with its own turn, which is what the batch rides in on.
    if (!dependencies.settledReports) return;
    await dependencies.settledReports.deliver(run.parentSessionId, {
      kind: "subagent",
      id: run.sessionId,
      title: pendingTitleFrom(run.description || run.task),
      outcome: run.status,
      finishedAtMs: run.completedAt ? Date.parse(run.completedAt) : Date.now(),
      customType: "pi-web:subagent-notification",
      fetchHint: subagentFetchHint(shortSessionId(run.sessionId)),
      text: subagentNotificationText(run),
      details: subagentToolDetails(run),
    // pi marks its run active inside the send, before the delivery's promise settles
    // with that turn: from there the parent's own run stands for this result. A parent that is
    // not running only holds the batch in a queue nothing drains, so it stays owed either way.
    }, {
      sent: () => {
        if (parent.isRunning()) handoff.sent();
      },
      refused: handoff.refused,
    });
  }

  async function abort(sessionId: string): Promise<void> {
    sessionId = await resolveSessionId(sessionId);
    const wrapper = dependencies.getSession(sessionId);
    const stored = getSubagentRuns().get(sessionId);
    if (stored?.run.status === "queued") {
      stored.abortRequested = true;
      if (!stored.cancelQueued?.()) throw refusal("Subagent is no longer queued", 409);
      return;
    }
    // Still connecting its MCP servers: no run to stop yet, so the wait ends instead.
    if (stored?.mcpWait) {
      stored.abortRequested = true;
      stored.mcpWait.abort();
      return;
    }
    if (!wrapper?.isAlive() || !wrapper.isRunning()) throw refusal("Subagent is not running", 409);
    if (stored) stored.abortRequested = true;
    await wrapper.inner.abort();
  }

  /**
   * Stop typed in a child's own chat. The wrapper's `lastRunAborted` belongs to a send: the next
   * prompt typed there resets it before this run's `finish()` reads it, which recorded a stopped
   * run as `failed` with the stop's own error text. `handedOver` says that Stop took the
   * child's queued messages back, which its chat sends as the next run of the same work.
   */
  function markRunStopped(sessionId: string, handedOver: boolean): void {
    const stored = getSubagentRuns().get(sessionId);
    if (!stored) return;
    stored.abortRequested = true;
    stored.stoppedByUser = true;
    stored.abortHandedOver = handedOver;
  }

  function settleDirectTurn(sessionId: string, aborted: boolean): void {
    // A run in the map records its own result, and a settled run keeps its report.
    if (getSubagentRuns().has(sessionId)) return;
    const wrapper = dependencies.getSession(sessionId);
    if (!wrapper?.isAlive()) return;
    const manager = wrapper.inner.sessionManager;
    const run = readSubagentRun(manager.getEntries(), sessionId, wrapper.sessionFile);
    if (!run || (run.status !== "running" && run.status !== "queued")) return;
    const text = wrapper.inner.getLastAssistantText()?.trim();
    const stop = aborted ? undefined : lastAssistantStop(manager);
    recordResult(manager, {
      ...run,
      status: aborted || stop?.aborted ? "aborted" : stop?.error ? "failed" : "completed",
      completedAt: new Date().toISOString(),
      ...(text ? { result: text } : {}),
      ...(stop?.error ? { error: stop.error } : {}),
    });
    dependencies.invalidateSessionList();
  }

  return {
    // `abort` goes to the tools as well as to the routes: the parent that started a run can end one
    // it no longer wants, and does not need a report back telling it what it just did.
    extensionRuntime: { start, resume, get, list, steer, abort, notifyParent, markResultConsumed, resolveSessionId, getProgress },
    resolveSessionId,
    get,
    steer,
    abort,
    beginDirectPrompt,
    settleDirectTurn,
    markRunStopped,
  };
}
