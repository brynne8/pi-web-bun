import { createHash } from "node:crypto";
import { buildSessionProjection, convertToLlm, getLatestCompactionEntry,
  type InlineExtension, type SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import type { Message, Usage } from "@earendil-works/pi-ai";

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

function withPreviousSystemItems(payload: Record<string, unknown>, previous: unknown[] | null) {
  if (!previous || !Array.isArray(payload.input)) return payload;
  const built = leadingSystemItems(payload.input);
  if (!built) return payload;
  return { ...payload, input: [...previous, ...payload.input.slice(built.length)] };
}

function fileLists({ branchEntries, preparation }: SessionBeforeCompactEvent) {
  const { read, written, edited } = preparation.fileOps;
  const reads = new Set(read);
  const changes = new Set([...written, ...edited]);
  // pi carries native file lists forward but skips compactions marked fromHook.
  const last = getLatestCompactionEntry(branchEntries);
  const prior = last?.details as { readFiles?: string[]; modifiedFiles?: string[] } | undefined;
  if (last?.fromHook && prior) {
    for (const path of prior.readFiles ?? []) reads.add(path);
    for (const path of prior.modifiedFiles ?? []) changes.add(path);
  }
  const readFiles = [...reads].filter(path => !changes.has(path)).sort();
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

export function createCacheAwareCompactionExtension(): InlineExtension {
  return {
    name: "pi-web-cache-aware-compaction",
    hidden: true,
    factory: (pi) => {
      let request: { route: string; system: unknown[] | null; usage?: Usage } | undefined;
      pi.on("before_provider_request", ({ payload }, ctx) => {
        request = undefined;
        const model = ctx.model;
        const record = payload as Record<string, unknown>;
        if (!model || typeof payload !== "object" || payload === null || !Array.isArray(record.input) ||
            record.prompt_cache_key !== ctx.sessionManager.getSessionId() || record.store !== false ||
            record.previous_response_id || record.conversation || record.tool_choice) return;
        request = { route: digest([model.provider, model.id, model.baseUrl]),
          system: leadingSystemItems(record.input) };
      });
      pi.on("message_end", ({ message }) => {
        if (request && message.role === "assistant" && (message.stopReason === "stop" || message.stopReason === "toolUse")) {
          request.usage = message.usage;
        }
      });
      pi.on("session_before_compact", async (event, ctx) => {
        const prior = request;
        request = undefined;
        const { signal } = event;
        if (signal.aborted) return;
        try {
          const { model } = ctx;
          if (!model) return;
          const { firstKeptEntryId, tokensBefore, isSplitTurn } = event.preparation;
          const { entries } = buildSessionProjection(event.branchEntries);
          const cut = entries.findIndex(entry => entry.sourceEntry.id === firstKeptEntryId);
          const sliceEnd = cut > 0 ? cut : entries.length;
          const messages: Message[] = convertToLlm(entries.slice(0, sliceEnd).flatMap(entry => entry.messages));
          const usage = prior?.usage;
          const used = usage ? usage.input + usage.cacheRead + usage.cacheWrite : 0;
          const maxTokens = Math.max(1024, Math.min(16384, model.maxTokens,
            model.contextWindow - used - 512));
          const sections = isSplitTurn ? [...headings, ...splitHeadings] : headings;
          const files = fileLists(event);
          const sessionId = ctx.sessionManager.getSessionId();
          const sameRoute = prior?.route === digest([model.provider, model.id, model.baseUrl]);
          messages.push({ role: "user", content: instruction(sections, event.customInstructions), timestamp: Date.now() });
          // A standalone completion has no Agent loop, so no tool can execute.
          const answer = await ctx.modelRegistry.streamSimple(model, { messages }, {
            signal, sessionId, maxTokens, maxRetries: 0,
            reasoning: ctx.thinkingLevel === "off" ? undefined : ctx.thinkingLevel,
            onPayload(payload) {
              if (model.api !== "openai-responses") return undefined;
              const candidate = withPreviousSystemItems(payload as Record<string, unknown>,
                sameRoute ? prior?.system ?? null : null);
              return { ...candidate, tool_choice: "none" };
            },
          }).result();
          if (signal.aborted) return;
          const summary = answer.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n").trim().replaceAll("\r\n", "\n");
          if (answer.stopReason !== "stop" || answer.content.some(part => part.type === "toolCall") || !summary) {
            if (answer.usage.totalTokens) pi.appendUsage({ kind: "compaction-attempt", model: model.id,
              provider: model.provider, usage: answer.usage });
            throw new Error(`Compaction request failed: stopReason=${answer.stopReason}`
              + (answer.errorMessage ? `, error=${answer.errorMessage}` : "")
              + (answer.content.some(part => part.type === "toolCall") ? ", response contained a tool call" : "")
              + (!summary ? ", response contained no summary text" : ""));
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
