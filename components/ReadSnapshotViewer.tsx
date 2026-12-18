"use client";

import { useContext, useMemo, useRef, useState } from "react";
import { CloseCurrentFileButton, FilePicker, FileTabsContext } from "./TabBar";
import SyntaxHighlighter from "react-syntax-highlighter/dist/esm/prism-light";
import vs from "react-syntax-highlighter/dist/esm/styles/prism/vs";
import { useTheme } from "@/hooks/useTheme";
import { usePrismLanguage } from "@/hooks/usePrismLanguages";
import { useI18n } from "@/hooks/useI18n";
import { usePreviewSelectAll } from "@/hooks/usePreviewSelectAll";
import { splitMarkdownMetadata } from "@/lib/frontmatter";
import { getLanguage } from "@/lib/file-types";
import type { FileLinkTarget } from "@/lib/file-links";
import { getFileDirectory } from "@/lib/file-paths";
import { isDelimitedTablePath } from "@/lib/delimited-table";
import { resolveInitialWrapLines, type FileViewerDisplayMode } from "@/lib/file-viewer-state";
import {
  readSnapshotViewChoice,
  saveReadSnapshotViewChoice,
} from "@/lib/read-snapshot-view-state";
import { readExcerpt, type ReadSnapshot } from "@/lib/read-snapshot";
import { DelimitedTable } from "./DelimitedTable";
import {
  FILE_CODE_STYLE,
  FILE_LINE_NUMBER_STYLE,
  SourceCodeRenderer,
  WrapToggleButton,
  fileViewerDarkTheme,
} from "./FileViewer";
import { FrontmatterCard } from "./FrontmatterCard";
import { MarkdownBody } from "./MarkdownBody";

interface Props extends ReadSnapshot {
  /** The card this panel belongs to: it owns the Source/Preview and wrap choices. */
  toolCallId?: string;
  /** Following a link opens the live file: the snapshot itself is never re-read. */
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
}

/**
 * The exact slice one `read` tool call returned, in a right-panel tab: not
 * the file, but what the model was shown, kept from the chat. A markdown
 * slice renders as markdown with Source one click away, a delimited one as
 * the file viewer's table numbered by the file's lines, everything else as
 * highlighted source wrapping by kind with its gutter from the read's offset.
 */
export function ReadSnapshotViewer({ filePath, content, offset, hasMore, toolCallId, onOpenFile }: Props) {
  const { t } = useI18n();
  const { isDark } = useTheme();
  // DelimitedTable never scrolls itself: this box is the scroller its sticky
  // header and rows are measured against.
  const scrollRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const language = getLanguage(filePath);
  const isMarkdown = language === "markdown";
  const firstLine = offset ?? 1;
  const savedChoice = readSnapshotViewChoice(toolCallId);
  const [displayMode, setDisplayMode] = useState<FileViewerDisplayMode>(() => (
    savedChoice?.displayMode === "source" || savedChoice?.displayMode === "preview"
      ? savedChoice.displayMode
      : "preview"
  ));
  const [wrapLines, setWrapLines] = useState(() => resolveInitialWrapLines(savedChoice, filePath));

  const updateDisplayMode = (mode: FileViewerDisplayMode) => {
    setDisplayMode(mode);
    saveReadSnapshotViewChoice(toolCallId, { displayMode: mode, wrapLines });
  };
  const toggleWrapLines = () => {
    setWrapLines((current) => {
      const next = !current;
      saveReadSnapshotViewChoice(toolCallId, { displayMode, wrapLines: next });
      return next;
    });
  };

  // The table renders nothing for text with no record in it, so a slice that
  // holds none (an empty or blank one) keeps the source view rather than an
  // empty panel.
  const hasRecords = content.trim() !== "";
  const isTable = isDelimitedTablePath(filePath) && hasRecords;
  const showPreview = isMarkdown && displayMode === "preview";
  const metadata = useMemo(
    () => (showPreview && firstLine === 1 ? splitMarkdownMetadata(content) : null),
    [showPreview, firstLine, content],
  );
  const excerpt = useMemo(() => readExcerpt({ content, offset, hasMore }), [content, offset, hasMore]);
  // Cmd/Ctrl+A selects this slice, not the page; Copy takes its raw text
  // when the source is what is shown.
  usePreviewSelectAll(shellRef, scrollRef, { allText: () => (!isTable && !showPreview ? content : null) });
  // A read panel opens after the page does, so the Prism languages load then,
  // as the file viewer's do: the source shows untokenised until the chunk
  // arrives, and is coloured once it does. The flag has to reach the memo below —
  // a memo that does not see it keeps the untokenised element forever.
  const prismReady = usePrismLanguage(language, !isTable && !showPreview && language !== "text");

  const source = useMemo(
    () => (
      <SyntaxHighlighter
        className={wrapLines ? "file-source-view is-wrapped" : "file-source-view"}
        language={language === "text" || !prismReady ? "plaintext" : language}
        style={isDark ? fileViewerDarkTheme : vs}
        showLineNumbers
        startingLineNumber={firstLine}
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
          <SourceCodeRenderer {...rendererProps} wrapLines={wrapLines} firstLine={firstLine} />
        )}
        wrapLongLines={wrapLines}
      >
        {content}
      </SyntaxHighlighter>
    ),
    [content, firstLine, isDark, language, prismReady, wrapLines],
  );

  const tabs = useContext(FileTabsContext);
  const header = (
    <div className="file-viewer-toolbar read-snapshot-toolbar">
      <div className="file-viewer-controls">
        {tabs && <FilePicker {...tabs} />}
        {isMarkdown && (
          <button type="button" onClick={() => updateDisplayMode(showPreview ? "source" : "preview")}>
            {t(showPreview ? "i18n.source" : "i18n.preview")}
          </button>
        )}
        {!isTable && !showPreview && <WrapToggleButton wrapLines={wrapLines} onToggle={toggleWrapLines} />}
        <CloseCurrentFileButton />
      </div>
    </div>
  );

  return (
    <div ref={shellRef} style={{ height: "100%", display: "flex", flexDirection: "column", background: "var(--bg)" }}>
      {header}
      {excerpt && (
        <div className="read-excerpt">
          <strong>{t("readPanel.range", { lines: excerpt.lines })}</strong>
          <span>{t(excerpt.count === 1 ? "readPanel.oneLine" : "readPanel.count", { count: excerpt.count })}</span>
        </div>
      )}
      <div ref={scrollRef} className="file-viewer-content" tabIndex={-1} style={{ flex: "1 1 auto", minHeight: 0, overflow: "auto", background: "var(--bg)" }}>
        {isTable ? (
          <>
            {firstLine > 1 && (
              // A slice cut inside a quoted multi-line field cannot be re-joined by
              // any parser: the rows it yields start where the slice does. Say so,
              // rather than let a merged row look like a bug in the table.
              <p style={{ margin: 0, padding: "5px 12px", borderBottom: "1px solid var(--border)", color: "var(--text-dim)", fontSize: 11, lineHeight: 1.5 }}>
                {t("readPanel.sliceHint")}
              </p>
            )}
            <DelimitedTable
              content={content}
              filePath={filePath}
              complete
              scrollRef={scrollRef}
              firstLine={firstLine}
            />
          </>
        ) : showPreview ? (
          <div className="markdown-file-preview" style={{ padding: "24px 32px" }}>
            {metadata?.data && <FrontmatterCard data={metadata.data} />}
            <MarkdownBody cwd={getFileDirectory(filePath)} onOpenFile={onOpenFile}>{metadata?.body ?? content}</MarkdownBody>
          </div>
        ) : (
          source
        )}
      </div>
    </div>
  );
}
