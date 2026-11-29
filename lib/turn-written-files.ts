import type { AssistantContentBlock, ToolResultMessage } from "./types.ts";
import { resolveLocalFilePath } from "./file-links.ts";
import { isApplyPatchToolName, isEditToolName, isWriteToolName } from "./tool-names.ts";
import {
  applyPatchPreviewToFiles,
  applyPatchResultHasFailures,
  getApplyPatchAppliedFiles,
  getApplyPatchInputText,
  parseApplyPatchInput,
} from "./apply-patch.ts";
import { parseDisplayDiff, parseUnifiedPatch, type SplitDiffFile } from "./patch.ts";
import { isRecord } from "./is-record.ts";

export interface WrittenFile {
  /** Resolved absolute path of a file this turn wrote. */
  filePath: string;
  /**
   * The turn's own changes to the file, one per call that reported one: the
   * rows the tool result carried, never a diff against HEAD. Absent for a
   * tool that reports none (an editor without a patch).
   */
  diffs?: SplitDiffFile[];
  /**
   * What a `write` call put in the file. A write has no old content to diff
   * against, so the whole file is the answer to "what did this turn change";
   * absent for every other tool.
   */
  content?: string;
}

function isFileWritingToolName(toolName: string): boolean {
  return isWriteToolName(toolName) || isEditToolName(toolName);
}

function readToolPath(input: Record<string, unknown> | undefined): string | null {
  if (!input) return null;
  const value = input.file_path ?? input.path;
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** The text a `write` call wrote, when it wrote any. */
function readWriteContent(input: Record<string, unknown> | undefined): string | undefined {
  const value = input?.content;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * The diffs a tool result carries: `details.patch` (pi's edit since 1.4) or
 * `details.diff` (the numbered form older sessions kept). Every file the result
 * names is returned, so a caller matches one by path.
 */
function readResultDiffs(details: unknown): SplitDiffFile[] | null {
  if (!isRecord(details)) return null;
  if (typeof details.patch === "string" && details.patch.length > 0) {
    const parsed = parseUnifiedPatch(details.patch);
    if (parsed) return parsed;
  }
  if (typeof details.diff === "string" && details.diff.length > 0) {
    const parsed = parseDisplayDiff(details.diff);
    if (parsed) return [parsed];
  }
  return null;
}

/**
 * The one file's diff out of what a result reported, matched by the path its
 * own call named. A tool whose result carries several files (a merged editor)
 * must not lend another file's rows to this one; a result whose headers name
 * no path the call named falls back to its first file, which for pi's `edit`
 * is the file it edited.
 */
function diffForPath(files: SplitDiffFile[], filePath: string, cwd?: string): SplitDiffFile | undefined {
  const key = diffKey(filePath, cwd);
  return files.find((file) => {
    const rawPath = file.newPath ?? file.oldPath;
    return rawPath ? diffKey(rawPath, cwd) === key : false;
  }) ?? files[0];
}

/**
 * Every change this turn made to one file as a single diff: the calls' rows in
 * the order they happened, so the reader sees one diff of the file. Their line
 * numbers are each call's own, which is all one patch of several calls can carry.
 */
export function mergeTurnDiffs(diffs: SplitDiffFile[]): SplitDiffFile | null {
  if (diffs.length === 0) return null;
  if (diffs.length === 1) return diffs[0];
  const rows = diffs.flatMap((file) => file.rows);
  if (rows.length === 0) return null;
  return {
    oldPath: diffs[0].oldPath,
    newPath: diffs.at(-1)?.newPath ?? diffs[0].newPath,
    rows,
  };
}

function writtenPathsFromFiles(files: SplitDiffFile[] | null): string[] {
  if (!files) return [];
  // Deletes have no newPath — they are not files this turn wrote.
  return files
    .map((file) => file.newPath)
    .filter((filePath): filePath is string => typeof filePath === "string" && filePath.length > 0);
}

function collectApplyPatchDeletePaths(input: Record<string, unknown> | undefined, details: unknown): Set<string> {
  const deleted = new Set<string>();
  if (details && typeof details === "object" && !Array.isArray(details)) {
    const preview = (details as Record<string, unknown>).preview;
    if (preview && typeof preview === "object" && !Array.isArray(preview)) {
      const files = (preview as Record<string, unknown>).files;
      if (Array.isArray(files)) {
        for (const raw of files) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
          const entry = raw as { operation?: unknown; filePath?: unknown };
          if (entry.operation === "delete" && typeof entry.filePath === "string" && entry.filePath.length > 0) {
            deleted.add(entry.filePath);
          }
        }
      }
    }
  }
  for (const match of getApplyPatchInputText(input).matchAll(/^\*\*\* Delete File: (.+)$/gm)) {
    const filePath = (match[1] ?? "").trim();
    if (filePath) deleted.add(filePath);
  }
  return deleted;
}

/**
 * Collect the paths one apply_patch call actually wrote.
 *
 * Prefers `details.result.appliedFiles` (what landed, including rename
 * targets). Falls back to the applied-result preview, then the patch
 * document. Deletes are omitted — they are not files this turn wrote.
 * A returned failure with no `appliedFiles` writes nothing.
 */
function readApplyPatchPaths(input: Record<string, unknown> | undefined, result: ToolResultMessage | undefined): string[] {
  const details = result?.details;
  const deleted = collectApplyPatchDeletePaths(input, details);
  const applied = getApplyPatchAppliedFiles(details);
  if (applied) return applied.filter((filePath) => !deleted.has(filePath));
  if (applyPatchResultHasFailures(details)) return [];

  if (details && typeof details === "object" && !Array.isArray(details)) {
    const fromPreview = writtenPathsFromFiles(applyPatchPreviewToFiles((details as Record<string, unknown>).preview));
    if (fromPreview.length > 0) return fromPreview;
  }
  return writtenPathsFromFiles(parseApplyPatchInput(getApplyPatchInputText(input)));
}

/** One apply_patch call's rows per file: the patch document first, the applied preview after it. */
function readApplyPatchDiffs(input: Record<string, unknown> | undefined, details: unknown): SplitDiffFile[] | null {
  const fromInput = parseApplyPatchInput(getApplyPatchInputText(input));
  if (fromInput) return fromInput;
  if (isRecord(details)) return applyPatchPreviewToFiles(details.preview);
  return null;
}

/** A diff's path and a tool's path can be written differently; both resolve against the cwd. */
function diffKey(rawPath: string, cwd?: string): string {
  return resolveLocalFilePath(rawPath, cwd) ?? rawPath;
}

function diffsByPath(files: SplitDiffFile[] | null, cwd?: string): Map<string, SplitDiffFile[]> {
  const byPath = new Map<string, SplitDiffFile[]>();
  for (const file of files ?? []) {
    const rawPath = file.newPath ?? file.oldPath;
    if (!rawPath) continue;
    const key = diffKey(rawPath, cwd);
    byPath.set(key, [...(byPath.get(key) ?? []), file]);
  }
  return byPath;
}

/**
 * Collect the distinct files a single assistant turn actually wrote.
 *
 * Every entry comes from a `write`/`edit`/`apply_patch` call whose result arrived
 * and did not error — never from the reply text, which is not evidence that a file
 * was touched. Each entry keeps the diff each call reported and, for a `write`, the
 * whole file it wrote. Paths resolve against `cwd`, deduped, in first-seen order.
 */
export function extractTurnWrittenFiles(
  content: AssistantContentBlock[],
  toolResults: Map<string, ToolResultMessage> | undefined,
  cwd?: string,
): WrittenFile[] {
  const writtenFiles: WrittenFile[] = [];
  const indexByPath = new Map<string, number>();

  for (const block of content) {
    if (block.type !== "toolCall") continue;
    if (!isFileWritingToolName(block.toolName) && !isApplyPatchToolName(block.toolName)) continue;

    const result = toolResults?.get(block.toolCallId);
    if (!result || result.isError) continue;

    const applyPatch = isApplyPatchToolName(block.toolName);
    const rawPaths = applyPatch
      ? readApplyPatchPaths(block.input, result)
      : [readToolPath(block.input)];
    const patchDiffs = applyPatch ? diffsByPath(readApplyPatchDiffs(block.input, result.details), cwd) : null;
    const editDiffs = applyPatch ? null : readResultDiffs(result.details);
    const written = applyPatch ? undefined : readWriteContent(block.input as Record<string, unknown> | undefined);

    for (const rawPath of rawPaths) {
      if (!rawPath) continue;

      // Tool arguments are filesystem paths, not hrefs: preserve characters such
      // as #, ?, and :digits that have special meaning in links and source refs.
      const filePath = resolveLocalFilePath(rawPath, cwd);
      if (!filePath) continue;

      const diffs = applyPatch
        ? patchDiffs?.get(diffKey(rawPath, cwd))
        : editDiffs
        ? [diffForPath(editDiffs, filePath, cwd)].filter((file): file is SplitDiffFile => Boolean(file))
        : undefined;

      const existing = indexByPath.get(filePath);
      if (existing !== undefined) {
        const file = writtenFiles[existing];
        if (diffs) file.diffs = [...(file.diffs ?? []), ...diffs];
        // A later write of the same file is what the file holds now.
        if (written) file.content = written;
        continue;
      }
      indexByPath.set(filePath, writtenFiles.length);
      writtenFiles.push({
        filePath,
        ...(diffs ? { diffs: [...diffs] } : {}),
        ...(written ? { content: written } : {}),
      });
    }
  }

  return writtenFiles;
}
