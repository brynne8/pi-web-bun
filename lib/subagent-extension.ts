import { Type } from "typebox";
import {
  defineTool,
  type ExtensionContext,
  type InlineExtension,
  type LoadExtensionsResult,
  type ToolExposure,
} from "@earendil-works/pi-coding-agent";
import {
  SUBAGENT_NOTIFICATION_CUSTOM_TYPE,
  SUBAGENT_NOTIFICATION_PREFIX,
} from "./subagent-notification.ts";
import { DEFAULT_SUBAGENT_MAX_CONCURRENT } from "./subagent-settings.ts";
import {
  SUBAGENT_CONTROL_TOOL_NAMES,
  type SubagentListEntry,
  type SubagentProfile,
  type SubagentRunInfo,
} from "./subagents.ts";
import { subagentProgressText, type SubagentProgress } from "./subagent-progress.ts";
import { worktreeHasUncommittedFiles } from "./worktree.ts";
import { shortSessionId } from "./session-short-id.ts";

// The guard and its screen-side strip live in the client-safe module, so the chat view can take
// it off without importing the extension that writes it. Re-exported here because this is where
// the report is built.
export { SUBAGENT_NOTIFICATION_PREFIX, SUBAGENT_NOTIFICATION_CUSTOM_TYPE };

export const HOST_SUBAGENT_EXTENSION_NAME = "pi-web-subagents";
const HOST_SUBAGENT_EXTENSION_PATH = `<inline:${HOST_SUBAGENT_EXTENSION_NAME}>`;
const SUBAGENT_TOOL_NAMES = new Set<string>(SUBAGENT_CONTROL_TOOL_NAMES);
const LEGACY_SUBAGENT_PACKAGE_NAME = "pi-subagents";
const TERMINAL_SUBAGENT_STATUSES = new Set<SubagentRunInfo["status"]>(["completed", "failed", "aborted", "interrupted"]);
/** How long an abort waits for the run to write its terminal status before answering. */
const ABORT_SETTLE_WAIT_MS = 2_000;
const ABORT_SETTLE_POLL_MS = 50;

export const SUBAGENT_WAIT_TIMEOUT_MS = 30 * 60_000;
// Node timers overflow above a signed 32-bit millisecond delay.
const MAX_SUBAGENT_WAIT_SECONDS = Math.floor(2_147_483_647 / 1000);
export const waitTimeoutParameter = () => Type.Optional(Type.Integer({
  minimum: 1,
  maximum: MAX_SUBAGENT_WAIT_SECONDS,
  description: "Seconds to wait for completion. Default: 1800 (30 minutes). Use a longer budget for long tasks. Applies only to a foreground Agent or get_result with wait: true; expiry returns status without cancelling the child.",
}));

function waitTimeoutMs(seconds?: number): number {
  if (seconds === undefined) return SUBAGENT_WAIT_TIMEOUT_MS;
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_SUBAGENT_WAIT_SECONDS) {
    throw new Error(`wait_timeout must be an integer between 1 and ${MAX_SUBAGENT_WAIT_SECONDS} seconds`);
  }
  return seconds * 1000;
}

function pollDelay(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(new Error("Result wait aborted"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, 500);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Bound the caller's wait, not the child run. Abort only the local polling on exit. */
async function waitForSubagent<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T | undefined> {
  if (signal?.aborted) throw new Error("Result wait aborted");
  const polling = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(new Error("Result wait aborted"));
        signal?.addEventListener("abort", onAbort, { once: true });
      }),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), timeoutMs);
      }),
      operation(polling.signal),
    ]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
    polling.abort();
  }
}

const SUBAGENT_CANDIDATE_LIMIT = 10;

/**
 * Names the subagents this session has run when an id finds nothing, so a mistyped id can be
 * corrected from the error. They come from the details on the session's tool results.
 */
function withSubagentCandidates(text: string, sessionManager?: { getEntries?: () => unknown }): string {
  if (!text.startsWith("Subagent not found:")) return text;
  const entries = sessionManager?.getEntries?.();
  if (!Array.isArray(entries)) return text;
  const candidates = new Map<string, string>();
  for (let i = entries.length - 1; i >= 0 && candidates.size < SUBAGENT_CANDIDATE_LIMIT; i -= 1) {
    const entry = entries[i] as { type?: unknown; message?: { role?: unknown; details?: Partial<SubagentToolDetails> } };
    if (entry?.type !== "message" || entry.message?.role !== "toolResult") continue;
    const details = entry.message.details;
    if (details?.kind !== "pi-web-subagent" || !details.sessionId || candidates.has(details.sessionId)) continue;
    candidates.set(details.sessionId, details.description ?? "");
  }
  if (candidates.size === 0) return text;
  const list = [...candidates].map(([id, description]) => `- ${id}${description ? `: ${description}` : ""}`).join("\n");
  return `${text}\nThis session's latest subagents:\n${list}`;
}

function waitTimeoutText(run: SubagentRunInfo | undefined, sessionId: string, timeoutMs: number): string {
  const status = run ? subagentFinalText(run) : `Subagent ${sessionId}: status lookup is still pending.`;
  return `Wait budget exhausted (${timeoutMs / 1000} seconds). ${status} Only the wait ended; the subagent was not cancelled. Do not immediately repeat the same wait; continue independent work or return control to the user. Use a longer wait_timeout when planning a long task.`;
}
/**
 * The control tools are declared to the model and activated on registration like `direct` tools,
 * but pi never lets another tool call a `model-only` tool through `ctx.executeTool()`, so a
 * codemode script cannot start, collect, steer, or stop a subagent. A run started from a script
 * would record the nested call id (`<codemode call>/<n>`) as its `parentToolCallId`, which no
 * transcript entry carries, so the chat would lose the link to the child session.
 */
const SUBAGENT_TOOL_EXPOSURE = "model-only" satisfies ToolExposure;
const AGENT_TOOL_NAME = SUBAGENT_CONTROL_TOOL_NAMES[0];
/**
 * The delegation policy's opening rule, in a `<delegation>` block of its own appended to the
 * text of the run's system prompt — not the tool's `promptGuidelines`, which pi flattens into
 * its one `<rules>` list, and not a `sections` entry, which any extension's forced prompt
 * (`pi-l`'s) drops entirely. The block tags itself: pi wraps nothing around forced text. The
 * System panel reports a forced prompt (sessions.md); the rest is in subagents.md.
 */
const DELEGATION_INTRO = `\`${AGENT_TOOL_NAME}\` runs a whole task in a fresh session and returns only the result, so this conversation stays small. Delegate work worth a session of its own. Do the work yourself when a few tool calls finish it.`;

/** How to write the delegated task itself: what the parent has and wants, and nothing more. */
const DELEGATION_BRIEF_RULES = [
  "A subagent starts without this conversation, so put only what its task needs in the prompt.",
  "Write its `prompt` as what you have and what you want: the paths, facts and constraints it cannot infer, and the result you need.",
  "It reads the same harness prompt you do and plans its own steps, so restate no rule and prescribe no order. A one-line request takes a one-line prompt.",
  "When you hand over work already under way, restate in the prompt what is done and what remains.",
  "When the content to pass is long, write it to a file first, then name that file in the prompt.",
];

const DELEGATION_RULES = [
  // A child's report is a claim about the work, so the parent reads it before relying on it.
  "Check each delegated result before building on it.",
  "Split independent implementation across subagents; scopes may overlap, and an isolated run can use a worktree.",
  "Do not duplicate work already delegated.",
];

/** How many runs the session's queue lets through at once, stated beside the rule that splits work. */
function delegationConcurrencyRule(maxConcurrent: number): string {
  const runs = maxConcurrent === 1 ? "subagent run" : "subagent runs";
  return `At most ${maxConcurrent} ${runs} at a time in this session; a call beyond that waits in the queue and starts when one finishes.`;
}

/**
 * The policy block, with the enabled subagents the model can choose from (`[]` lists none) and
 * the session's concurrency limit.
 */
export function subagentDelegationBlock(
  profiles: readonly SubagentProfile[],
  maxConcurrent: number = DEFAULT_SUBAGENT_MAX_CONCURRENT,
): string {
  const available = profiles.filter((profile) => profile.enabled);
  const named = new Set(available.map((profile) => profile.name));
  const rules = [DELEGATION_INTRO, ...DELEGATION_BRIEF_RULES];
  if (named.has("explore")) {
    rules.push("Use `explore` only to map unfamiliar code or trace how a change ripples through code. Read known files, symbols, and call sites yourself. Never use `explore` subagent to diagnose and fix codebase issues.");
  }
  if (named.has("plan")) {
    rules.push("Use `plan` for a large, complex task whose steps need thought before work starts. Never use it for a change a few steps already describe, however many files it touches. Never set `run_in_background` for it, and never run it alongside the work it plans.");
  }
  rules.push(delegationConcurrencyRule(maxConcurrent));
  rules.push(...DELEGATION_RULES);
  const others = available.filter((profile) => profile.name !== "explore" && profile.name !== "plan");
  if (others.length > 0) {
    rules.push(`Other subagents: ${others.map((profile) => `\`${profile.name}\``).join(", ")}.`);
  }
  return ["<delegation>", ...rules.map((rule) => `- ${rule}`), "</delegation>"].join("\n");
}

export const SUBAGENT_DELEGATION_BLOCK = subagentDelegationBlock([]);

/**
 * The run's prompt with the delegation block appended. Reads `event.systemPrompt`, which renders
 * as the options stand when it is read, so text an earlier extension forced (`pi-l`) is carried
 * along, and a plugin forcing after us appends to the same text, so the block survives either
 * order; only an extension composing from `systemPromptOptions` rather than reading
 * `event.systemPrompt` drops it.
 */
export function withSubagentDelegationPrompt(
  prompt: string,
  profiles: readonly SubagentProfile[] = [],
  maxConcurrent: number = DEFAULT_SUBAGENT_MAX_CONCURRENT,
): string {
  return `${prompt}\n\n${subagentDelegationBlock(profiles, maxConcurrent)}`;
}

export interface SubagentToolDetails {
  kind: "pi-web-subagent";
  sessionId: string;
  profile: string;
  description: string;
  status: SubagentRunInfo["status"];
  /** Set on a delivered *notification* only: how the pending index recognizes it as read. */
  notificationId?: string;
  runInBackground: boolean;
  createdAt: string;
  completedAt?: string;
  error?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  worktreeCleanupError?: string;
}

export interface StartSubagentRequest {
  parentContext: ExtensionContext;
  parentToolCallId: string;
  profile: string;
  task: string;
  description: string;
  runInBackground?: boolean;
  model?: string;
  isolation?: "worktree";
  signal?: AbortSignal;
  onUpdate?: (run: SubagentRunInfo) => void;
}

export interface ResumeSubagentRequest {
  parentContext: ExtensionContext;
  parentToolCallId: string;
  sessionId: string;
  task: string;
  description: string;
  runInBackground?: boolean;
  signal?: AbortSignal;
  onUpdate?: (run: SubagentRunInfo) => void;
}

export interface SubagentExecution {
  run: SubagentRunInfo;
  completion: Promise<SubagentRunInfo>;
}

export interface SubagentExtensionRuntime {
  start(request: StartSubagentRequest): Promise<SubagentExecution>;
  resume(request: ResumeSubagentRequest): Promise<SubagentExecution>;
  get(sessionId: string): Promise<SubagentRunInfo | null>;
  /**
   * The full id for the 8-character form a report shows; anything else is returned as given, and an
   * ambiguous short id throws. Optional so a fake runtime in a test still runs.
   */
  resolveSessionId?(sessionId: string): Promise<string>;
  /** Every subagent this parent delegated, from the session index and the live run map. */
  list(parentSessionId: string): Promise<SubagentListEntry[]>;
  steer(sessionId: string, message: string): Promise<void>;
  /**
   * End a run the parent no longer wants: it takes the queued run out of the queue, ends the wait
   * for a run still connecting its MCP servers, and aborts a running one. Throws when the session
   * is neither queued nor running.
   */
  abort(sessionId: string): Promise<void>;
  notifyParent(run: SubagentRunInfo): Promise<void>;
  markResultConsumed(run: SubagentRunInfo): void;
  /**
   * Mark a `get_result` call for `sessionId` as in flight and return the fn that ends it.
   * Optional so a fake runtime without it still runs; nothing is suppressed for it then.
   */
  beginResultCollection?(sessionId: string): () => void;
  /**
   * How far a running run has come; undefined for a session that did not start it. Optional so a
   * fake runtime without it still runs; a running run then answers with its status alone.
   */
  getProgress?(sessionId: string, parentSessionId: string): SubagentProgress | undefined;
}

export type SubagentProfileProvider = () => readonly SubagentProfile[];
export type SubagentEnabledProvider = () => boolean;

function agentTypeDescription(profiles: readonly SubagentProfile[]): string {
  const available = profiles.filter((profile) => profile.enabled);
  if (available.length === 0) return "No subagent profiles are currently enabled.";
  return available.map((profile) => {
    const details = [`Tools: ${profile.tools.length > 0 ? profile.tools.join(", ") : "none"}`];
    if (profile.model) details.push(`Model: ${profile.model}`);
    if (profile.thinking) details.push(`Thinking: ${profile.thinking}`);
    return `- ${profile.name}: ${profile.description} (${details.join("; ")})`;
  }).join("\n");
}

export function subagentToolDetails(run: SubagentRunInfo): SubagentToolDetails {
  return {
    kind: "pi-web-subagent",
    sessionId: run.sessionId,
    profile: run.profile,
    description: run.description,
    status: run.status,
    runInBackground: run.runInBackground,
    createdAt: run.createdAt,
    ...(run.completedAt ? { completedAt: run.completedAt } : {}),
    ...(run.error ? { error: run.error } : {}),
    ...(run.worktreePath ? { worktreePath: run.worktreePath } : {}),
    ...(run.worktreeBranch ? { worktreeBranch: run.worktreeBranch } : {}),
    ...(run.worktreeCleanupError ? { worktreeCleanupError: run.worktreeCleanupError } : {}),
  };
}

/**
 * Where an isolated run's worktree is, as its result was recorded: the model reads only `content`,
 * never `details` (#1202). Git keeps the branch, with any commits, when it removes the checkout,
 * and refuses to remove one that still has changes. Only this run's own refusal gives a reason, and
 * never in git's words, which end in "use --force to delete it". A result recorded without
 * `worktreeExists` (before #1202) says nothing.
 */
function worktreeOutcomeText(run: SubagentRunInfo): string | undefined {
  if (!run.worktreePath || !run.worktreeBranch || run.worktreeExists === undefined) return undefined;
  if (!run.worktreeExists) return `Its worktree was removed; branch ${run.worktreeBranch} keeps any commits it made.`;
  return run.worktreeCleanupError && worktreeHasUncommittedFiles(run.worktreeCleanupError)
    ? `Its worktree was kept at ${run.worktreePath} (branch ${run.worktreeBranch}) because it still has uncommitted or untracked files.`
    : `Its worktree is still at ${run.worktreePath} (branch ${run.worktreeBranch}).`;
}

export function subagentFinalText(run: SubagentRunInfo): string {
  // The report names the run by the 8 characters that tell it apart from every other session; the
  // model only sees `content`, never `details`, so this is the id it copies into `resume` and
  // `get_result`. A full UUIDv7 shares its head with every session started around it.
  const id = shortSessionId(run.sessionId);
  if (run.status === "queued" || run.status === "starting" || run.status === "running") {
    return `Subagent ${id} is ${run.status}.`;
  }
  // The worktree line follows the status, before the subagent's own words.
  const worktree = worktreeOutcomeText(run);
  const withWorktree = (status: string) => worktree ? `${status}\n\n${worktree}` : status;
  if (run.status === "completed") {
    const result = run.result?.trim();
    return result
      ? `${withWorktree(`Subagent ${id} completed.`)}\n\n${result}`
      : withWorktree(`Subagent ${id} completed without text output.`);
  }
  if (run.status === "aborted") {
    // A stop from the child's own chat is the user's decision, and a model told only "stopped"
    // resumes the child or starts another one for the same task. Both are the wrong answer.
    return withWorktree(run.stoppedBy === "user"
      ? `Subagent ${id} was stopped by the user in its own chat. The user must have found a problem with it, so do not resume it and do not start another subagent for the same task; wait for the user's direction.`
      : `Subagent ${id} was stopped.`);
  }
  if (run.status === "interrupted") return `Subagent ${id} was interrupted before completion.`;
  const failure = withWorktree(`Subagent ${id} failed: ${run.error ?? "Unknown error"}`);
  // A failed run's text is every answer it gave before the failure, then whatever its last message
  // got out. The answers can be a finished report, written before a turn limit, a provider error on
  // a steer's turn or a failed compaction ended the run; only the last message can be cut off. So
  // the label says when the text was written, not that it is partial (#1854).
  const output = run.result?.trim();
  return output ? `${failure}\n\nOutput before the failure:\n\n${output}` : failure;
}

/**
 * Background completions reach the parent session as a `custom` message, and pi's `convertToLlm`
 * maps every custom message onto the `user` role with its content verbatim. Without an explicit
 * marker a compaction pass reads the subagent's report as user intent and writes it into the
 * summary's Goal / Constraints sections (#875). Prefixing in code rather than through the
 * subagent's prompt keeps the marker from being dropped by the model.
 */
export function subagentNotificationText(run: SubagentRunInfo): string {
  const text = subagentFinalText(run);
  if (!run.resumed) return `${SUBAGENT_NOTIFICATION_PREFIX}${text}`;
  // `resume` reuses the session ID, so without this line a resumed run's report reads exactly like
  // the earlier run's, and the parent cannot tell a new result from a repeat of one it handled (#985).
  return `${SUBAGENT_NOTIFICATION_PREFIX}This report is from a resumed run of subagent ${shortSessionId(run.sessionId)}; it supersedes any earlier report from the same subagent.\n\n${text}`;
}

/**
 * The run as an abort leaves it, or `null` when it is still unwinding after the wait (or gone).
 * The stop call needs the terminal run: it is what marks the run's completion as already held, so
 * a subagent the parent killed does not also report back that it was stopped.
 */
async function waitForSettledRun(
  runtime: SubagentExtensionRuntime,
  sessionId: string,
): Promise<SubagentRunInfo | null> {
  const deadline = Date.now() + ABORT_SETTLE_WAIT_MS;
  for (;;) {
    const run = await runtime.get(sessionId);
    if (!run || TERMINAL_SUBAGENT_STATUSES.has(run.status)) return run;
    if (Date.now() >= deadline) return null;
    await new Promise<void>((resolve) => setTimeout(resolve, ABORT_SETTLE_POLL_MS));
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The full id behind an `agent_id` the model passed: the 8-character form its report showed, or the
 * full id. Resolution lives in the runtime so its run map and the session files stay keyed as before.
 */
async function resolveAgentId(runtime: SubagentExtensionRuntime, input: string): Promise<string> {
  return runtime.resolveSessionId ? runtime.resolveSessionId(input) : input;
}

/** The way back to a run's transcript, named in every answer that leaves one behind. */
function subagentTranscriptBackText(sessionId: string): string {
  return `What it got to stays in its session: read it with get_result("${shortSessionId(sessionId)}"), or continue it with Agent's \`resume\`.`;
}

/** The answer for a run that had nothing left to stop. */
function subagentNothingToStopText(run: SubagentRunInfo): string {
  return `Subagent ${shortSessionId(run.sessionId)} already ${run.status}; nothing to stop. ${subagentTranscriptBackText(run.sessionId)}`;
}

/** What a stop answers with, naming the way back to the transcript it left behind. */
function subagentStopText(run: SubagentRunInfo): string {
  const back = subagentTranscriptBackText(run.sessionId);
  const id = shortSessionId(run.sessionId);
  // The run ended on its own terms while the stop was landing, so report what it is instead of
  // claiming the stop did it.
  if (TERMINAL_SUBAGENT_STATUSES.has(run.status)) {
    return run.status === "aborted"
      ? `Subagent ${id} stopped. ${back}`
      : subagentFinalText(run);
  }
  return `Stop requested for subagent ${id}; it is still unwinding. ${back}`;
}

export interface SubagentResultRequest {
  /** The id the model passed: the 8-character form a report shows, or the full session id. */
  id: string;
  /** Wait for the run to settle; the user has to have asked for it. */
  wait?: boolean;
  /** The wait budget in seconds; validated before the first lookup. */
  waitTimeoutSeconds?: number;
  signal?: AbortSignal;
  /** The parent's own entries, for naming the subagents a mistyped id could have meant. */
  sessionManager?: { getEntries?: () => unknown; getSessionId?: () => string | undefined };
}

export interface SubagentResultAnswer {
  text: string;
  details?: unknown;
  isError?: boolean;
}

/**
 * One settled run's report for `get_result`, whose extension registers the tool whether this
 * switch is on or not. Fetching is seeing: the run is marked collected, so its notification is
 * not delivered as well.
 */
export async function lookupSubagentResult(
  runtime: SubagentExtensionRuntime,
  request: SubagentResultRequest,
): Promise<SubagentResultAnswer> {
  let agentId: string;
  try {
    agentId = await resolveAgentId(runtime, request.id);
  } catch (error) {
    return { text: errorMessage(error), isError: true };
  }
  const endCollection = runtime.beginResultCollection?.(agentId);
  try {
    let run: SubagentRunInfo | null | undefined;
    if (request.wait) {
      // The budget is validated before the first lookup, so an invalid one costs no read and
      // starts nothing.
      const timeoutMs = waitTimeoutMs(request.waitTimeoutSeconds);
      // The last status a lookup answered with, never one invented for a lookup that has not
      // answered yet.
      let lastSeen: SubagentRunInfo | null | undefined;
      const settled = await waitForSubagent(async (pollSignal) => {
        for (;;) {
          const found = await runtime.get(agentId);
          pollSignal.throwIfAborted();
          lastSeen = found;
          if (!found || TERMINAL_SUBAGENT_STATUSES.has(found.status)) return found;
          await pollDelay(pollSignal);
        }
      }, timeoutMs, request.signal);
      if (settled === undefined) {
        return {
          text: waitTimeoutText(lastSeen ?? undefined, agentId, timeoutMs),
          details: lastSeen ? subagentToolDetails(lastSeen) : undefined,
        };
      }
      run = settled;
    } else {
      run = await runtime.get(agentId);
    }
    if (!run) {
      return { text: withSubagentCandidates(`Subagent not found: ${request.id}`, request.sessionManager), isError: true };
    }
    // A subagent of this session that is still running answers with how far it has come,
    // in place of a bare status. Reading it collects nothing: the report still arrives on
    // its own, so this is the one answer that never marks the run collected.
    if (run.status === "running") {
      const callerId = request.sessionManager?.getSessionId?.();
      const progress = callerId ? runtime.getProgress?.(run.sessionId, callerId) : undefined;
      if (progress) return { text: subagentProgressText(run, progress), details: subagentToolDetails(run) };
    }
    // The parent now holds this result, so the completion notification must not deliver the same
    // text again and wake a duplicate turn — a foreground run whose wait expired reports on its
    // own as well, so every terminal run is marked.
    if (TERMINAL_SUBAGENT_STATUSES.has(run.status)) runtime.markResultConsumed(run);
    return {
      text: subagentFinalText(run),
      details: subagentToolDetails(run),
      ...(run.status === "failed" ? { isError: true } : {}),
    };
  } finally {
    endCollection?.();
  }
}

const DEFAULT_SUBAGENT_TYPE = "general-purpose";

function enabledProfileNames(getProfiles: SubagentProfileProvider): string[] {
  return getProfiles().filter((profile) => profile.enabled).map((profile) => profile.name);
}

function availableTypesText(names: readonly string[]): string {
  return names.length > 0 ? names.join(", ") : "none";
}

function defaultSubagentType(names: readonly string[]): string | undefined {
  return names.find((name) => name.toLowerCase() === DEFAULT_SUBAGENT_TYPE);
}

/**
 * The type a new subagent starts with. The default is read again here, not taken from the tool
 * description: Settings can switch general-purpose on or off while the session stays open.
 */
function newSubagentProfile(requested: string | undefined, getProfiles: SubagentProfileProvider): string {
  const named = requested?.trim();
  if (named) return named;
  const names = enabledProfileNames(getProfiles);
  const profile = defaultSubagentType(names);
  if (!profile) throw new Error(`subagent_type is required: ${DEFAULT_SUBAGENT_TYPE} is not enabled. Available types: ${availableTypesText(names)}.`);
  return profile;
}

export function createSubagentExtension(
  runtime: SubagentExtensionRuntime,
  getProfiles: SubagentProfileProvider,
  isEnabled: SubagentEnabledProvider = () => true,
  getMaxConcurrent: () => number = () => DEFAULT_SUBAGENT_MAX_CONCURRENT,
): InlineExtension {
  return {
    name: HOST_SUBAGENT_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      if (!isEnabled()) return;
      const profiles = getProfiles().filter((profile) => profile.enabled);
      const profileNames = profiles.map((profile) => profile.name);
      // The default is general-purpose only while that profile is enabled. Once it is switched off,
      // an omitted type would name a profile the call cannot start, so a new subagent must name one
      // (#1833). The schema keeps the key optional because a `resume` call omits it.
      const defaultType = defaultSubagentType(profileNames);
      const subagentTypeDescription = `Configured agent profile. Available types: ${availableTypesText(profileNames)}. ${
        defaultType ? `Default: ${defaultType}.` : "Required for a new subagent."
      }`;
      pi.registerTool(defineTool({
        name: "Agent",
        label: "Agent",
        description: `Delegate a task to a configured subagent: a full Pi session whose profile decides its tools. Use background mode for work that can run while you continue, foreground mode when you need the result now. A foreground wait defaults to 30 minutes; set wait_timeout (seconds) for a longer budget, and an exhausted one leaves the child running, its report arriving on its own.\n\nAvailable agent types:\n${agentTypeDescription(profiles)}`,
        promptSnippet: "Delegate a task to an inspectable subagent session. Read the delegation section of the system prompt for which subagent to pick and when.",
        exposure: SUBAGENT_TOOL_EXPOSURE,
        executionMode: "parallel",
        // Only the parameters a model can choose from the information this tool gives it. A profile
        // decides `thinking`, `max_turns` and `inherit_context`, and there is no `input_files`: a
        // per-call list inlined whole files into the delegated task even though the child already
        // has `read` and `bash`, which filled the child's context and pushed a freshly opened
        // subagent straight into compaction. pi's validator allows keys the schema does not name, so
        // a call written against the old schema still validates and the extra key is ignored.
        parameters: Type.Object({
          subagent_type: Type.Optional(Type.String({ description: subagentTypeDescription })),
          prompt: Type.String({ description: "Pass the user's request on faithfully: add no scope, no interpretation of your own, and no requirement they did not state. Say what you have and what you want." }),
          resume: Type.Optional(Type.String({ description: "Existing subagent: its 8-character id, as its report shows it (the full session id also works). Continues with its current profile, model, thinking, and context. Omit new-session options." })),
          description: Type.String({ description: "Short activity label shown in the UI." }),
          run_in_background: Type.Optional(Type.Boolean({ description: "Return immediately and notify this session when complete; this is the default. Set false to wait in the foreground, within wait_timeout. `explore` and `plan` should always run in the foreground." })),
          wait_timeout: waitTimeoutParameter(),
          model: Type.Optional(Type.String({ description: 'Optional provider/modelId override. Append ":<level>" (off, minimal, low, medium, high, xhigh, max) to also set the thinking level for this run, e.g. "provider/model:high".' })),
          isolation: Type.Optional(Type.Boolean({ description: "Set true to run the subagent in an isolated git worktree; false or omitted runs it in this checkout." })),
        }),
        async execute(toolCallId, params, signal, onUpdate, ctx) {
          // Runtime cancellation follows this signal only while the Agent call is attached.
          // A later parent Stop must not cancel a child whose foreground wait already expired.
          const childAbort = new AbortController();
          const onParentAbort = () => childAbort.abort();
          if (signal?.aborted) childAbort.abort();
          else signal?.addEventListener("abort", onParentAbort, { once: true });
          let attached = true;
          let latestRun: SubagentRunInfo | undefined;
          const update = (run: SubagentRunInfo) => {
            latestRun = run;
            if (attached) onUpdate?.({
              content: [{ type: "text", text: `${run.profile}: ${run.description} (${run.status})` }],
              details: subagentToolDetails(run),
            });
          };
          const notifyOnCompletion = (execution: SubagentExecution) => {
            void execution.completion
              .then((run) => runtime.notifyParent(run))
              .catch((error) => {
                console.error(
                  "[pi-web] failed to deliver subagent completion:",
                  error instanceof Error ? error.message : error,
                );
              });
          };
          try {
            const timeoutMs = waitTimeoutMs(params.wait_timeout);
            const resume = params.resume?.trim();
            if (resume) {
              const creationOptions = [
                params.model?.trim() && "model",
                params.isolation === true && "isolation",
              ].filter(Boolean);
              if (creationOptions.length > 0) {
                throw new Error(`${creationOptions.join(", ")} only apply to new subagents. Omit them to resume the existing session, or start a new subagent.`);
              }
            }
            const execution = resume
              ? await runtime.resume({
                  parentContext: ctx,
                  parentToolCallId: toolCallId,
                  sessionId: await resolveAgentId(runtime, resume),
                  task: params.prompt,
                  description: params.description,
                  ...(params.run_in_background !== undefined ? { runInBackground: params.run_in_background } : {}),
                  signal: childAbort.signal,
                  onUpdate: update,
                })
              : await runtime.start({
              parentContext: ctx,
              parentToolCallId: toolCallId,
              profile: newSubagentProfile(params.subagent_type, getProfiles),
              task: params.prompt,
              description: params.description,
              ...(params.run_in_background !== undefined ? { runInBackground: params.run_in_background } : {}),
              ...(params.model ? { model: params.model } : {}),
              ...(params.isolation === true ? { isolation: "worktree" as const } : {}),
              signal: childAbort.signal,
              onUpdate: update,
                });

            if (execution.run.runInBackground) {
              notifyOnCompletion(execution);
              return {
                content: [{ type: "text", text: `Subagent started in background. Session ID: ${shortSessionId(execution.run.sessionId)}. Its report arrives on its own when it finishes — do not poll it, call get_result for it, or wait on it. Do other work that does not need it if you have any; if you have none, stop — no output, no tools — until it arrives. Stopping does not cancel the subagent.` }],
                details: subagentToolDetails(execution.run),
              };
            }

            const run = await waitForSubagent(() => execution.completion, timeoutMs, signal);
            if (!run) {
              notifyOnCompletion(execution);
              return {
                content: [{ type: "text", text: `${waitTimeoutText(latestRun ?? execution.run, shortSessionId(execution.run.sessionId), timeoutMs)} Its completion report will arrive automatically.` }],
                details: subagentToolDetails(latestRun ?? execution.run),
              };
            }
            return {
              content: [{ type: "text", text: subagentFinalText(run) }],
              details: subagentToolDetails(run),
              ...(run.status === "failed" ? { isError: true } : {}),
            };
          } catch (error) {
            return {
              content: [{ type: "text", text: withSubagentCandidates(errorMessage(error), ctx?.sessionManager) }],
              details: undefined,
              isError: true,
            };
          } finally {
            attached = false;
            signal?.removeEventListener("abort", onParentAbort);
          }
        },
      }));

      pi.registerTool(defineTool({
        name: "steer_subagent",
        label: "Steer agent",
        description: "Send a steering message to a currently running subagent session.",
        exposure: SUBAGENT_TOOL_EXPOSURE,
        parameters: Type.Object({
          agent_id: Type.String({ description: "The subagent's 8-character id, as its report shows it (the full session id also works)." }),
          message: Type.String({ description: "Instruction to inject after the current tool execution." }),
        }),
        async execute(_toolCallId, params) {
          try {
            const agentId = await resolveAgentId(runtime, params.agent_id);
            await runtime.steer(agentId, params.message);
            return { content: [{ type: "text", text: `Steering message sent to ${shortSessionId(agentId)}.` }], details: undefined };
          } catch (error) {
            return { content: [{ type: "text", text: errorMessage(error) }], details: undefined, isError: true };
          }
        },
      }));

      pi.registerTool(defineTool({
        name: "abort_subagent",
        label: "Stop agent",
        description: "Stop a subagent session that is running, queued, or still connecting its servers. Its transcript stays, so it can be read afterwards or continued with `Agent`'s `resume`.",
        exposure: SUBAGENT_TOOL_EXPOSURE,
        parameters: Type.Object({
          agent_id: Type.String({ description: "The subagent's 8-character id, as its report shows it (the full session id also works)." }),
        }),
        async execute(_toolCallId, params) {
          const input = params.agent_id.trim();
          if (!input) {
            return { content: [{ type: "text", text: "Subagent session ID is required" }], details: undefined, isError: true };
          }
          let agentId: string;
          try {
            agentId = await resolveAgentId(runtime, input);
          } catch (error) {
            return { content: [{ type: "text", text: errorMessage(error) }], details: undefined, isError: true };
          }
          const before = await runtime.get(agentId);
          if (!before) {
            return { content: [{ type: "text", text: `Subagent not found: ${input}` }], details: undefined, isError: true };
          }
          if (TERMINAL_SUBAGENT_STATUSES.has(before.status)) {
            return {
              content: [{ type: "text", text: subagentNothingToStopText(before) }],
              details: subagentToolDetails(before),
            };
          }
          // A run the parent stops itself has no reason to report back, so this call holds its
          // completion the way an in-flight `get_result` does and takes the settled run as
          // its own result: the notification then finds the parent already holding the outcome.
          const endCollection = runtime.beginResultCollection?.(agentId);
          try {
            await runtime.abort(agentId);
            const settled = await waitForSettledRun(runtime, agentId);
            const run = settled ?? before;
            // The parent holds the outcome whatever the run was dispatched as. A foreground run
            // used to be unable to notify, which is why this guard named background runs only; a
            // wait that expires hands one the notifying path (Agent keeps its completion report
            // coming, #1448), and this call's own answer is the result it was waiting for.
            if (settled) runtime.markResultConsumed(settled);
            return {
              content: [{ type: "text", text: subagentStopText(run) }],
              details: subagentToolDetails(run),
            };
          } catch (error) {
            // A run that settles between the check above and the abort is not a failure to stop.
            const run = await runtime.get(agentId).catch(() => null);
            if (run && TERMINAL_SUBAGENT_STATUSES.has(run.status)) {
              return {
                content: [{ type: "text", text: subagentNothingToStopText(run) }],
                details: subagentToolDetails(run),
              };
            }
            return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], details: undefined, isError: true };
          } finally {
            endCollection?.();
          }
        },
      }));

      // The delegation policy and the profiles it can pick ride on every run's prompt; see
      // subagentDelegationBlock().
      pi.on?.("before_agent_start", (event) => {
        return { systemPrompt: withSubagentDelegationPrompt(event.systemPrompt, profiles, getMaxConcurrent()) };
      });
    },
  };
}

/** Keep Pi Web's integrated implementation when the legacy package is loaded. */
export function preferPiWebSubagentExtension(base: LoadExtensionsResult): LoadExtensionsResult {
  const host = base.extensions.find((extension) => extension.path === HOST_SUBAGENT_EXTENSION_PATH);
  if (!host?.tools.has("Agent")) return base;
  const legacyPaths = new Set(base.extensions
    .filter((extension) => extension.path !== HOST_SUBAGENT_EXTENSION_PATH)
    .filter((extension) => {
      const source = extension.sourceInfo?.source ?? "";
      const sourcePackage = source.replace(/^npm:/, "").split("@")[0];
      const pathSegments = extension.path.replaceAll("\\", "/").split("/");
      return sourcePackage === LEGACY_SUBAGENT_PACKAGE_NAME
        || pathSegments.some((segment) => segment === LEGACY_SUBAGENT_PACKAGE_NAME);
    })
    .filter((extension) => [...SUBAGENT_TOOL_NAMES].some((name) => extension.tools.has(name)))
    .map((extension) => extension.path));
  if (legacyPaths.size === 0) return base;
  return {
    ...base,
    extensions: base.extensions.filter((extension) => !legacyPaths.has(extension.path)),
    errors: base.errors.filter((error) => {
      if (legacyPaths.has(error.path)) return false;
      if (error.path !== HOST_SUBAGENT_EXTENSION_PATH) return true;
      return ![...legacyPaths].some((legacyPath) =>
        [...SUBAGENT_TOOL_NAMES].some((name) =>
          error.error === `Tool "${name}" conflicts with ${legacyPath}`
        )
      );
    }),
  };
}
