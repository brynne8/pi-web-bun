"use client";

import { createContext, Fragment, memo, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type MouseEvent, type ReactNode } from "react";
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown";
import type { Element, Root } from "hast";
import { useI18n } from "@/hooks/useI18n";
import { useLazyMarkdownPlugins } from "@/hooks/useLazyMarkdownPlugins";
import { getFileApiUrl } from "@/hooks/useFileWatch";
import { copyText } from "@/lib/clipboard";
import { resolveLocalFileHref, resolveLocalFileLink, shouldOpenLocalFileInApp, type FileLinkTarget } from "@/lib/file-links";
import { isAudioPath, isVideoPath } from "@/lib/file-types";
import { isExternalMarkdownHref, jumpToMarkdownFragment, markdownAppUrlTransform, markdownDocumentRehypePlugins, markdownRehypePlugins, markdownRehypePluginsWithoutMath, markdownRemarkPlugins, markdownRemarkPluginsWithoutMath, markdownTextLayoutRemarkPlugins, markdownUrlTransform, markdownUserRemarkPlugins, normalizeDisplayMathIncremental, type DisplayMathCheckpoint } from "@/lib/markdown";
import { hasMathDelimiter, katexPluginReady, loadKatexPlugin, markdownRehypePluginsWithKatex } from "@/lib/markdown-katex";
import { parseFenceBlock, splitMarkdownBlocksIncremental, type BlockSplitCheckpoint } from "@/lib/markdown-blocks";
import { isPlantUmlLang } from "@/lib/plantuml";
import { parseUnifiedPatch } from "@/lib/patch";
import { ImagePreview } from "./ImagePreview";
import { MermaidBlock, CodeBlock, PreviewFrame } from "./MermaidBlock";
import { PlantUmlBlock } from "./PlantUmlBlock";
import { SvgBlock } from "./SvgBlock";
import { SplitPatchView } from "./MessageView";

/** True when the fence really holds a unified patch, not prose tagged as diff. */
function isUnifiedPatch(text: string): boolean {
  return parseUnifiedPatch(text) !== null;
}

const MarkdownLinkContext = createContext(false);

// A relative path in prose is a preview shortcut, not a new link protocol.
// Keep identifiers, shell commands, code fences and explicit links unchanged.
function InlinePath({ text, cwd, onOpenFile, children }: {
  text: string;
  cwd: string;
  onOpenFile: NonNullable<MarkdownBodyProps["onOpenFile"]>;
  children: ReactNode;
}) {
  const insideLink = useContext(MarkdownLinkContext);
  const { t } = useI18n();
  const file = !insideLink && resolveLocalFileLink(text, cwd);
  if (!file) return children;
  return (
    <button type="button" className="chat-file-path" dir="ltr" title={t("i18n.previewFile", { file: text })}
      onClick={() => onOpenFile(file.path, file.target)}>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinejoin="round">
        <path d="M3 1.5h6l4 4v9H3zM9 1.5v4h4" />
      </svg>{text}
    </button>
  );
}

interface MarkdownBodyProps {
  children: string;
  className?: string;
  isStreaming?: boolean;
  cwd?: string;
  /** The session whose transcript holds this Markdown: local media outside the allowed roots authorize through it. */
  sessionId?: string | null;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  /** A document reader's own links: relative paths and `#headings` stay in the reader. */
  onNavigateLink?: (href: string) => void;
  /** Text the user typed: every line ending is a line break and raw HTML shows as text, as in pi's TUI. */
  keepLineBreaks?: boolean;
  /** An extension's custom message: keepLineBreaks, plus each paragraph line's indent, as in pi's TUI. */
  keepTextLayout?: boolean;
  /** Math is never parsed or typeset: `$…$`, `$$…$$` and a ```math fence read as written. */
  keepMathAsText?: boolean;
}

function MarkdownImage({
  src,
  alt,
  cwd,
  sessionId,
  ...props
}: ComponentProps<"img"> & ExtraProps & { cwd?: string; sessionId?: string | null }) {
  const insideLink = useContext(MarkdownLinkContext);
  delete props.node;
  const href = typeof src === "string" ? src : undefined;
  const filePath = href ? resolveLocalFileHref(href, cwd) : null;
  const mediaSrc = filePath
    ? getFileApiUrl(filePath, "read", sessionId)
    : href;
  // `![](take.wav)` is how a model shows a sound or clip it made, and an <img>
  // cannot play it. The file API already streams both with range requests.
  const mediaPath = filePath ?? href?.split(/[?#]/, 1)[0] ?? "";
  const label = alt?.trim() ? alt : undefined;
  if (isAudioPath(mediaPath)) {
    return <audio controls preload="metadata" src={mediaSrc} aria-label={label} />;
  }
  if (isVideoPath(mediaPath)) {
    return <video controls playsInline preload="metadata" src={mediaSrc} aria-label={label} />;
  }
  // Dynamic local paths are served directly by the file API.
  // eslint-disable-next-line @next/next/no-img-element
  const image = <img src={mediaSrc} alt={alt ?? ""} loading="lazy" {...props} />;
  if (!mediaSrc || insideLink) return image;
  return (
    <ImagePreview src={mediaSrc} alt={alt ?? ""} className="markdown-image">
      {image}
    </ImagePreview>
  );
}

/**
 * A diff fence drawn as a patch, in a code block's frame: its language and a
 * Copy button for the fence's text, which the columns cannot be selected as.
 */
function PatchFence({ lang, code }: { lang: string; code: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    copyText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }, () => {});
  };
  return (
    <PreviewFrame
      lang={lang}
      actions={(
        <button type="button" onClick={copy} className="markdown-code-action">
          {copied ? t("i18n.copied") : t("i18n.copy")}
        </button>
      )}
    >
      <SplitPatchView text={code} noToolHeader />
    </PreviewFrame>
  );
}

/**
 * A display formula with a Copy button for its LaTeX, as code fences have
 * (#1380). The button sits outside KaTeX's scroller, so it stays put while a
 * wide formula scrolls; it shows on hover where there is one (app/globals.css).
 */
function MathDisplay({ source, children }: { source: string; children: ReactNode }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    // A refused copy is silent: no "Copied", and the rejection is handled
    // so it never surfaces as an unhandled one (lib/clipboard.ts).
    copyText(source).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }, () => {});
  };
  return (
    <div className="markdown-math-display" dir="ltr">
      {children}
      <button type="button" onClick={copy} className="markdown-code-action markdown-math-copy">
        {copied ? t("i18n.copied") : t("i18n.copy")}
      </button>
    </div>
  );
}

// Each block keeps the browser's first-strong rule (`dir="auto"`, or the CSS
// `unicode-bidi: plaintext` on prose): code, formulas and bare URLs stay LTR
// and, as isolates, never decide the surrounding text's direction.
function markdownDirectionPlugin() {
  return (tree: Root): void => {
    const visit = (parent: Root | Element): void => {
      for (const child of parent.children) {
        if (child.type !== "element") continue;
        const { tagName, properties } = child;
        if (tagName === "span" && Array.isArray(properties.className) && properties.className.includes("katex")) {
          properties.dir = "ltr";
          continue;
        }
        visit(child);
        if (properties.dir != null) continue;
        if (tagName === "ol" || tagName === "ul" || tagName === "blockquote" || tagName === "table") {
          properties.dir = "auto";
        } else if (isBareUrlLink(child)) {
          properties.dir = "ltr";
        }
      }
    };
    visit(tree);
  };
}

function isBareUrlLink({ tagName, children }: Element): boolean {
  if (tagName !== "a" || children.length !== 1) return false;
  const label = children[0];
  return label.type === "text" && /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+$/i.test(label.value);
}

interface MarkdownBlockProps {
  markdown: string;
  remarkPlugins: typeof markdownRemarkPlugins;
  urlTransform: typeof markdownUrlTransform;
  rehypePlugins: typeof markdownRehypePlugins;
  components: Components;
}

/** One parse; skipped while its text and renderers stay the same. */
const MarkdownBlock = memo(function MarkdownBlock({ markdown, remarkPlugins, urlTransform, rehypePlugins, components }: MarkdownBlockProps) {
  const mathPlugins = useLazyMarkdownPlugins(rehypePlugins);
  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={mathPlugins}
      urlTransform={urlTransform}
      components={components}
    >
      {markdown}
    </ReactMarkdown>
  );
});

/**
 * A fenced block: a diagram's block for mermaid, svg and plantuml, a patch view for a diff, else a
 * code block. `fenceStreaming`: the fence may still grow (no closing line yet, or a streaming block
 * that is not the fence alone).
 */
function renderFence(lang: string, code: string, isStreaming: boolean | undefined, fenceStreaming = isStreaming) {
  if (lang === "mermaid") return <MermaidBlock code={code} isStreaming={fenceStreaming} defaultPreview />;
  if (lang === "svg") return <SvgBlock code={code} isStreaming={fenceStreaming} />;
  if (isPlantUmlLang(lang)) return <PlantUmlBlock code={code} lang={lang} isStreaming={fenceStreaming} />;
  // A unified patch in a reply gets the view an applied edit gets, so an
  // answer can show a diff instead of describing it. A fence the patch
  // parser rejects (prose tagged as diff) stays a code block, and so does one
  // that may still grow, as a diagram keeps its source: a half-written patch
  // would jump between the two views.
  if ((lang === "diff" || lang === "patch") && !fenceStreaming && isUnifiedPatch(code)) {
    return <PatchFence lang={lang} code={code} />;
  }
  return <CodeBlock code={code} lang={lang} isStreaming={isStreaming} />;
}

export const MarkdownBody = memo(function MarkdownBody({ children, className, isStreaming, cwd, sessionId, onOpenFile, onNavigateLink, keepLineBreaks, keepTextLayout, keepMathAsText }: MarkdownBodyProps) {
  const normalizeCheckpoint = useRef<DisplayMathCheckpoint | null>(null);
  const normalizedMarkdown = useMemo(() => {
    // `\(…\)` and `\[…\]` become `$…$` for the parser; with no parser there is
    // nothing to prepare, and rewriting would show dollars nobody typed.
    if (keepMathAsText) {
      normalizeCheckpoint.current = null;
      return children;
    }
    const normalized = normalizeDisplayMathIncremental(children, normalizeCheckpoint.current);
    normalizeCheckpoint.current = normalized.checkpoint;
    return normalized.text;
  }, [children, keepMathAsText]);
  const splitCheckpoint = useRef<BlockSplitCheckpoint | null>(null);
  // A streaming reply grows by a few characters per chunk; parsing all of it
  // each time made a long reply quadratic. Its finished blocks keep their
  // parse and only the last is parsed again. A finished message is one block.
  const blocks = useMemo(() => {
    if (!isStreaming) return [normalizedMarkdown];
    const split = splitMarkdownBlocksIncremental(normalizedMarkdown, splitCheckpoint.current);
    splitCheckpoint.current = split.checkpoint;
    return split.blocks;
  }, [isStreaming, normalizedMarkdown]);
  // KaTeX arrives in a chunk of its own: a text that can hold no math never fetches
  // it, and one that can shows the math as its source until the chunk lands and the
  // plugin list is swapped for the one carrying the transform, which re-parses
  // every block (the memoized block sees a new array, so it renders again).
  const needsKatex = useMemo(() => !keepMathAsText && blocks.some(hasMathDelimiter), [blocks, keepMathAsText]);
  const [katexReady, setKatexReady] = useState(katexPluginReady);
  useEffect(() => {
    if (katexReady || !needsKatex) return;
    let alive = true;
    void loadKatexPlugin().then(() => { if (alive) setKatexReady(true); });
    return () => { alive = false; };
  }, [needsKatex, katexReady]);
  const rehypePlugins = useMemo(() => {
    const plugins = onNavigateLink ? markdownDocumentRehypePlugins : markdownRehypePlugins;
    // The direction pass comes last, over the tree KaTeX and the anchors left.
    if (keepMathAsText) return [...(markdownRehypePluginsWithoutMath(plugins) ?? []), markdownDirectionPlugin];
    return [...((katexReady && needsKatex ? markdownRehypePluginsWithKatex(plugins) : plugins) ?? []), markdownDirectionPlugin];
  }, [onNavigateLink, katexReady, needsKatex, keepMathAsText]);
  const remarkPlugins = useMemo(() => {
    const plugins = keepTextLayout ? markdownTextLayoutRemarkPlugins : keepLineBreaks ? markdownUserRemarkPlugins : markdownRemarkPlugins;
    return keepMathAsText ? markdownRemarkPluginsWithoutMath(plugins) : plugins;
  }, [keepLineBreaks, keepTextLayout, keepMathAsText]);
  // Stable renderer identities keep stateful blocks mounted across message hover updates.
  const components = useMemo<Components>(() => ({
    code({ className, children, ...props }) {
      delete props.node;
      const lang = className?.replace("language-", "").toLowerCase() ?? "";
      const raw = String(children);
      const isBlock = className?.includes("language-") || raw.includes("\n");
      if (isBlock) return renderFence(lang, raw.replace(/\n$/, ""), isStreaming);
      const code = (
        <code
          className="markdown-inline-code"
          dir="ltr"
          {...props}
        >
          {children}
        </code>
      );
      if (cwd && onOpenFile && !onNavigateLink && /^(?:[\p{L}\p{N}_.-]+\/)+[\p{L}\p{N}_.-]+\.[a-zA-Z0-9]{1,12}(?::\d+(?::\d+)?)?$/u.test(raw)) {
        return <InlinePath text={raw} cwd={cwd} onOpenFile={onOpenFile}>{code}</InlinePath>;
      }
      return code;
    },
    pre({ children }) {
      return <>{children}</>;
    },
    a({ href, children, ...props }) {
      // `node` is react-markdown metadata, not a DOM attribute.
      delete props.node;
      if (onNavigateLink && href && !isExternalMarkdownHref(href)) {
        // No href: a middle-click or "Open in new tab" would load the path on the app's own URL.
        const navigate = () => onNavigateLink(href);
        return (
          <MarkdownLinkContext.Provider value={true}>
            <a {...props} role="link" tabIndex={0} onClick={navigate} onKeyDown={(event) => { if (event.key === "Enter") navigate(); }}>
              {children}
            </a>
          </MarkdownLinkContext.Provider>
        );
      }
      if (href?.startsWith("#")) {
        // An in-page link: never a second tab of Pi Web.
        return (
          <MarkdownLinkContext.Provider value={true}>
            <a href={href} {...props} onClick={jumpToMarkdownFragment}>
              {children}
            </a>
          </MarkdownLinkContext.Provider>
        );
      }
      const fileLink = onOpenFile ? resolveLocalFileLink(href, cwd) : null;
      const openFile = onOpenFile;
      if (!fileLink || !openFile) {
        return (
          <MarkdownLinkContext.Provider value={true}>
            <a href={href} {...props} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          </MarkdownLinkContext.Provider>
        );
      }

      const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
        if (!shouldOpenLocalFileInApp(event)) return;
        const target = event.currentTarget.getAttribute("target");
        if (target && target !== "_self") return;
        event.preventDefault();
        openFile(fileLink.path, fileLink.target);
      };

      return (
        <MarkdownLinkContext.Provider value={true}>
          <a href={href} {...props} onClick={handleClick}>
            {children}
          </a>
        </MarkdownLinkContext.Provider>
      );
    },
    img(props) {
      return <MarkdownImage cwd={cwd} sessionId={sessionId} {...props} />;
    },
    ol({ node, start, style, ...props }) {
      // An outside marker wider than the list's left padding is clipped by
      // .markdown-body's overflow-x, so the padding follows the largest number.
      const items = node?.children.filter((child) => child.type === "element" && child.tagName === "li").length ?? 0;
      const digits = String(Math.abs((start ?? 1) + Math.max(items, 1) - 1)).length;
      return <ol start={start} style={{ ...style, ["--ol-marker-digits" as string]: Math.max(digits, 2) }} {...props} />;
    },
    div({ node, children, ...props }) {
      const source = node?.properties?.dataMathSource;
      if (typeof source === "string") return <MathDisplay source={source}>{children}</MathDisplay>;
      return <div {...props}>{children}</div>;
    },
    table({ children, dir }) {
      // Put the direction on the frame so both the scroller and table follow it.
      return (
        <div className="markdown-table-frame" dir={dir}>
          <div className="markdown-table-wrap">
            <table>{children}</table>
          </div>
        </div>
      );
    },
  }), [cwd, isStreaming, sessionId, onOpenFile, onNavigateLink]);

  return (
    <div className={["markdown-body", "markdown-bidi", className].filter(Boolean).join(" ")}>
      {blocks.map((block, index) => {
        // While streaming, a block that is only a code fence skips the markdown
        // parser: a long fence grows every chunk, and parsing all of it again
        // each time was most of a streamed reply's work. A closed diagram fence
        // previews straight away while code blocks keep skipping Prism (#433).
        const fence = isStreaming ? parseFenceBlock(block) : null;
        if (fence) return <Fragment key={index}>{renderFence(fence.lang, fence.code, true, !fence.closed)}</Fragment>;
        return (
        <MarkdownBlock
          key={index}
          markdown={block}
          remarkPlugins={remarkPlugins}
          urlTransform={onOpenFile ? markdownUrlTransform : markdownAppUrlTransform}
          rehypePlugins={rehypePlugins}
          components={components}
        />
        );
      })}
    </div>
  );
});
