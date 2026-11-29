"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import SyntaxHighlighter from "react-syntax-highlighter/dist/esm/prism-light";
import vs from "react-syntax-highlighter/dist/esm/styles/prism/vs";
import { useI18n } from "@/hooks/useI18n";
import { useTheme } from "@/hooks/useTheme";
import { usePrismLanguages } from "@/hooks/usePrismLanguages";
import { getFileDirectory, getFileName } from "@/lib/file-paths";
import { getLanguage } from "@/lib/file-types";
import { relativeToRoot } from "@/lib/display-path";
import { mergeTurnDiffs, type WrittenFile } from "@/lib/turn-written-files";
import {
  FILE_CODE_STYLE,
  FILE_LINE_NUMBER_STYLE,
  SOURCE_HIGHLIGHT_MAX_LINES,
  SourceCodeRenderer,
  WrapToggleButton,
  fileViewerDarkTheme,
} from "./FileViewer";
import { PatchDiffFiles } from "./MessageView";
import { useDiffLayout } from "./FileViewer";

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
  const filePath = file.filePath;
  const name = getFileName(filePath);
  const directory = getFileDirectory(filePath);
  const shownDirectory = directory === cwd?.replace(/[/\\]+$/, "") ? "" : relativeToRoot(directory, cwd) ?? directory;
  const merged = useMemo(() => mergeTurnDiffs(file.diffs ?? []), [file.diffs]);
  const wholeFile = file.content !== undefined;

  // The scroller as state too, so its width can choose the diff's columns.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollBox, setScrollBox] = useState<HTMLDivElement | null>(null);
  const attachScrollBox = useCallback((element: HTMLDivElement | null) => {
    scrollRef.current = element;
    setScrollBox(element);
  }, []);
  const layout = useDiffLayout(scrollBox);

  const [wrapLines, setWrapLines] = useState(() => getLanguage(filePath) !== "text");
  const lines = useMemo(() => (wholeFile ? file.content!.split("\n") : []), [wholeFile, file.content]);
  const tooBigToHighlight = lines.length > SOURCE_HIGHLIGHT_MAX_LINES;
  const language = getLanguage(filePath);
  // The panel opens after the page does, so the Prism languages load then, as
  // the file viewer's do: the text shows untokenised until the chunk arrives.
  const prismReady = usePrismLanguages(wholeFile && !tooBigToHighlight && language !== "text");
  const toggleWrapLines = () => setWrapLines((current) => !current);

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", background: "var(--bg)" }}>
      <div
        className="file-viewer-controls"
        style={{
          justifyContent: "space-between",
          padding: "4px 8px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg-panel)",
          fontSize: 12,
          fontFamily: "var(--font-mono)",
          minWidth: 0,
        }}
      >
        <span style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <span style={{ color: "var(--text-dim)", whiteSpace: "nowrap" }}>{t("chat.turnChangesTitle")}</span>
          <span style={{ color: "var(--text)", whiteSpace: "nowrap" }}>{name}</span>
          {shownDirectory && (
            <span
              title={filePath}
              style={{ color: "var(--text-dim)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}
            >
              {shownDirectory}
            </span>
          )}
        </span>
        <span style={{ display: "flex", gap: 4, flexShrink: 0 }}>
          {!merged && !wholeFile && onOpenGitDiff && (
            <button type="button" onClick={() => onOpenGitDiff(filePath)} style={headerButtonStyle}>
              {t("chat.turnChangesCompareHead")}
            </button>
          )}
          {onOpenFile && (
            <button type="button" onClick={() => onOpenFile(filePath)} style={headerButtonStyle}>
              {t("chat.turnChangesOpenFile")}
            </button>
          )}
          {wholeFile && !tooBigToHighlight && <WrapToggleButton wrapLines={wrapLines} onToggle={toggleWrapLines} />}
        </span>
      </div>
      <div ref={attachScrollBox} style={{ flex: "1 1 auto", minHeight: 0, overflow: "auto" }}>
        {merged ? (
          <PatchDiffFiles files={[merged]} layout={layout} cwd={cwd} maxHeight={null} />
        ) : wholeFile ? (
          <>
            <p
              style={{
                margin: 0,
                padding: "5px 12px",
                borderBottom: "1px solid var(--border)",
                color: "var(--text-dim)",
                fontSize: 11,
                lineHeight: 1.5,
              }}
            >
              {t("chat.turnChangesWholeFile")}
            </p>
          tooBigToHighlight ? (
            <div
              className="file-source-view is-lightweight"
              style={{
                width: wrapLines ? "100%" : "max-content",
                minWidth: "100%",
                minHeight: "100%",
                background: "var(--bg)",
                ...FILE_CODE_STYLE,
              }}
            >
              {lines.map((line, index) => (
                <span
                  className="file-source-line"
                  data-line-number={index + 1}
                  key={index}
                  style={{ display: "flex", minWidth: "100%" }}
                >
                  <span aria-hidden="true" style={FILE_LINE_NUMBER_STYLE}>{index + 1}</span>
                  <span
                    className="file-source-line-content"
                    style={{
                      flex: "1 1 auto",
                      minWidth: 0,
                      overflowWrap: wrapLines ? "anywhere" : "normal",
                      whiteSpace: wrapLines ? "pre-wrap" : "pre",
                    }}
                  >
                    {line}
                  </span>
                </span>
              ))}
            </div>
          ) : (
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
          </>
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

const headerButtonStyle = {
  padding: "1px 6px",
  fontSize: 11,
  fontFamily: "var(--font-mono)",
  color: "var(--text-dim)",
  background: "none",
  border: "1px solid var(--border)",
  borderRadius: 5,
  cursor: "pointer",
} as const;
