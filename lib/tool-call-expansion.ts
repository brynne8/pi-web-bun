/**
 * Remembers which tool-call cards the user has left open, keyed by toolCallId.
 *
 * A streaming assistant message is rendered from the streaming store, then re-rendered
 * from `messages` after `message_end`, and moves into Process details when the run
 * ends. Each of those hops remounts `ToolCallBlock`, and so does the session file's
 * read when the message's key cannot pass to its entry (lib/message-keys.ts), as in
 * a run longer than the first page; otherwise the read keeps the card mounted. Plain
 * component state would collapse a card the user just opened. Keeping the sets
 * outside React lets the remounted card start as the reader left it without threading
 * state through every message component.
 */
const expandedToolCalls = new Set<string>();
/** What the reader closed by hand: a card that opens on its own reopens after a remount,
 *  but never over that choice. */
const collapsedToolCalls = new Set<string>();

export function isToolCallExpanded(
  toolCallId: string | undefined,
  options: { defaultOpen?: boolean } = {},
): boolean {
  if (toolCallId === undefined) return false;
  if (collapsedToolCalls.has(toolCallId)) return false;
  return expandedToolCalls.has(toolCallId) || options.defaultOpen === true;
}

export function setToolCallExpanded(toolCallId: string | undefined, expanded: boolean): void {
  if (!toolCallId) return;
  if (expanded) {
    expandedToolCalls.add(toolCallId);
    collapsedToolCalls.delete(toolCallId);
  } else {
    collapsedToolCalls.add(toolCallId);
    expandedToolCalls.delete(toolCallId);
  }
}

/**
 * Whether the reader closed this card themselves. A card that opens on its own reopens
 * after a remount, but never over that choice.
 */
export function isToolCallCollapsedByUser(toolCallId: string | undefined): boolean {
  return toolCallId !== undefined && collapsedToolCalls.has(toolCallId);
}

export function clearExpandedToolCalls(): void {
  expandedToolCalls.clear();
  collapsedToolCalls.clear();
}
