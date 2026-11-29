import type { SplitDiffFile } from "./patch.ts";

/**
 * One file's changes in one turn, as the right panel shows them: the diff the
 * turn's own tool calls reported for that file, never a diff against HEAD, so a
 * turn reads the same before and after a commit.
 */
export interface TurnFileTab {
  /** `turn:<sessionId>:<the turn's first entry id>:<path>` — one tab per file per turn. */
  id: string;
  filePath: string;
  /** The turn's changes to this file, one per call that reported one. */
  diffs: SplitDiffFile[];
  /** What a `write` call put in the file, when this turn wrote it whole. */
  content?: string;
}

/**
 * A turn's tab for one file. The turn's first entry id names the turn and the
 * path names the file, so reopening the page and clicking the same chip lands
 * on the tab it already opened, and two turns that changed the same file are
 * two tabs rather than one.
 */
export function turnFileTabId(sessionId: string | null | undefined, entryId: string | undefined, filePath: string, fallbackIndex: number): string {
  return `turn:${sessionId ?? "session"}:${entryId ?? `index-${fallbackIndex}`}:${filePath}`;
}
