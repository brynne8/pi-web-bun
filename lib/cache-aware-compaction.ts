import { createHash } from "node:crypto";
import { buildSessionProjection, convertToLlm, getLatestCompactionEntry,
  type InlineExtension, type SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import type { Message, Usage } from "@earendil-works/pi-ai";

const maxAgeMs = 120_000;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Compare actual Responses items, not session entry counts: one assistant can emit
// reasoning, text and several calls. Never retain a second copy of the transcript.
function fingerprint(payload: unknown, sessionId: string) {
  if (!payload || typeof payload !== "object") return;
  const { input, ...options } = payload as Record<string, unknown>;
  delete options.max_output_tokens; // The handoff has its own output budget.
  if (!Array.isArray(input) || options.prompt_cache_key !== sessionId || options.store !== false ||
      options.previous_response_id || options.conversation || options.tool_choice) return;
  return { options: digest(options), items: input.map(digest) };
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

function instruction(sections: string[]) {
  return ["Pause the task. Only produce a concise handoff for another assistant. Do not call tools or answer earlier requests.",
    "Update any earlier summary. Preserve user requirements, decisions, exact paths, errors, completed work, blockers and pending actions.",
    "Later messages are kept separately. Distinguish the unfinished turn from older work. Use the conversation's language for the body.",
    "Use these exact Markdown headings in order, each with content (write None if empty):",
    ...sections.map(name => "## " + name)].join("\n");
}

function useful(summary: string, sections: string[]) {
  const parts = summary.split(/^## /m);
  return sections.every((name, index) => {
    const body = parts[index + 1];
    return body?.startsWith(name + "\n") && body.slice(name.length).trim().length > 0;
  });
}

function warm(usage: Usage) {
  const total = usage.input + usage.cacheRead + usage.cacheWrite;
  return total >= 8192 && usage.cacheRead >= total * 0.9;
}

export function createCacheAwareCompactionExtension(compatible: () => boolean): InlineExtension {
  return {
    name: "pi-web-cache-aware-compaction",
    hidden: true,
    factory: (pi) => {
      let request: { signature: NonNullable<ReturnType<typeof fingerprint>>; route: string;
        sent: number; usage?: Usage } | undefined;
      let coldRoute: string | undefined;
      pi.on("before_provider_request", ({ payload }, ctx) => {
        request = undefined;
        const model = ctx.model;
        if (model?.api !== "openai-responses" || !compatible()) return;
        const route = digest([model.provider, model.id, model.baseUrl]);
        if (coldRoute === route || (model.cost.input > 0 && model.cost.cacheRead >= model.cost.input / 2)) return;
        const signature = fingerprint(payload, ctx.sessionManager.getSessionId());
        if (signature) request = { signature, route, sent: Date.now() };
      });
      pi.on("message_end", ({ message }) => {
        if (request && message.role === "assistant" && (message.stopReason === "stop" || message.stopReason === "toolUse")) {
          request.usage = message.usage;
        }
      });
      pi.on("session_before_compact", async (event, ctx) => {
        const prior = request;
        request = undefined;
        const { model } = ctx;
        const { signal, preparation } = event;
        if (event.reason !== "threshold" || event.customInstructions || signal.aborted || !compatible() ||
            model?.api !== "openai-responses" || !prior?.usage || !warm(prior.usage) ||
            Date.now() - prior.sent > maxAgeMs || prior.route !== digest([model.provider, model.id, model.baseUrl])) return;
        const { firstKeptEntryId, tokensBefore, isSplitTurn } = preparation;
        const { entries } = buildSessionProjection(event.branchEntries);
        const cut = entries.findIndex(entry => entry.sourceEntry.id === firstKeptEntryId);
        if (cut < 1) return;
        const messages = convertToLlm(entries.slice(0, cut).flatMap(entry => entry.messages));
        if (!completeCalls(messages)) return;
        const { input, cacheRead, cacheWrite } = prior.usage;
        // Even the entire previous input must leave space for the instruction and reply.
        const maxTokens = Math.min(16384, model.maxTokens, model.contextWindow - input - cacheRead - cacheWrite - 512);
        if (maxTokens < 4096) return;
        const sections = isSplitTurn ? [...headings, ...splitHeadings] : headings;
        const files = fileLists(event);
        const sessionId = ctx.sessionManager.getSessionId();
        messages.push({ role: "user", content: instruction(sections), timestamp: Date.now() });
        let verified = false;
        try {
          // A standalone completion has no Agent loop, so no tool can execute.
          const answer = await ctx.modelRegistry.streamSimple(model, { messages }, {
            signal, sessionId, maxTokens, maxRetries: 0,
            reasoning: ctx.thinkingLevel === "off" ? undefined : ctx.thinkingLevel,
            onPayload(payload) {
              const next = fingerprint(payload, sessionId);
              const previous = prior.signature;
              if (!next || next.options !== previous.options || next.items.length < 2 ||
                  !next.items.slice(0, -1).every((item, i) => item === previous.items[i])) {
                throw new Error("Compaction prefix changed");
              }
              verified = true;
              return { ...(payload as object), tool_choice: "none" };
            },
          }).result();
          const summary = answer.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n").trim().replaceAll("\r\n", "\n");
          if (verified && answer.usage.totalTokens && !warm(answer.usage)) coldRoute = prior.route;
          if (signal.aborted || !verified || answer.stopReason !== "stop" ||
              answer.content.some(part => part.type === "toolCall") || !useful(summary, sections)) {
            if (answer.usage.totalTokens) pi.appendUsage({ kind: "compaction-attempt", model: model.id,
              provider: model.provider, usage: answer.usage });
            return;
          }
          return { compaction: { summary: summary + files.suffix, firstKeptEntryId, tokensBefore,
            usage: answer.usage, details: files.details } };
        } catch {
          // No override: pi checks its abort signal before running its native fallback.
          return;
        }
      });
    },
  };
}
