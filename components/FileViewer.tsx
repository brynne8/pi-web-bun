"use client";

import { workspaceDisplayPath } from "@/lib/project-groups";
import { CloseCurrentFileButton, FilePicker, FilePickerFallback, FileTabsContext } from "./TabBar";

import { memo, useContext, useEffect, useLayoutEffect, useState, useRef, useCallback, useMemo, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import type { SyntaxHighlighterProps } from "react-syntax-highlighter";
import SyntaxHighlighter from "react-syntax-highlighter/dist/esm/prism-light";
import renderSyntaxNode from "react-syntax-highlighter/dist/esm/create-element";
import vs from "react-syntax-highlighter/dist/esm/styles/prism/vs";
import vscDarkPlus from "react-syntax-highlighter/dist/esm/styles/prism/vsc-dark-plus";
import ReactMarkdown, { type Components } from "react-markdown";
import { useTheme } from "@/hooks/useTheme";
import { usePrismLanguage } from "@/hooks/usePrismLanguages";
import {
  DOCX_PREVIEW_MAX_BYTES,
  HTML_PREVIEW_MAX_BYTES,
  getFileExt,
  isAudioPath,
  isDocumentPreviewPath,
  isImagePath,
  isVideoPath,
} from "@/lib/file-types";
import { encodeFilePathForApi, getFileDirectory, getFileName, getRelativeFilePath } from "@/lib/file-paths";
import { FILE_WATCH_HEARTBEAT_MS, fileVersion, fileVersionChanged } from "@/lib/file-version";
import { injectSandboxedHtmlPolyfill } from "@/lib/html-sandbox-polyfill";
import { HTML_PREVIEW_SANDBOX } from "@/lib/html-preview-sandbox";
import {
  parsePickedLines,
  PICK_CANCEL,
  PICK_DONE,
  PICK_HELLO,
  PICK_READY,
  PICK_SET,
  pickedMentionPath,
} from "@/lib/html-preview-pick-client";
import { HIDDEN_PAGE_GRACE_MS, usePageHiddenFor } from "@/hooks/usePageHidden";
import { pageId, trackEventSource } from "@/lib/page-debug";
import { openEventStream, type EventStream } from "@/lib/shared-event-source";
import { resolveLocalFileHref, resolveLocalFileLink, shouldOpenLocalFileInApp, type FileLineRange, type FileLinkTarget } from "@/lib/file-links";
import { splitMarkdownMetadata } from "@/lib/frontmatter";
import { jumpToMarkdownFragment, markdownAppUrlTransform, markdownPreviewRehypePlugins, markdownPreviewRemarkPlugins, markdownUrlTransform, normalizeDisplayMath } from "@/lib/markdown";
import { CodeBlock, MermaidBlock } from "./MermaidBlock";
import { PlantUmlBlock } from "./PlantUmlBlock";
import { isPlantUmlLang } from "@/lib/plantuml";
import { DelimitedTable } from "./DelimitedTable";
import { isDelimitedTablePath } from "@/lib/delimited-table";
import { decideFileDisplay } from "@/lib/file-viewer-display";
import { FrontmatterCard } from "./FrontmatterCard";
import { FileTextEditor } from "./FileTextEditor";
import { MarkdownContentsButton } from "./MarkdownContentsButton";
import { copyText } from "@/lib/clipboard";
import {
  endFileDraft,
  getFileDraft,
  getFileDraftRevision,
  fileDraftAfterSave,
  isFileDraftDirty,
  markFileDraftConflict,
  rebaseFileDraft,
  startFileDraft,
  useFileDraft,
} from "@/lib/file-drafts";
import { saveTextFile } from "@/lib/file-manage-client";
import type { TextEditBlockReason, TextEditInfo } from "@/lib/text-edit";
import type { MessageKey } from "@/lib/i18n/types";
import { editableText } from "@/lib/text-editor";
import { DownloadIcon, MoreIcon, PencilIcon, SearchIcon } from "./SidebarIcons";
import { QuoteSelectionPopover, type QuoteSelectionPopoverProps } from "./QuoteSelectionPopover";
import { SidebarMenu } from "./SidebarMenu";
import { useIsMobile } from "@/hooks/useIsMobile";
import { diffClipboardText, diffGapLabel, isOneSidedPatch, parseUnifiedPatch, unifiedDiffLines, type SplitDiffCell, type SplitDiffCellType, type SplitDiffGap, type SplitDiffRow, type UnifiedDiffLine } from "@/lib/patch";
import type { GitFileDiffResponse } from "@/lib/git-types";
import { useI18n } from "@/hooks/useI18n";
import { useLazyMarkdownPlugins } from "@/hooks/useLazyMarkdownPlugins";
import { useVirtualLines } from "@/hooks/useVirtualLines";
import { usePreviewSelectAll } from "@/hooks/usePreviewSelectAll";
import { blockSpacerHeights, highlightBlocks } from "@/lib/source-window";
import { findSourceMatches, SOURCE_SEARCH_MAX_BYTES } from "@/lib/source-search";
import {
  resolveInitialFileDisplayMode,
  resolveInitialWrapLines,
  type FileViewerDisplayMode as DisplayMode,
  type FileViewerState,
} from "@/lib/file-viewer-state";

import { SOURCE_HIGHLIGHT_MAX_CHARS, sourceLineClassName } from "@/lib/file-viewer-source";

export type { FileViewerState } from "@/lib/file-viewer-state";

interface Props {
  filePath: string;
  cwd?: string;
  sourceSessionId?: string | null;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  onMentionLines?: (relativePath: string, startLine: number, endLine: number) => void;
  /** Insert this file's relative path into the chat input (a mention). */
  onAtMention?: (relativePath: string, isDir: boolean) => void;
  /** Quote text selected in the Markdown preview; absent while the setting is off or the tab is not shown. */
  quoteActions?: Omit<QuoteSelectionPopoverProps, "rootRef" | "filePath">;
  onLocate?: () => void;
  gitRefreshKey?: number;
  initialDisplayMode?: DisplayMode;
  /** PDF page to open on first render (`#page=N` from a markdown link). */
  initialPage?: number;
  /** Source lines to show and mark on first render (`:42`, `:10-20` from a link). */
  initialLines?: FileLineRange;
  initialState?: FileViewerState;
  onStateChange?: (state: FileViewerState) => void;
  watchEnabled?: boolean;
}

interface FileData {
  content: string;
  language: string;
  size: number;
  nextOffset: number;
  truncated: boolean;
  mtime?: string;
  // A NUL in the first bytes (lib/text-preview.ts): no text view, only the download.
  binary?: boolean;
  // A first chunk's answer to whether the file can be edited here (ADR 0009).
  edit?: TextEditInfo;
}

/**
 * Rows past which a diff view drops the highlighter: react-syntax-highlighter
 * rebuilds every token element on each render, so a diff wider than this draws
 * its rows as plain text. The source view has no cap of its own — it tokenizes
 * the lines around the viewport (see `lib/source-window.ts`).
 */
export const SOURCE_HIGHLIGHT_MAX_LINES = 1_000;

const NOT_EDITABLE_KEYS: Record<TextEditBlockReason, MessageKey> = {
  size: "files.notEditableSize",
  encoding: "files.notEditableEncoding",
  lineEndings: "files.notEditableLineEndings",
  access: "files.notEditableAccess",
};
/** Source wrapping for read snapshots and turn changes. */
export function WrapToggleButton({ wrapLines, onToggle }: {
  wrapLines: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={onToggle}
      title={wrapLines ? t("i18n.disableWrap") : t("i18n.enableWrap")}
      aria-label={wrapLines ? t("i18n.disableWrap") : t("i18n.enableWrap")}
      aria-pressed={wrapLines}
      className="file-viewer-icon-button"
      style={{
        background: wrapLines ? "var(--bg-selected)" : "transparent",
        color: wrapLines ? "var(--text)" : "var(--text-muted)",
      }}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 6h18" />
        <path d="M3 12h15a3 3 0 1 1 0 6h-4" />
        <path d="m16 16-2 2 2 2" />
        <path d="M3 18h7" />
      </svg>
    </button>
  );
}

// The source view's font and gutter, shared with components/ReadSnapshotViewer
// so a read's slice and the live file read identically.
export const FILE_CODE_STYLE: CSSProperties = {
  fontFamily: "var(--font-mono)",
  fontWeight: "var(--font-mono-weight)",
  fontSize: 12,
  lineHeight: 1.6,
};

// Prism's light theme colors <pre> with backgroundColor, its dark theme with
// the background shorthand. The source view sets backgroundColor itself and the
// dark theme's shorthand is dropped, as CodeBlock does: a theme switch then never
// makes React remove one beside the other (it warned, and the view lost its
// background).
export const fileViewerDarkTheme = {
  ...vscDarkPlus,
  'pre[class*="language-"]': {
    ...vscDarkPlus['pre[class*="language-"]'],
  },
};
delete fileViewerDarkTheme['pre[class*="language-"]'].background;

// The gutter stays put while the source scrolls sideways: `position: sticky`
// against the viewer's own scrolling box. It has room to travel because every
// row spans the widest line (the <pre> or wrapper is `width: max-content` and a
// row is `min-width: 100%`), so no line's number scrolls away behind its text.
// `lineHeight` is FILE_CODE_STYLE's 12px * 1.6 so both columns share one line box.
export const FILE_LINE_NUMBER_WIDTH = 48;

/**
 * The source view's line numbers in their own column, beside the code scroller
 * (see the source branch of `TextFileViewer`): one absolutely positioned cell
 * per rendered line, at the line's own offset and with its measured height, so
 * a wrapped line's number sits on that line's first row.
 */
export const FILE_GUTTER_NUMBER_STYLE: CSSProperties = {
  padding: "0 10px",
  boxSizing: "border-box",
  textAlign: "right",
  color: "var(--text-dim)",
  fontFamily: "var(--font-mono)",
  fontWeight: "var(--font-mono-weight)",
  fontSize: 11,
  fontStyle: "normal",
  fontVariantNumeric: "tabular-nums",
  lineHeight: "19.2px",
  userSelect: "none",
};

export const FILE_LINE_NUMBER_STYLE: CSSProperties = {
  position: "sticky",
  left: 0,
  zIndex: 1,
  width: FILE_LINE_NUMBER_WIDTH,
  minWidth: FILE_LINE_NUMBER_WIDTH,
  padding: "0 10px",
  textAlign: "right",
  color: "var(--text-dim)",
  background: "var(--bg-panel)",
  borderRight: "1px solid var(--border)",
  fontFamily: "var(--font-mono)",
  fontWeight: "var(--font-mono-weight)",
  fontSize: 11,
  fontStyle: "normal",
  fontVariantNumeric: "tabular-nums",
  lineHeight: "19.2px",
  userSelect: "none",
  flexShrink: 0,
  verticalAlign: "top",
};


// The same numbers, pinned, for views short enough that the browser repositioning
// them per scroll stays free: the highlighted source view and a diff that short.
// A 24,000-line log in the plain fallback scrolled with 50-67 ms frames pinned.
const FILE_PINNED_LINE_NUMBER_STYLE: CSSProperties = {
  ...FILE_LINE_NUMBER_STYLE,
  position: "sticky",
  left: 0,
  zIndex: 1,
};
type SourceCodeRendererProps = Parameters<NonNullable<SyntaxHighlighterProps["renderer"]>>[0] & {
  wrapLines: boolean;
  /** The file line the first rendered row is, for a slice read from mid-file. */
  firstLine?: number;
  /** The lines a link pointed at, marked and scrolled to. */
  targetLines?: FileLineRange;
};

/**
 * Scroll the viewer's own box to a link's lines: a range that fits is centred,
 * a longer one starts a line below the top. Never `scrollIntoView()`, which
 * also scrolls the panel's `overflow: hidden` ancestors. False while the first
 * line is not rendered (not loaded yet, or past the end of the file).
 */
function scrollToSourceLines(content: HTMLElement, lines: FileLineRange): boolean {
  const row = (line: number) => content.querySelector<HTMLElement>(`.file-source-line[data-line-number="${line}"]`);
  const first = row(lines.start);
  if (!first) return false;
  const last = row(lines.end) ?? first;
  const box = content.getBoundingClientRect();
  const top = first.getBoundingClientRect().top - box.top + content.scrollTop;
  const height = last.getBoundingClientRect().bottom - box.top + content.scrollTop - top;
  const room = content.clientHeight;
  content.scrollTop = Math.max(0, height <= room ? top - (room - height) / 2 : top - first.offsetHeight);
  content.scrollLeft = 0;
  return true;
}

interface SelectedLineRange {
  startLine: number;
  endLine: number;
}

function closestSourceLine(node: Node): HTMLElement | null {
  const element = node.nodeType === Node.ELEMENT_NODE
    ? node as Element
    : node.parentElement;
  return element?.closest<HTMLElement>(".file-source-line[data-line-number]") ?? null;
}

function getSelectedSourceLineRange(root: HTMLElement, selection: Selection | null): SelectedLineRange | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;

  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;

  let startElement = closestSourceLine(range.startContainer);
  let endElement = closestSourceLine(range.endContainer);
  if (!startElement || !endElement || !root.contains(startElement) || !root.contains(endElement)) return null;

  let startLine = Number(startElement.dataset.lineNumber);
  let endLine = Number(endElement.dataset.lineNumber);
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine)) return null;

  if (startLine < endLine) {
    // Browser ranges can start at the end of the preceding line or end at the
    // start of the following line. Exclude either boundary line when none of
    // its source text is actually selected.
    const startContent = startElement.querySelector<HTMLElement>(".file-source-line-content");
    if (startContent?.contains(range.startContainer)) {
      const selectedSuffix = document.createRange();
      selectedSuffix.selectNodeContents(startContent);
      selectedSuffix.setStart(range.startContainer, range.startOffset);
      if (selectedSuffix.toString().length === 0) {
        const nextLine = startElement.nextElementSibling;
        if (nextLine instanceof HTMLElement && nextLine.matches(".file-source-line[data-line-number]")) {
          startElement = nextLine;
          startLine = Number(startElement.dataset.lineNumber);
        }
      }
    }

    const endContent = endElement.querySelector<HTMLElement>(".file-source-line-content");
    if (endContent?.contains(range.endContainer)) {
      const selectedPrefix = document.createRange();
      selectedPrefix.selectNodeContents(endContent);
      selectedPrefix.setEnd(range.endContainer, range.endOffset);
      if (selectedPrefix.toString().length === 0) {
        const previousLine = endElement.previousElementSibling;
        if (previousLine instanceof HTMLElement && previousLine.matches(".file-source-line[data-line-number]")) {
          endElement = previousLine;
          endLine = Number(endElement.dataset.lineNumber);
        }
      }
    }
  }

  if (startLine > endLine) return null;
  return { startLine, endLine };
}

export function SourceCodeRenderer({ rows, stylesheet, useInlineStyles, wrapLines, firstLine = 1, targetLines }: SourceCodeRendererProps) {
  return rows.map((row, lineIndex) => {
    const children = row.children ?? [];
    const firstChildClasses = children[0]?.properties?.className;
    const hasLineNumber = Array.isArray(firstChildClasses)
      && firstChildClasses.includes("react-syntax-highlighter-line-number");
    const lineNumberNode = hasLineNumber ? children[0] : null;
    const contentNodes = hasLineNumber ? children.slice(1) : children;

    // A row whose tokens change in number (the language arriving after plain text, a changed
    // file read again) mounts anew: React builds its tokens off the page and inserts the row
    // once. Updated in place, each new token looked past every other new one for its place,
    // which on one 256 KB line held the page for 16-24 s.
    return (
      <span
        className={sourceLineClassName(firstLine + lineIndex, targetLines)}
        data-line-number={firstLine + lineIndex}
        key={`source-line-${lineIndex}-${contentNodes.length}`}
        style={{ display: "flex", minWidth: "100%" }}
      >
        {lineNumberNode && renderSyntaxNode({
          node: lineNumberNode,
          stylesheet,
          useInlineStyles,
          key: `source-line-number-${lineIndex}`,
        })}
        <span
          className="file-source-line-content"
          style={{
            flex: "1 1 auto",
            minWidth: 0,
            overflowWrap: wrapLines ? "anywhere" : "normal",
            whiteSpace: wrapLines ? "pre-wrap" : "pre",
          }}
        >
          {contentNodes.map((node, tokenIndex) => renderSyntaxNode({
            node,
            stylesheet,
            useInlineStyles,
            key: `source-token-${lineIndex}-${tokenIndex}`,
          }))}
        </span>
      </span>
    );
  });
}

interface SourceBlockProps {
  lines: string[];
  start: number;
  end: number;
  contextStart: number;
  language: string;
  prismReady: boolean;
  isDark: boolean;
  wrapLines: boolean;
}

/**
 * One highlighted block of the source view: `[start, end)` is rendered, the
 * lines from `contextStart` are handed to Prism as context so a block starting
 * inside a multi-line construct keeps its tokens. `memo` keeps the token tree
 * while scrolling inside the block; unchanged props (the full line array is
 * stable) reuse it.
 */
const SourceBlock = memo(function SourceBlock({
  lines,
  start,
  end,
  contextStart,
  language,
  prismReady,
  isDark,
  wrapLines,
}: SourceBlockProps) {
  const contextLines = start - contextStart;
  const code = useMemo(
    () => lines.slice(contextStart, end).join("\n"),
    [lines, contextStart, end],
  );
  return (
    <SyntaxHighlighter
      className={wrapLines ? "file-source-view is-wrapped" : "file-source-view"}
      language={language === "text" || !prismReady ? "plaintext" : language}
      style={isDark ? fileViewerDarkTheme : vs}
      showLineNumbers={false}
      startingLineNumber={start + 1}
      customStyle={{
        margin: 0,
        padding: 0,
        border: 0,
        backgroundColor: "var(--bg)",
        ...FILE_CODE_STYLE,
        width: wrapLines ? "100%" : "max-content",
        minWidth: "100%",
        overflow: "visible",
      }}
      codeTagProps={{
        style: {
          fontFamily: "var(--font-mono)",
          fontWeight: "var(--font-mono-weight)",
          overflowWrap: wrapLines ? "anywhere" : "normal",
        },
      }}
      renderer={(rendererProps) => (
        <SourceCodeRenderer
          {...rendererProps}
          rows={rendererProps.rows.slice(contextLines)}
          wrapLines={wrapLines}
          firstLine={start + 1}
        />
      )}
      wrapLongLines={wrapLines}
    >
      {code}
    </SyntaxHighlighter>
  );
});

// The source view scrolls vertically in the outer box, but its lines live in a
// viewport-tall column pair, so the two layers ride the scroll with a transform:
// one write per scroll event, on the compositor, and never through the style
// prop (React would reset it on the next render).
function applySourceScroll(scrollTop: number, code: HTMLDivElement | null, gutter: HTMLDivElement | null): void {
  const transform = `translateY(${-scrollTop}px)`;
  if (code) code.style.transform = transform;
  if (gutter) gutter.style.transform = transform;
}

function getFileApiUrl(
  filePath: string,
  type: "read" | "download" | "meta" | "preview" | "watch" | "html-preview",
  sourceSessionId?: string | null,
  params: Record<string, string | number | undefined> = {},
): string {
  const encoded = encodeFilePathForApi(filePath);
  const searchParams = new URLSearchParams({ type });
  if (sourceSessionId) searchParams.set("sessionId", sourceSessionId);
  // A watch is a stream: the page that holds it, for the Debug panel's connected pages.
  if (type === "watch") searchParams.set("holder", pageId());
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) searchParams.set(key, String(value));
  }
  return `/api/files/${encoded}?${searchParams.toString()}`;
}

// Each load of a media or document preview gets a URL new to this page. The
// browser shows an image it already holds for a URL again, whatever the
// response's Cache-Control, so a counter local to one viewer (1 on every mount)
// showed a closed and reopened tab's old picture.
let previewLoads = 0;
function usePreviewUrl(filePath: string, type: "read" | "preview", sourceSessionId: string | null | undefined, bust: number): string {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new `bust` asks for a new load
  return useMemo(() => getFileApiUrl(filePath, type, sourceSessionId, { v: ++previewLoads }), [filePath, type, sourceSessionId, bust]);
}

/**
 * Keeps a viewer's file watch alive. The browser never retries an EventSource
 * whose reconnect got an HTTP error (a proxy's 502 while pi-web restarts), and a
 * half-open connection (sleep, a dropped NAT entry) goes quiet without one.
 * Either way the viewer opens a new watch; its `connected` reads the file again
 * if it changed meanwhile.
 */
function useWatchRecovery(): [number, (es: EventStream) => () => void] {
  const [attempt, setAttempt] = useState(0);
  const failures = useRef(0);
  const supervise = useCallback((es: EventStream) => {
    let stale: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const reopen = () => {
      clearTimeout(stale);
      es.close();
      retry ??= setTimeout(() => setAttempt((n) => n + 1), Math.min(1000 * 2 ** failures.current++, FILE_WATCH_HEARTBEAT_MS));
    };
    const alive = () => {
      clearTimeout(stale);
      stale = setTimeout(reopen, FILE_WATCH_HEARTBEAT_MS * 2.5);
    };
    es.addEventListener("connected", () => { failures.current = 0; });
    for (const name of ["connected", "change", "ping"]) es.addEventListener(name, alive);
    es.addEventListener("error", () => { if (es.readyState === EventSource.CLOSED) reopen(); });
    alive();
    return () => { clearTimeout(stale); clearTimeout(retry); };
  }, []);
  return [attempt, supervise];
}

interface FileBarProps extends Pick<Props, "filePath" | "sourceSessionId" | "onLocate"> {
  metadata: string;
  watching: boolean;
  deleted?: boolean;
  onReference?: () => void;
  referenceTitle?: string;
  onWrap?: () => void;
  wrapLines?: boolean;
  modes?: DisplayMode[];
  mode?: DisplayMode;
  onMode?: (mode: DisplayMode) => void;
  editActions?: ReactNode;
  pickAvailable?: boolean;
  picking?: boolean;
  onTogglePick?: () => void;
  children?: ReactNode;
}

function FileBar({ filePath, sourceSessionId, metadata, watching, deleted, onLocate,
  onReference, referenceTitle, wrapLines, onWrap, modes, mode, onMode, editActions,
  pickAvailable, picking, onTogglePick, children }: FileBarProps) {
  const tabs = useContext(FileTabsContext);
  const displayPath = workspaceDisplayPath(filePath);
  const { t } = useI18n();
  const mobile = useIsMobile();
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  useEffect(() => { if (!tabs) setOpener(null); }, [tabs]);
  const label = t("sidebar.moreActions");
  const download = () => {
    const link = document.createElement("a");
    link.href = getFileApiUrl(filePath, "download", sourceSessionId);
    link.download = getFileName(filePath);
    link.click();
  };
  return (
    <div className="file-viewer-toolbar">
      <div className="file-viewer-controls">
        {tabs && <FilePicker {...tabs} mode={mode && mode !== "source" ? t(`i18n.${mode}`) : undefined} />}
        {!editActions && !deleted && onLocate && (
          <button type="button" onClick={onLocate} data-file-hint={t("files.locateInTree")} aria-label={t("files.locateInTree")}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <circle cx="12" cy="12" r="7" /><path d="M12 2v5m0 10v5M2 12h5m10 0h5M12 12h.01" />
            </svg>
          </button>
        )}
        {!editActions && pickAvailable && onTogglePick && (
          <button type="button" onPointerDown={event => event.preventDefault()} onClick={onTogglePick}
            title={t("files.pickElement")} aria-label={t("files.pickElement")} aria-pressed={picking}
            style={{ background: picking ? "var(--bg-selected)" : "transparent", color: picking ? "var(--text)" : "var(--text-muted)" }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h7" />
              <path d="m13 13 8 3-3.5 1.5L16 21Z" />
            </svg>
          </button>
        )}
        {!editActions && onReference && (
          <button type="button" onPointerDown={event => event.preventDefault()} onClick={onReference}
            data-file-hint={referenceTitle ?? t("files.insertHint")} aria-label={referenceTitle ?? t("files.insertPath")}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M9 13a5 5 0 0 0 7.5.5l4-4a5 5 0 0 0-7-7l-2 2M15 11a5 5 0 0 0-7.5-.5l-4 4a5 5 0 0 0 7 7l2-2" />
            </svg>
          </button>
        )}
        {editActions}
        <div className="file-viewer-actions">
          {children}
          <button type="button" aria-haspopup="menu" aria-label={label} data-file-hint={t("files.moreHint")} aria-expanded={!!opener}
            onClick={event => setOpener(event.currentTarget)}><MoreIcon size={16} /></button>
        </div>
        <CloseCurrentFileButton />
      </div>
      {opener && tabs && <SidebarMenu open sheet={mobile} title={label} ariaLabel={label} width={260}
        anchor={{ kind: "rect", rect: opener.getBoundingClientRect(), align: "end" }}
        returnFocusTo={opener} onClose={() => setOpener(null)} cancelLabel={t("sidebar.cancel")}
        items={[
          { type: "custom", id: "path", content: (
            <div className="sidebar-menu-header file-menu-path" dir="auto">{displayPath}</div>
          ) },
          { type: "header", id: "meta", label: metadata },
          ...(!deleted ? [{ type: "header" as const, id: "sync", label: t(watching ? "i18n.liveSync" : "i18n.notWatching") }] : []),
          { type: "item", id: "copy", label: t("session.copyFile"), onSelect: () => { void copyText(displayPath).catch(() => {}); } },
          ...(editActions && !deleted && onLocate ? [{ type: "item" as const, id: "locate", label: t("files.locateInTree"), onSelect: onLocate }] : []),
          ...(editActions && onReference ? [{ type: "item" as const, id: "reference", label: t("files.insertPath"), onSelect: onReference }] : []),
          ...(modes && modes.length > 1 && onMode ? modes.map(value => ({
            type: "item" as const, id: value, checked: value === mode, label: t(`i18n.${value}`),
            title: value === "diff" ? t("i18n.compareHead") : undefined, onSelect: () => onMode(value),
          })) : []),
          ...(onWrap ? [{ type: "item" as const, id: "wrap", checked: wrapLines,
            label: t(wrapLines ? "i18n.disableWrap" : "i18n.enableWrap"), onSelect: onWrap }] : []),
          ...(!deleted ? [{ type: "item" as const, id: "download", icon: <DownloadIcon size={16} />,
            label: t("i18n.downloadFile"), onSelect: download }] : []),
        ]} />}
    </div>
  );
}

// The same rows the tool card's split diff parses, in one column; see `unifiedDiffLines()`.
// A gap row rides along, so a fold's skipped count includes the unchanged lines
// a patch leaves out between two hunks.
type DiffLine = UnifiedDiffLine | SplitDiffGap;
type DiffGap = SplitDiffGap;
// A gap row is counted by a fold, never drawn as a line of the diff.

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function diffLines(patch: string): DiffLine[] {
  const files = parseUnifiedPatch(patch);
  if (!files) return [];
  return files.flatMap(unifiedDiffLines);
}

// Renders one diff line's text through the same Prism pipeline the source view uses. The
// red/green row background, gutter and +/- marker are drawn by the row itself; this only colors
// the code tokens, with no <pre> wrapper so the inline flow layout stays intact. Memoized: a
// render of the view for any other reason reuses each line's tokens instead of running Prism
// on every line again.
const DiffLineCode = memo(function DiffLineCode({
  text,
  language,
  prismReady,
  isDark,
  wrapLines,
}: {
  text: string;
  language: string;
  prismReady: boolean;
  isDark: boolean;
  wrapLines: boolean;
}) {
  if (!prismReady || language === "text" || !text) {
    return <>{text || "\u00a0"}</>;
  }
  return (
    <SyntaxHighlighter
      language={language}
      style={isDark ? fileViewerDarkTheme : vs}
      showLineNumbers={false}
      wrapLongLines={wrapLines}
      PreTag="span"
      CodeTag="span"
      // The theme's <pre> rules (vs draws a border, both set `white-space: pre` and their own
      // font) would land on this wrapper span, so they are reset and the row keeps its 20.8px
      // line box. The code span's `white-space` is the highlighter's own (`wrapLongLines`), so
      // the wrap toggle reaches it as a prop.
      customStyle={{
        margin: 0,
        padding: 0,
        border: 0,
        backgroundColor: "transparent",
        display: "inline",
        overflow: "visible",
        fontFamily: "inherit",
        fontSize: "inherit",
        lineHeight: "inherit",
        whiteSpace: "inherit",
        overflowWrap: "inherit",
      }}
      codeTagProps={{
        style: {
          fontFamily: "var(--font-mono)",
          fontWeight: "var(--font-mono-weight)",
        },
      }}
    >
      {text}
    </SyntaxHighlighter>
  );
});

/** Two code columns side by side, or one column; the chat's patch cards take the same two. */
type DiffLayout = "split" | "stacked";

const SPLIT_DIFF_MIN_WIDTH = 520;

/**
 * The diff layout the viewer's own box has room for. Its width, not the
 * window's: a desktop window can hold a file panel as narrow as a phone.
 */
export function useDiffLayout(box: HTMLElement | null): DiffLayout {
  const [layout, setLayout] = useState<DiffLayout>("stacked");
  useLayoutEffect(() => {
    if (!box) return;
    const update = () => {
      // A hidden kept-alive tab reports 0 width; keep its last layout so
      // hiding and showing it again re-renders nothing.
      if (box.clientWidth === 0) return;
      setLayout(box.clientWidth >= SPLIT_DIFF_MIN_WIDTH ? "split" : "stacked");
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(box);
    return () => observer.disconnect();
  }, [box]);
  return layout;
}

// A row of the two-column diff: the old line beside the new one. Hunk headers
// carry no file content and are dropped, as in the one-column view.
type DiffRow = Extract<SplitDiffRow, { type: "line" }>;

function diffRows(patch: string): Array<DiffRow | DiffGap> {
  const files = parseUnifiedPatch(patch);
  if (!files) return [];
  return files.flatMap((file) => file.rows.filter((row): row is DiffRow | DiffGap => row.type !== "hunk"));
}

type DiffSegment<T> = { hidden: true; count: number | null } | { hidden: false; items: T[] };

// Show DIFF_CONTEXT lines around each change and fold the rest. Folded lines
// and the lines the patch leaves out between hunks share one marker; its count
// is unknown when a gap's is.
const DIFF_CONTEXT = 3;

/** The characters of a diff's shown lines: Prism's cost follows them (SOURCE_HIGHLIGHT_MAX_CHARS). */
function shownChars<T>(segments: DiffSegment<T>[], length: (item: T) => number): number {
  let chars = 0;
  for (const seg of segments) {
    if (!seg.hidden) for (const item of seg.items) chars += length(item);
  }
  return chars;
}

function collapseDiff<T extends { type: string }>(
  diff: Array<T | DiffGap>,
  isChange: (item: T) => boolean,
): { segments: DiffSegment<T>[]; shown: number } {
  const isGap = (item: T | DiffGap): item is DiffGap => item.type === "gap";
  const visible = new Set<number>();
  diff.forEach((item, index) => {
    if (isGap(item) || !isChange(item)) return;
    for (let j = Math.max(0, index - DIFF_CONTEXT); j <= Math.min(diff.length - 1, index + DIFF_CONTEXT); j++) {
      visible.add(j);
    }
  });
  const isShown = (j: number) => !isGap(diff[j]) && visible.has(j);
  const segments: DiffSegment<T>[] = [];
  let shown = 0;
  let i = 0;
  while (i < diff.length) {
    if (isShown(i)) {
      const items: T[] = [];
      while (i < diff.length && isShown(i)) {
        const item = diff[i];
        if (!isGap(item)) items.push(item);
        i++;
      }
      shown += items.length;
      segments.push({ hidden: false, items });
    } else {
      let count: number | null = 0;
      while (i < diff.length && !isShown(i)) {
        const item = diff[i];
        const skipped = isGap(item) ? item.count : 1;
        count = count === null || skipped === null ? null : count + skipped;
        i++;
      }
      segments.push({ hidden: true, count });
    }
  }
  return { segments, shown };
}

const DIFF_ADDED_BACKGROUND = "rgba(0,200,80,0.12)";
const DIFF_REMOVED_BACKGROUND = "rgba(240,60,60,0.14)";

function diffChangeBackground(type: SplitDiffCellType): string {
  return type === "added"
    ? DIFF_ADDED_BACKGROUND
    : type === "removed"
    ? DIFF_REMOVED_BACKGROUND
    : type === "empty"
    ? "var(--bg-subtle)"
    : "transparent";
}

function diffChangeBorder(type: SplitDiffCellType): string {
  return type === "added"
    ? "3px solid #4ade80"
    : type === "removed"
    ? "3px solid #f87171"
    : "3px solid transparent";
}

function DiffGapMarker({ count }: { count: number | null }) {
  const { t } = useI18n();
  return (
    <div
      style={{
        gridColumn: "1 / -1",
        padding: "2px 16px",
        color: "var(--text-dim)",
        background: "var(--bg-panel)",
        fontSize: 11,
        borderTop: "1px solid var(--border)",
        borderBottom: "1px solid var(--border)",
      }}
    >
      {count === null ? "⋯" : `⋯ ${diffGapLabel(count, t)}`}
    </div>
  );
}

// Parsing a document takes a few hundred ms, and the viewer renders with every update of the shell.
const MemoizedMarkdown = memo(ReactMarkdown);

export function DiffView({
  patch,
  wrapLines,
  language = "text",
  prismReady = false,
  isDark = false,
  layout = "stacked",
}: {
  patch: string;
  wrapLines: boolean;
  language?: string;
  prismReady?: boolean;
  isDark?: boolean;
  layout?: DiffLayout;
}) {
  const { t } = useI18n();
  if (layout === "split") {
    return <SplitDiffView patch={patch} language={language} prismReady={prismReady} isDark={isDark} />;
  }
  const diff = diffLines(patch);

  const isChange = (l: DiffLine) => l.type === "added" || l.type === "removed";
  const hasChanges = diff.some((l) => l.type !== "gap" && isChange(l));
  if (!hasChanges) {
    return (
      <div style={{ padding: "12px 16px", fontSize: 12, color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
        {t("i18n.noChanges")}
      </div>
    );
  }

  const { segments, shown } = collapseDiff(diff, isChange);
  const lineNumberStyle = shown <= SOURCE_HIGHLIGHT_MAX_LINES
    ? FILE_PINNED_LINE_NUMBER_STYLE
    : FILE_LINE_NUMBER_STYLE;
  // Highlight code tokens on every visible line once Prism languages are loaded,
  // but fall back to plain text for oversized diffs (same ceiling as the source
  // view, where react-syntax-highlighter is replaced by a row renderer).
  const highlight = language !== "text" && prismReady && shown <= SOURCE_HIGHLIGHT_MAX_LINES
    && shownChars(segments, (line) => line.text.length) <= SOURCE_HIGHLIGHT_MAX_CHARS;

  return (
    <div
      className="file-diff-view"
      style={{
        width: wrapLines ? "100%" : "max-content",
        minWidth: "100%",
        ...FILE_CODE_STYLE,
      }}
    >
      {segments.map((seg, si) => {
        if (seg.hidden) return <DiffGapMarker key={si} count={seg.count} />;
        const lines = seg.items.map((line, li) => {
          const prefix =
            line.type === "added" ? "+" : line.type === "removed" ? "-" : " ";
          const prefixColor =
            line.type === "added" ? "var(--success)" : line.type === "removed" ? "var(--danger)" : "var(--text-dim)";

          return (
            <div
              key={li}
              className="file-diff-line"
              style={{
                display: "flex",
                minWidth: "100%",
                background: diffChangeBackground(line.type),
                borderLeft: diffChangeBorder(line.type),
              }}
            >
              <span
                style={lineNumberStyle}
                className="file-diff-gutter"
              >
                {line.type === "removed" ? line.oldLineNo : line.newLineNo}
              </span>
              <span
                className="file-diff-marker"
                style={{
                  minWidth: 16,
                  padding: "0 6px",
                  color: prefixColor,
                  userSelect: "none",
                  flexShrink: 0,
                  fontWeight: 600,
                }}
              >
                {prefix}
              </span>
              <span
                className="file-diff-line-content"
                style={{
                  flexShrink: wrapLines ? 1 : 0,
                  minWidth: 0,
                  padding: "0 8px 0 0",
                  whiteSpace: wrapLines ? "pre-wrap" : "pre",
                  overflowWrap: wrapLines ? "anywhere" : "normal",
                  color: "var(--text)",
                }}
              >
                {highlight
                  ? (
                    <DiffLineCode
                      text={line.text || ""}
                      language={language}
                      prismReady={prismReady}
                      isDark={isDark}
                      wrapLines={wrapLines}
                    />
                  )
                  : (line.text || " ")}
              </span>
            </div>
          );
        });
        return <div key={si}>{lines}</div>;
      })}
    </div>
  );
}

/**
 * The old file beside the new one, from the rows the chat's patch cards parse.
 * One grid of two equal columns, so a line keeps its neighbour on the other
 * side level with it. Its lines always wrap, as the patch cards' do: unwrapped,
 * a column must be as wide as the longest line on either side, and in a panel
 * narrower than one long line the new side sat wholly off screen.
 */
export function SplitDiffView({
  patch,
  language,
  prismReady,
  isDark,
}: {
  patch: string;
  language: string;
  prismReady: boolean;
  isDark: boolean;
}) {
  const { t } = useI18n();
  const rows = diffRows(patch);
  const isChange = (row: DiffRow) => row.left.type !== "context" || row.right.type !== "context";
  if (!rows.some((row) => row.type !== "gap" && isChange(row))) {
    return (
      <div style={{ padding: "12px 16px", fontSize: 12, color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
        {t("i18n.noChanges")}
      </div>
    );
  }

  const { segments, shown } = collapseDiff(rows, isChange);
  // Each row is two highlighted lines: the same budget of lines as one column.
  const highlight = language !== "text" && prismReady && shown * 2 <= SOURCE_HIGHLIGHT_MAX_LINES
    && shownChars(segments, (row) => row.left.text.length + row.right.text.length) <= SOURCE_HIGHLIGHT_MAX_CHARS;
  const cell = (cell: SplitDiffCell, side: "left" | "right", key: string) => (
    <div
      key={key}
      className="file-diff-line"
      style={{
        display: "flex",
        minWidth: 0,
        background: diffChangeBackground(cell.type),
        borderLeft: diffChangeBorder(cell.type),
        borderRight: side === "left" ? "1px solid var(--border)" : undefined,
      }}
    >
      <span style={FILE_LINE_NUMBER_STYLE} className="file-diff-gutter">{cell.lineNo ?? ""}</span>
      <span
        className="file-diff-marker"
        style={{
          minWidth: 16,
          padding: "0 6px",
          color: cell.type === "added" ? "var(--success)" : cell.type === "removed" ? "var(--danger)" : "var(--text-dim)",
          userSelect: "none",
          flexShrink: 0,
          fontWeight: 600,
        }}
      >
        {cell.type === "added" ? "+" : cell.type === "removed" ? "-" : " "}
      </span>
      <span
        className="file-diff-line-content"
        style={{
          flex: "1 1 auto",
          minWidth: 0,
          padding: "0 8px 0 0",
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          color: "var(--text)",
        }}
      >
        {highlight && cell.type !== "empty"
          ? <DiffLineCode text={cell.text} language={language} prismReady={prismReady} isDark={isDark} wrapLines />
          : (cell.text || " ")}
      </span>
    </div>
  );

  return (
    <div
      className="file-diff-view is-split"
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
        ...FILE_CODE_STYLE,
      }}
    >
      {segments.flatMap((seg, si) => seg.hidden
        ? [<DiffGapMarker key={si} count={seg.count} />]
        : seg.items.flatMap((row, ri) => [
          cell(row.left, "left", `${si}-${ri}-left`),
          cell(row.right, "right", `${si}-${ri}-right`),
        ]))}
    </div>
  );
}

// Only primitive props: the viewer re-renders for reasons of its own (the
// sidebar toggled, a watch reconnecting), which must not tokenize up to
// SOURCE_HIGHLIGHT_MAX_LINES lines again.
const MemoizedDiffView = memo(DiffView);

function ImageViewer({ filePath, cwd, onLocate, onAtMention, sourceSessionId, watchEnabled = true }: Props) {
  const { t } = useI18n();
  const [watching, setWatching] = useState(false);
  const [watchAttempt, superviseWatch] = useWatchRecovery();
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const esRef = useRef<EventStream | null>(null);
  const syncRequestRef = useRef(0);
  // The version on screen; a reconnect that finds it unchanged loads nothing.
  const shownVersionRef = useRef<string | null>(null);

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";

  useEffect(() => {
    setBust(0);
    setSize(null);
    setNaturalSize(null);
    setError(null);
    setWatching(false);
    shownVersionRef.current = null;
  }, [filePath, sourceSessionId]);

  useEffect(() => {
    setWatching(false);

    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }

    if (!watchEnabled) return;

    let active = true;
    const synchronize = () => {
      const requestId = ++syncRequestRef.current;
      fetch(getFileApiUrl(filePath, "meta", sourceSessionId))
        .then((response) => response.json())
        .then((next: { size?: number; mtime?: string; error?: string }) => {
          if (!active || requestId !== syncRequestRef.current) return;
          if (next.error) {
            setError(next.error);
            return;
          }
          if (typeof next.size === "number") setSize(next.size);
          setError(null);
          const version = fileVersion(next);
          if (!fileVersionChanged(shownVersionRef.current, version)) return;
          shownVersionRef.current = version;
          setNaturalSize(null);
          setBust((value) => value + 1);
        })
        .catch((nextError) => {
          if (active && requestId === syncRequestRef.current) setError(String(nextError));
        });
    };

    const es = trackEventSource("file-watch", openEventStream(getFileApiUrl(filePath, "watch", sourceSessionId)), filePath);
    esRef.current = es;
    const stopSupervising = superviseWatch(es);

    es.addEventListener("connected", () => {
      setWatching(true);
      synchronize();
    });
    es.addEventListener("change", (e) => {
      syncRequestRef.current += 1;
      shownVersionRef.current = null;
      try {
        const d = JSON.parse((e as MessageEvent).data) as { size?: number; mtime?: string };
        shownVersionRef.current = fileVersion(d);
        if (typeof d.size === "number") setSize(d.size);
      } catch { /* ignore */ }
      setNaturalSize(null);
      setError(null);
      setBust((b) => b + 1);
    });
    const markDisconnected = () => {
      setWatching(false);
    };
    es.addEventListener("error", markDisconnected);
    es.onerror = markDisconnected;

    return () => {
      active = false;
      es.close();
      stopSupervising();
      if (esRef.current === es) esRef.current = null;
    };
  }, [filePath, sourceSessionId, watchEnabled, watchAttempt, superviseWatch]);

  const src = usePreviewUrl(filePath, "read", sourceSessionId, bust);

  const formatSizeStr = size != null ? formatSize(size) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <FileBar filePath={filePath} sourceSessionId={sourceSessionId} watching={watching}
        onLocate={onLocate} onReference={onAtMention && (() => onAtMention(getRelativeFilePath(filePath, cwd), false))}
        metadata={[ext || "image", naturalSize && `${naturalSize.w} × ${naturalSize.h}`, formatSizeStr].filter(Boolean).join(" · ")} />

      <div
        style={{
          flex: 1,
          overflow: "auto",
          background: "var(--bg-panel)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 16,
          backgroundImage:
            "linear-gradient(45deg, var(--bg) 25%, transparent 25%), linear-gradient(-45deg, var(--bg) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, var(--bg) 75%), linear-gradient(-45deg, transparent 75%, var(--bg) 75%)",
          backgroundSize: "16px 16px",
          backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0px",
        }}
      >
        {error ? (
          <div style={{ color: "var(--danger)", fontSize: 13 }}>{error}</div>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt={filePath}
            onLoad={(e) => {
              const img = e.currentTarget;
              setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
            }}
            onError={() => setError(t("files.imageLoadFailed"))}
            style={{
              maxWidth: "100%",
              maxHeight: "100%",
              objectFit: "contain",
              boxShadow: "0 2px 8px rgba(0,0,0,0.15)",
            }}
          />
        )}
      </div>
    </div>
  );
}

/** A recording's length as the browser's own player writes it: 4:07, then 1:04:07. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return "";
  const totalSeconds = Math.round(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = String(totalSeconds % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(mins).padStart(2, "0")}:${secs}` : `${mins}:${secs}`;
}

function AudioViewer({ filePath, cwd, onLocate, onAtMention, sourceSessionId, watchEnabled = true }: Props) {
  const { t } = useI18n();
  const [watching, setWatching] = useState(false);
  const [watchAttempt, superviseWatch] = useWatchRecovery();
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const esRef = useRef<EventStream | null>(null);
  const syncRequestRef = useRef(0);
  // The version on screen; a reconnect that finds it unchanged loads nothing.
  const shownVersionRef = useRef<string | null>(null);

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";

  useEffect(() => {
    setBust(0);
    setSize(null);
    setDuration(null);
    setError(null);
    setWatching(false);
    shownVersionRef.current = null;
  }, [filePath, sourceSessionId]);

  useEffect(() => {
    setWatching(false);

    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }

    if (!watchEnabled) return;

    let active = true;
    const synchronize = () => {
      const requestId = ++syncRequestRef.current;
      fetch(getFileApiUrl(filePath, "meta", sourceSessionId))
        .then((response) => response.json())
        .then((next: { size?: number; mtime?: string; error?: string }) => {
          if (!active || requestId !== syncRequestRef.current) return;
          if (next.error) {
            setError(next.error);
            return;
          }
          if (typeof next.size === "number") setSize(next.size);
          setError(null);
          const version = fileVersion(next);
          if (!fileVersionChanged(shownVersionRef.current, version)) return;
          shownVersionRef.current = version;
          setDuration(null);
          setBust((value) => value + 1);
        })
        .catch((nextError) => {
          if (active && requestId === syncRequestRef.current) setError(String(nextError));
        });
    };

    const es = trackEventSource("file-watch", openEventStream(getFileApiUrl(filePath, "watch", sourceSessionId)), filePath);
    esRef.current = es;
    const stopSupervising = superviseWatch(es);

    es.addEventListener("connected", () => {
      setWatching(true);
      synchronize();
    });
    es.addEventListener("change", (e) => {
      syncRequestRef.current += 1;
      shownVersionRef.current = null;
      try {
        const d = JSON.parse((e as MessageEvent).data) as { size?: number; mtime?: string };
        shownVersionRef.current = fileVersion(d);
        if (typeof d.size === "number") setSize(d.size);
      } catch { /* ignore */ }
      setDuration(null);
      setError(null);
      setBust((b) => b + 1);
    });
    const markDisconnected = () => {
      setWatching(false);
    };
    es.addEventListener("error", markDisconnected);
    es.onerror = markDisconnected;

    return () => {
      active = false;
      es.close();
      stopSupervising();
      if (esRef.current === es) esRef.current = null;
    };
  }, [filePath, sourceSessionId, watchEnabled, watchAttempt, superviseWatch]);

  const src = usePreviewUrl(filePath, "read", sourceSessionId, bust);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <FileBar filePath={filePath} sourceSessionId={sourceSessionId} watching={watching}
        onLocate={onLocate} onReference={onAtMention && (() => onAtMention(getRelativeFilePath(filePath, cwd), false))}
        metadata={[ext || "audio", duration != null && formatDuration(duration), size != null && formatSize(size)].filter(Boolean).join(" · ")} />

      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          background: "var(--bg-panel)",
        }}
      >
        <div style={{ width: "min(680px, 100%)" }}>
          {error && (
            <div style={{ color: "var(--danger)", fontSize: 13, marginBottom: 12, textAlign: "center" }}>
              {error}
            </div>
          )}
          <audio
            key={src}
            controls
            preload="metadata"
            src={src}
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
            onError={() => setError(t("files.audioLoadFailed"))}
            style={{ width: "100%" }}
          />
        </div>
      </div>
    </div>
  );
}

function VideoViewer({ filePath, cwd, onLocate, onAtMention, sourceSessionId, watchEnabled = true }: Props) {
  const { t } = useI18n();
  const [watching, setWatching] = useState(false);
  const [watchAttempt, superviseWatch] = useWatchRecovery();
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const esRef = useRef<EventStream | null>(null);
  const syncRequestRef = useRef(0);
  // The version on screen; a reconnect that finds it unchanged loads nothing.
  const shownVersionRef = useRef<string | null>(null);

  const ext = getFileName(filePath).toLowerCase().split(".").pop() ?? "";

  useEffect(() => {
    setBust(0);
    setSize(null);
    setDuration(null);
    setError(null);
    setWatching(false);
    shownVersionRef.current = null;
  }, [filePath, sourceSessionId]);

  useEffect(() => {
    setWatching(false);

    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }

    if (!watchEnabled) return;

    let active = true;
    const synchronize = () => {
      const requestId = ++syncRequestRef.current;
      fetch(getFileApiUrl(filePath, "meta", sourceSessionId))
        .then((response) => response.json())
        .then((next: { size?: number; mtime?: string; error?: string }) => {
          if (!active || requestId !== syncRequestRef.current) return;
          if (next.error) {
            setError(next.error);
            return;
          }
          if (typeof next.size === "number") setSize(next.size);
          setError(null);
          const version = fileVersion(next);
          if (!fileVersionChanged(shownVersionRef.current, version)) return;
          shownVersionRef.current = version;
          setDuration(null);
          setBust((value) => value + 1);
        })
        .catch((nextError) => {
          if (active && requestId === syncRequestRef.current) setError(String(nextError));
        });
    };

    const es = trackEventSource("file-watch", openEventStream(getFileApiUrl(filePath, "watch", sourceSessionId)), filePath);
    esRef.current = es;
    const stopSupervising = superviseWatch(es);

    es.addEventListener("connected", () => {
      setWatching(true);
      synchronize();
    });
    es.addEventListener("change", (e) => {
      syncRequestRef.current += 1;
      shownVersionRef.current = null;
      try {
        const d = JSON.parse((e as MessageEvent).data) as { size?: number; mtime?: string };
        shownVersionRef.current = fileVersion(d);
        if (typeof d.size === "number") setSize(d.size);
      } catch { /* ignore */ }
      setDuration(null);
      setError(null);
      setBust((b) => b + 1);
    });
    const markDisconnected = () => {
      setWatching(false);
    };
    es.addEventListener("error", markDisconnected);
    es.onerror = markDisconnected;

    return () => {
      active = false;
      es.close();
      stopSupervising();
      if (esRef.current === es) esRef.current = null;
    };
  }, [filePath, sourceSessionId, watchEnabled, watchAttempt, superviseWatch]);

  const src = usePreviewUrl(filePath, "read", sourceSessionId, bust);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <FileBar filePath={filePath} sourceSessionId={sourceSessionId} watching={watching}
        onLocate={onLocate} onReference={onAtMention && (() => onAtMention(getRelativeFilePath(filePath, cwd), false))}
        metadata={[ext || "video", duration != null && formatDuration(duration), size != null && formatSize(size)].filter(Boolean).join(" · ")} />

      <div
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          background: "var(--bg-panel)",
          minHeight: 0,
        }}
      >
        <div style={{ width: "min(960px, 100%)", height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minHeight: 0 }}>
          {error && (
            <div style={{ color: "var(--danger)", fontSize: 13, marginBottom: 12, textAlign: "center" }}>
              {error}
            </div>
          )}
          <video
            key={src}
            controls
            playsInline
            preload="metadata"
            src={src}
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
            onError={() => setError(t("files.videoLoadFailed"))}
            style={{ maxWidth: "100%", maxHeight: "100%" }}
          />
        </div>
      </div>
    </div>
  );
}

function DocumentViewer({ filePath, cwd, onLocate, onAtMention, sourceSessionId, initialPage, watchEnabled = true }: Props) {
  const { t } = useI18n();
  const [watching, setWatching] = useState(false);
  const [watchAttempt, superviseWatch] = useWatchRecovery();
  const [bust, setBust] = useState(0);
  const [size, setSize] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const esRef = useRef<EventStream | null>(null);
  const syncRequestRef = useRef(0);
  // The version on screen; a reconnect that finds it unchanged loads nothing.
  const shownVersionRef = useRef<string | null>(null);

  const ext = getFileExt(filePath);
  const isPdf = ext === "pdf";
  const pageFragment = isPdf && initialPage && initialPage > 0 ? `#page=${initialPage}` : "";
  const previewUrl = `${usePreviewUrl(filePath, isPdf ? "read" : "preview", sourceSessionId, bust)}${pageFragment}`;

  useEffect(() => {
    setBust(0);
    setSize(null);
    setError(null);
    setWatching(false);
    shownVersionRef.current = null;

    let active = true;
    const requestId = ++syncRequestRef.current;
    fetch(getFileApiUrl(filePath, "meta", sourceSessionId))
      .then((r) => r.json())
      .then((d: { size?: number; error?: string }) => {
        if (!active || requestId !== syncRequestRef.current) return;
        if (d.error) setError(d.error);
        if (typeof d.size === "number") {
          setSize(d.size);
          if (!isPdf && d.size > DOCX_PREVIEW_MAX_BYTES) {
            setError("DOCX too large for preview (>10MB)");
          }
        }
      })
      .catch((nextError) => {
        if (active && requestId === syncRequestRef.current) setError(String(nextError));
      });

    return () => {
      active = false;
    };
  }, [filePath, isPdf, sourceSessionId]);

  useEffect(() => {
    setWatching(false);

    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }

    if (!watchEnabled) return;

    let active = true;
    const synchronize = () => {
      const requestId = ++syncRequestRef.current;
      fetch(getFileApiUrl(filePath, "meta", sourceSessionId))
        .then((r) => r.json())
        .then((d: { size?: number; mtime?: string; error?: string }) => {
          if (!active || requestId !== syncRequestRef.current) return;
          if (d.error) {
            setError(d.error);
            return;
          }
          if (typeof d.size === "number") {
            setSize(d.size);
            if (!isPdf && d.size > DOCX_PREVIEW_MAX_BYTES) {
              setError("DOCX too large for preview (>10MB)");
              return;
            }
          }
          setError(null);
          const version = fileVersion(d);
          if (!fileVersionChanged(shownVersionRef.current, version)) return;
          shownVersionRef.current = version;
          setBust((value) => value + 1);
        })
        .catch((nextError) => {
          if (active && requestId === syncRequestRef.current) setError(String(nextError));
        });
    };

    const es = trackEventSource("file-watch", openEventStream(getFileApiUrl(filePath, "watch", sourceSessionId)), filePath);
    esRef.current = es;
    const stopSupervising = superviseWatch(es);

    es.addEventListener("connected", () => {
      setWatching(true);
      synchronize();
    });
    es.addEventListener("change", (e) => {
      syncRequestRef.current += 1;
      shownVersionRef.current = null;
      try {
        const d = JSON.parse((e as MessageEvent).data) as { size?: number; mtime?: string };
        shownVersionRef.current = fileVersion(d);
        if (typeof d.size === "number") {
          setSize(d.size);
          if (!isPdf && d.size > DOCX_PREVIEW_MAX_BYTES) {
            setError("DOCX too large for preview (>10MB)");
            return;
          }
        }
      } catch { /* ignore */ }
      setError(null);
      setBust((b) => b + 1);
    });
    const markDisconnected = () => {
      setWatching(false);
    };
    es.addEventListener("error", markDisconnected);
    es.onerror = markDisconnected;

    return () => {
      active = false;
      es.close();
      stopSupervising();
      if (esRef.current === es) esRef.current = null;
    };
  }, [filePath, isPdf, sourceSessionId, watchEnabled, watchAttempt, superviseWatch]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}>
      <FileBar filePath={filePath} sourceSessionId={sourceSessionId} watching={watching}
        onLocate={onLocate} onReference={onAtMention && (() => onAtMention(getRelativeFilePath(filePath, cwd), false))}
        metadata={[ext === "docx" ? "docx preview" : "pdf", size != null && formatSize(size)].filter(Boolean).join(" · ")} />

      <div style={{ flex: 1, minHeight: 0, background: "var(--bg-panel)" }}>
        {error ? (
          <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, color: "var(--danger)", fontSize: 13, textAlign: "center" }}>
            {error}
          </div>
        ) : (
          <iframe
            key={previewUrl}
            src={previewUrl}
            sandbox={isPdf ? undefined : "allow-same-origin"}
            title={t("i18n.previewFile", { file: getFileName(filePath) })}
            style={{ width: "100%", height: "100%", border: "none", background: isPdf ? "var(--bg)" : "#eef1f5" }}
          />
        )}
      </div>
    </div>
  );
}

export function FileViewer({
  filePath,
  cwd,
  sourceSessionId,
  onOpenFile,
  onMentionLines,
  onAtMention,
  quoteActions,
  onLocate,
  gitRefreshKey,
  initialDisplayMode,
  initialState,
  initialPage,
  initialLines,
  onStateChange,
  watchEnabled: watchRequested = true,
}: Props) {
  // A page hidden past the grace lets go of its file watch (#1283: one browser
  // connection each); the watch's `connected` on return re-reads the file if it
  // changed meanwhile.
  const pageHidden = usePageHiddenFor(HIDDEN_PAGE_GRACE_MS);
  const watchEnabled = watchRequested && !pageHidden;
  if (isImagePath(filePath)) {
    return <ImageViewer onLocate={onLocate} onAtMention={onAtMention} filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} watchEnabled={watchEnabled} />;
  }
  if (isAudioPath(filePath)) {
    return <AudioViewer onLocate={onLocate} onAtMention={onAtMention} filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} watchEnabled={watchEnabled} />;
  }
  if (isVideoPath(filePath)) {
    return <VideoViewer onLocate={onLocate} onAtMention={onAtMention} filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} watchEnabled={watchEnabled} />;
  }
  if (isDocumentPreviewPath(filePath)) {
    return <DocumentViewer onLocate={onLocate} onAtMention={onAtMention} filePath={filePath} cwd={cwd} sourceSessionId={sourceSessionId} initialPage={initialPage} watchEnabled={watchEnabled} />;
  }
  return (
    <TextFileViewer
      filePath={filePath}
      cwd={cwd}
      sourceSessionId={sourceSessionId}
      onOpenFile={onOpenFile}
      onMentionLines={onMentionLines}
      onAtMention={onAtMention}
      quoteActions={quoteActions}
      onLocate={onLocate}
      gitRefreshKey={gitRefreshKey}
      initialDisplayMode={initialDisplayMode}
      initialState={initialState}
      initialLines={initialLines}
      onStateChange={onStateChange}
      watchEnabled={watchEnabled}
    />
  );
}

/** A file's lines in the header: at least the loaded ones, until its last chunk is in. */
export function lineCountLabel(loadedLines: number, truncated: boolean): string {
  return `${loadedLines}${truncated ? "+" : ""} lines`;
}

function TextFileViewer({
  filePath,
  cwd,
  sourceSessionId,
  onOpenFile,
  onMentionLines,
  onAtMention,
  quoteActions,
  onLocate,
  gitRefreshKey,
  initialDisplayMode,
  initialState,
  initialLines,
  onStateChange,
  watchEnabled = true,
}: Props) {
  const { isDark } = useTheme();
  const { t } = useI18n();
  const [data, setData] = useState<FileData | null>(null);
  const [gitDiff, setGitDiff] = useState<GitFileDiffResponse | null>(null);
  const [gitDiffError, setGitDiffError] = useState<string | null>(null);
  const [gitDiffLoading, setGitDiffLoading] = useState(false);
  const [gitDiffResolved, setGitDiffResolved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestedInitialDisplayMode = resolveInitialFileDisplayMode(initialState, initialDisplayMode);
  const initialWrapLines = resolveInitialWrapLines(initialState, filePath);
  const initialScrollTop = initialState?.scrollTop ?? 0;
  const initialScrollLeft = initialState?.scrollLeft ?? 0;
  const [displayMode, setDisplayMode] = useState<DisplayMode>(requestedInitialDisplayMode);
  const [wrapLines, setWrapLines] = useState(initialWrapLines);
  const [watching, setWatching] = useState(false);
  const [watchAttempt, superviseWatch] = useWatchRecovery();
  const esRef = useRef<EventStream | null>(null);
  const contentRequestRef = useRef(0);
  // The version of the content on screen; a reconnect that finds it unchanged
  // keeps what is loaded (Load more chunks, scroll, highlighting).
  const shownVersionRef = useRef<string | null>(null);
  const gitDiffRequestRef = useRef(0);
  // The path whose diff is on its way, so the same question is not asked twice: opening a
  // tab and the watcher's `connected` synchronize run within a few frames of each other.
  const gitDiffInFlightRef = useRef<string | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const markdownPreviewRef = useRef<HTMLDivElement | null>(null);
  // The content box as state too, so its width can choose the diff's columns.
  const [contentBox, setContentBox] = useState<HTMLDivElement | null>(null);
  const attachContentBox = useCallback((element: HTMLDivElement | null) => {
    contentRef.current = element;
    setContentBox(element);
  }, []);
  const boxDiffLayout = useDiffLayout(contentBox);
  const autoDiffAppliedRef = useRef(false);
  const defaultPreviewEligibleRef = useRef(
    initialState === undefined && initialDisplayMode === undefined,
  );
  const scrollRestorePendingRef = useRef(true);
  // The lines a link opened this viewer at, kept for its life: the tab forgets
  // them once the viewer reports its state, so a later remount restores the
  // reader's own scroll instead of jumping back.
  const [targetLines] = useState(initialLines);
  const viewerStateRef = useRef<FileViewerState>({
    displayMode: requestedInitialDisplayMode,
    wrapLines: initialWrapLines,
    scrollTop: initialScrollTop,
    scrollLeft: initialScrollLeft,
  });
  const onStateChangeRef = useRef(onStateChange);
  const [selectedLineRange, setSelectedLineRange] = useState<SelectedLineRange | null>(null);
  // Whole file for an HTML preview whose source view is still chunked.
  const [htmlFull, setHtmlFull] = useState<{ text?: string; error?: string } | null>(null);
  // The HTML preview's page URL (lib/html-preview.ts), or `fallback` when the
  // server grants none and the page goes into a srcDoc frame on its own.
  const [htmlFrame, setHtmlFrame] = useState<{ path: string; url?: string; version?: string | null; fallback?: boolean } | null>(null);

  onStateChangeRef.current = onStateChange;
  const onOpenFileRef = useRef(onOpenFile);
  onOpenFileRef.current = onOpenFile;

  const updateDisplayMode = useCallback((nextDisplayMode: DisplayMode) => {
    viewerStateRef.current.displayMode = nextDisplayMode;
    setDisplayMode(nextDisplayMode);
  }, []);

  const toggleWrapLines = useCallback(() => {
    setWrapLines((current) => {
      const next = !current;
      viewerStateRef.current.wrapLines = next;
      return next;
    });
  }, []);

  useEffect(() => {
    const nextState: FileViewerState = {
      displayMode: requestedInitialDisplayMode,
      wrapLines: initialWrapLines,
      scrollTop: initialScrollTop,
      scrollLeft: initialScrollLeft,
    };

    viewerStateRef.current = nextState;
    scrollRestorePendingRef.current = true;
    autoDiffAppliedRef.current = false;
    setDisplayMode(requestedInitialDisplayMode);
    setWrapLines(initialWrapLines);

    return () => {
      onStateChangeRef.current?.({ ...viewerStateRef.current });
    };
  }, [
    filePath,
    sourceSessionId,
    requestedInitialDisplayMode,
    initialWrapLines,
    initialScrollTop,
    initialScrollLeft,
  ]);

  const fetchContent = useCallback((filePath: string, offset = 0) => {
    const requestId = ++contentRequestRef.current;
    return fetch(getFileApiUrl(filePath, "read", sourceSessionId, { offset: offset || undefined }))
      .then((r) => r.json())
      .then((d: FileData & { mtime?: string; error?: string }) => {
        if (requestId !== contentRequestRef.current) return null;
        if (d.error) {
          setError(d.error);
          return null;
        }
        shownVersionRef.current = fileVersion(d);
        setError(null);
        setData((current) => offset && current
          ? { ...d, content: current.content + d.content }
          : d);
        return d;
      })
      .catch((e) => {
        if (requestId !== contentRequestRef.current) return null;
        setError(String(e));
        return null;
      });
  }, [sourceSessionId]);

  const fetchGitDiff = useCallback(async (targetPath: string) => {
    if (!cwd) {
      setGitDiff(null);
      setGitDiffError(null);
      setGitDiffLoading(false);
      setGitDiffResolved(true);
      return;
    }
    const requested = `${cwd}\u0000${targetPath}`;
    if (gitDiffInFlightRef.current === requested) return;
    gitDiffInFlightRef.current = requested;
    const requestId = ++gitDiffRequestRef.current;
    setGitDiffLoading(true);

    try {
      const params = new URLSearchParams({ cwd, path: targetPath });
      const response = await fetch(`/api/git/diff?${params.toString()}`);
      const next = await response.json().catch(() => null) as (GitFileDiffResponse & { error?: string }) | null;
      if (requestId !== gitDiffRequestRef.current) return;
      if (!response.ok) {
        setGitDiffError(next?.error || `HTTP ${response.status}`);
        return;
      }
      setGitDiffError(null);
      setGitDiff(next && next.supported && typeof next.patch === "string" ? next : null);
    } catch (e) {
      if (requestId === gitDiffRequestRef.current) setGitDiffError(String(e));
    } finally {
      if (gitDiffInFlightRef.current === requested) gitDiffInFlightRef.current = null;
      if (requestId === gitDiffRequestRef.current) {
        setGitDiffLoading(false);
        setGitDiffResolved(true);
      }
    }
  }, [cwd]);

  // In-place editing (ADR 0009). The draft lives in a page-wide store, so a
  // remount (an evicted tab, a workspace switched back) finds it again.
  const draft = useFileDraft(filePath);
  const editing = draft !== undefined;
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [draftCopied, setDraftCopied] = useState(false);
  const [focusEditor, setFocusEditor] = useState(false);

  useEffect(() => {
    setSaveError(null);
    setDraftCopied(false);
    setFocusEditor(false);
  }, [filePath]);

  const startEditing = useCallback(() => {
    if (!data?.edit?.editable) return;
    setSaveError(null);
    setFocusEditor(true);
    startFileDraft(filePath, {
      text: editableText(data.content),
      base: data.edit.sha256,
      returnMode: displayMode,
    });
  }, [data, displayMode, filePath]);

  const finishEditing = useCallback(() => {
    const current = getFileDraft(filePath);
    endFileDraft(filePath);
    setSaveError(null);
    setDraftCopied(false);
    setFocusEditor(false);
    if (current) updateDisplayMode(current.returnMode);
  }, [filePath, updateDisplayMode]);

  const confirmDiscard = useCallback(() => {
    return !isFileDraftDirty(getFileDraft(filePath))
      || window.confirm(t("files.discardEdit", { file: getFileName(filePath) }));
  }, [filePath, t]);

  const cancelEditing = useCallback(() => {
    if (confirmDiscard()) finishEditing();
  }, [confirmDiscard, finishEditing]);

  const saveDraft = useCallback(async () => {
    const current = getFileDraft(filePath);
    if (!current || savingRef.current) return;
    // Nothing changed: Save is Done, with nothing written.
    if (!isFileDraftDirty(current) && !current.conflict) {
      finishEditing();
      return;
    }
    const { text, base, revision } = current;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      const result = await saveTextFile(filePath, text, base);
      // The answer belongs to the draft it was sent from, found by its revision:
      // cancelled and started again meanwhile, the path has a new draft it must
      // not touch; renamed meanwhile, the draft (and its tab, in another viewer)
      // is at the new path, and the answer still settles it there.
      if (!result.ok) {
        if (result.conflict) markFileDraftConflict(revision);
        else if (getFileDraftRevision(filePath, revision)) setSaveError(result.error);
        return;
      }
      const after = fileDraftAfterSave(revision, text);
      const moved = after.kind !== "gone" && after.filePath !== filePath;
      if (after.kind === "done") {
        if (moved) endFileDraft(after.filePath);
        else finishEditing();
      }
      // The view shows the saved file even without a watch; the watch's own
      // change event reads the git diff again, as after an agent's write. A
      // renamed file's new viewer read it itself.
      if (!moved) await fetchContent(filePath);
      // Typing during the save goes on from the saved text. Rebased after the
      // read, so the new read and the new base land together.
      if (after.kind === "typed") rebaseFileDraft(revision, text, result.sha256);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [fetchContent, filePath, finishEditing]);

  // Back to the file as it is on disk, dropping the draft (after asking).
  const reloadDraft = useCallback(async () => {
    if (!confirmDiscard()) return;
    const confirmed = getFileDraft(filePath);
    if (!confirmed) return;
    const { revision, text } = confirmed;
    const fresh = await fetchContent(filePath);
    // Only the draft the user agreed to drop, as it was then: text typed while
    // the read ran, a failed read, or one a newer watch read superseded (null)
    // leaves the draft as it is, and Reload can be pressed again.
    const current = getFileDraftRevision(filePath, revision);
    if (!fresh || !current || current.text !== text) return;
    setSaveError(null);
    if (fresh.edit?.editable) {
      startFileDraft(filePath, {
        text: editableText(fresh.content),
        base: fresh.edit.sha256,
        returnMode: current.returnMode,
      });
    } else {
      finishEditing();
    }
  }, [confirmDiscard, fetchContent, filePath, finishEditing]);

  const copyDraft = useCallback(() => {
    const current = getFileDraft(filePath);
    if (!current) return;
    copyText(current.text).then(() => setDraftCopied(true), () => setDraftCopied(false));
  }, [filePath]);

  // The file on disk is no longer the one the draft started from: the last
  // save said so, or the watch brought a newer read.
  const changedOnDisk = editing && (
    draft.conflict
    || (data?.edit !== undefined && (!data.edit.editable || data.edit.sha256 !== draft.base))
  );

  // Reset and load the file itself when its identity changes. Live watching is
  // managed separately so pausing it never clears the displayed content.
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setData(null);
    setGitDiff(null);
    setGitDiffResolved(false);
    setWatching(false);
    shownVersionRef.current = null;

    fetchContent(filePath).finally(() => {
      if (active) setLoading(false);
    });

    return () => {
      active = false;
    };
  }, [filePath, fetchContent, sourceSessionId]);

  useEffect(() => {
    setWatching(false);

    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }

    if (!watchEnabled) return;

    let active = true;
    const synchronize = () => {
      void fetchContent(filePath);
      void fetchGitDiff(filePath);
    };

    const es = trackEventSource("file-watch", openEventStream(getFileApiUrl(filePath, "watch", sourceSessionId)), filePath);
    esRef.current = es;
    const stopSupervising = superviseWatch(es);

    es.addEventListener("connected", () => {
      setWatching(true);
      // The server emits connected only after its watcher exists. Reading now
      // closes the gap between the last snapshot and live events, unless the
      // file on screen is still the one on disk (a reconnect). The diff is read
      // again either way: a commit made meanwhile changes it, not the file.
      const shown = shownVersionRef.current;
      if (shown === null) {
        synchronize();
        return;
      }
      fetch(getFileApiUrl(filePath, "meta", sourceSessionId))
        .then((response) => response.json())
        .then((meta: { size?: number; mtime?: string }) => {
          if (!active) return;
          if (fileVersionChanged(shownVersionRef.current, fileVersion(meta))) synchronize();
          else void fetchGitDiff(filePath);
        })
        .catch(() => {
          if (active) synchronize();
        });
    });

    es.addEventListener("change", synchronize);

    const markDisconnected = () => {
      setWatching(false);
    };
    es.addEventListener("error", markDisconnected);
    es.onerror = markDisconnected;

    return () => {
      active = false;
      es.close();
      stopSupervising();
      if (esRef.current === es) esRef.current = null;
    };
  }, [filePath, fetchContent, fetchGitDiff, sourceSessionId, watchEnabled, watchAttempt, superviseWatch]);

  // A hidden tab (or a closed panel) skips git refreshes: its watch's
  // `connected` reads the diff again when it is shown.
  const diffReadForRef = useRef<{ key: unknown; read: typeof fetchGitDiff; path: string } | null>(null);
  useEffect(() => {
    if (!watchEnabled) return;
    const seen = diffReadForRef.current;
    if (seen && seen.key === gitRefreshKey && seen.read === fetchGitDiff && seen.path === filePath) return;
    diffReadForRef.current = { key: gitRefreshKey, read: fetchGitDiff, path: filePath };
    void fetchGitDiff(filePath);
  }, [fetchGitDiff, filePath, gitRefreshKey, watchEnabled]);

  const hasGitDiff = gitDiff?.supported === true && typeof gitDiff.patch === "string";
  const isDeletedDiff = hasGitDiff && gitDiff.status === "deleted";
  // A file created or deleted whole has lines on one side only: two columns
  // would leave half the box empty and wrap every line in the other half.
  const diffOneSided = useMemo(() => hasGitDiff && isOneSidedPatch(gitDiff.patch!), [hasGitDiff, gitDiff?.patch]);
  const diffLayout: DiffLayout = diffOneSided ? "stacked" : boxDiffLayout;

  const isBinary = data?.binary === true;
  const isDelimitedTable = !isBinary && isDelimitedTablePath(filePath);

  useEffect(() => {
    // HTML gets the same rendered-first treatment as markdown: a generated page
    // is usually more useful viewed than read as source. Both have a preview
    // mode already; the source tab stays one click away. A restored choice or
    // explicit mode hint always wins over this default. A CSV/TSV file opens
    // as its table, even while only its first chunk is loaded.
    if (
      defaultPreviewEligibleRef.current
      && data
      && !data.binary
      && (
        isDelimitedTable
        || (data.language === "markdown" && !data.truncated)
        || (data.language === "html" && (!data.truncated || data.size <= HTML_PREVIEW_MAX_BYTES))
      )
    ) {
      defaultPreviewEligibleRef.current = false;
      updateDisplayMode("preview");
    }
  }, [data, isDelimitedTable, updateDisplayMode]);

  useEffect(() => {
    if (gitDiffResolved && !hasGitDiff && !gitDiffError && displayMode === "diff") updateDisplayMode("source");
  }, [displayMode, gitDiffError, gitDiffResolved, hasGitDiff, updateDisplayMode]);

  // Wait for the git request before restoring diff mode so the unresolved
  // placeholder cannot immediately demote it back to source.
  useEffect(() => {
    if (requestedInitialDisplayMode === "diff" && hasGitDiff && !autoDiffAppliedRef.current) {
      autoDiffAppliedRef.current = true;
      updateDisplayMode("diff");
    }
  }, [requestedInitialDisplayMode, hasGitDiff, updateDisplayMode]);

  const frontmatter = useMemo(
    () => (data?.language === "markdown" ? splitMarkdownMetadata(data.content) : null),
    [data],
  );

  const markdownPreviewPlugins = useLazyMarkdownPlugins(markdownPreviewRehypePlugins);
  const markdownPreview = useMemo(
    () => (frontmatter ? normalizeDisplayMath(frontmatter.body) : ""),
    [frontmatter],
  );

  const display = useMemo(() => decideFileDisplay({
    filePath, data, displayMode, hasGitDiff, isDeletedDiff, isDelimitedTablePath,
  }), [filePath, data, displayMode, hasGitDiff, isDeletedDiff]);
  const {
    viewerContent, sourceLines, language, isHtml, isMarkdown, hasPreview,
    effectiveDisplayMode, showingSource, showLoadMore,
  } = display;

  const htmlPreviewActive = isHtml && effectiveDisplayMode === "preview";
  const htmlVersion = htmlPreviewActive ? fileVersion(data) : null;
  // An HTML preview loads the page from the preview route, so its relative CSS,
  // scripts and images load as they do from disk. Each new version of the file
  // (a watch change, a reload) asks again (the server hands back the same live
  // token) and reloads the frame; a change to only a stylesheet or script does
  // not. A file the server grants no folder for (403: one only a session named)
  // or a failed request falls back to the srcDoc frame.
  useEffect(() => {
    if (!htmlPreviewActive) {
      setHtmlFrame(null);
      return;
    }
    const controller = new AbortController();
    fetch(getFileApiUrl(filePath, "html-preview", sourceSessionId), { signal: controller.signal })
      .then(async (r) => {
        const body = await r.json().catch(() => null) as { url?: unknown } | null;
        if (!r.ok || typeof body?.url !== "string") throw new Error(`HTTP ${r.status}`);
        setHtmlFrame({ path: filePath, url: body.url, version: htmlVersion });
      })
      .catch(() => {
        if (!controller.signal.aborted) setHtmlFrame({ path: filePath, fallback: true });
      });
    return () => controller.abort();
  }, [htmlPreviewActive, htmlVersion, filePath, sourceSessionId]);
  const htmlFrameUrl = htmlFrame?.path === filePath ? htmlFrame.url : undefined;
  const htmlFallback = htmlFrame?.path === filePath && !!htmlFrame.fallback;

  // Large HTML: the source view loads 256 KB chunks, but a half document cannot
  // render, so the srcDoc fallback fetches the whole file once. A new `data` (watch
  // change, reload) refetches it; the previous page stays up meanwhile, so a
  // live change does not flash "Loading".
  const needsHtmlFull = htmlFallback
    && htmlPreviewActive
    && data?.truncated
    && data.size <= HTML_PREVIEW_MAX_BYTES;
  useEffect(() => {
    if (!needsHtmlFull) {
      setHtmlFull(null);
      return;
    }
    const controller = new AbortController();
    fetch(getFileApiUrl(filePath, "download", sourceSessionId), { signal: controller.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        setHtmlFull({ text: await r.text() });
      })
      .catch((e) => {
        if (!controller.signal.aborted) setHtmlFull({ error: String(e) });
      });
    return () => controller.abort();
  }, [needsHtmlFull, data, filePath, sourceSessionId]);


  const prismReady = usePrismLanguage(language, Boolean(data) && language !== "text" && (data?.content.length ?? 0) <= SOURCE_HIGHLIGHT_MAX_CHARS);
  const diffCopyText = useMemo(() => (
    effectiveDisplayMode === "diff" && hasGitDiff && gitDiff?.patch
      ? diffClipboardText(parseUnifiedPatch(gitDiff.patch) ?? [])
      : null
  ), [effectiveDisplayMode, hasGitDiff, gitDiff?.patch]);
  const rawHtml = data?.truncated ? htmlFull?.text : viewerContent;
  const htmlPreview = useMemo(
    () => htmlPreviewActive && htmlFallback ? injectSandboxedHtmlPolyfill(rawHtml ?? "") : "",
    [htmlPreviewActive, htmlFallback, rawHtml],
  );
  const sourceVirtual = useVirtualLines({
    totalLines: sourceLines.length,
    scrollRef: contentRef,
    enabled: showingSource,
    resetKey: `${sourceSessionId ?? ""}:${filePath}:${data?.mtime ?? ""}:${data?.size ?? ""}`,
  });
  const scrollToSourceLine = sourceVirtual.scrollToLine;
  const sourceBlocks = useMemo(
    () => (showingSource
      ? highlightBlocks(sourceLines.length, sourceVirtual.range.start, sourceVirtual.range.end)
      : []),
    [showingSource, sourceLines.length, sourceVirtual.range.start, sourceVirtual.range.end],
  );
  const spacers = useMemo(
    () => blockSpacerHeights(sourceVirtual.offsets, sourceBlocks),
    [sourceBlocks, sourceVirtual.offsets],
  );
  // The source view's two columns: the numbers beside the code, which is itself
  // the horizontal scroller. The pair is sticky at the top of the scrollable
  // space, so the code column's own scrollbar sits under the code only and never
  // under the numbers, and the two layers ride the scroll with a transform.
  const codeScrollRef = useRef<HTMLDivElement | null>(null);
  const codeInnerRef = useRef<HTMLDivElement | null>(null);
  const gutterInnerRef = useRef<HTMLDivElement | null>(null);
  // Room below the last line: the code column's horizontal scrollbar overlays
  // the bottom of the viewport, and a partly loaded file needs Load more's row.
  const sourceScrollPadding = showLoadMore ? 48 : 12;
  const gutterNumbers = useMemo(() => {
    const offsets = sourceVirtual.offsets;
    const numbers: ReactNode[] = [];
    sourceBlocks.forEach((block) => {
      for (let line = block.start; line < block.end; line += 1) {
        numbers.push((
          <span
            key={line}
            style={{
              position: "absolute",
              top: offsets[line] ?? 0,
              left: 0,
              right: 0,
              height: Math.max(0, (offsets[line + 1] ?? 0) - (offsets[line] ?? 0)),
              ...FILE_GUTTER_NUMBER_STYLE,
            }}
          >
            {line + 1}
          </span>
        ));
      }
    });
    return numbers;
  }, [sourceBlocks, sourceVirtual.offsets]);

  // Find in the whole loaded text, not in the rendered window: the source list
  // only holds the lines around the viewport, so the browser's own find cannot
  // see the rest of the file.
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [findIndex, setFindIndex] = useState(0);
  const [findLoading, setFindLoading] = useState(false);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const pointerInsideRef = useRef(false);
  // Cmd/Ctrl+A here selects the file, not the page; Copy takes the whole loaded
  // source, because the windowed source view holds only the rendered lines.
  usePreviewSelectAll(shellRef, contentRef, { allText: () => (showingSource ? viewerContent : diffCopyText) });
  const findResult = useMemo(
    () => (findOpen
      ? findSourceMatches(sourceLines, findQuery, findCaseSensitive)
      : { matches: [], total: 0, truncated: false }),
    [findCaseSensitive, findOpen, findQuery, sourceLines],
  );
  const matchesByLine = useMemo(() => {
    const map = new Map<number, { start: number; end: number }[]>();
    findResult.matches.forEach((match) => {
      const bucket = map.get(match.line);
      const occurrence = { start: match.start, end: match.end };
      if (bucket) bucket.push(occurrence);
      else map.set(match.line, [occurrence]);
    });
    return map;
  }, [findResult]);
  const activeMatch = findResult.matches[findIndex];

  useEffect(() => {
    setFindIndex(0);
  }, [findCaseSensitive, findQuery]);

  useEffect(() => {
    setFindIndex((current) => (findResult.matches.length === 0
      ? 0
      : Math.min(current, findResult.matches.length - 1)));
  }, [findResult]);

  // Jumping to a match scrolls the list to its line; the line renders on
  // arrival, whether it was in the DOM a moment ago or not.
  useEffect(() => {
    if (!findOpen || !activeMatch || !showingSource) return;
    scrollToSourceLine(activeMatch.line);
  }, [activeMatch, findOpen, scrollToSourceLine, showingSource]);

  // A truncated file is searched in full before the answer is trusted: load the
  // rest, up to a bounded amount, and let find work on the whole text.
  const restLoadedRef = useRef(false);
  useEffect(() => {
    if (!findOpen) {
      restLoadedRef.current = false;
      return;
    }
    if (restLoadedRef.current || !data?.truncated) return;
    restLoadedRef.current = true;
    let cancelled = false;
    const requestId = ++contentRequestRef.current;
    setFindLoading(true);
    void (async () => {
      let content = data.content;
      let last: FileData = data;
      while (last.truncated && content.length < SOURCE_SEARCH_MAX_BYTES) {
        const response = await fetch(getFileApiUrl(filePath, "read", sourceSessionId, { offset: last.nextOffset }));
        const chunk: FileData & { error?: string } = await response.json();
        if (cancelled || requestId !== contentRequestRef.current) return;
        if (chunk.error) break;
        content += chunk.content;
        last = chunk;
      }
      shownVersionRef.current = fileVersion(last);
      setData({ ...last, content });
    })().catch(() => {}).finally(() => {
      if (!cancelled) setFindLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [data, filePath, findOpen, sourceSessionId]);

  const stepFind = useCallback((delta: number) => {
    const count = findResult.matches.length;
    if (count === 0) return;
    setFindIndex((current) => ((current + delta) % count + count) % count);
  }, [findResult]);

  useEffect(() => {
    if (!watchEnabled || editing) return;
    const inside = (node: Node | null | undefined) => (
      !!node && !!shellRef.current && shellRef.current.contains(node)
    );
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
        if (!showingSource || isBinary) return;
        const active = document.activeElement;
        if (!pointerInsideRef.current && !inside(event.target as Node) && !inside(active) && !inside(window.getSelection()?.anchorNode)) return;
        event.preventDefault();
        setFindOpen(true);
        requestAnimationFrame(() => {
          findInputRef.current?.focus();
          findInputRef.current?.select();
        });
        return;
      }
      if (event.key === "Escape" && findOpen) {
        const active = document.activeElement;
        if (!inside(event.target as Node) && !inside(active)) return;
        event.preventDefault();
        event.stopPropagation();
        setFindOpen(false);
      }
    };
    // Capture: closing find must reach the Esc before the global stop-the-agent
    // shortcut does.
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [editing, findOpen, isBinary, showingSource, watchEnabled]);

  useEffect(() => {
    if (editing || !showingSource) setFindOpen(false);
  }, [editing, showingSource]);

  // Paint the matches: the CSS Custom Highlight API keeps Prism's token spans
  // untouched; a browser without it gets a row tint.
  useEffect(() => {
    if (!showingSource) return;
    const root = contentRef.current;
    if (!root) return;
    const highlights = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    const HighlightCtor = (globalThis as unknown as {
      Highlight?: new (...ranges: Range[]) => { priority: number };
    }).Highlight;
    const normal: Range[] = [];
    let activeRange: Range | null = null;
    root.querySelectorAll<HTMLElement>(".file-source-line[data-line-number]").forEach((row) => {
      row.style.backgroundColor = "";
      const line = Number(row.dataset.lineNumber) - 1;
      const lineMatches = matchesByLine.get(line);
      if (!lineMatches) return;
      if (!highlights || !HighlightCtor) {
        row.style.backgroundColor = "rgba(250, 204, 21, 0.18)";
        return;
      }
      const contentElement = row.querySelector<HTMLElement>(".file-source-line-content");
      if (!contentElement) return;
      const points: { node: Text; start: number }[] = [];
      const walker = document.createTreeWalker(contentElement, NodeFilter.SHOW_TEXT);
      let offset = 0;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node as Text;
        points.push({ node: text, start: offset });
        offset += text.data.length;
      }
      const pointAt = (position: number) => {
        for (const point of points) {
          if (position >= point.start && position <= point.start + point.node.data.length) {
            return { node: point.node, offset: position - point.start };
          }
        }
        return null;
      };
      lineMatches.forEach((match) => {
        const from = pointAt(match.start);
        const to = pointAt(match.end);
        if (!from || !to) return;
        const range = document.createRange();
        range.setStart(from.node, from.offset);
        range.setEnd(to.node, to.offset);
        if (activeMatch && activeMatch.line === line && activeMatch.start === match.start && activeMatch.end === match.end) {
          activeRange = range;
        } else {
          normal.push(range);
        }
      });
    });
    if (highlights && HighlightCtor) {
      const normalHighlight = new HighlightCtor(...normal);
      normalHighlight.priority = 0;
      const activeHighlight = new HighlightCtor(...(activeRange ? [activeRange] : []));
      activeHighlight.priority = 1;
      highlights.set("pi-file-find", normalHighlight);
      highlights.set("pi-file-find-active", activeHighlight);
    }
    return () => {
      if (!highlights) return;
      highlights.delete("pi-file-find");
      highlights.delete("pi-file-find-active");
    };
  }, [activeMatch, matchesByLine, prismReady, showingSource, sourceVirtual.range.end, sourceVirtual.range.start, wrapLines]);

  useEffect(() => {
    const updateSelectedLineRange = () => {
      const root = contentRef.current;
      setSelectedLineRange((current) => {
        const next = onMentionLines && displayMode === "source" && root
          ? getSelectedSourceLineRange(root, window.getSelection())
          : null;
        // Skip no-op updates: selectionchange fires continuously while dragging,
        // and a fresh-but-equal range object would re-render the whole viewer.
        if (current === null && next === null) return current;
        if (current && next && current.startLine === next.startLine && current.endLine === next.endLine) return current;
        return next;
      });
    };

    updateSelectedLineRange();
    if (!onMentionLines || displayMode !== "source") return;

    document.addEventListener("selectionchange", updateSelectedLineRange);
    return () => document.removeEventListener("selectionchange", updateSelectedLineRange);
  }, [data?.content, displayMode, onMentionLines]);

  // Picking an element in the HTML preview (lib/html-preview-pick.ts). A page
  // the preview route served carries the picker and answers the frame's
  // hello; the srcDoc fallback and a page too large to tag never do, and get
  // no button. A pick becomes the mention a Source view selection inserts,
  // naming the page the frame shows now. One pick ends picking, Shift keeps it.
  const htmlFrameRef = useRef<HTMLIFrameElement | null>(null);
  const [htmlPickReady, setHtmlPickReady] = useState(false);
  const [htmlPicking, setHtmlPicking] = useState(false);
  const htmlPickAvailable = !!onMentionLines && !!htmlFrameUrl && htmlPickReady && !editing;
  useEffect(() => {
    if (!htmlPickAvailable) setHtmlPicking(false);
  }, [htmlPickAvailable]);
  useEffect(() => {
    if (!htmlFrameUrl) setHtmlPickReady(false);
  }, [htmlFrameUrl]);
  useEffect(() => {
    if (!htmlPickReady) return;
    htmlFrameRef.current?.contentWindow?.postMessage({ type: PICK_SET, on: htmlPicking }, "*");
  }, [htmlPickReady, htmlPicking]);
  const handleHtmlFrameLoad = useCallback(() => {
    setHtmlPickReady(false);
    htmlFrameRef.current?.contentWindow?.postMessage({ type: PICK_HELLO }, "*");
  }, []);
  useEffect(() => {
    if (!htmlFrameUrl) return;
    const handleMessage = (event: MessageEvent) => {
      if (!htmlFrameRef.current || event.source !== htmlFrameRef.current.contentWindow) return;
      const message = event.data as { type?: unknown; lines?: unknown; page?: unknown; keep?: unknown } | null;
      if (!message || typeof message !== "object") return;
      if (message.type === PICK_READY) {
        setHtmlPickReady(true);
      } else if (message.type === PICK_CANCEL) {
        setHtmlPicking(false);
      } else if (message.type === PICK_DONE && htmlPicking) {
        const page = pickedMentionPath(filePath, htmlFrameUrl, message.page, cwd);
        if (page === null) return;
        const lines = parsePickedLines(message.lines);
        if (lines) onMentionLines?.(page, lines.startLine, lines.endLine);
        else onAtMention?.(page, false);
        if (message.keep !== true) setHtmlPicking(false);
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [cwd, filePath, htmlFrameUrl, htmlPicking, onAtMention, onMentionLines]);
  useEffect(() => {
    if (!htmlPicking) return;
    // Ahead of the global Escape, which would stop the run.
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setHtmlPicking(false);
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [htmlPicking]);

  const mentionLineRange = useCallback((lineRange: SelectedLineRange | null) => {
    if (!onMentionLines || !lineRange) return;
    onMentionLines(
      getRelativeFilePath(filePath, cwd),
      lineRange.startLine,
      lineRange.endLine,
    );
  }, [cwd, filePath, onMentionLines]);

  useEffect(() => {
    if (!onMentionLines || displayMode !== "source") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.key.toLowerCase() !== "i" || (!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey) return;

      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, [contenteditable='true']")) return;

      const root = contentRef.current;
      const lineRange = root ? getSelectedSourceLineRange(root, window.getSelection()) : null;
      if (!lineRange) return;

      event.preventDefault();
      mentionLineRange(lineRange);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [displayMode, mentionLineRange, onMentionLines]);

  useEffect(() => {
    if (!scrollRestorePendingRef.current || loading) return;
    if (error && !isDeletedDiff) return;
    if (requestedInitialDisplayMode === "diff" && !gitDiffResolved) return;
    if (requestedInitialDisplayMode === "diff" && hasGitDiff && displayMode !== "diff") return;

    const content = contentRef.current;
    if (!content) return;

    // A link's lines take the place of the saved scroll. A line not loaded yet
    // waits for the chunks the effect below fetches; one past the end of the
    // file opens at the top.
    if (targetLines && effectiveDisplayMode === "source" && !isBinary) {
      if (scrollToSourceLines(content, targetLines)) {
        scrollRestorePendingRef.current = false;
        return;
      }
      if (data?.truncated) return;
    }

    content.scrollTop = viewerStateRef.current.scrollTop;
    content.scrollLeft = viewerStateRef.current.scrollLeft;
    // The source view scrolls sideways in the code column, not in this box.
    if (codeScrollRef.current) codeScrollRef.current.scrollLeft = viewerStateRef.current.scrollLeft;
    applySourceScroll(viewerStateRef.current.scrollTop, codeInnerRef.current, gutterInnerRef.current);
    scrollRestorePendingRef.current = false;
  }, [
    data?.content,
    data?.truncated,
    displayMode,
    effectiveDisplayMode,
    error,
    gitDiffResolved,
    hasGitDiff,
    isBinary,
    isDeletedDiff,
    loading,
    requestedInitialDisplayMode,
    targetLines,
  ]);

  // Load more by itself until a link's first line is loaded whole. A chunk
  // that failed stops it: each failure ends `loadingMore`, which would fire
  // this again with the same offset, hundreds of requests a second.
  const targetLineLoaded = !targetLines || !data?.truncated || sourceLines.length > targetLines.start;
  useEffect(() => {
    if (targetLineLoaded || error || !scrollRestorePendingRef.current || loadingMore || !data?.truncated) return;
    setLoadingMore(true);
    void fetchContent(filePath, data.nextOffset).finally(() => setLoadingMore(false));
  }, [data, error, fetchContent, filePath, loadingMore, targetLineLoaded]);

  // One renderer set per file: a new object each render would remount every
  // block of the preview (a rendered diagram back to its source) whenever
  // the shell re-renders, since onOpenFile is a new function each time.
  const hasOpenFile = !!onOpenFile;
  const markdownComponents = useMemo<Components>(() => {
    const markdownDirectory = getFileDirectory(filePath);
    return {
      code({ className, children, ...props }) {
        const lang = className?.replace("language-", "").toLowerCase() ?? "";
        const raw = String(children);
        const isBlock = className?.includes("language-") || raw.includes("\n");
        if (isBlock) {
          if (lang === "mermaid") {
            return <MermaidBlock code={raw.replace(/\n$/, "")} defaultPreview />;
          }
          if (isPlantUmlLang(lang)) {
            return <PlantUmlBlock code={raw.replace(/\n$/, "")} lang={lang} />;
          }
          return <CodeBlock code={raw.replace(/\n$/, "")} lang={lang} />;
        }
        return (
          <code className={className} {...props}>
            {children}
          </code>
        );
      },
      pre({ children }) {
        // Render the code block directly — CodeBlock provides its own wrapping.
        // For non-mermaid blocks, pass through to default pre rendering.
        return <>{children}</>;
      },
      a({ href, children, ...props }) {
        delete props.node;
        const linkedFile = hasOpenFile
          ? resolveLocalFileLink(href, markdownDirectory, cwd ?? markdownDirectory)
          : null;
        if (!linkedFile || !hasOpenFile) {
          // Like chat links: only an in-page link stays in this tab, or it would replace Pi Web.
          return href?.startsWith("#")
            ? <a href={href} {...props} onClick={jumpToMarkdownFragment}>{children}</a>
            : <a href={href} {...props} target="_blank" rel="noopener noreferrer">{children}</a>;
        }

        const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
          if (!shouldOpenLocalFileInApp(event)) return;
          event.preventDefault();
          onOpenFileRef.current?.(linkedFile.path, linkedFile.target);
        };

        return <a href={href} {...props} onClick={handleClick}>{children}</a>;
      },
      img({ src, alt, ...props }) {
        delete props.node;
        const imagePath = typeof src === "string"
          ? resolveLocalFileHref(src, markdownDirectory, cwd ?? markdownDirectory)
          : null;
        const imageSrc = imagePath
          ? getFileApiUrl(imagePath, "read", sourceSessionId)
          : src;
        // Dynamic local paths are served directly by the file API.
        // eslint-disable-next-line @next/next/no-img-element
        return <img src={imageSrc} alt={alt ?? ""} loading="lazy" {...props} />;
      },
    };
  }, [cwd, filePath, hasOpenFile, sourceSessionId]);

  const pending = loading || (requestedInitialDisplayMode === "diff" && gitDiffLoading && !data);
  if (pending || ((!data || error) && !isDeletedDiff && !editing)) {
    return (
      <div style={{ height: "100%", display: "flex", flexDirection: "column" }}>
        <FilePickerFallback />
        <div style={{ flex: 1, display: "grid", placeItems: "center", color: pending ? "var(--text-muted)" : "var(--danger)", fontSize: 13 }}>
          {pending ? t("i18n.loading") : error}
        </div>
      </div>
    );
  }

  const content = viewerContent;
  const lines = sourceLines;
  const displayModes: DisplayMode[] = isDeletedDiff
    ? ["diff"]
    : [
        "source",
        ...(hasPreview ? ["preview" as const] : []),
        ...(hasGitDiff || gitDiffError ? ["diff" as const] : []),
      ];
  const languageLabel = language === "typescript" ? "TS" : language === "javascript" ? "JS" : language;
  const metadata = isDeletedDiff
    ? t("files.deleted")
    : !data
      ? language
      : isBinary
        ? `${t("files.binary")} · ${formatSize(data.size)}`
        : `${languageLabel} · ${lineCountLabel(lines.length, data.truncated)} · ${formatSize(data.size)}`;
  const draftDirty = isFileDraftDirty(draft);

  return (
    <div
      ref={shellRef}
      className="file-viewer-shell"
      onPointerEnter={() => { pointerInsideRef.current = true; }}
      onPointerLeave={() => { pointerInsideRef.current = false; }}
      style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden", position: "relative" }}
    >
      <FileBar filePath={filePath} sourceSessionId={sourceSessionId}
        metadata={metadata} watching={watching} deleted={isDeletedDiff} onLocate={onLocate}
        referenceTitle={selectedLineRange && onMentionLines
          ? `${t("i18n.mentionSelectedLines")} (L${selectedLineRange.startLine}${selectedLineRange.startLine !== selectedLineRange.endLine ? "-L" + selectedLineRange.endLine : ""})`
          : undefined}
        onReference={onAtMention || (!editing && selectedLineRange && onMentionLines) ? () => {
          if (!editing && selectedLineRange && onMentionLines) mentionLineRange(selectedLineRange);
          else onAtMention?.(getRelativeFilePath(filePath, cwd), false);
        } : undefined}
        wrapLines={wrapLines}
        onWrap={(editing || effectiveDisplayMode === "source" || (effectiveDisplayMode === "diff" && diffLayout === "stacked")) && !isBinary ? toggleWrapLines : undefined}
        pickAvailable={htmlPickAvailable}
        picking={htmlPicking}
        onTogglePick={() => setHtmlPicking((current) => !current)}
        editActions={editing && (
          <>
            <button
              type="button"
              onClick={cancelEditing}
              style={{ background: "transparent", color: "var(--text-muted)" }}
            >
              {t("files.cancelEdit")}
            </button>
            {/* A save over a file that changed on disk is refused anyway: the
                way on is the notice's Reload or Copy text. */}
            <button
              type="button"
              onClick={() => void saveDraft()}
              disabled={saving || changedOnDisk}
              title={changedOnDisk ? t("files.changedOnDisk") : undefined}
              style={{
                background: draftDirty && !changedOnDisk ? "var(--accent)" : "transparent",
                color: changedOnDisk ? "var(--text-dim)" : draftDirty ? "var(--accent-contrast)" : "var(--text-muted)",
                cursor: changedOnDisk ? "not-allowed" : undefined,
              }}
            >
              {saving ? t("files.saving") : t("files.save")}
            </button>
          </>
        )}
        modes={editing ? undefined : displayModes}
        mode={editing ? undefined : effectiveDisplayMode}
        onMode={updateDisplayMode}
      >
        {!editing && !isBinary && showingSource && (
          <button
            type="button"
            className="file-viewer-icon-button"
            onClick={() => {
              setFindOpen(true);
              requestAnimationFrame(() => {
                findInputRef.current?.focus();
                findInputRef.current?.select();
              });
            }}
            data-file-hint={`${t("files.find")} (⌘/Ctrl+F)`}
            aria-label={t("files.find")}
          >
            <SearchIcon size={16} />
          </button>
        )}
        {!editing && !isBinary && !isDeletedDiff && data?.edit && (
          <button
            type="button"
            onClick={startEditing}
            aria-disabled={!data.edit.editable}
            data-file-hint={data.edit.editable ? t("files.editHint") : t(NOT_EDITABLE_KEYS[data.edit.reason])}
            aria-label={t("files.edit")}
            className="file-viewer-icon-button"
          >
            <PencilIcon size={16} />
          </button>
        )}
        {isMarkdown && !editing && effectiveDisplayMode === "preview" && (
          <MarkdownContentsButton rootRef={markdownPreviewRef} source={markdownPreview} plugins={markdownPreviewPlugins} />
        )}
      </FileBar>

      {!editing && findOpen && showingSource && (
        <div className="file-find" role="search">
          <input
            ref={findInputRef}
            className="file-find-input"
            value={findQuery}
            onChange={(event) => setFindQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") {
                event.preventDefault();
                stepFind(event.shiftKey ? -1 : 1);
              } else if (event.key === "Escape") {
                event.preventDefault();
                setFindOpen(false);
              }
            }}
            placeholder={t("files.findPlaceholder")}
            aria-label={t("files.find")}
            spellCheck={false}
            autoComplete="off"
          />
          <span className="file-find-count" aria-live="polite">
            {findLoading
              ? t("files.findLoading")
              : !findQuery
                ? ""
                : findResult.total === 0
                  ? t("files.findNoResults")
                  : t("files.findResults", {
                    current: findResult.matches.length === 0 ? 0 : Math.min(findIndex + 1, findResult.matches.length),
                    total: `${findResult.total}${findResult.truncated ? "+" : ""}`,
                  })}
          </span>
          <button
            type="button"
            className="file-find-button"
            disabled={findResult.matches.length === 0}
            onClick={() => stepFind(-1)}
            data-file-hint={t("files.findPrevious")}
            aria-label={t("files.findPrevious")}
          >
            ↑
          </button>
          <button
            type="button"
            className="file-find-button"
            disabled={findResult.matches.length === 0}
            onClick={() => stepFind(1)}
            data-file-hint={t("files.findNext")}
            aria-label={t("files.findNext")}
          >
            ↓
          </button>
          <button
            type="button"
            className={findCaseSensitive ? "file-find-button is-active" : "file-find-button"}
            aria-pressed={findCaseSensitive}
            onClick={() => setFindCaseSensitive((current) => !current)}
            data-file-hint={t("files.findCaseSensitive")}
            aria-label={t("files.findCaseSensitive")}
          >
            Aa
          </button>
          <button
            type="button"
            className="file-find-button"
            onClick={() => setFindOpen(false)}
            data-file-hint={t("files.findClose")}
            aria-label={t("files.findClose")}
          >
            ×
          </button>
        </div>
      )}

      {showLoadMore && data?.truncated && (
        <div
          className="file-viewer-load-more"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            padding: "5px 8px",
            border: "1px solid var(--border)",
            borderRadius: 6,
            color: "var(--text-dim)",
            fontSize: 11,
          }}
        >
          <span>{formatSize(data.nextOffset)} / {formatSize(data.size)}</span>
          <button
            type="button"
            className="file-viewer-mode-button"
            disabled={loadingMore}
            onClick={() => {
              setLoadingMore(true);
              void fetchContent(filePath, data.nextOffset).finally(() => setLoadingMore(false));
            }}
          >
            {loadingMore ? t("i18n.loading") : t("i18n.loadMore")}
          </button>
        </div>
      )}

      {/* Content area */}
      <div
        ref={attachContentBox}
        className="file-viewer-content"
        tabIndex={-1}
        onScroll={(event) => {
          const scrollTop = event.currentTarget.scrollTop;
          viewerStateRef.current.scrollTop = scrollTop;
          viewerStateRef.current.scrollLeft = codeScrollRef.current?.scrollLeft ?? event.currentTarget.scrollLeft;
          applySourceScroll(scrollTop, codeInnerRef.current, gutterInnerRef.current);
        }}
        style={{
          ...(editing
            ? { flex: 1, minHeight: 0, display: "flex", flexDirection: "column", overflow: "hidden", background: "var(--bg)" }
            : { flex: 1, overflow: "auto", background: "var(--bg)", paddingBottom: showingSource ? undefined : (showLoadMore ? 48 : undefined) }),
        }}
      >
        {editing ? (
          <>
            {(changedOnDisk || saveError) && (
              <div className="file-editor-notice" role="status">
                <span>{changedOnDisk ? t("files.changedOnDisk") : t("files.saveFailed", { error: saveError ?? "" })}</span>
                {changedOnDisk && (
                  <div className="file-viewer-mode-switch">
                    <button type="button" className="file-viewer-mode-button" onClick={() => void reloadDraft()}>
                      {t("files.reloadFromDisk")}
                    </button>
                    <button type="button" className="file-viewer-mode-button" onClick={copyDraft}>
                      {draftCopied ? t("files.copied") : t("files.copyText")}
                    </button>
                  </div>
                )}
              </div>
            )}
            <FileTextEditor
              filePath={filePath}
              draft={draft}
              label={getFileName(filePath)}
              wrapLines={wrapLines}
              focusOnMount={focusEditor}
              onSave={() => { if (!changedOnDisk) void saveDraft(); }}
            />
          </>
        ) : effectiveDisplayMode === "diff" && gitDiffError && !hasGitDiff ? (
          <div style={{ padding: 24, display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 10, color: "var(--text-muted)", fontSize: 13 }}>
            <div style={{ color: "var(--danger)", fontWeight: 500 }}>未能加载 Git 差异（比较基准：HEAD）</div>
            <div style={{ fontSize: 12, color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>{gitDiffError}</div>
            <button
              type="button"
              onClick={() => { void fetchGitDiff(filePath); }}
              style={{
                padding: "5px 12px",
                borderRadius: 6,
                border: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--text)",
                fontSize: 12,
                cursor: "pointer",
              }}
            >
              重试
            </button>
          </div>
        ) : effectiveDisplayMode === "diff" && hasGitDiff ? (
          <>
            {gitDiffError && (
              <div style={{
                padding: "6px 12px",
                borderBottom: "1px solid var(--border)",
                background: "var(--bg-panel)",
                color: "var(--warning)",
                fontSize: 12,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}>
                <span>未刷新（比较基准：HEAD）· {gitDiffError}</span>
                <button
                  type="button"
                  onClick={() => { void fetchGitDiff(filePath); }}
                  style={{
                    padding: "2px 8px",
                    borderRadius: 4,
                    border: "1px solid var(--border)",
                    background: "var(--bg)",
                    color: "var(--text)",
                    fontSize: 11,
                    cursor: "pointer",
                  }}
                >
                  重试
                </button>
              </div>
            )}
            <MemoizedDiffView
              patch={gitDiff.patch!}
              wrapLines={wrapLines}
              language={language}
              prismReady={prismReady}
              isDark={isDark}
              layout={diffLayout}
            />
          </>
        ) : htmlPreviewActive && htmlFrameUrl ? (
          <iframe
            key={`${htmlFrameUrl}|${htmlFrame?.version ?? ""}`}
            ref={htmlFrameRef}
            onLoad={handleHtmlFrameLoad}
            src={htmlFrameUrl}
            sandbox={HTML_PREVIEW_SANDBOX}
            style={{ width: "100%", height: "100%", border: "none", background: "var(--bg)" }}
            title={t("i18n.htmlPreview")}
          />
        ) : htmlPreviewActive && !htmlFallback ? (
          <div style={{ padding: 24, color: "var(--text-dim)", fontSize: 12 }}>
            {t("i18n.loading")}
          </div>
        ) : isHtml && effectiveDisplayMode === "preview" && data?.truncated && !htmlFull?.text ? (
          <div style={{ padding: 24, color: "var(--text-dim)", fontSize: 12 }}>
            {htmlFull?.error ?? t("i18n.loading")}
          </div>
        ) : isHtml && effectiveDisplayMode === "preview" ? (
          <iframe
            srcDoc={htmlPreview}
            sandbox={HTML_PREVIEW_SANDBOX}
            style={{ width: "100%", height: "100%", border: "none", background: "var(--bg)" }}
             title={t("i18n.htmlPreview")}
          />
        ) : isMarkdown && effectiveDisplayMode === "preview" ? (
          <>
          <div
            ref={markdownPreviewRef}
            className="markdown-body markdown-file-preview"
            style={{ padding: "24px 32px" }}
          >
            {frontmatter?.data && <FrontmatterCard data={frontmatter.data} />}
            <MemoizedMarkdown
              remarkPlugins={markdownPreviewRemarkPlugins}
              rehypePlugins={markdownPreviewPlugins}
              urlTransform={onOpenFile ? markdownUrlTransform : markdownAppUrlTransform}
              components={markdownComponents}
            >
              {markdownPreview}
            </MemoizedMarkdown>
          </div>
          {quoteActions && (
            <QuoteSelectionPopover {...quoteActions} rootRef={markdownPreviewRef} filePath={getRelativeFilePath(filePath, cwd)} />
          )}
          </>
        ) : isDelimitedTable && effectiveDisplayMode === "preview" ? (
          <DelimitedTable
            content={content}
            filePath={filePath}
            complete={!data?.truncated}
            scrollRef={contentRef}
          />
        ) : isBinary ? (
          // Decoded bytes are noise; opening a file never downloads it on its own (#1401).
          <div style={{ height: "100%", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, padding: 24, color: "var(--text-muted)", fontSize: 13, textAlign: "center" }}>
            <span>{t("files.binaryNoPreview")}</span>
            <a
              href={getFileApiUrl(filePath, "download", sourceSessionId)}
              download={getFileName(filePath)}
              className="file-viewer-mode-button"
              style={{ display: "inline-flex", alignItems: "center", border: "1px solid var(--border)", borderRadius: 6, color: "var(--text)", textDecoration: "none" }}
            >
              {t("files.download")}
            </a>
          </div>
        ) : (
          <div style={{ position: "relative", height: sourceVirtual.totalHeight + sourceScrollPadding, width: "100%" }}>
            <div
              className="file-source-columns"
              style={{
                position: "sticky",
                top: 0,
                width: "100%",
                height: Math.max(1, sourceVirtual.viewportHeight),
                display: "flex",
                alignItems: "stretch",
              }}
            >
              {/* Line numbers in their own column: they never scroll sideways and
                  never sit under a scrollbar. One cell per rendered line, placed
                  at the line's own offset. */}
              <div
                className="file-source-gutter"
                aria-hidden="true"
                style={{
                  flex: `0 0 ${FILE_LINE_NUMBER_WIDTH}px`,
                  width: FILE_LINE_NUMBER_WIDTH,
                  position: "relative",
                  overflow: "hidden",
                  background: "var(--bg-panel)",
                  borderRight: "1px solid var(--border)",
                  zIndex: 1,
                }}
              >
                <div
                  ref={gutterInnerRef}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    height: sourceVirtual.totalHeight,
                    willChange: "transform",
                  }}
                >
                  {gutterNumbers}
                </div>
              </div>
              {/* The code is the real horizontal scroller: its native scrollbar
                  spans this column only. */}
              <div
                ref={codeScrollRef}
                className="file-source-code"
                style={{
                  flex: "1 1 auto",
                  minWidth: 0,
                  position: "relative",
                  overflowX: "auto",
                  overflowY: "hidden",
                  background: "var(--bg)",
                }}
              >
                <div
                  ref={codeInnerRef}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: wrapLines ? "100%" : "max-content",
                    minWidth: "100%",
                    height: sourceVirtual.totalHeight,
                    background: "var(--bg)",
                    willChange: "transform",
                    ...FILE_CODE_STYLE,
                  }}
                >
                  {/* The space above the rendered blocks, the blocks themselves in
                      flow (their width sets the scroller's range), then the rest.
                      Row heights the browser reports replace the estimates. */}
                  <div aria-hidden="true" style={{ height: spacers.top }} />
                  {sourceBlocks.map((block) => (
                    <SourceBlock
                      key={`${language}:${block.start}:${block.end}`}
                      lines={sourceLines}
                      start={block.start}
                      end={block.end}
                      contextStart={block.contextStart}
                      language={language}
                      prismReady={prismReady}
                      isDark={isDark}
                      wrapLines={wrapLines}
                    />
                  ))}
                  <div aria-hidden="true" style={{ height: spacers.bottom }} />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
