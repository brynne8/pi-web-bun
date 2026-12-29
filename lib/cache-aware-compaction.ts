import { buildSessionProjection, convertToLlm, getLatestCompactionEntry,
  type AgentSession, type InlineExtension, type SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";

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

function fileLists({ branchEntries, preparation }: SessionBeforeCompactEvent) {
  const { read, written, edited } = preparation.fileOps;
  // Native compaction skips fromHook details. Merge into the shared preparation so
  // the native path also sees our file lists when the request fails.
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

const CACHE_COMPACTION_NAME = "pi-web-cache-aware-compaction";

export function createCacheAwareCompactionExtension(getSession: () => AgentSession): InlineExtension {
  return {
    name: CACHE_COMPACTION_NAME,
    hidden: true,
    factory: (pi) => {
      let system: unknown[] | null = null;
      pi.on("before_provider_request", ({ payload }) => {
        system = leadingSystemItems((payload as Record<string, unknown>).input);
      });
      pi.on("session_before_compact", async (event, ctx) => {
        const { signal } = event;
        try {
          signal.throwIfAborted();
          const model = ctx.model;
          if (!model) throw new Error("Compaction requires a model");
          const session = getSession();
          const priorSystem = system;
          const files = fileLists(event);
          const { firstKeptEntryId, tokensBefore, isSplitTurn } = event.preparation;
          const { entries } = buildSessionProjection(event.branchEntries);
          const cut = entries.findIndex(entry => entry.sourceEntry.id === firstKeptEntryId);
          const messages = convertToLlm(entries.slice(0, cut < 0 ? entries.length : cut).flatMap(entry => entry.messages));
          if (session.settingsManager.getBlockImages()) {
            for (const message of messages) {
              if (Array.isArray(message.content)) {
                message.content = message.content.map(part => part.type === "image"
                  ? { type: "text" as const, text: "Image reading is disabled" } : part) as typeof message.content;
              }
            }
          }
          // pi-ai clamps this ceiling to the context actually being summarized.
          const maxTokens = Math.min(16384, model.maxTokens);
          const sections = isSplitTurn ? [...headings, ...splitHeadings] : headings;
          const sessionId = ctx.sessionManager.getSessionId();
          messages.push({ role: "user", content: instruction(sections, event.customInstructions), timestamp: Date.now() });
          // A standalone completion has no Agent loop, so no tool can execute.
          let verified = false;
          const answer = await ctx.modelRegistry.streamSimple(model, { systemPrompt: session.agent.state.systemPrompt, messages, tools: session.agent.state.tools }, {
            signal, sessionId, maxTokens, maxRetries: 0,
            reasoning: ctx.thinkingLevel === "off" ? undefined : ctx.thinkingLevel,
            async onPayload(payload) {
              let record = payload as Record<string, unknown>;
              record = (await session.agent.onPayload?.(record, model) ?? record) as Record<string, unknown>;
              const built = leadingSystemItems(record.input);
              if (priorSystem && built) {
                record = { ...record, input: [...priorSystem, ...(record.input as unknown[]).slice(built.length)] };
              }
              if (model.api === "openai-responses") record = { ...record, tool_choice: "none" };
              verified = true;
              return record;
            },
          }).result();
          const summary = answer.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n").trim().replaceAll("\r\n", "\n");
          const calledTool = answer.content.some(part => part.type === "toolCall");
          const usable = hasHandoff(summary);
          if (signal.aborted || !verified || answer.stopReason !== "stop" || calledTool || !usable) {
            if (answer.usage.totalTokens) pi.appendUsage({ kind: "compaction-attempt", model: model.id,
              provider: model.provider, usage: answer.usage });
            signal.throwIfAborted();
            throw new Error(`Compaction request failed: stopReason=${answer.stopReason}`
              + (answer.errorMessage ? `, error=${answer.errorMessage}` : "")
              + (calledTool ? ", response contained a tool call" : "")
              + (!usable ? ", missing handoff sections" : ""));
          }
          return { compaction: { summary: summary + files.suffix, firstKeptEntryId, tokensBefore,
            usage: answer.usage, details: files.details } };
        } catch (error) {
          console.error("[pi-web] cache-aware compaction failed:", error);
          return;
        }
      });
    },
  };
}
