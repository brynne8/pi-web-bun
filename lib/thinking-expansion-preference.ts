const STORAGE_KEY = "pi-thinking-expanded";

// Broadcast so already-mounted ThinkingBlock instances update when the
// preference changes in the settings panel.
export const THINKING_EXPANDED_EVENT = "pi-thinking-expanded-changed";

export function isThinkingExpandedByDefault(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setThinkingExpandedByDefault(expanded: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(expanded));
  } catch {
    // Nothing was saved, so there is no change to announce.
    return;
  }
  window.dispatchEvent(new Event(THINKING_EXPANDED_EVENT));
}

/** The oldest folded blocks are forgotten past this, as the tool cards' set grows with the page. */
const MAX_FOLDED_BLOCKS = 1000;
const foldedBlocks = new Set<string>();

/**
 * The preference says how a block opens; this says one was folded for being off
 * screen, so a remount — a reply's blocks moving into Process details, a kept
 * message after a read — does not open it again behind the reader's back.
 */
export function isThinkingFolded(key: string): boolean {
  return foldedBlocks.has(key);
}

/** A block the reader opened by hand is not folded: the two cancel out. */
export function setThinkingFolded(key: string, folded: boolean): void {
  if (!folded) {
    foldedBlocks.delete(key);
    return;
  }
  if (foldedBlocks.has(key)) return;
  foldedBlocks.add(key);
  if (foldedBlocks.size <= MAX_FOLDED_BLOCKS) return;
  const oldest = foldedBlocks.values().next().value;
  if (oldest !== undefined) foldedBlocks.delete(oldest);
}
