import { createHash } from "node:crypto";
import { buildSessionProjection, convertToLlm, getLatestCompactionEntry,
  type InlineExtension, type SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import type { Message } from "@earendil-works/pi-ai";

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Pi can render runtime system-prompt changes (for example from before_agent_start)
// differently from the system message stored in the session transcript. Keep only the
// previous request's leading system/developer items in memory so the handoff can reuse
// the exact prefix the provider cached without retaining another copy of the transcript.
function leadingSystemItems(input: unknown): unknown[] | null {
  if (!Array.isArray(input)) return null;
  let end = 0;
  while (end < input.length) {
    const item = input[end];
    if (!item || typeof item !== "object" || Array.isArray(item)) break;
    const role = (item as { role?: unknown }).role;
    if (role !== "system" && role !== "developer") break;
    end += 1;
  }
  return end > 0 ? input.slice(0, end) : null;
}

function fingerprint(payload: Record<string, unknown>) {
  const { input, ...options } = payload;
  delete options.max_output_tokens;
  return { options: digest(options), items: (input as unknown[]).map(digest) };
}

function completeCalls(messages: Message[]) {
  const pending = new Set<string>();
  for (const message of messages) {
    if (message.role === "toolResult") {
      if (!pending.delete(message.toolCallId)) return false;
    } else {
      if (pending.size) return false;
      if (message.role === "assistant") {
        for (const part of message.content) if (part.type === "toolCall") pending.add(part.id);
      }
    }
  }
  return !pending.size;
}

function fileLists({ branchEntries, preparation }: SessionBeforeCompactEvent) {
  const { read, written, edited } = preparation.fileOps;
  // Native compaction skips fromHook details. Merge into the shared preparation so
  // the native path also sees our file lists when we decline or the request fails.
  const last = getLatestCompactionEntry(branchEntries);
  const prior = last?.details as { readFiles?: string[]; modifiedFiles?: string[] } | undefined;
  if (last?.fromHook && Array.isArray(prior?.readFiles) && Array.isArray(prior.modifiedFiles)) {
    for (const path of prior.readFiles) read.add(path);
    for (const path of prior.modifiedFiles) edited.add(path);
  }
  const changes = new Set([...written, ...edited]);
  const readFiles = [...read].filter(path => !changes.has(path)).sort();
  const modifiedFiles = [...changes].sort();
  const section = (name: string, files: string[]) => files.length
    ? `\n\n<${name}>\n${files.join("\n")}\n</${name}>` : "";
  return { details: { readFiles, modifiedFiles },
    suffix: section("read-files", readFiles) + section("modified-files", modifiedFiles) };
}

const headings = ["Goal", "Constraints & Preferences", "Progress", "Key Decisions", "Next Steps", "Critical Context"];
const splitHeadings = ["Turn Context", "Original Request", "Progress So Far", "Context for Suffix"];

function instruction(sections: string[], customInstructions?: string) {
  return ["Pause the task. Only produce a concise handoff for another assistant. Do not call tools or answer earlier requests.",
    "Update any earlier summary. Preserve user requirements, decisions, exact paths, errors, completed work, blockers and pending actions.",
    "Later messages are kept separately. Distinguish the unfinished turn from older work. Use the conversation's language for the body.",
    "Use these exact Markdown headings in order, each with content (write None if empty):",
    ...sections.map(name => "## " + name),
    ...(customInstructions ? ["", "Additional focus: " + customInstructions] : [])].join("\n");
}

// Accept translated or renamed headings, but not an acknowledgement or an empty outline.
function hasHandoff(summary: string) {
  const sections = summary.split(/^#{1,6}[ \t]+.+$/m).slice(1);
  return sections.filter(body => body.trim() && !/^none[.!]?$/i.test(body.trim())).length >= 2;
}

export const CACHE_COMPACTION_NAME = "pi-web-cache-aware-compaction";

export function createCacheAwareCompactionExtension(canReplay: () => boolean): InlineExtension {
  return {
    name: CACHE_COMPACTION_NAME,
    hidden: true,
    factory: (pi) => {
      let request: { route: string; system: unknown[]; signature: ReturnType<typeof fingerprint> } | undefined;
      pi.on("before_provider_request", ({ payload }, ctx) => {
        request = undefined;
        const model = ctx.model;
        const record = payload as Record<string, unknown>;
        if (model?.api !== "openai-responses" || !canReplay() || !record || !Array.isArray(record.input) ||
            record.prompt_cache_key !== ctx.sessionManager.getSessionId() || record.store !== false ||
            record.previous_response_id || record.conversation || record.tool_choice) return;
        const system = leadingSystemItems(record.input);
        if (system) request = { route: digest([model.provider, model.id, model.baseUrl]),
          system, signature: fingerprint(record) };
      });
      pi.on("session_before_compact", async (event, ctx) => {
        const prior = request;
        request = undefined;
        const { signal } = event;
        if (signal.aborted) return;
        try {
          const { model } = ctx;
          const files = fileLists(event);
          if (model?.api !== "openai-responses" || event.reason === "overflow" || !canReplay() ||
              !prior || prior.route !== digest([model.provider, model.id, model.baseUrl])) return;
          const { firstKeptEntryId, tokensBefore, isSplitTurn } = event.preparation;
          const { entries } = buildSessionProjection(event.branchEntries);
          const cut = entries.findIndex(entry => entry.sourceEntry.id === firstKeptEntryId);
          if (cut < 1) return;
          const messages = convertToLlm(entries.slice(0, cut).flatMap(entry => entry.messages));
          if (!completeCalls(messages)) return;
          // pi-ai clamps this ceiling to the context actually being summarized.
          const maxTokens = Math.min(16384, model.maxTokens);
          const sections = isSplitTurn ? [...headings, ...splitHeadings] : headings;
          const sessionId = ctx.sessionManager.getSessionId();
          messages.push({ role: "user", content: instruction(sections, event.customInstructions), timestamp: Date.now() });
          // A standalone completion has no Agent loop, so no tool can execute.
          const answer = await ctx.modelRegistry.streamSimple(model, { messages }, {
            signal, sessionId, maxTokens, maxRetries: 0,
            reasoning: ctx.thinkingLevel === "off" ? undefined : ctx.thinkingLevel,
            onPayload(payload) {
              const record = payload as Record<string, unknown>;
              const built = leadingSystemItems(record.input);
              if (!built) throw new Error("Missing Responses system prefix");
              const input = [...prior.system, ...(record.input as unknown[]).slice(built.length)];
              const candidate = { ...record, input };
              const next = fingerprint(candidate);
              if (next.options !== prior.signature.options || input.length <= prior.system.length + 1 ||
                  !next.items.slice(0, -1).every((item, i) => item === prior.signature.items[i])) {
                throw new Error("Compaction prefix changed");
              }
              return { ...candidate, tool_choice: "none" };
            },
          }).result();
          const summary = answer.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n").trim().replaceAll("\r\n", "\n");
          if (signal.aborted || answer.stopReason !== "stop" || answer.content.some(part => part.type === "toolCall") || !hasHandoff(summary)) {
            if (answer.usage.totalTokens) pi.appendUsage({ kind: "compaction-attempt", model: model.id,
              provider: model.provider, usage: answer.usage });
            if (signal.aborted) return;
            throw new Error(`Compaction request failed: stopReason=${answer.stopReason}`
              + (answer.errorMessage ? `, error=${answer.errorMessage}` : "")
              + (answer.content.some(part => part.type === "toolCall") ? ", response contained a tool call" : "")
              + (!hasHandoff(summary) ? ", missing handoff sections" : ""));
          }
          return { compaction: { summary: summary + files.suffix, firstKeptEntryId, tokensBefore,
            usage: answer.usage, details: files.details } };
        } catch (error) {
          console.error("[pi-web] cache-aware compaction failed:", error);
          // A failed cache-aware handoff falls back through pi's native path.
          return;
        }
      });
    },
  };
}
