"use client";

import { useCallback, useContext, useMemo, useRef, useState } from "react";
import SyntaxHighlighter from "react-syntax-highlighter/dist/esm/prism-light";
import vs from "react-syntax-highlighter/dist/esm/styles/prism/vs";
import { useI18n } from "@/hooks/useI18n";
import { useTheme } from "@/hooks/useTheme";
import { usePrismLanguage } from "@/hooks/usePrismLanguages";
import { usePreviewSelectAll } from "@/hooks/usePreviewSelectAll";
import { getFileName } from "@/lib/file-paths";
import { diffClipboardText } from "@/lib/patch";
import { getLanguage } from "@/lib/file-types";
import { mergeTurnDiffs, type WrittenFile } from "@/lib/turn-written-files";
import type { SplitDiffFile } from "@/lib/patch";
import {
  FILE_CODE_STYLE,
  FILE_LINE_NUMBER_STYLE,
  SourceCodeRenderer,
  WrapToggleButton,
  fileViewerDarkTheme,
} from "./FileViewer";
import { PatchDiffFiles } from "./MessageView";
import { useDiffLayout } from "./FileViewer";
import { CloseCurrentFileButton, FilePicker, FileTabsContext } from "./TabBar";

/**
 * What one turn did to one file, in a right-panel tab: the diff its own tool
 * calls reported, never the file against HEAD. A `write` has no old content to
 * diff against, so the whole file it wrote is drawn instead.
 */
export function TurnFileChangesViewer({ file, cwd, onOpenFile, onOpenGitDiff }: {
  file: WrittenFile;
  cwd?: string;
  onOpenFile?: (filePath: string) => void;
  onOpenGitDiff?: (filePath: string) => void;
}) {
  const { t } = useI18n();
  const { isDark } = useTheme();
  const tabs = useContext(FileTabsContext);
  const filePath = file.filePath;
  const name = getFileName(filePath);
  const merged = useMemo(() => mergeTurnDiffs(file.diffs ?? []), [file.diffs]);
  const wholeFile = file.content !== undefined;
  const stats = useMemo(() => turnDiffStats(merged), [merged]);
  const writtenLines = useMemo(
    () => file.content === undefined ? 0 : file.content.split("\n").length,
    [file.content],
  );

  // The scroller as state too, so its width can choose the diff's columns.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  // Cmd/Ctrl+A selects this preview, not the page; Copy writes the diff or a
  // whole write's source as clean text.
  usePreviewSelectAll(shellRef, scrollRef, {
    allText: () => (wholeFile ? file.content ?? null : merged ? diffClipboardText([merged]) : null),
  });
  const [scrollBox, setScrollBox] = useState<HTMLDivElement | null>(null);
  const attachScrollBox = useCallback((element: HTMLDivElement | null) => {
    scrollRef.current = element;
    setScrollBox(element);
  }, []);
  const layout = useDiffLayout(scrollBox);

  const [wrapLines, setWrapLines] = useState(() => getLanguage(filePath) !== "text");
  const language = getLanguage(filePath);
  // The panel opens after the page does, so the Prism languages load then, as
  // the file viewer's do: the text shows untokenised until the chunk arrives.
  const prismReady = usePrismLanguage(language, wholeFile && language !== "text");
  const toggleWrapLines = () => setWrapLines((current) => !current);
  // One element per content, not one per render: the highlighter rebuilds every
  // token element each time it renders, so this memo is what keeps a re-render of
  // the panel from tokenizing the whole file again.
  const highlighted = useMemo(() => (
    <SyntaxHighlighter
      className={wrapLines ? "file-source-view is-wrapped" : "file-source-view"}
      language={language === "text" || !prismReady ? "plaintext" : language}
      style={isDark ? fileViewerDarkTheme : vs}
      showLineNumbers
      startingLineNumber={1}
      lineNumberStyle={FILE_LINE_NUMBER_STYLE}
      customStyle={{
        margin: 0,
        padding: 0,
        border: 0,
        backgroundColor: "var(--bg)",
        ...FILE_CODE_STYLE,
        width: wrapLines ? "100%" : "max-content",
        minWidth: "100%",
        minHeight: "100%",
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
        <SourceCodeRenderer {...rendererProps} wrapLines={wrapLines} firstLine={1} />
      )}
      wrapLongLines={wrapLines}
    >
      {file.content!}
    </SyntaxHighlighter>
  ), [file.content, isDark, language, prismReady, wrapLines]);

  return (
    <div ref={shellRef} style={{ height: "100%", display: "flex", flexDirection: "column", background: "var(--bg)" }}>
      <div className="file-viewer-toolbar turn-changes-toolbar">
        <div className="file-viewer-controls">
          {tabs && <FilePicker {...tabs} mode={t("chat.turnChangesTitle")} />}
          {onOpenFile && (
            <button type="button" onClick={() => onOpenFile(filePath)}>
              {t("chat.turnChangesOpenFile")}
            </button>
          )}
          {!merged && !wholeFile && onOpenGitDiff && (
            <button type="button" onClick={() => onOpenGitDiff(filePath)}>
              {t("chat.turnChangesCompareHead")}
            </button>
          )}
          {wholeFile && <WrapToggleButton wrapLines={wrapLines} onToggle={toggleWrapLines} />}
          <CloseCurrentFileButton />
        </div>
      </div>
      {(merged || wholeFile) && (
        <div className="read-excerpt turn-changes-note">
          <strong>{t(merged ? "chat.turnChangesReported" : "chat.turnChangesWholeTag")}</strong>
          {merged
            ? <span dir="ltr">+{stats.added} −{stats.removed}</span>
            : <span>{t(writtenLines === 1 ? "readPanel.oneLine" : "readPanel.count", { count: writtenLines })}</span>}
        </div>
      )}
      <div ref={attachScrollBox} className="file-viewer-content" tabIndex={-1} style={{ flex: "1 1 auto", minHeight: 0, overflow: "auto" }}>
        {merged ? (
          <PatchDiffFiles files={[merged]} layout={layout} cwd={cwd} maxHeight={null} />
        ) : wholeFile ? (
          highlighted
        ) : (
          <p
            style={{
              margin: 0,
              padding: "12px 16px",
              color: "var(--text-dim)",
              fontSize: 12,
              lineHeight: 1.5,
            }}
          >
            {t("chat.turnChangesNoDiff", { name })}
          </p>
        )}
      </div>
    </div>
  );
}

/** Added and removed lines across the hunks one file's turn reported. */
function turnDiffStats(file: SplitDiffFile | null): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const row of file?.rows ?? []) {
    if (row.type !== "line") continue;
    if (row.left.type === "removed") removed++;
    if (row.right.type === "added") added++;
  }
  return { added, removed };
}
