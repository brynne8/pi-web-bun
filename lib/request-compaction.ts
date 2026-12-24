import { convertToLlm, shouldCompact, type AgentSession } from "@earendil-works/pi-coding-agent";
import { estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";

function estimateInput(session: AgentSession, messages: Parameters<typeof convertToLlm>[0]): number {
  const usage = session.getContextUsage()?.tokens ?? 0;
  const estimated = convertToLlm(messages).reduce((total, message) => total + estimateMessageTokens(message), 0);
  return Math.max(usage, estimated);
}

export function installRequestCompaction(session: AgentSession): void {
  const { agent } = session;
  const prepare = agent.prepareRequest;
  // pi 1.10 checks before the starting prompt is appended. Manual compact() would abort this run.
  const sdk = session as unknown as {
    _runAutoCompaction(reason: "threshold" | "overflow", willRetry: boolean): Promise<boolean>;
  };
  const compact = sdk._runAutoCompaction.bind(session);
  let attempted = false;
  sdk._runAutoCompaction = async (reason, willRetry) => {
    // pi can check before prepareRequest and again after a local refusal. Neither needs a second
    // threshold summary, but overflow recovery and a later response in the same tool loop remain independent.
    if (reason === "threshold") {
      if (attempted) return false;
      attempted = true;
    }
    return compact(reason, willRetry);
  };
  session.subscribe(event => {
    if (event.type === "agent_settled") attempted = false;
  });

  agent.prepareRequest = async (request, signal) => {
    const prepared = await prepare?.(request, signal) ?? undefined;
    const model = prepared?.model ?? request.model;
    const context = prepared?.context ?? request.context;
    const window = model.contextWindow;
    const settings = session.settingsManager.getCompactionSettings(model);
    if (signal?.aborted || !(window > 0) || !settings.enabled) {
      attempted = false;
      return prepared;
    }

    let input = estimateInput(session, context.messages);
    let update = prepared;
    if (!attempted && shouldCompact(input, window, settings)) {
      await sdk._runAutoCompaction("threshold", false);
      signal?.throwIfAborted();
      const { messages } = session.sessionManager.buildSessionProjection();
      update = { ...prepared, context: { ...context, messages, tools: agent.state.tools.slice() } };
      input = estimateInput(session, messages);
    }

    if (input >= window) {
      throw new Error(
        `Request not sent: estimated input (${input} tokens) leaves no room in the ${window}-token model window. `
        + "Shorten the input or switch to a model with a larger context window.",
      );
    }
    attempted = false;
    return update;
  };
}
