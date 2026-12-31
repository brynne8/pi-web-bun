"use client";

import { workspaceDisplayPath } from "@/lib/project-groups";

import { forwardRef, memo, useState, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef } from "react";
import type { MouseEvent as ReactMouseEvent, RefObject } from "react";
import { CheckIcon, CloseIcon } from "./SidebarIcons";
import { getFileIcon, FolderIcon } from "./FileIcons";
import {
  encodeFilePathForApi,
  fileTreeTrail,
  getFileDirectory,
  getFileName,
  getRelativeFilePath,
  joinFilePath,
  normalizeFilePathSlashes,
} from "@/lib/file-paths";
import type { GitFileStatus, GitFileStatusKind, GitStatusResponse } from "@/lib/git-types";
import { gitRevertAction } from "@/lib/git-revert-rule";
import type { FileIndexEntry } from "@/lib/file-fuzzy";
import { buildAtMentionText } from "@/lib/file-fuzzy";
import {
  collectDroppedItems,
  fileUploadItems,
  MAX_UPLOAD_TOTAL_BYTES,
  pickedFolderItems,
  summarizeNames,
  uploadFiles,
  uploadTopEntries,
  uploadTotalBytes,
  type CollectedUpload,
  type DroppedItem,
  type UploadConflictStrategy,
  type UploadItem,
  type UploadResponse,
} from "@/lib/file-upload-client";
import { formatImageBytes } from "@/lib/model-image-limits";
import { createFolder, deleteFileEntry, FILE_ENTRY_DRAG_MIME, fileEntryDragData, moveFileEntry } from "@/lib/file-manage-client";
import { buildSearchTree, firstShownFile, type SearchTreeNode } from "@/lib/search-tree";
import type { FileTreeHiddenReason } from "@/lib/file-tree-visibility";
import { createExpandedPathsMemory } from "@/lib/file-tree-expansion";
import { loadChangesViewMode, saveChangesViewMode, type ChangesViewMode } from "@/lib/sidebar-prefs";
import { droppedItems } from "@/hooks/useDragDrop";
import { useI18n } from "@/hooks/useI18n";
import { SidebarRenameInput } from "./SidebarRenameInput";
import { getVisibleRowIndices, revealScrollTop } from "@/lib/session-tree";
import {
  flattenFileTree,
  locateTreeEntry,
  FILE_TREE_ROW_HEIGHT,
  EMPTY_NOTE_HEIGHT,
  type DirResolve,
  type FileTreeNode,
  type FlatTreeRow,
} from "@/lib/file-tree-rows";
import type { Translate } from "@/lib/i18n/types";
import { errorMessage } from "@/lib/errors";

/** Why a listed entry is normally left out; only listings with `hidden=1` report it. */
type HiddenReason = Exclude<FileTreeHiddenReason, "always">;
type FileNode = FileTreeNode;

interface FileEntry {
  name: string;
  isDir: boolean;
  size: number;
  modified: string;
  /** Where a directory link leads when that is outside the browsable roots. */
  outsideLinkTarget?: string;
  /** That target contains the project or the home folder. */
  outsideLinkEncloses?: boolean;
  hidden?: HiddenReason;
}

/**
 * One row of the file tree, or of the changed-files list, as the row's right-click
 * menu receives it. `relativePath` is what a mention inserts into the chat (the
 * same words the `@` picker types); `path` is what a download and a reveal act on.
 */
export interface FileRowTarget {
  /** Absolute path on the machine Pi Web runs on. */
  path: string;
  /** The same path from the project root. */
  relativePath: string;
  name: string;
  isDir: boolean;
  /**
   * The file's Git status, or null when the folder is not a repository or this
   * path has no changes. The row's menu reads it to decide whether a Revert
   * makes sense (lib/git-revert-rule.ts); a directory row never carries one.
   */
  gitStatus: GitFileStatus | null;
  /**
   * How many changed files a revert would act on: a file row's own one, a folder
   * row's recursive count of the ones an action covers, 0 when there is nothing
   * to undo. The row's menu shows its item only above zero.
   */
  revertibleCount: number;
  /**
   * How many of those a revert deletes rather than puts back — the files HEAD
   * never held (lib/git-revert-rule.ts). What the folder's question counts.
   */
  deleteCount: number;
}

interface Props {
  cwd: string;
  activeFilePath?: string | null;
  onOpenFile: (filePath: string, fileName: string, options?: OpenFileOptions) => void;
  refreshKey?: number;
  /**
   * Opens a row's menu at the pointer. A row acts through this menu and through
   * nothing else: the actions used to be two buttons drawn over the row's own
   * name on hover, which covered the part of the row a reader aims at (see the
   * file-row bullet in docs/agents/tests.md). Without this prop a row has no
   * menu and keeps the browser's own one.
   */
  onRowMenu?: (target: FileRowTarget, position: { x: number; y: number }) => void;
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  /** Files and folders (an uploaded folder is mentioned as `folder/`). */
  onAtMentions?: (entries: Array<{ path: string; isDir: boolean }>) => void;
  onUploadBusyChange?: (busy: boolean) => void;
  changesCollapsed: boolean;
  onChangesCountChange?: (count: number) => void;
  fileSearchOpen?: boolean;
  floatingSearch?: boolean;
  searchParked?: boolean;
  onParkSearch?: () => void;
  onMatchCount?: (count: number | null) => void;
  onRootMenu?: (position: { x: number; y: number }) => void;
  onFileSearchOpenChange?: (open: boolean) => void;
  /** Also list what Git ignores, dimmed (the explorer bar's switch). */
  showHidden?: boolean;
  /**
   * False while the files panel has not been looked at yet: the tree lists no
   * directory until it is, so opening the page spawns no git process for a
   * panel the reader never opens. The changed-files count is not part of the
   * tree and keeps loading either way.
   */
  treeVisible?: boolean;
  /** Phone layout: the row stays reachable without hover; a menu is a bottom sheet. */
  mobile?: boolean;
  /** Shows a notice in the sidebar's toast (the one session archive uses). */
  onToast?: (toast: FileExplorerToast) => void;
  /**
   * "Show in Finder" (Explorer, file manager) in a row's menu: the entry
   * selected in its folder. Absent where the server cannot raise a window for
   * this browser. `reveal` resolves the message of a failure, or null.
   */
  fileManager?: { label: string; reveal: (path: string) => Promise<string | null> };
  /** An entry moved or was renamed here, so open tabs of it can follow. */
  onEntryMoved?: (from: string, to: string) => void;
  onEntryDeleted?: (path: string) => void;
}

/** A notice for the sidebar's toast. */
export interface FileExplorerToast {
  message: string;
  actions?: { id: string; label: string; onClick: () => void }[];
  /** Stays until dismissed (failed uploads). */
  sticky?: boolean;
  /** Waits for an answer (an upload conflict's Replace or Skip): stays, and later notices wait behind it. */
  question?: boolean;
}

// React's types lack the folder picker's attribute.
const FOLDER_INPUT_PROPS = { webkitdirectory: "" } as React.InputHTMLAttributes<HTMLInputElement>;

export interface FileExplorerHandle {
  locate: (path: string) => void;
  /** Files, or one folder with its subfolders. */
  openUploadPicker: (kind: "files" | "folder") => void;
  /** Starts naming a new folder at the top of the tree. */
  createFolder: () => void;
  clearSearch: () => void;
  /** Turns a row's name into an input. */
  startRename: (path: string) => void;
  /** Names a new folder at the top of `directory`'s entries. */
  startCreateFolder: (directory: string) => void;
  /** Deletes an entry, notices the result and lets the open tabs follow. */
  deleteEntry: (path: string, isDir?: boolean) => void;
}

type UploadPhase = "idle" | "checking" | "uploading";

// Each folder's open directories for the page's life, so moving to another
// project and back (a session picked in another group) does not fold the tree.
const expandedPathsByCwd = createExpandedPathsMemory();

/** One directory's listing state, kept beside the tree so the flat rows can include its entries. */
interface DirLoad {
  children: FileNode[] | null;
  loading: boolean;
  error: string | null;
}

/** Whether `target` is `ancestor` or below it, on the explorer's lexical paths. */
function isSameOrInside(target: string, ancestor: string): boolean {
  const a = normalizeFilePathSlashes(target);
  const b = normalizeFilePathSlashes(ancestor).replace(/\/$/, "");
  return a === b || a.startsWith(`${b}/`);
}

/** The row's own actions, read at event time so a memoized row needs no new callbacks. */
interface RowHandlers {
  onOpenFile: (filePath: string, fileName: string, options?: OpenFileOptions) => void;
  onAllowLink: (fullPath: string, target: string, encloses: boolean) => void;
  onDropFiles?: (directory: string, items: DroppedItem[]) => void;
  onDropTargetChange?: (path: string | null) => void;
  onSubmitEdit: (row: FlatTreeRow, name: string) => void;
  onCancelEdit: () => void;
  /** The path of the row being dragged inside the tree, or null. */
  draggingPath: string | null;
  onStartDrag?: (path: string) => void;
  onEndDrag?: () => void;
  /** Whether the dragged row may land in `directory` (not its own folder, not inside itself). */
  canDropInto?: (directory: string) => boolean;
  onMoveInto?: (directory: string) => void;
  /** What dropping the row on the composer inserts: its `@` mention. */
  dragMention: (path: string, isDir: boolean) => string;
}

/** Folders of a restored tree listed at once. */
export const PREFETCH_CONCURRENCY = 4;

/**
 * Lists the folders a restored tree reopens a few at a time. Enough to overlap
 * one folder's cold disk reads with the next one's; one request per folder
 * otherwise, which on a slow mount is a request queue the tree waits on.
 */
export async function prefetchFolders(
  paths: readonly string[],
  load: (path: string, options?: { forgetOnFailure?: boolean }) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(PREFETCH_CONCURRENCY, paths.length) }, async () => {
    while (next < paths.length) {
      // The listing reports its own failure to the tree through the folder's
      // row, so one folder that cannot be listed must not end the prefetch.
      try {
        await load(paths[next++], { forgetOnFailure: true });
      } catch {
        // Already accounted for where the row shows it.
      }
    }
  });
  await Promise.all(workers);
}

async function responseError(res: Response, fallback: string): Promise<Error> {
  let message = `${fallback} (HTTP ${res.status})`;
  try {
    const data = await res.json() as { error?: string };
    if (data.error) message = data.error;
  } catch {
    // ignore non-JSON error bodies
  }
  return new Error(message);
}

async function fetchEntries(dirPath: string, showHidden = false): Promise<FileNode[]> {
  const encoded = encodeFilePathForApi(dirPath);
  const res = await fetch(`/api/files/${encoded}?type=list${showHidden ? "&hidden=1" : ""}`);
  if (!res.ok) throw await responseError(res, "Failed to load files");
  const data = await res.json() as { entries?: FileEntry[] };
  return (data.entries ?? []).map((e) => ({
    name: e.name,
    fullPath: joinFilePath(dirPath, e.name),
    isDir: e.isDir,
    size: e.size,
    children: e.isDir ? [] : undefined,
    loaded: !e.isDir,
    outsideLinkTarget: e.outsideLinkTarget,
    outsideLinkEncloses: e.outsideLinkEncloses,
    hidden: e.hidden,
  }));
}

/**
 * What a tree refresh does to a folder's listing: an open folder lists again,
 * a collapsed one forgets it and lists when next opened (a file dropped onto
 * its row). An open folder whose listing failed asks again too, as the network
 * may be back; one never listed has nothing to refresh.
 */
export function listingOnRefresh(folder: { open: boolean; loaded: boolean; loading: boolean; failed: boolean }): "list" | "forget" | null {
  if (folder.loaded) return folder.open ? "list" : "forget";
  return folder.open && folder.failed && !folder.loading ? "list" : null;
}

// Sends the target the operator was shown, so a link pointed elsewhere since
// the listing is refused instead of granting a directory nobody looked at.
async function allowOutsideLink(linkPath: string, target: string): Promise<void> {
  const res = await fetch(`/api/files/${encodeFilePathForApi(linkPath)}?type=allow-link`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target }),
  });
  if (!res.ok) throw await responseError(res, "Failed to allow the linked folder");
}

async function fetchGitStatus(cwd: string, signal: AbortSignal): Promise<GitStatusResponse> {
  const params = new URLSearchParams({ cwd });
  const res = await fetch(`/api/git/status?${params.toString()}`, { signal });
  if (!res.ok) throw new Error(`Failed to load Git status (HTTP ${res.status})`);
  return res.json() as Promise<GitStatusResponse>;
}

/**
 * The changed files strictly under a folder, by the paths the listing gave them:
 * what a folder row's revert would act on, each with its own action.
 */
function changedFilesUnder(
  gitStatusByPath: Map<string, GitFileStatus>,
  directoryPath: string,
): GitFileStatus[] {
  const prefix = `${normalizeFilePathSlashes(directoryPath)}/`;
  const under: GitFileStatus[] = [];
  for (const [key, status] of gitStatusByPath) {
    if (key.startsWith(prefix)) under.push(status);
  }
  return under;
}

const GIT_STATUS_KEYS: Record<GitFileStatusKind, string> = {
  modified: "files.modified",
  added: "files.added",
  deleted: "files.deleted",
  renamed: "files.renamed",
  untracked: "files.untracked",
  conflict: "files.conflict",
};

const GIT_STATUS_COLORS: Record<GitFileStatusKind, string> = {
  modified: "var(--warning)",
  added: "var(--success)",
  deleted: "var(--danger)",
  renamed: "#60a5fa",
  untracked: "var(--success)",
  conflict: "var(--danger)",
};

function GitStatusBadge({ status, t }: { status: GitFileStatus; t: Translate }) {
  return (
    <span
      title={t(GIT_STATUS_KEYS[status.status])}
      aria-label={t(GIT_STATUS_KEYS[status.status])}
      style={{
        width: 14,
        height: 14,
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: GIT_STATUS_COLORS[status.status],
        fontFamily: "var(--font-mono)",
        fontSize: 11,
        fontWeight: 600,
      }}
    >
      {status.code}
    </span>
  );
}

function OutsideLinkIcon({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </svg>
  );
}

// Listed only while the explorer shows ignored files: dimmed like VS Code's
// ignored entries, the reason in the name's tooltip.
const HIDDEN_ENTRY_OPACITY = 0.55;
const HIDDEN_REASON_KEYS = {
  ignored: "files.hiddenIgnored",
  excluded: "files.hiddenExcluded",
} as const satisfies Record<HiddenReason, string>;

/**
 * One row of the windowed tree (or the search results): the 24px entry line and,
 * under an open directory that lists nothing, the block that says why. It reads
 * its handlers at event time and takes only stable props, so a parent re-render
 * (the 2.5 s running poll, a Git refresh) re-renders nothing that did not change.
 */
export const FileRow = memo(function FileRow({
  row,
  isDropTarget,
  activeFile,
  parentLabel,
  highlighted,
  gitStatus,
  containsChanges,
  onToggle,
  handlers,
  t,
}: {
  row: FlatTreeRow;
  isDropTarget: boolean;
  activeFile?: boolean;
  parentLabel?: string;
  highlighted: boolean;
  gitStatus: GitFileStatus | null;
  containsChanges: boolean;
  onToggle: (fullPath: string, open: boolean) => void;
  handlers: RefObject<RowHandlers>;
  t: Translate;
}) {
  const { node, depth, expanded, hidden, loading, pendingLink, block, edit } = row;
  const pendingLinkTarget = pendingLink ? pendingLink.target : null;
  const dragging = handlers.current.draggingPath;

  const handleClick = useCallback(() => {
    if (edit) return;
    if (node.isDir) onToggle(node.fullPath, !expanded);
    else handlers.current.onOpenFile(node.fullPath, node.name);
  }, [edit, node.isDir, node.fullPath, node.name, expanded, onToggle, handlers]);

  // Where a dragged row dropped on this one lands: this folder, or a file's own folder.
  const moveTargetDirectory = node.isDir ? node.fullPath : getFileDirectory(node.fullPath);

  return (
    <div>
      <div
        onClick={handleClick}
        // What the right-click menu acts on, read at the explorer's root: every
        // row of the tree, the search results and the changed list says the same
        // thing about itself, so a new kind of row is not left without a menu.
        data-file-row-path={edit ? undefined : node.fullPath}
        data-file-row-is-dir={edit ? undefined : node.isDir ? "true" : "false"}
        tabIndex={edit ? undefined : -1}
        aria-current={activeFile ? "true" : undefined}
        className="file-tree-row"
        draggable={!edit && node.fullPath !== ""}
        onDragStart={edit ? undefined : (event) => {
          // Dropped onto the composer, it becomes an @ mention (useDragDrop).
          const mention = handlers.current.dragMention(node.fullPath, node.isDir);
          event.dataTransfer.setData(FILE_ENTRY_DRAG_MIME, fileEntryDragData(node.fullPath, mention));
          event.dataTransfer.setData("text/plain", mention);
          event.dataTransfer.effectAllowed = "copyMove";
          handlers.current.onStartDrag?.(node.fullPath);
        }}
        onDragEnd={edit ? undefined : () => handlers.current.onEndDrag?.()}
        onDragOver={edit ? undefined : (event) => {
          if (dragging !== null && event.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) {
            event.stopPropagation();
            if (!handlers.current.canDropInto?.(moveTargetDirectory)) {
              event.dataTransfer.dropEffect = "none";
              handlers.current.onDropTargetChange?.(null);
              return;
            }
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
            handlers.current.onDropTargetChange?.(moveTargetDirectory);
            return;
          }
          if (!node.isDir || !event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "copy";
          handlers.current.onDropTargetChange?.(node.fullPath);
        }}
        onDrop={edit ? undefined : (event) => {
          if (dragging !== null && event.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) {
            event.preventDefault();
            event.stopPropagation();
            handlers.current.onDropTargetChange?.(null);
            if (handlers.current.canDropInto?.(moveTargetDirectory)) handlers.current.onMoveInto?.(moveTargetDirectory);
            else handlers.current.onEndDrag?.();
            return;
          }
          if (!node.isDir || !event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.stopPropagation();
          handlers.current.onDropTargetChange?.(null);
          handlers.current.onDropFiles?.(node.fullPath, droppedItems(event.dataTransfer));
        }}
        style={{
          position: "relative",
          display: "flex",
          alignItems: "center",
          gap: 4,
          paddingLeft: 8 + depth * 14,
          paddingRight: 8,
          height: FILE_TREE_ROW_HEIGHT,
          cursor: "pointer",
          opacity: dragging === node.fullPath ? 0.5 : 1,
          background: isDropTarget ? "color-mix(in srgb, var(--accent) 16%, transparent)" : undefined,
          outline: isDropTarget ? "1px dashed var(--accent)" : undefined,
          outlineOffset: -1,
          borderRadius: 4,
          userSelect: "none",
        }}
      >
        {node.isDir ? (
          <svg
            width="10" height="10" viewBox="0 0 10 10" fill="none"
            stroke="var(--text-dim)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
            style={{ flexShrink: 0, transform: expanded ? "rotate(90deg)" : "none", transition: "transform 0.1s" }}
          >
            <polyline points="3 2 7 5 3 8" />
          </svg>
        ) : <span style={{ width: 10, flexShrink: 0 }} />}
        <span style={{ flexShrink: 0, display: "flex", alignItems: "center", opacity: hidden ? HIDDEN_ENTRY_OPACITY : 1 }}>
          {node.isDir ? <FolderIcon size={14} open={expanded} /> : getFileIcon(node.name, 14)}
        </span>
        {edit ? (
          <SidebarRenameInput
            initialValue={edit.kind === "rename" ? edit.initial : ""}
            label={t(edit.kind === "rename" ? "files.rename" : "files.newFolder")}
            file={node.isDir ? "directory" : "file"}
            onCommit={(value) => {
              const name = value.trim();
              if (name && (edit.kind !== "rename" || name !== edit.initial)) handlers.current.onSubmitEdit(row, name);
              else handlers.current.onCancelEdit();
            }}
            onCancel={() => handlers.current.onCancelEdit()}
          />
        ) : (
        <span
          data-hidden-reason={hidden}
          style={{
            fontSize: 12,
            color: hidden ? "var(--text-muted)" : "var(--text)",
            opacity: hidden ? HIDDEN_ENTRY_OPACITY : 1,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            flex: 1,
          }}
          title={hidden ? `${workspaceDisplayPath(node.fullPath)}\n${t(HIDDEN_REASON_KEYS[hidden])}` : workspaceDisplayPath(node.fullPath)}
        >
          {node.name}
        </span>
        )}
        {parentLabel && <span className="sidebar-file-match-path" title={workspaceDisplayPath(getFileDirectory(node.fullPath)) || parentLabel}>{parentLabel}</span>}
        {pendingLinkTarget && (
          <span
            title={t("files.outsideLink", { target: pendingLinkTarget })}
            aria-label={t("files.outsideLink", { target: pendingLinkTarget })}
            style={{ width: 14, height: 14, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--text-dim)" }}
          >
            <OutsideLinkIcon />
          </span>
        )}
        {highlighted && (
          <span
            title={t("files.newlyUploaded")}
            aria-label={t("files.newlyUploaded")}
            style={{ width: 14, height: 14, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center" }}
          >
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#3b82f6" }} />
          </span>
        )}
        {!node.isDir && gitStatus && (
          <GitStatusBadge status={gitStatus} t={t} />
        )}
        {containsChanges && (
          <span
            title={t("files.containsChangedFiles")}
            aria-label={t("files.containsChangedFiles")}
            style={{
              width: 14,
              height: 14,
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--warning)" }} />
          </span>
        )}
        {loading && (
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--text-dim)" strokeWidth="2" strokeLinecap="round">
            <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4" />
          </svg>
        )}
      </div>
      {block?.kind === "notice" && (
        <div
          style={{
            paddingLeft: 8 + (depth + 1) * 14,
            paddingRight: 8,
            paddingTop: 3,
            paddingBottom: 5,
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-start",
            gap: 4,
            fontSize: 11,
            color: "var(--text-dim)",
          }}
        >
          <span style={{ wordBreak: "break-all" }}>{t("files.outsideLink", { target: block.target })}</span>
          {block.encloses && (
            <span style={{ color: "var(--warning)" }}>{t("files.outsideLinkEncloses")}</span>
          )}
          <button
            type="button"
            onClick={(event) => { event.stopPropagation(); handlers.current.onAllowLink(node.fullPath, block.target, block.encloses); }}
            title={t("files.allowOutsideLinkTitle", { target: block.target })}
            style={{
              height: 20,
              padding: "0 8px",
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 4,
              color: "var(--accent)",
              cursor: "pointer",
              fontSize: 11,
              fontWeight: 600,
              whiteSpace: "nowrap",
            }}
          >
            {t("files.allowOutsideLink")}
          </button>
          {block.allowError && (
            <span role="alert" style={{ color: "var(--danger)", wordBreak: "break-word" }}>{block.allowError}</span>
          )}
        </div>
      )}
      {block?.kind === "empty" && (
        <div style={{ paddingLeft: 8 + (depth + 1) * 14, fontSize: 11, color: "var(--text-dim)", height: EMPTY_NOTE_HEIGHT, display: "flex", alignItems: "center" }}>
          empty
        </div>
      )}
      {block?.kind === "error" && (
        <div role="alert" style={{ paddingLeft: 8 + (depth + 1) * 14, paddingRight: 8, paddingTop: 3, paddingBottom: 3, fontSize: 11, color: "var(--danger)", wordBreak: "break-word" }}>
          {block.message}
        </div>
      )}
    </div>
  );
});

type OpenFileOptions = { sourceSessionId?: string | null; modeHint?: "diff" };

const ChangeRow = memo(function ChangeRow({
  status,
  cwd,
  handlers,
  t,
  depth = 0,
  treeMode = false,
}: {
  status: GitFileStatus;
  cwd: string;
  handlers: RefObject<RowHandlers>;
  t: Translate;
  depth?: number;
  treeMode?: boolean;
}) {
  const name = getFileName(status.filePath);
  const rel = getRelativeFilePath(status.filePath, cwd);
  // Split the path so the directory part ellipsizes while the file name stays fully visible
  const lastSlash = rel.lastIndexOf("/");
  const dirPart = !treeMode && lastSlash >= 0 ? rel.slice(0, lastSlash + 1) : "";
  const baseName = treeMode ? name : (lastSlash >= 0 ? rel.slice(lastSlash + 1) : rel);
  return (
    <div
      onClick={() => handlers.current.onOpenFile(status.filePath, name, { modeHint: "diff" })}
      data-file-row-path={status.filePath}
      data-file-row-is-dir="false"
      className="file-tree-row"
      title={status.filePath}
      style={{
        display: "flex",
        alignItems: "center",
        gap: treeMode ? 4 : 6,
        paddingLeft: treeMode ? 8 + depth * 14 : 10,
        paddingRight: 8,
        height: FILE_TREE_ROW_HEIGHT,
        cursor: "pointer",
        borderRadius: 4,
        userSelect: "none",
        position: "relative",
      }}
    >
      <GitStatusBadge status={status} t={t} />
      {treeMode && <span style={{ width: 10, flexShrink: 0 }} />}
      <span style={{ flexShrink: 0, display: "flex", alignItems: "center", opacity: 0.85 }}>
        {getFileIcon(name, 13)}
      </span>
      <span
        title={status.filePath}
        style={{
          fontSize: 12,
          color: "var(--text)",
          display: "flex",
          alignItems: "center",
          minWidth: 0,
          flex: 1,
        }}
      >
        {dirPart && (
          <span
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              flex: "0 1 auto",
              minWidth: 0,
              color: "var(--text-dim)",
            }}
          >
            {dirPart}
          </span>
        )}
        <span
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            flexShrink: treeMode ? 1 : 0,
            maxWidth: "100%",
          }}
        >
          {baseName}
        </span>
      </span>
    </div>
  );
});

/** One row of the explorer's single windowed scroller: a tree entry, a changed file, the changes header, or a one-line note. */
type DisplayRow =
  | { kind: "tree"; key: string; row: FlatTreeRow; onToggle: (fullPath: string, open: boolean) => void }
  | { kind: "change"; key: string; status: GitFileStatus; depth?: number }
  | { kind: "change-dir"; key: string; node: SearchTreeNode; depth: number; open: boolean; onToggle: (path: string, open: boolean) => void }
  | { kind: "change-header"; key: string; count: number; additions: number; deletions: number }
  | { kind: "message"; key: string; text: string; tone?: "error" };

function displayRowHeight(row: DisplayRow): number {
  if (row.kind === "tree") {
    if (!row.row.block) return FILE_TREE_ROW_HEIGHT;
    if (row.row.block.kind === "empty") return FILE_TREE_ROW_HEIGHT + EMPTY_NOTE_HEIGHT;
    return FILE_TREE_ROW_HEIGHT + (row.row.block.kind === "error" ? 60 : 120);
  }
  return FILE_TREE_ROW_HEIGHT;
}

/** Rows rendered beyond each edge of the viewport. */
const OVERSCAN_PX = 240;

/** One tree entry as the windowed list and the (small) search results both render it. */
function renderTreeRow(
  row: FlatTreeRow,
  onToggle: (fullPath: string, open: boolean) => void,
  maps: { gitStatusByPath: Map<string, GitFileStatus>; changedDirectoryPaths: Set<string>; highlightedPaths: Set<string>; dropTargetPath: string | null; activeFilePath?: string | null; parentLabel?: string },
  handlers: RefObject<RowHandlers>,
  t: Translate,
) {
  const normalizedPath = normalizeFilePathSlashes(row.node.fullPath);
  const gitStatus = maps.gitStatusByPath.get(normalizedPath) ?? null;
  const containsChanges = row.node.isDir && (gitStatus !== null || maps.changedDirectoryPaths.has(normalizedPath));
  const isDropTarget = row.node.isDir && maps.dropTargetPath === row.node.fullPath;
  const highlighted = maps.highlightedPaths.has(row.node.fullPath);
  return (
    <FileRow
      row={row}
      isDropTarget={isDropTarget}
      activeFile={!row.node.isDir && maps.activeFilePath === row.node.fullPath}
      parentLabel={maps.parentLabel}
      highlighted={highlighted}
      gitStatus={gitStatus}
      containsChanges={containsChanges}
      onToggle={onToggle}
      handlers={handlers}
      t={t}
    />
  );
}

/**
 * A windowed list: it renders only the rows intersecting the viewport (plus overscan and any
 * kept-mounted row), absolutely positioned inside a spacer of the full height, so a
 * 3000-entry directory mounts a few dozen rows. Rows are `FileRow` / `ChangeRow` (both memoized
 * on stable props), so an idle re-render (the 2.5 s running poll, a Git refresh) touches none.
 */
export const WindowedList = memo(function WindowedList({
  rows,
  scrollTop,
  viewportHeight,
  offsetAbove,
  gitStatusByPath,
  changedDirectoryPaths,
  highlightedPaths,
  dropTargetPath,
  activeFilePath,
  handlers,
  cwd,
  changesViewMode,
  onToggleChangesViewMode,
  t,
  listRef,
}: {
  rows: DisplayRow[];
  scrollTop: number;
  viewportHeight: number;
  offsetAbove: number;
  gitStatusByPath: Map<string, GitFileStatus>;
  changedDirectoryPaths: Set<string>;
  highlightedPaths: Set<string>;
  dropTargetPath: string | null;
  activeFilePath?: string | null;
  handlers: RefObject<RowHandlers>;
  cwd: string;
  changesViewMode?: ChangesViewMode;
  onToggleChangesViewMode?: () => void;
  t: Translate;
  listRef: RefObject<HTMLDivElement | null>;
}) {
  const offsets = useMemo(() => {
    const result = new Array<number>(rows.length + 1);
    result[0] = 0;
    for (let index = 0; index < rows.length; index += 1) result[index + 1] = result[index] + displayRowHeight(rows[index]);
    return result;
  }, [rows]);
  // A highlighted row (files just uploaded) and the row under a drag stay
  // mounted even when scrolled away.
  const keepMounted = useMemo(() => {
    const indices: number[] = [];
    rows.forEach((row, index) => {
      if (row.kind !== "tree") return;
      if (row.row.edit || highlightedPaths.has(row.row.node.fullPath)) indices.push(index);
      else if (row.row.node.isDir && dropTargetPath === row.row.node.fullPath) indices.push(index);
    });
    return indices;
  }, [rows, highlightedPaths, dropTargetPath]);
  // The tree and the changed-files list are mutually exclusive, so only one is mounted at a
  // time; `offsetAbove` is where its first row sits inside the sidebar's scroller.
  const effectiveScrollTop = Math.max(0, scrollTop - offsetAbove);
  const visibleIndices = useMemo(
    () => getVisibleRowIndices(offsets, effectiveScrollTop, viewportHeight, OVERSCAN_PX, keepMounted),
    [offsets, effectiveScrollTop, viewportHeight, keepMounted],
  );
  const totalHeight = offsets[rows.length] ?? 0;
  const maps = { gitStatusByPath, changedDirectoryPaths, highlightedPaths, dropTargetPath, activeFilePath };
  return (
    <div ref={listRef} style={{ position: "relative", height: totalHeight }}>
      {visibleIndices.map((index) => {
        const row = rows[index];
        const top = offsets[index];
        const height = offsets[index + 1] - top;
        const wrapper = { position: "absolute" as const, top, left: 0, right: 0, height };
        if (row.kind === "tree") {
          return <div key={row.key} style={wrapper}>{renderTreeRow(row.row, row.onToggle, maps, handlers, t)}</div>;
        }
        if (row.kind === "change") {
          return (
            <div key={row.key} style={wrapper}>
              <ChangeRow status={row.status} cwd={cwd} handlers={handlers} t={t} depth={row.depth} treeMode={row.depth !== undefined} />
            </div>
          );
        }
        if (row.kind === "change-dir") {
          return (
            <div key={row.key} style={wrapper}>
              <ChangesFolderRow node={row.node} depth={row.depth} open={row.open} onToggle={row.onToggle} />
            </div>
          );
        }
        if (row.kind === "change-header") {
          return (
            <div
              key={row.key}
              style={wrapper}
              aria-label={t("files.changeStats", { count: row.count, additions: row.additions, deletions: row.deletions })}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, height: FILE_TREE_ROW_HEIGHT, padding: "0 6px 0 10px", fontSize: 12 }}>
                <span style={{ color: "var(--text-dim)" }}>{t("files.changedCount", { count: row.count })}</span>
                <span style={{ color: GIT_STATUS_COLORS.added, fontFamily: "var(--font-mono)" }}>+{row.additions}</span>
                <span style={{ color: GIT_STATUS_COLORS.deleted, fontFamily: "var(--font-mono)" }}>-{row.deletions}</span>
                {changesViewMode && onToggleChangesViewMode && (
                  <>
                    <span style={{ flex: 1 }} />
                    <button
                      type="button"
                      onClick={onToggleChangesViewMode}
                      title={changesViewMode === "list" ? t("files.viewAsTree") : t("files.viewAsList")}
                      aria-label={changesViewMode === "list" ? t("files.viewAsTree") : t("files.viewAsList")}
                      aria-pressed={changesViewMode === "tree"}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        width: 22,
                        height: 22,
                        padding: 0,
                        border: "none",
                        borderRadius: 4,
                        background: "transparent",
                        color: "var(--text-dim)",
                        cursor: "pointer",
                        flexShrink: 0,
                      }}
                      onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; e.currentTarget.style.color = "var(--text)"; }}
                      onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; e.currentTarget.style.color = "var(--text-dim)"; }}
                    >
                      <ChangesViewToggleIcon mode={changesViewMode} />
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        }
        return (
          <div
            key={row.key}
            style={{ ...wrapper, display: "flex", alignItems: "center", padding: "0 12px", fontSize: 11, color: row.tone === "error" ? "var(--danger)" : "var(--text-dim)" }}
          >
            {row.text}
          </div>
        );
      })}
    </div>
  );
});

function ChangesFolderRow({
  node,
  depth,
  open,
  onToggle,
}: {
  node: SearchTreeNode;
  depth: number;
  open: boolean;
  onToggle: (path: string, open: boolean) => void;
}) {
  return (
    <div
      onClick={() => onToggle(node.path, !open)}
      className="file-tree-row"
      title={node.path}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 4,
        paddingLeft: 8 + depth * 14,
        paddingRight: 8,
        height: "var(--file-row-height)",
        cursor: "pointer",
        borderRadius: 4,
        userSelect: "none",
      }}
    >
      <svg
        width="10" height="10" viewBox="0 0 10 10" fill="none"
        stroke="var(--text-dim)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
        style={{ flexShrink: 0, transform: open ? "rotate(90deg)" : "none", transition: "transform 0.1s" }}
        aria-hidden="true"
      >
        <polyline points="3 2 7 5 3 8" />
      </svg>
      <span style={{ flexShrink: 0, display: "flex", alignItems: "center" }}>
        <FolderIcon size={14} open={open} />
      </span>
      <span
        style={{
          fontSize: 12,
          color: "var(--text)",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          flex: 1,
        }}
      >
        {node.name}
      </span>
    </div>
  );
}

type ChangeTreeDisplayRow =
  | { kind: "dir"; key: string; node: SearchTreeNode; depth: number; open: boolean }
  | { kind: "file"; key: string; status: GitFileStatus; depth: number };

function flattenChangesTree(
  nodes: SearchTreeNode[],
  statusByPath: Map<string, GitFileStatus>,
  collapsedPaths: Set<string>,
  depth = 0,
): ChangeTreeDisplayRow[] {
  const rows: ChangeTreeDisplayRow[] = [];
  for (const node of nodes) {
    if (node.isDir) {
      const open = !collapsedPaths.has(node.path);
      rows.push({ kind: "dir", key: `d:${node.path}`, node, depth, open });
      if (open) rows.push(...flattenChangesTree(node.children, statusByPath, collapsedPaths, depth + 1));
    } else {
      const status = statusByPath.get(node.path);
      if (status) rows.push({ kind: "file", key: `c:${status.filePath}`, status, depth });
    }
  }
  return rows;
}

function ChangesViewToggleIcon({ mode }: { mode: ChangesViewMode }) {
  if (mode === "tree") {
    // List icon: switching back to the flat list
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M8 6h13" /><path d="M8 12h13" /><path d="M8 18h13" />
        <path d="M3 6h.01" /><path d="M3 12h.01" /><path d="M3 18h.01" />
      </svg>
    );
  }
  // Tree icon: switching to the folder tree
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 3v12" /><path d="M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
      <path d="M6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
      <path d="M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />
      <path d="M9 12h6" /><path d="M12 12v3" />
    </svg>
  );
}

export const FileExplorer = forwardRef<FileExplorerHandle, Props>(function FileExplorer({
  cwd,
  activeFilePath,
  onOpenFile,
  refreshKey,
  onRowMenu,
  onAtMentions,
  onUploadBusyChange,
  changesCollapsed,
  onChangesCountChange,
  fileSearchOpen = false,
  floatingSearch = false,
  searchParked = false,
  onParkSearch,
  onMatchCount,
  onRootMenu,
  onFileSearchOpenChange,
  showHidden = false,
  treeVisible = true,
  mobile = false,
  onToast,
  onEntryMoved,
  onEntryDeleted,
}, ref) {
  const { t } = useI18n();
  const [roots, setRoots] = useState<FileNode[]>([]);
  const [locateRequest, setLocateRequest] = useState<{ cwd: string; path: string } | null>(null);
  const [focusFile, setFocusFile] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const [dirLoads, setDirLoads] = useState<Map<string, DirLoad>>(new Map());
  const [allowedLinkTargets, setAllowedLinkTargets] = useState<Map<string, string>>(new Map());
  const [linkErrors, setLinkErrors] = useState<Map<string, string>>(new Map());
  const [treeRefreshKey, setTreeRefreshKey] = useState(0);
  const [highlightedPaths, setHighlightedPaths] = useState<Set<string>>(new Set());
  const [gitFiles, setGitFiles] = useState<GitFileStatus[]>([]);
  const [gitLineStats, setGitLineStats] = useState({ additions: 0, deletions: 0 });
  const [changesViewMode, setChangesViewMode] = useState<ChangesViewMode>("list");
  // Folders stay open unless collapsed here, so a refresh or a newly changed folder never folds them.
  const [collapsedChangeDirs, setCollapsedChangeDirs] = useState<Set<string>>(() => new Set());
  const [uploadPhase, setUploadPhase] = useState<UploadPhase>("idle");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [creatingIn, setCreatingIn] = useState<string | null>(null);
  const [draggingPath, setDraggingPath] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchPaths, setSearchPaths] = useState<string[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [searchAsTree, setSearchAsTree] = useState(false);
  const [searchExpanded, setSearchExpanded] = useState<Set<string>>(new Set());
  // The query `searchPaths` answers, and one whose Enter waits for its results.
  const searchPathsQueryRef = useRef<string | null>(null);
  const [searchEnterQuery, setSearchEnterQuery] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [fileDragActive, setFileDragActive] = useState(false);
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null);
  const [scroll, setScroll] = useState({ scrollTop: 0, viewportHeight: 0, offsetAbove: 0 });
  const fileDragDepthRef = useRef(0);
  const prevCwdRef = useRef<string | null>(null);
  const expandedPathsRef = useRef(expandedPaths);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const uploadFolderInputRef = useRef<HTMLInputElement>(null);
  const toastRef = useRef(onToast);
  toastRef.current = onToast;
  const notify = useCallback((toast: FileExplorerToast) => toastRef.current?.(toast), []);
  const rootRef = useRef<HTMLDivElement>(null);
  const aboveRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dirLoadsRef = useRef(dirLoads);
  dirLoadsRef.current = dirLoads;
  // Folders whose listing is on its way, so the tree's own listing effect and a
  // restored-tree prefetch never ask for the same directory twice.
  const listingRef = useRef(new Set<string>());
  const showHiddenRef = useRef(showHidden);
  showHiddenRef.current = showHidden;
  const treeRowsRef = useRef<FlatTreeRow[]>([]);
  const revealDoneRef = useRef("");
  const refreshToken = `${refreshKey ?? 0}:${treeRefreshKey}`;
  const uploadBusy = uploadPhase !== "idle";
  const hasSearchQuery = searchQuery.trim().length > 0;

  const loadDir = useCallback(async (path: string, options: { forgetOnFailure?: boolean } = {}) => {
    if (listingRef.current.has(path)) return;
    listingRef.current.add(path);
    setDirLoads((prev) => {
      const existing = prev.get(path);
      if (existing?.loading) return prev;
      const next = new Map(prev);
      next.set(path, { children: existing?.children ?? null, loading: true, error: null });
      return next;
    });
    try {
      const entries = await fetchEntries(path, showHiddenRef.current);
      setDirLoads((prev) => {
        const next = new Map(prev);
        next.set(path, { children: entries, loading: false, error: null });
        return next;
      });
    } catch (loadError) {
      const message = errorMessage(loadError);
      setDirLoads((prev) => {
        // A folder listed ahead of its parent (the restored tree) that is gone
        // has no row to report to: forget the attempt, so nothing is stuck on
        // it if the folder comes back, and a folder that is really there still
        // lists through its row and shows the error there.
        if (options.forgetOnFailure && !prev.get(path)?.children) {
          const forgotten = new Map(prev);
          forgotten.delete(path);
          return forgotten;
        }
        const next = new Map(prev);
        next.set(path, { children: null, loading: false, error: message });
        return next;
      });
    } finally {
      listingRef.current.delete(path);
    }
  }, []);

  const handleToggleExpanded = useCallback((fullPath: string, open: boolean) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (open) next.add(fullPath); else next.delete(fullPath);
      return next;
    });
    // A directory that last failed to list (or has not been listed) lists now;
    // the orchestration effect covers the not-yet-attempted case, this retries.
    if (open) {
      const load = dirLoadsRef.current.get(fullPath);
      if (load && load.error !== null && !load.loading) void loadDir(fullPath);
    }
  }, [loadDir]);

  const handleSearchToggle = useCallback((fullPath: string, open: boolean) => {
    setSearchExpanded((prev) => {
      const next = new Set(prev);
      if (open) next.add(fullPath); else next.delete(fullPath);
      return next;
    });
  }, []);

  const handleAllowLink = useCallback(async (fullPath: string, target: string, encloses: boolean) => {
    // A link to `/`, `~` or a parent of the project opens far more than a
    // sibling folder, and a cloned repository can contain one.
    if (encloses && !window.confirm(t("files.allowEnclosingLinkConfirm", { target }))) return;
    try {
      await allowOutsideLink(fullPath, target);
      setAllowedLinkTargets((prev) => { const next = new Map(prev); next.set(fullPath, target); return next; });
      setLinkErrors((prev) => { const next = new Map(prev); next.delete(fullPath); return next; });
      await loadDir(fullPath);
    } catch (allowError) {
      setLinkErrors((prev) => {
        const next = new Map(prev);
        next.set(fullPath, errorMessage(allowError));
        return next;
      });
    }
  }, [t, loadDir]);

  const handlersRef = useRef<RowHandlers>({
    onOpenFile: () => {},
    onAllowLink: () => {},
    onSubmitEdit: () => {},
    onCancelEdit: () => {},
    draggingPath: null,
    dragMention: () => "",
  });

  // Reuse the cached, bounded file index used by @ mentions.
  useEffect(() => {
    if (!fileSearchOpen) return;
    const query = searchQuery.trim();
    if (!query) {
      setSearchPaths([]);
      setSearchLoading(false);
      setSearchError(false);
      return;
    }
    const controller = new AbortController();
    setSearchLoading(true);
    setSearchError(false);
    const timer = setTimeout(() => {
      fetch(`/api/file-index?cwd=${encodeURIComponent(cwd)}&q=${encodeURIComponent(query)}`, { signal: controller.signal })
        .then((response) => response.ok ? response.json() as Promise<{ matches?: FileIndexEntry[] }> : Promise.reject(new Error("Search failed")))
        .then((data) => {
          searchPathsQueryRef.current = query;
          setSearchPaths((data.matches ?? []).filter((entry) => !entry.isDir).map((entry) => entry.path));
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            searchPathsQueryRef.current = query;
            setSearchPaths([]);
            setSearchError(true);
          }
        })
        .finally(() => { if (!controller.signal.aborted) setSearchLoading(false); });
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [cwd, fileSearchOpen, searchQuery]);

  const searchVisible = fileSearchOpen && !searchParked;
  const beforeSearch = useRef<{ cwd: string; top: number } | null>(null);
  const changeSearch = (value: string) => {
    if (mobile && !hasSearchQuery && value.trim()) {
      const list = rootRef.current?.closest(".sidebar-files-scroll");
      if (list) beforeSearch.current = { cwd, top: list.scrollTop };
    }
    setSearchQuery(value);
  };
  useLayoutEffect(() => {
    const list = rootRef.current?.closest(".sidebar-files-scroll");
    if (hasSearchQuery && fileSearchOpen) {
      if (floatingSearch || mobile) list?.scrollTo(0, 0);
    } else if (beforeSearch.current) {
      if (list && beforeSearch.current.cwd === cwd) list.scrollTop = beforeSearch.current.top;
      beforeSearch.current = null;
    }
  }, [cwd, floatingSearch, mobile, fileSearchOpen, hasSearchQuery, searchQuery]);
  useLayoutEffect(() => {
    if (searchVisible) searchInputRef.current?.focus({ preventScroll: floatingSearch });
  }, [searchVisible, floatingSearch]);
  useEffect(() => {
    onMatchCount?.(hasSearchQuery && !searchLoading && !searchError ? searchPaths.length : null);
  }, [onMatchCount, hasSearchQuery, searchPaths.length, searchLoading, searchError]);

  // Results render as a tree; keep every directory that contains a match
  // expanded, while preserving the user's manual collapses as they type.
  useEffect(() => {
    if (searchPaths.length === 0) return;
    const dirs = new Set<string>();
    for (const relative of searchPaths) {
      const parts = relative.split("/");
      let path = "";
      for (let i = 0; i < parts.length - 1; i++) {
        path = path ? `${path}/${parts[i]}` : parts[i];
        dirs.add(joinFilePath(cwd, path));
      }
    }
    setSearchExpanded((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const dir of dirs) {
        if (!next.has(dir)) { next.add(dir); changed = true; }
      }
      return changed ? next : prev;
    });
  }, [cwd, searchPaths]);

  const searchRoots = useMemo(() => {
    const toFileNode = (node: SearchTreeNode): FileNode => ({
      name: node.name,
      fullPath: joinFilePath(cwd, node.path),
      isDir: node.isDir,
      size: 0,
      children: node.children.map(toFileNode),
      loaded: true,
    });
    return buildSearchTree(searchPaths).map(toFileNode);
  }, [cwd, searchPaths]);

  // An Enter typed before its results landed opens the first one now, unless
  // the text changed or the search closed meanwhile. Landing results open
  // every folder holding a match, so the tree's first file is the one on top.
  useEffect(() => {
    if (searchEnterQuery === null) return;
    if (!fileSearchOpen || searchEnterQuery !== searchQuery.trim()) {
      setSearchEnterQuery(null);
      return;
    }
    if (searchLoading || searchPathsQueryRef.current !== searchEnterQuery) return;
    setSearchEnterQuery(null);
    const file = firstShownFile(searchRoots, () => true);
    if (file) onOpenFile(file.fullPath, file.name);
  }, [fileSearchOpen, onOpenFile, searchEnterQuery, searchLoading, searchQuery, searchRoots]);

  const gitStatusByPath = useMemo(() => new Map(
    gitFiles.map((status) => [normalizeFilePathSlashes(status.filePath), status]),
  ), [gitFiles]);

  const changedDirectoryPaths = useMemo(() => {
    const directories = new Set<string>();
    const normalizedCwd = normalizeFilePathSlashes(cwd).replace(/\/$/, "");
    for (const status of gitFiles) {
      let directory = getFileDirectory(normalizeFilePathSlashes(status.filePath));
      while (directory === normalizedCwd || directory.startsWith(`${normalizedCwd}/`)) {
        directories.add(directory);
        if (directory === normalizedCwd) break;
        const parent = getFileDirectory(directory);
        if (parent === directory) break;
        directory = parent;
      }
    }
    return directories;
  }, [cwd, gitFiles]);

  // The tree's flat rows: the roots, each open directory's already-loaded
  // children under it, and the block that says why an open directory lists
  // nothing (empty, a fetch error, or an outside link awaiting approval).
  const treeRows = useMemo(() => flattenFileTree(
    roots,
    expandedPaths,
    (node) => dirLoads.get(node.fullPath)?.children ?? null,
    (node): DirResolve => {
      const load = dirLoads.get(node.fullPath);
      const approved = node.outsideLinkTarget !== undefined && allowedLinkTargets.get(node.fullPath) === node.outsideLinkTarget;
      const pendingLink = node.outsideLinkTarget && !approved
        ? { target: node.outsideLinkTarget, encloses: Boolean(node.outsideLinkEncloses) }
        : null;
      return {
        loading: load?.loading ?? false,
        error: load?.error ?? null,
        pendingLink,
        allowError: pendingLink ? (linkErrors.get(node.fullPath) ?? null) : null,
      };
    },
    // The two rows a name is typed in: a new folder's and a rename's.
    { root: cwd, creatingIn, renamingPath },
  ), [roots, expandedPaths, dirLoads, allowedLinkTargets, linkErrors, cwd, creatingIn, renamingPath]);
  treeRowsRef.current = treeRows;

  const searchRows = useMemo(() => {
    if (!(fileSearchOpen && hasSearchQuery) || searchLoading || searchError || searchPaths.length === 0) return [];
    if (!searchAsTree) {
      const nodes: FileNode[] = searchPaths.map((path) => ({ name: path.split("/").at(-1) ?? path, fullPath: joinFilePath(cwd, path), isDir: false, size: 0, loaded: true }));
      return flattenFileTree(nodes, new Set(), () => null, () => ({ loading: false, error: null, pendingLink: null, allowError: null }));
    }
    return flattenFileTree(
      searchRoots,
      searchExpanded,
      (node) => node.children ?? null,
      () => ({ loading: false, error: null, pendingLink: null, allowError: null }),
    );
  }, [fileSearchOpen, hasSearchQuery, searchLoading, searchError, searchRoots, searchExpanded, searchAsTree, searchPaths, cwd]);

  // The windowed tree rows: the tree, or a one-line note while it loads, errors or is empty.
  const treeDisplayRows = useMemo(() => {
    const rows: DisplayRow[] = [];
    if (loading) rows.push({ kind: "message", key: "tree-loading", text: t("files.loading") });
    else if (error) rows.push({ kind: "message", key: "tree-error", text: error, tone: "error" });
    else {
      for (const row of treeRows) rows.push({ kind: "tree", key: `t:${row.key}`, row, onToggle: handleToggleExpanded });
      if (treeRows.length === 0) rows.push({ kind: "message", key: "tree-none", text: t("files.noFiles") });
    }
    return rows;
  }, [loading, error, treeRows, t, handleToggleExpanded]);

  const treeOffsets = useMemo(() => {
    const result = new Array<number>(treeDisplayRows.length + 1);
    result[0] = 0;
    for (let index = 0; index < treeDisplayRows.length; index += 1) result[index + 1] = result[index] + displayRowHeight(treeDisplayRows[index]);
    return result;
  }, [treeDisplayRows]);

  const changesByRelativePath = useMemo(() => new Map(gitFiles.map((status) => [
    normalizeFilePathSlashes(getRelativeFilePath(status.filePath, cwd)).replace(/^\/+/, ""),
    status,
  ])), [cwd, gitFiles]);
  const changesTree = useMemo(() => buildSearchTree([...changesByRelativePath.keys()]), [changesByRelativePath]);

  const handleToggleChangesExpanded = useCallback((path: string, open: boolean) => {
    setCollapsedChangeDirs((prev) => {
      const next = new Set(prev);
      if (open) next.delete(path); else next.add(path);
      return next;
    });
  }, []);

  const handleChangesViewModeToggle = useCallback(() => {
    setChangesViewMode((prev) => {
      const next: ChangesViewMode = prev === "list" ? "tree" : "list";
      saveChangesViewMode(next);
      return next;
    });
  }, []);

  // The windowed changed-files list: its stats header and one row per change,
  // as a flat list or as the repository's folders with their changed files.
  const changeDisplayRows = useMemo(() => {
    const rows: DisplayRow[] = [{ kind: "change-header", key: "change-header", count: gitFiles.length, additions: gitLineStats.additions, deletions: gitLineStats.deletions }];
    if (changesViewMode === "tree") {
      for (const row of flattenChangesTree(changesTree, changesByRelativePath, collapsedChangeDirs)) {
        if (row.kind === "dir") rows.push({ kind: "change-dir", key: row.key, node: row.node, depth: row.depth, open: row.open, onToggle: handleToggleChangesExpanded });
        else rows.push({ kind: "change", key: row.key, status: row.status, depth: row.depth });
      }
    } else {
      for (const status of gitFiles) rows.push({ kind: "change", key: `c:${status.filePath}`, status });
    }
    return rows;
  }, [gitFiles, gitLineStats, changesViewMode, changesTree, changesByRelativePath, collapsedChangeDirs, handleToggleChangesExpanded]);

  const searchActive = fileSearchOpen && hasSearchQuery;
  const treeActive = (changesCollapsed || gitFiles.length === 0) && !searchActive;
  const changedShown = !changesCollapsed && gitFiles.length > 0;

  // The result: counts, each failed file with its reason, and notes from
  // reading a dropped folder. A failure stays until dismissed; a plain success
  // goes like Undo does (its files stay highlighted, each with Mention in its
  // menu). An uploaded folder is highlighted and mentioned, not each file in it.
  const applyUploadResult = useCallback((data: UploadResponse, directory: string, notes: string[]) => {
    const uploaded = data.uploaded ?? [];
    const skipped = data.skipped ?? [];
    const errors = data.errors ?? [];
    const parts: string[] = [];
    if (uploaded.length > 0) parts.push(t("files.uploadedCount", { count: uploaded.length }));
    if (skipped.length > 0) parts.push(t("files.skippedCount", { count: skipped.length }));
    if (errors.length > 0) {
      const failures = summarizeNames(
        errors.map((item) => (item.error ? `${item.name} (${item.error})` : item.name)),
        (count) => t("files.moreNames", { count }),
      );
      parts.push(`${t("files.failedCount", { count: errors.length })}: ${failures}`);
    }
    parts.push(...notes);
    const added = uploadTopEntries(uploaded);
    const mentionAction = added.length > 0 && onAtMentions ? [{
      id: "mention",
      label: t("files.mention"),
      onClick: () => onAtMentions(added.map((entry) => ({ ...entry, path: getRelativeFilePath(joinFilePath(directory, entry.path), cwd) }))),
    }] : [];
    if (parts.length > 0) notify({ message: parts.join(" · "), actions: mentionAction, sticky: errors.length > 0 || notes.length > 0 });

    if (uploaded.length > 0) {
      setHighlightedPaths(new Set(added.map((entry) => joinFilePath(directory, entry.path))));
      setTreeRefreshKey((key) => key + 1);
    }
  }, [cwd, notify, onAtMentions, t]);

  // Replace or skip: dismissing the toast cancels the upload.
  const askConflictRef = useRef<(conflict: { directory: string; items: UploadItem[]; conflicts: string[]; nonReplaceable: string[]; notes: string[] }) => void>(() => {});

  const performUpload = useCallback(async (
    items: UploadItem[],
    strategy: UploadConflictStrategy,
    directory: string,
    notes: string[],
  ) => {
    setUploadProgress(0);
    setUploadPhase("uploading");

    try {
      const { status, data } = await uploadFiles(directory, items, strategy, setUploadProgress);
      if (status === 409 && data.conflicts?.length) {
        askConflictRef.current({ directory, items, conflicts: data.conflicts, nonReplaceable: data.nonReplaceable ?? [], notes });
        return;
      }
      if (status < 200 || status >= 300) {
        throw new Error(data.error ?? `Upload failed (HTTP ${status})`);
      }
      setUploadProgress(100);
      applyUploadResult(data, directory, notes);
    } catch (uploadFailure) {
      notify({ message: errorMessage(uploadFailure) });
    } finally {
      setUploadPhase("idle");
    }
  }, [applyUploadResult, notify]);

  askConflictRef.current = ({ directory, items, conflicts, nonReplaceable, notes }) => {
    const names = (list: string[]) => summarizeNames(list, (count) => t("files.moreNames", { count }));
    const message = [
      conflicts.length === 1
        ? t("files.conflictSummaryOne", { files: names(conflicts) })
        : t("files.conflictSummary", { count: conflicts.length, files: names(conflicts) }),
      ...(nonReplaceable.length > 0 ? [t("files.cannotReplace", { files: names(nonReplaceable) })] : []),
    ].join(" · ");
    notify({
      message,
      question: true,
      actions: [
        { id: "replace", label: t("files.replace"), onClick: () => void performUpload(items, "overwrite", directory, notes) },
        { id: "skip", label: t("files.skipExisting"), onClick: () => void performUpload(items, "skip", directory, notes) },
      ],
    });
  };

  // A dropped folder is read here, while the tree shows "checking".
  const prepareUpload = useCallback(async (collect: () => Promise<CollectedUpload>, directory: string) => {
    if (uploadBusy) return;
    setHighlightedPaths(new Set());
    setUploadProgress(0);
    setUploadPhase("checking");

    try {
      const { items, empty, failed } = await collect();
      const notes = [
        ...(empty.length > 0 ? [t("files.folderEmpty", { names: empty.join(", ") })] : []),
        ...failed.map((item) => `${item.name}: ${item.error}`),
      ];
      if (items.length === 0) {
        if (notes.length > 0) notify({ message: notes.join(" · ") });
        return;
      }
      const total = uploadTotalBytes(items);
      if (total > MAX_UPLOAD_TOTAL_BYTES) {
        notify({
          message: t("files.uploadTooLarge", { size: formatImageBytes(total), limit: formatImageBytes(MAX_UPLOAD_TOTAL_BYTES) }),
          sticky: true,
        });
        return;
      }

      const res = await fetch(
        `/api/files/${encodeFilePathForApi(directory)}?type=upload-check`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ paths: items.map((item) => item.path) }),
        },
      );
      const data = await res.json().catch(() => ({})) as UploadResponse;
      if (!res.ok) throw new Error(data.error ?? `Upload check failed (HTTP ${res.status})`);

      if (data.conflicts?.length) {
        askConflictRef.current({ directory, items, conflicts: data.conflicts, nonReplaceable: data.nonReplaceable ?? [], notes });
        return;
      }

      await performUpload(items, "error", directory, notes);
    } catch (uploadFailure) {
      notify({ message: errorMessage(uploadFailure) });
    } finally {
      setUploadPhase("idle");
    }
  }, [notify, performUpload, t, uploadBusy]);

  const handleUploadInput = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    const folder = event.target === uploadFolderInputRef.current;
    event.target.value = "";
    if (files.length === 0) return;
    const items = folder ? pickedFolderItems(files) : fileUploadItems(files);
    // Every file of a chosen folder may be a dot entry: it is named as an empty folder.
    const empty = folder && items.length === 0 ? [files[0].webkitRelativePath.split("/")[0]] : [];
    void prepareUpload(async () => ({ items, empty, failed: [] }), cwd);
  }, [cwd, prepareUpload]);

  // A moved or renamed folder stays open under its new path.
  const remapExpanded = useCallback((from: string, to: string) => {
    setExpandedPaths((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const p of prev) {
        if (isSameOrInside(p, from)) {
          next.add(to + p.slice(from.length));
          changed = true;
        } else {
          next.add(p);
        }
      }
      return changed ? next : prev;
    });
  }, []);

  // Paths stay the explorer's own (lexical) ones: the server answers with real
  // paths, which differ under a linked cwd (`/tmp` → `/private/tmp`).
  const performMove = useCallback(async (from: string, directory: string, name: string, renamed: boolean, undo = false) => {
    const to = joinFilePath(directory, name);
    try {
      await moveFileEntry(from, directory, name);
      remapExpanded(from, to);
      onEntryMoved?.(from, to);
      setTreeRefreshKey((key) => key + 1);
      if (undo) return;
      notify({
        message: renamed
          ? t("files.renamedTo", { name })
          : t("files.movedTo", { name, directory: getRelativeFilePath(directory, cwd) || getFileName(cwd) || cwd }),
        actions: [{
          id: "undo",
          label: t("files.undo"),
          onClick: () => void performMoveRef.current(to, getFileDirectory(from), getFileName(from), renamed, true),
        }],
      });
    } catch (failure) {
      notify({ message: errorMessage(failure) });
    }
  }, [cwd, notify, onEntryMoved, remapExpanded, t]);
  const performMoveRef = useRef(performMove);
  performMoveRef.current = performMove;

  const submitCreateFolder = useCallback((directory: string, name: string) => {
    setCreatingIn(null);
    createFolder(directory, name)
      .then(() => {
        if (directory !== cwd) handleToggleExpanded(directory, true);
        setTreeRefreshKey((key) => key + 1);
      })
      .catch((failure) => notify({ message: errorMessage(failure) }));
  }, [cwd, handleToggleExpanded, notify]);

  const deleteNode = useCallback((path: string, isDir = false) => {
    deleteFileEntry(path, isDir)
      .then(() => {
        onEntryDeleted?.(path);
        setTreeRefreshKey((key) => key + 1);
        notify({ message: t("files.deletedEntry", { name: getFileName(path) }) });
      })
      .catch((failure) => notify({ message: errorMessage(failure) }));
  }, [notify, onEntryDeleted, t]);

  const canDropInto = useCallback((directory: string) => draggingPath !== null
    && !isSameOrInside(directory, draggingPath)
    && normalizeFilePathSlashes(directory) !== normalizeFilePathSlashes(getFileDirectory(draggingPath)), [draggingPath]);

  const endDrag = useCallback(() => {
    setDraggingPath(null);
    fileDragDepthRef.current = 0;
    setFileDragActive(false);
    setDropTargetPath(null);
  }, []);

  const moveInto = useCallback((directory: string) => {
    const from = draggingPath;
    endDrag();
    if (from) void performMove(from, directory, getFileName(from), false);
  }, [draggingPath, endDrag, performMove]);

  useImperativeHandle(ref, () => ({
    clearSearch() { setSearchQuery(""); },
    locate(path) {
      setSearchQuery("");
      setFocusFile(null);
      setLocateRequest({ cwd, path: normalizeFilePathSlashes(path) });
    },
    openUploadPicker(kind) {
      if (uploadBusy) return;
      (kind === "folder" ? uploadFolderInputRef : uploadInputRef).current?.click();
    },
    createFolder() {
      // The tree shows only without a search query; its row is at the top.
      setSearchQuery("");
      setRenamingPath(null);
      setCreatingIn(cwd);
    },
    startRename(path) {
      setSearchQuery("");
      setCreatingIn(null);
      setRenamingPath(path);
    },
    startCreateFolder(directory) {
      setSearchQuery("");
      setRenamingPath(null);
      const root = normalizeFilePathSlashes(cwd).replace(/\/$/, "");
      const trail = fileTreeTrail(cwd, directory);
      if (!trail && normalizeFilePathSlashes(directory).replace(/\/$/, "") !== root) return;
      if (trail) setExpandedPaths(prev => new Set([...prev, ...trail]));
      setCreatingIn(trail ? directory : cwd);
    },
    deleteEntry(path, isDir) {
      deleteNode(path, isDir);
    },
  }), [cwd, deleteNode, uploadBusy]);

  const resetFileDrag = useCallback(() => {
    fileDragDepthRef.current = 0;
    setFileDragActive(false);
    setDropTargetPath(null);
  }, []);

  const handleExplorerDragEnter = useCallback((event: React.DragEvent) => {
    if (draggingPath !== null && event.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) {
      event.preventDefault();
      fileDragDepthRef.current += 1;
      setFileDragActive(true);
      return;
    }
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    fileDragDepthRef.current += 1;
    setFileDragActive(true);
  }, [draggingPath]);

  const handleExplorerDragOver = useCallback((event: React.DragEvent) => {
    if (draggingPath !== null && event.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) {
      // Below the rows: the project folder.
      setDropTargetPath((prev) => (prev === null ? prev : null));
      if (!canDropInto(cwd)) {
        event.dataTransfer.dropEffect = "none";
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      return;
    }
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    // Directory rows stop dragover propagation, so this handler only runs
    // while hovering the panel background: those uploads target the cwd.
    setDropTargetPath((prev) => (prev === null ? prev : null));
  }, [canDropInto, cwd, draggingPath]);

  const handleExplorerDragLeave = useCallback(() => {
    if (fileDragDepthRef.current <= 0) return;
    fileDragDepthRef.current -= 1;
    if (fileDragDepthRef.current === 0) {
      fileDragDepthRef.current = 0;
      setFileDragActive(false);
      setDropTargetPath(null);
    }
  }, []);

  // A dropped folder uploads with its subfolders; its entries were taken
  // during the drop event and are read now.
  const handleDropFiles = useCallback((directory: string, items: DroppedItem[]) => {
    resetFileDrag();
    if (items.length === 0) return;
    void prepareUpload(() => collectDroppedItems(items), directory);
  }, [prepareUpload, resetFileDrag]);

  const handleDropTargetChange = useCallback((path: string | null) => {
    setDropTargetPath((prev) => (prev === path ? prev : path));
  }, []);

  const handleExplorerDrop = useCallback((event: React.DragEvent) => {
    if (draggingPath !== null && event.dataTransfer.types.includes(FILE_ENTRY_DRAG_MIME)) {
      event.preventDefault();
      const target = dropTargetPath ?? cwd;
      if (canDropInto(target)) moveInto(target);
      else endDrag();
      return;
    }
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    handleDropFiles(dropTargetPath ?? cwd, droppedItems(event.dataTransfer));
  }, [canDropInto, cwd, draggingPath, dropTargetPath, endDrag, handleDropFiles, moveInto]);

  // A row's name typed here: its own name (rename) or a new folder's.
  const submitEdit = useCallback((row: FlatTreeRow, name: string) => {
    if (row.edit?.kind === "create") {
      submitCreateFolder(row.edit.directory, name);
      return;
    }
    setRenamingPath(null);
    void performMove(row.node.fullPath, getFileDirectory(row.node.fullPath), name, true);
  }, [performMove, submitCreateFolder]);

  // The rows read these at event time through a stable ref, so their memo is
  // not broken when a callback's own dependencies change.
  handlersRef.current = {
    onOpenFile,
    onAllowLink: handleAllowLink,
    onDropFiles: handleDropFiles,
    onDropTargetChange: handleDropTargetChange,
    onSubmitEdit: submitEdit,
    onCancelEdit: () => { setRenamingPath(null); setCreatingIn(null); },
    draggingPath,
    onStartDrag: (path) => setDraggingPath(path),
    onEndDrag: endDrag,
    canDropInto,
    onMoveInto: moveInto,
    dragMention: (path, isDir) => buildAtMentionText(getRelativeFilePath(path, cwd), isDir),
  };

  useEffect(() => {
    onUploadBusyChange?.(uploadBusy);
  }, [onUploadBusyChange, uploadBusy]);

  useEffect(() => () => onUploadBusyChange?.(false), [onUploadBusyChange]);

  // Declared before the cwd effect, so that one saves the set the user last saw.
  useEffect(() => {
    expandedPathsRef.current = expandedPaths;
  }, [expandedPaths]);

  // An explorer that unmounts (its cwd gone, then back) saves its folder's set too, so it comes back open.
  useEffect(() => () => {
    if (prevCwdRef.current !== null) expandedPathsByCwd.save(prevCwdRef.current, expandedPathsRef.current);
  }, []);

  useEffect(() => {
    const previousCwd = prevCwdRef.current;
    const cwdChanged = previousCwd !== cwd;
    prevCwdRef.current = cwd;

    // Swap the open directories only when cwd changes, not on refreshKey bumps.
    // The roots unmount while the new cwd loads, so each restored directory
    // mounts open, and the listings below have already started for them.
    let reopened: readonly string[] = [];
    if (cwdChanged) {
      if (previousCwd !== null) expandedPathsByCwd.save(previousCwd, expandedPathsRef.current);
      const restored = expandedPathsByCwd.restore(cwd);
      reopened = [...restored];
      expandedPathsRef.current = restored;
      setExpandedPaths(restored);
      setHighlightedPaths(new Set());
      setFocusFile(null);
      setRenamingPath(null);
      setCreatingIn(null);
      setDirLoads(new Map());
      setAllowedLinkTargets(new Map());
      setLinkErrors(new Map());
      revealDoneRef.current = "";
    }

    setLoading(cwdChanged);
    setError(null);
    if (!treeVisible) {
      // Nothing has looked at the tree yet: keep it unlisted (and the previous
      // project's rows out of it) until the panel is shown.
      setRoots([]);
      setLoading(false);
      return;
    }
    let cancelled = false;
    // The folders the user left open are known here, so they are listed now,
    // a few at a time, instead of one network round trip per level as each
    // parent's entries arrive. One that is gone answers with an error nobody
    // renders (its row is not in the parent's entries) and is forgotten.
    const rootPath = normalizeFilePathSlashes(cwd).replace(/\/+$/, "");
    const ahead = reopened.filter((path) => normalizeFilePathSlashes(path).replace(/\/+$/, "") !== rootPath);
    if (ahead.length > 0) void prefetchFolders(ahead, loadDir);
    fetchEntries(cwd, showHidden)
      .then((entries) => { if (!cancelled) setRoots(entries); })
      .catch((e) => { if (!cancelled) setError(errorMessage(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [cwd, refreshKey, treeRefreshKey, showHidden, treeVisible, loadDir]);

  // A tree refresh (a run ended, the window refocused, an upload, the button)
  // or the ignored-files switch reloads every open directory and marks a
  // collapsed one to list again when it next opens.
  useEffect(() => {
    const rows = treeRowsRef.current;
    setDirLoads((prev) => {
      const next = new Map<string, DirLoad>();
      for (const row of rows) {
        if (!row.expanded) continue;
        const existing = prev.get(row.key);
        next.set(row.key, { children: existing?.children ?? null, loading: false, error: null });
      }
      return next;
    });
    for (const row of rows) {
      if (!row.expanded || row.pendingLink) continue;
      void loadDir(row.key);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken, showHidden]);

  // List every open directory that has not been listed yet (or since its parent
  // listed), level by level as each parent's entries arrive.
  useEffect(() => {
    for (const row of treeRows) {
      if (!row.expanded || row.pendingLink) continue;
      const load = dirLoads.get(row.key);
      if (load && (load.loading || load.children !== null || load.error !== null)) continue;
      void loadDir(row.key);
    }
  }, [treeRows, dirLoads, loadDir]);

  // Files changed outside pi-web (an editor, a terminal) show up once the
  // window is back in front (#1144), and a listing that failed offline once
  // the network is back.
  useEffect(() => {
    const refresh = () => setTreeRefreshKey((key) => key + 1);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Aborting a replaced request also stops its scan on the server (#1584).
    const controller = new AbortController();
    fetchGitStatus(cwd, controller.signal)
      .then((status) => {
        if (!cancelled) {
          setGitFiles(status.isGitRepository ? status.files : []);
          setGitLineStats(status.isGitRepository
            ? { additions: status.additions, deletions: status.deletions }
            : { additions: 0, deletions: 0 });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setGitFiles([]);
          setGitLineStats({ additions: 0, deletions: 0 });
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [cwd, refreshKey, treeRefreshKey]);

  useEffect(() => {
    onChangesCountChange?.(gitFiles.length);
  }, [gitFiles, onChangesCountChange]);

  useEffect(() => {
    setChangesViewMode(loadChangesViewMode());
  }, []);

  // Track the sidebar's own scroller: its scrollTop and height drive the
  // window, and the fixed content above the list (upload feedback, the search
  // box, the search results above the changed list) offsets where row 0 sits.
  // Measured on scroll, resize and whenever the content above it changes size.
  // Rebind the measurement when conditional rendering replaces the list node.
  const activeListSignature = [
    changedShown ? "changes" : treeActive ? "tree" : "none",
    changedShown ? changeDisplayRows.length : treeActive ? treeDisplayRows.length : 0,
  ].join("|");
  const scrollLayoutSignature = [
    activeListSignature,
    fileSearchOpen ? 1 : 0,
    searchActive && !searchLoading && !searchError ? searchRows.length : -1,
  ].join("|");
  useEffect(() => {
    const root = rootRef.current;
    const list = listRef.current;
    const above = aboveRef.current;
    if (!root || !list) return;
    const scroller = root.closest(".sidebar-files-scroll") as HTMLElement | null;
    if (!scroller) return;
    const measure = () => {
      const listRect = list.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      const offsetAbove = listRect.top - scrollerRect.top + scroller.scrollTop;
      const scrollTop = scroller.scrollTop;
      const viewportHeight = scroller.clientHeight;
      setScroll((prev) => (
        prev.scrollTop === scrollTop && prev.viewportHeight === viewportHeight && Math.abs(prev.offsetAbove - offsetAbove) < 0.5
          ? prev
          : { scrollTop, viewportHeight, offsetAbove }
      ));
    };
    measure();
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; measure(); });
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(list);
    observer?.observe(scroller);
    if (above) observer?.observe(above);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      observer?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [scrollLayoutSignature]);

  // A preview can predate the listing. Walk fresh entries by exact path, stopping at
  // unapproved links. Include only the requested hidden branch, not its siblings.
  useEffect(() => {
    if (!locateRequest || !treeVisible || loading) return;
    const { path } = locateRequest;
    if (locateRequest.cwd !== cwd) { setLocateRequest(null); return; }
    let cancelled = false;
    const locate = async () => {
      const trail = fileTreeTrail(cwd, path);
      if (!trail) throw new Error(t("files.outsideFolder"));
      const listings = new Map<string, DirLoad>();
      let nextRoots: FileNode[] = [];
      let directory = cwd;
      for (const target of trail) {
        const entries = await fetchEntries(directory, true);
        if (cancelled) return;
        const step = locateTreeEntry(entries, target, target !== path, showHidden, allowedLinkTargets);
        if (step.kind === "missing") throw new Error(t("files.notInTree"));
        if (step.kind === "blocked") throw new Error(t("files.outsideLink", { target: step.target }));
        if (directory === cwd) nextRoots = step.children;
        else listings.set(directory, { children: step.children, loading: false, error: null });
        directory = target;
      }
      setRoots(nextRoots);
      setDirLoads(prev => new Map([...prev, ...listings]));
      setExpandedPaths(prev => new Set([...prev, ...trail.slice(0, -1)]));
      setFocusFile(path);
    };
    void locate().catch(error => {
      if (!cancelled) notify({ message: errorMessage(error) });
    }).finally(() => { if (!cancelled) setLocateRequest(null); });
    return () => { cancelled = true; };
  }, [locateRequest, cwd, treeVisible, loading, allowedLinkTargets, showHidden, notify, t]);

  // The virtual list mounts only visible rows. Scroll by offsets before focusing the DOM node.
  useLayoutEffect(() => {
    if (!focusFile || !treeActive || loading) return;
    const list = listRef.current;
    const scroller = list?.closest<HTMLElement>(".sidebar-files-scroll");
    if (!list || !scroller || !scroller.clientHeight) return;
    const index = treeDisplayRows.findIndex(row => row.kind === "tree" && row.row.node.fullPath === focusFile);
    if (index < 0) { setFocusFile(null); return; }
    const above = list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const next = revealScrollTop(treeOffsets, index, scroller.scrollTop - above, scroller.clientHeight);
    if (next !== null) scroller.scrollTop = above + next;
    const target = list.querySelector<HTMLElement>(`[data-file-row-path="${CSS.escape(focusFile)}"]`);
    if (target) {
      target.focus({ preventScroll: true });
      setFocusFile(null);
    }
  }, [focusFile, treeActive, loading, treeDisplayRows, treeOffsets, scroll]);

  // Bring uploaded files into view once they are in the tree.
  useLayoutEffect(() => {
    if (!treeActive || highlightedPaths.size === 0) return;
    const root = rootRef.current;
    if (!root) return;
    const scroller = root.closest(".sidebar-files-scroll") as HTMLElement | null;
    if (!scroller || scroller.getClientRects().length === 0) return;
    const signature = [...highlightedPaths].sort().join("\n");
    if (revealDoneRef.current === signature) return;
    const index = treeDisplayRows.findIndex((row) => row.kind === "tree" && highlightedPaths.has(row.row.node.fullPath));
    if (index < 0) return;
    const next = revealScrollTop(treeOffsets, index, scroller.scrollTop, scroller.clientHeight);
    if (next !== null) scroller.scrollTop = scroll.offsetAbove + next;
    revealDoneRef.current = signature;
  }, [treeActive, treeDisplayRows, treeOffsets, highlightedPaths, scroll.offsetAbove]);

  const handleRowContextMenu = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (!onRowMenu) return;
    const target = event.target as Element;
    if (target.closest("input, button, .file-floating-search")) return;
    const row = target.closest("[data-file-row-path]");
    const path = row?.getAttribute("data-file-row-path");
    if (!row || !path) {
      if (onRootMenu && treeActive && !target.closest(".file-tree-row")) {
        event.preventDefault();
        onRootMenu({ x: event.clientX, y: event.clientY });
      }
      return;
    }
    // The browser's menu offers Copy and Save As on a name the reader was trying
    // to act on; this row has its own actions instead.
    event.preventDefault();
    const isDir = row.getAttribute("data-file-row-is-dir") === "true";
    // A directory's own row may stand for a submodule, whose revert is not a
    // file checkout, so only a file row brings its status along.
    const gitStatus = isDir ? null : gitStatusByPath.get(normalizeFilePathSlashes(path)) ?? null;
    // A folder's revert acts on every changed file under it, each with its own
    // action (lib/git-revert-rule.ts): the counts the row's menu asks with.
    const under = isDir ? changedFilesUnder(gitStatusByPath, path) : [];
    const actions = under.map((status) => gitRevertAction(status));
    const ownAction = gitStatus ? gitRevertAction(gitStatus) : null;
    onRowMenu(
      {
        path,
        relativePath: getRelativeFilePath(path, cwd),
        name: getFileName(path),
        isDir,
        gitStatus,
        revertibleCount: isDir ? actions.filter((action) => action !== null).length : ownAction ? 1 : 0,
        deleteCount: isDir ? actions.filter((action) => action === "delete").length : ownAction === "delete" ? 1 : 0,
      },
      { x: event.clientX, y: event.clientY },
    );
  }, [cwd, gitStatusByPath, onRowMenu, onRootMenu, treeActive]);


  const park = () => {
    if (hasSearchQuery) onParkSearch?.();
    else onFileSearchOpenChange?.(false);
  };

  return (
    <div
      ref={rootRef}
      className={`file-tree${mobile ? " is-mobile" : ""}`}
      // A column at least the panel's height, so the drop hint's auto margin
      // can push it to the panel's bottom while the tree is shorter.
      style={{ display: "flex", flexDirection: "column", minHeight: "100%" }}
      onContextMenu={handleRowContextMenu}
      onClickCapture={(event) => {
        if (floatingSearch && searchVisible && (event.target as Element).closest("[data-file-row-path]")) park();
      }}
      onKeyDown={(event) => {
        const row = (event.target as Element).closest<HTMLElement>("[data-file-row-path]");
        if (!row || !floatingSearch || !searchParked) return;
        if (event.key === "Enter") { event.preventDefault(); row.click(); }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("[data-file-row-path]"));
          rows[rows.indexOf(row) + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
        }
      }}
      onDragEnter={handleExplorerDragEnter}
      onDragOver={handleExplorerDragOver}
      onDragLeave={handleExplorerDragLeave}
      onDrop={handleExplorerDrop}
    >
      <input ref={uploadInputRef} type="file" multiple hidden onChange={handleUploadInput} />
      <input ref={uploadFolderInputRef} type="file" hidden onChange={handleUploadInput} {...FOLDER_INPUT_PROPS} />
      {floatingSearch && searchVisible && (
        <div className="file-search-anchor">
          <div className="file-floating-search" role="search">
            <button type="button" onClick={park} title={t("sidebar.keepFilter")} aria-label={t("sidebar.keepFilter")}><CheckIcon size={15} /></button>
            <input ref={searchInputRef} id="file-search-input" value={searchQuery} autoComplete="off" spellCheck={false}
              placeholder={t("sidebar.searchFilesPlaceholder")} aria-label={t("sidebar.searchFiles")}
              onChange={event => changeSearch(event.target.value)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  if (searchQuery) setSearchQuery("");
                  else onFileSearchOpenChange?.(false);
                } else if (event.key === "Enter" || event.key === "ArrowDown") {
                  event.preventDefault();
                  park();
                  if (hasSearchQuery) rootRef.current?.querySelector<HTMLElement>("[data-file-row-path]")?.focus();
                }
              }} />
            <button type="button" onClick={() => onFileSearchOpenChange?.(false)} title={t("i18n.close")} aria-label={t("i18n.close")}><CloseIcon size={14} /></button>
          </div>
        </div>
      )}
      <div ref={aboveRef} className={!floatingSearch && fileSearchOpen ? "file-tab-search" : undefined}>
        {/* The upload's own progress, which is state rather than a notice: it
            stays in the tree while it runs, at the cwd or in a folder. */}
        {uploadBusy && (
          <div style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)" }}>
            <div role="status" aria-live="polite" aria-label={uploadPhase === "checking" ? t("files.checking") : t("files.uploading", { progress: uploadProgress })}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 14, color: "var(--text-muted)" }}>
                {uploadPhase === "checking" ? (
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" className="animate-spin motion-reduce:animate-none" aria-hidden="true">
                    <path d="M21 12a9 9 0 1 1-5.7-8.4" />
                  </svg>
                ) : (
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 16V4" />
                    <path d="m7 9 5-5 5 5" />
                    <path d="M5 20h14" />
                  </svg>
                )}
                {uploadPhase === "uploading" && <span style={{ fontSize: 10 }}>{uploadProgress}%</span>}
              </div>
              {uploadPhase === "uploading" && (
                <div style={{ height: 3, marginTop: 4, overflow: "hidden", borderRadius: 2, background: "var(--border)" }}>
                  <div style={{ width: `${uploadProgress}%`, height: "100%", background: "var(--text-muted)", transition: "width 120ms ease" }} />
                </div>
              )}
            </div>
          </div>
        )}

        {fileSearchOpen && !floatingSearch && (
          <div style={{ padding: "2px 8px 6px" }}>
            <div style={{ position: "relative" }}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ position: "absolute", left: 8, top: "50%", transform: "translateY(-50%)", color: "var(--text-dim)", pointerEvents: "none" }}>
                <circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />
              </svg>
              <input
                ref={searchInputRef}
                id="file-search-input"
                className="sidebar-file-query"
                value={searchQuery}
                onChange={(event) => changeSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    // Opens the first file as the tree shows it, as a click on it
                    // would; an Enter that ends an IME composition stays the IME's.
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    event.preventDefault();
                    const query = searchQuery.trim();
                    if (!query) return;
                    if (searchLoading || searchPathsQueryRef.current !== query) {
                      setSearchEnterQuery(query);
                      return;
                    }
                    const file = firstShownFile(searchRoots, (folder) => searchExpanded.has(folder.fullPath));
                    if (file) onOpenFile(file.fullPath, file.name);
                    return;
                  }
                  if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  onFileSearchOpenChange?.(false);
                }}
                placeholder={t("sidebar.searchFilesPlaceholder")}
                aria-label={t("sidebar.searchFiles")}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  title={t("sidebar.clearSearch")}
                  aria-label={t("sidebar.clearSearch")}
                  style={{ position: "absolute", right: 4, top: "50%", transform: "translateY(-50%)", display: "flex", alignItems: "center", justifyContent: "center", width: 18, height: 18, padding: 0, border: "none", borderRadius: 4, background: "none", color: "var(--text-dim)", cursor: "pointer" }}
                  onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-hover)"; e.currentTarget.style.color = "var(--text)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.background = "none"; e.currentTarget.style.color = "var(--text-dim)"; }}
                >
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M18 6 6 18" /><path d="m6 6 12 12" />
                  </svg>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* The search results render in full: a query is capped at a handful of
          matches, so there is nothing to window. */}
      {searchActive && (
        <div className="file-query-results" style={{ padding: "3px 8px 6px" }}>
          {searchLoading && <div role="status" style={{ padding: "6px 2px", fontSize: 10, color: "var(--text-dim)" }}>{t("sidebar.searchingFiles")}</div>}
          {!searchLoading && searchError && <div role="alert" style={{ padding: "6px 2px", fontSize: 10, color: "var(--danger)" }}>{t("i18n.networkError")}</div>}
          {!searchLoading && !searchError && searchPaths.length === 0 && <div role="status" style={{ padding: "6px 2px", fontSize: 10, color: "var(--text-dim)" }}>{t("sidebar.noMatchingFiles")}</div>}
          {!searchLoading && !searchError && searchPaths.length > 0 && (
            <div>
              <div className="sidebar-file-match-tools">
                <span title={t("files.changedCount", { count: searchPaths.length })}>
                  {floatingSearch && searchVisible ? searchPaths.length : t("files.changedCount", { count: searchPaths.length })}
                </span>
                <button type="button" aria-pressed={searchAsTree} onClick={() => setSearchAsTree((tree) => !tree)}>{t(searchAsTree ? "files.viewAsList" : "files.viewAsTree")}</button>
              </div>
              {searchRows.map((row) => {
                const parentLabel = !searchAsTree ? getFileDirectory(getRelativeFilePath(row.node.fullPath, cwd)) || t("files.rootLabel") : undefined;
                return <div key={row.key}>{renderTreeRow(row, handleSearchToggle, { gitStatusByPath, changedDirectoryPaths, highlightedPaths, dropTargetPath, activeFilePath, parentLabel }, handlersRef, t)}</div>;
              })}
            </div>
          )}
        </div>
      )}

      {/* The changed-files list: windowed, since a large repository lists
          hundreds. Mutually exclusive with the tree below. */}
      {changedShown && (
        <div style={{ padding: "0 4px 2px" }}>
          <WindowedList
            rows={changeDisplayRows}
            scrollTop={scroll.scrollTop}
            viewportHeight={scroll.viewportHeight}
            offsetAbove={scroll.offsetAbove}
            gitStatusByPath={gitStatusByPath}
            changedDirectoryPaths={changedDirectoryPaths}
            highlightedPaths={highlightedPaths}
            dropTargetPath={dropTargetPath}
            handlers={handlersRef}
            cwd={cwd}
            changesViewMode={changesViewMode}
            onToggleChangesViewMode={handleChangesViewModeToggle}
            t={t}
            listRef={listRef}
          />
        </div>
      )}

      {(changesCollapsed || gitFiles.length === 0) && (!fileSearchOpen || !hasSearchQuery) && (
        <div style={{ padding: "2px 4px" }}>
          <WindowedList
            rows={treeDisplayRows}
            activeFilePath={activeFilePath}
            scrollTop={scroll.scrollTop}
            viewportHeight={scroll.viewportHeight}
            offsetAbove={scroll.offsetAbove}
            gitStatusByPath={gitStatusByPath}
            changedDirectoryPaths={changedDirectoryPaths}
            highlightedPaths={highlightedPaths}
            dropTargetPath={dropTargetPath}
            handlers={handlersRef}
            cwd={cwd}
            t={t}
            listRef={listRef}
          />
        </div>
      )}

      {/* Last, pinned to the bottom: at the top it pushed every row down as
          a drag came in, so the row under the pointer changed. Drags pass
          through it to the row it covers. */}
      {fileDragActive && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: "sticky",
            bottom: 0,
            zIndex: 1,
            marginTop: "auto",
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "6px 8px",
            borderTop: "1px solid var(--border)",
            background: "var(--bg-panel)",
            fontSize: 11,
            color: "var(--accent)",
            userSelect: "none",
            pointerEvents: "none",
          }}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
            <path d="M12 16V4" />
            <path d="m7 9 5-5 5 5" />
            <path d="M5 20h14" />
          </svg>
          {t(draggingPath ? "files.dropToMove" : "files.dropToUpload", {
            directory: dropTargetPath
              ? (getRelativeFilePath(dropTargetPath, cwd) || dropTargetPath)
              : (getFileName(cwd) || cwd),
          })}
        </div>
      )}
    </div>
  );
});
