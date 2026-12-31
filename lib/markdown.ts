import type { Content, Emphasis, Link, Parent, Root, Strong } from "mdast";
import type { Point } from "unist";
import type { Element as HastElement, Root as HastRoot, RootContent as HastContent } from "hast";
import { defaultUrlTransform, type Options as ReactMarkdownOptions } from "react-markdown";
import type RehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkCjkFriendly from "remark-cjk-friendly/parseOnly";
import remarkMath from "remark-math";
import { loadKatexPlugin, rehypeKatexWhenLoaded } from "./markdown-katex.ts";
import { isProseMathText, remarkProseDisplayMath } from "./markdown-prose-math.ts";
import type { Plugin } from "unified";
import type { Extension } from "micromark-util-types";
import { parseFenceOpener, readFenceLine, type CodeFence } from "./code-fence.ts";

// Link schemes of desktop apps that open a note, a file or a meeting (#1108).
// A fixed list, not "any scheme but javascript:": the text comes from the model
// and from repository files, and OS handlers such as ms-msdt: or search-ms:
// have been exploited through a clicked link.
const appLinkSchemes = [
  "obsidian", "logseq", "notion",
  "vscode", "vscode-insiders", "cursor", "zed", "jetbrains",
  "zoommtg", "zoomus", "msteams", "slack",
];
const appLinkPattern = new RegExp(`^(?:${appLinkSchemes.join("|")}):`, "i");

// The anti-clobber prefix the sanitizer puts in front of every `id` in
// rendered content, so untrusted Markdown cannot shadow the page's own
// elements. The fragment-link fix below must use the identical value, so the
// schema that produces the prefixed ids pins the same constant.
const markdownClobberPrefix = defaultSchema.clobberPrefix ?? "user-content-";

const markdownSanitizeSchema = {
  ...defaultSchema,
  clobberPrefix: markdownClobberPrefix,
  attributes: {
    ...defaultSchema.attributes,
    code: [["className", /^language-./, "math-inline", "math-display"]],
  },
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.href ?? []), "file", ...appLinkSchemes],
    // A drive-letter image becomes `file:///C:/…` (remarkWindowsFileLinks); the
    // img renderers serve it through the file API, as they do `/abs/path.png`.
    src: [...(defaultSchema.protocols?.src ?? []), "file"],
  },
  strip: [...(defaultSchema.strip || []), "iframe", "object", "style", "form"],
};

/**
 * react-markdown's URL filter, plus links to the apps above. A URL it refuses
 * leaves no attribute, as the sanitizer's refusals do: react-markdown's own
 * filter writes `href=""`, a link to Pi Web itself that the chat opens in a
 * new tab.
 */
export function markdownAppUrlTransform(value: string, key?: string): string | undefined {
  if (appLinkPattern.test(value)) return value;
  // An image's `file:` source needs no in-app file handler: the img renderers
  // read it through the file API, like a relative or `/abs` source.
  if (key === "src" && /^file:/i.test(value)) return value;
  const safe = defaultUrlTransform(value);
  return safe || !value ? safe : undefined;
}

// A bare file name with a line suffix (`app.ts:42`): isBareFileLineHref() in
// lib/file-links.ts, repeated because this module imports no local one (its
// tests load it without a bundler).
const BARE_FILE_LINE_HREF = /^[^\s/:?#]+\.[a-zA-Z0-9]+:\d+(?:[:-]\d+)?(?:[?#]|$)/;

/**
 * Also keeps `file:` links and a bare file name with a line suffix
 * (`app.ts:42`, which reads as a scheme), for renderers that open local files
 * in the app.
 */
export function markdownUrlTransform(value: string, key?: string): string | undefined {
  return /^file:/i.test(value) || BARE_FILE_LINE_HREF.test(value) ? value : markdownAppUrlTransform(value, key);
}

/** A link that leaves the page: it names a scheme or another host. */
export function isExternalMarkdownHref(href: string | undefined): boolean {
  return Boolean(href && /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href));
}

interface MarkdownFragmentClick {
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  currentTarget: Pick<Element, "getAttribute" | "closest">;
  preventDefault(): void;
}

function scrollToClobberedMarkdownFragment(
  root: Pick<Element, "querySelector">,
  clobberedId: string,
  heading = clobberedId.startsWith(markdownClobberPrefix) ? clobberedId.slice(markdownClobberPrefix.length) : "",
): boolean {
  const name = CSS.escape(clobberedId);
  // File-preview and skill headings carry the slug as data-heading-anchor, never an id.
  const headingSelector = heading ? `, [data-heading-anchor="${CSS.escape(heading)}"]` : "";
  const target = root.querySelector(`[id="${name}"], a[name="${name}"]${headingSelector}`);
  if (!target) return false;
  // A target inside closed details has no layout box to scroll to.
  for (let parent = target.parentElement; parent && parent !== root; parent = parent.parentElement) {
    if (parent.tagName === "DETAILS") (parent as HTMLDetailsElement).open = true;
  }
  target.scrollIntoView({ block: "start" });
  return true;
}

/**
 * Brings an unprefixed Markdown fragment target (`#heading`, `<a id>`, footnote)
 * inside `root` into view, for readers whose links bypass `rehypeMatchClobberedIds`.
 */
export function scrollToMarkdownFragment(root: Pick<Element, "querySelector">, anchor: string): boolean {
  return Boolean(anchor) && scrollToClobberedMarkdownFragment(root, `${markdownClobberPrefix}${anchor}`, anchor);
}

/**
 * A click on a `#fragment` link in rendered Markdown: brings the element it
 * names into view within the same rendered document (the closest
 * `.markdown-body`), as the Skills reader does with its headings. The browser's
 * own jump searches the whole page, where ids repeat across messages, and puts
 * the fragment in the app's URL as a history entry. Modified clicks stay the browser's.
 */
export function jumpToMarkdownFragment(event: MarkdownFragmentClick): void {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const href = event.currentTarget.getAttribute("href");
  if (!href?.startsWith("#")) return;
  event.preventDefault();
  let id = href.slice(1);
  if (!id) return;
  try {
    id = decodeURIComponent(id);
  } catch {
    // A malformed escape is matched as written.
  }
  const root = event.currentTarget.closest(".markdown-body");
  if (root) scrollToClobberedMarkdownFragment(root, id);
}

/**
 * `value.replace(pattern, replace)` as if `pattern` began with the lookbehind
 * `(?<![notAfter])`: a match starts with `opener` and must not follow any
 * character of `notAfter`. Safari only parses lookbehind from 16.4, and one
 * regex literal it cannot parse fails the whole script chunk, which left iOS
 * 16.2 on a blank page (#753). The sticky `pattern` is tried at each `opener`
 * in turn, the order in which the lookbehind version tries start positions.
 */
function replaceNotPrecededBy(
  value: string,
  opener: string,
  notAfter: string,
  pattern: RegExp,
  replace: (match: RegExpExecArray) => string,
  isBlocked?: (start: number, end: number) => boolean,
): string {
  let result = "";
  let copied = 0;
  for (let index = value.indexOf(opener); index !== -1; index = value.indexOf(opener, index + 1)) {
    if (index > 0 && notAfter.includes(value[index - 1])) continue;
    pattern.lastIndex = index;
    const match = pattern.exec(value);
    if (!match) continue;
    if (isBlocked?.(index, pattern.lastIndex)) continue;
    result += value.slice(copied, index) + replace(match);
    copied = pattern.lastIndex;
    index = copied - 1;
  }
  return result + value.slice(copied);
}

// The closing backtick must not follow `\` or another backtick, so the content
// ends with a character that is neither.
const escapedInlineCodePattern = /`((?:[^`\n]|\\`)*?[^\\`\n])`(?!`)/y;

function rewriteEscapedInlineCodeBackticks(line: string): string {
  return replaceNotPrecededBy(line, "`", "\\`", escapedInlineCodePattern, ([match, content]) => {
    const code = content.replace(/\\`/g, "`");
    if (code === content) return match;
    const marker = "`".repeat(Math.max(...(code.match(/`+/g)?.map((run) => run.length) ?? [0])) + 1);
    return `${marker}${code}${marker}`;
  });
}

// A code span on one line: a whole backtick run, then content, then a run of
// the same length that no further backtick follows. The character before the
// opening run is kept (no lookbehind, see AGENTS.md).
const inlineCodeSpanPattern = /(^|[^`])(`+)(?!`)[^\n]*?[^`\n]\2(?!`)/g;

interface NormalizeState {
  fence: CodeFence | null;
  inlineCodeMarkerSize: number;
  rawCodeTag: string | null;
}

const initialNormalizeState: NormalizeState = { fence: null, inlineCodeMarkerSize: 0, rawCodeTag: null };

/**
 * Where a growing text resumes normalization: `lines` is the normalized output of
 * the first `lineCount` input lines, `sourceLines` those lines themselves and
 * `state` the normalizer state at the start of line `lineCount`, so normalizing
 * from there gives the whole text's output.
 */
export interface DisplayMathCheckpoint {
  source: string;
  lineCount: number;
  sourceLines: string[];
  lines: string[];
  state: NormalizeState;
  lineBreak: string;
}

export interface DisplayMathNormalization {
  text: string;
  checkpoint: DisplayMathCheckpoint;
}

interface NormalizeRun {
  lines: string[];
  /** Input lines whose normalized output cannot change any more. */
  committedLines: number;
  /** How many leading entries of `lines` that output is. */
  committedLength: number;
  committedState: NormalizeState;
}

function normalizeLines(lines: string[], start: number, state: NormalizeState): NormalizeRun {
  const normalized: string[] = [];
  let fence = state.fence;
  let inlineCodeMarkerSize = state.inlineCodeMarkerSize;
  let rawCodeTag = state.rawCodeTag;
  const unmatchedDisplayMathUntil = new Map<string, number>();
  let committedLines = start;
  let committedLength = 0;
  let committedState: NormalizeState = { ...state };
  let settled = true;

  for (let index = start; index < lines.length; index++) {
    if (settled) {
      committedLines = index;
      committedLength = normalized.length;
      committedState = { fence, inlineCodeMarkerSize, rawCodeTag };
      settled = index < lines.length - 1;
    }
    let line = lines[index];

    if (rawCodeTag) {
      normalized.push(line);
      if (new RegExp(`</${rawCodeTag}\\s*>`, "i").test(line)) rawCodeTag = null;
      continue;
    }

    // Leaving any enclosing quote or list item ends its fence. Extra `>` markers
    // inside it are literal code, not another level at which a closing fence can match.
    if (fence) {
      const role = readFenceLine(line, fence);
      if (role !== "code") fence = null;
      if (role !== "outside") {
        inlineCodeMarkerSize = 0;
        normalized.push(line);
        continue;
      }
    }

    const openedFence = parseFenceOpener(line);
    if (openedFence) {
      fence = openedFence;
      inlineCodeMarkerSize = 0;
      normalized.push(line);
      continue;
    }

    const bracketLine = splitBlockquote(line);
    const quoteDepth = countBlockquoteDepth(bracketLine.prefix);

    // A tag named in inline code (`<pre>`) is text, not raw HTML: only a tag
    // outside a code span opens a raw block, as in splitMarkdownBlocks(). The
    // spans are blanked, not removed, so the closing tag is looked for in the
    // line as written: backticks after a raw tag do not make a code span.
    const prose = line.replace(inlineCodeSpanPattern, (span, before: string) => before + " ".repeat(span.length - before.length));
    const rawCodeOpen = prose.match(/<(code|pre|script|style)\b/i);
    if (rawCodeOpen) {
      const tag = rawCodeOpen[1].toLowerCase();
      const remainder = line.slice((rawCodeOpen.index ?? 0) + rawCodeOpen[0].length);
      if (!new RegExp(`</${tag}\\s*>`, "i").test(remainder)) rawCodeTag = tag;
      inlineCodeMarkerSize = 0;
      normalized.push(line);
      continue;
    }

    if (/^(?: {4}|\t)/.test(line) || line.trim() === "") {
      inlineCodeMarkerSize = 0;
      normalized.push(line);
      continue;
    }

    if (!inlineCodeMarkerSize) line = rewriteEscapedInlineCodeBackticks(line);

    if (inlineCodeMarkerSize || line.includes("`")) {
      const spans: Array<[number, number]> | undefined = line.includes("\\(") ? [] : undefined;
      inlineCodeMarkerSize = updateInlineCodeMarker(line, inlineCodeMarkerSize, spans);
      normalized.push(spans ? normalizeInlineLatexMath(line, spans) : line);
      continue;
    }

    const bracketDisplayOneLine = bracketLine.content.match(/^([ ]{0,3})\\\[[ \t]*(.+?)[ \t]*\\\][ \t]*$/);
    if (bracketDisplayOneLine) {
      const math = bracketDisplayOneLine[2].trim();
      if (math) {
        // Keep the content line indented together with the `$$` fence. When the
        // formula is nested inside a GFM list item (indented `$$`), a content line
        // at column 0 becomes a "lazy continuation" line, which makes remark-math
        // mis-parse the fence pair: the opening `$$` turns into an empty math node
        // and the closing one swallows the rest of the document as math content.
        normalized.push(
          `${bracketLine.prefix}${bracketDisplayOneLine[1]}$$`,
          `${bracketLine.prefix}${bracketDisplayOneLine[1]}${math}`,
          `${bracketLine.prefix}${bracketDisplayOneLine[1]}$$`,
        );
        continue;
      }
    }

    const looseBracketDisplayOneLine = bracketLine.content.match(/^([ ]{0,3})\[[ \t]*(.+?)[ \t]*\][ \t]*$/);
    if (looseBracketDisplayOneLine) {
      const math = looseBracketDisplayOneLine[2].trim();
      if (isLikelyMathExpression(math)) {
        normalized.push(
          `${bracketLine.prefix}${looseBracketDisplayOneLine[1]}$$`,
          `${bracketLine.prefix}${looseBracketDisplayOneLine[1]}${math}`,
          `${bracketLine.prefix}${looseBracketDisplayOneLine[1]}$$`,
        );
        continue;
      }
    }

    const bracketDisplayStart = bracketLine.content.match(/^([ ]{0,3})\\\[[ \t]*$/);
    if (bracketDisplayStart) {
      const closing = findBracketDisplayClose(lines, index + 1, bracketLine.prefix);
      if (readsLastLine(closing, lines)) settled = false;
      if (closing?.closed) {
        // Same lazy-continuation guard as above: indent content lines that sit at
        // column 0 so the block stays parseable when nested inside a list item.
        normalized.push(
          `${bracketLine.prefix}${bracketDisplayStart[1]}$$`,
          ...lines.slice(index + 1, closing.index).map((mathLine) =>
            `${bracketLine.prefix}${indentDisplayMathContent(withoutBlockquotePrefix(mathLine, bracketLine.prefix), bracketDisplayStart[1])}`,
          ),
          `${bracketLine.prefix}${bracketDisplayStart[1]}$$`,
        );
        index = closing.index;
        continue;
      }
    }

    const displayMathMatch = bracketLine.content.match(/^([ ]{0,3})\$\$(.+)\$\$[ \t]*$/);
    if (displayMathMatch) {
      const math = displayMathMatch[2].trim();
      if (math) {
        // See the comment on bracketDisplayOneLine: without matching indentation,
        // a formula nested in a GFM list item is mis-parsed by remark-math and the
        // text after the formula renders as a garbled KaTeX error block.
        normalized.push(
          `${bracketLine.prefix}${displayMathMatch[1]}$$`,
          `${bracketLine.prefix}${displayMathMatch[1]}${math}`,
          `${bracketLine.prefix}${displayMathMatch[1]}$$`,
        );
        continue;
      }
    }

    // remark-math requires both `$$` delimiters to sit on their own lines, but
    // models also emit display math as a multi-line block where the opening `$$`
    // is glued to the first formula line and/or the closing `$$` is glued to the
    // end of the last one (`$$x = 1` + `y = 2$$`). Without normalization such a
    // block swallows the following text as math content and renders as garbage.
    const displayMathMultiLine = bracketLine.content.match(/^([ ]{0,3})\$\$(.+)$/);
    if (displayMathMultiLine) {
      const indent = displayMathMultiLine[1];
      const firstLine = displayMathMultiLine[2].trimEnd();
      // Only treat this as a block opener if no other `$$` is embedded mid-line
      // (e.g. `$$x$$ and text` stays untouched and is rendered as inline math).
      if (firstLine && !firstLine.includes("$$")) {
        const closing = findDisplayMathClose(
          lines,
          index + 1,
          indent,
          unmatchedDisplayMathUntil,
          quoteDepth,
        );
        if (readsLastLine(closing, lines)) settled = false;
        if (closing?.closed) {
          normalized.push(
            `${bracketLine.prefix}${indent}$$`,
            `${bracketLine.prefix}${indent}${firstLine}`,
          );
          for (let j = index + 1; j < closing.index; j++) {
            normalized.push(formatDisplayMathContentLine(lines[j], bracketLine.prefix, indent));
          }
          if (closing.content) normalized.push(`${bracketLine.prefix}${indent}${closing.content}`);
          normalized.push(`${bracketLine.prefix}${indent}$$`);
          index = closing.index;
          continue;
        }
      }
    }

    // Bare `$$` opener (possibly indented inside a GFM list item). Two problems
    // need fixing: (1) when the closing `$$` is glued to the last content line
    // (e.g. `z = w$$`) remark-math never finds a valid closing fence and swallows
    // the rest of the document; (2) inside a list item, content lines at column 0
    // are lazy continuations that break the math flow. Both are fixed by moving
    // the closing `$$` to its own line and re-indenting lazy content lines.
    // A column-0 block with a properly detached closing `$$` is left untouched
    // (remark-math already parses it correctly).
    const displayMathBareOpen = bracketLine.content.match(/^([ ]{0,3})\$\$\s*$/);
    if (displayMathBareOpen) {
      const indent = displayMathBareOpen[1];
      const closing = findDisplayMathClose(
        lines,
        index + 1,
        indent,
        unmatchedDisplayMathUntil,
        quoteDepth,
      );
      if (readsLastLine(closing, lines)) settled = false;
      if (closing?.closed && (closing.glued || indent !== "")) {
        normalized.push(`${bracketLine.prefix}${indent}$$`);
        for (let j = index + 1; j < closing.index; j++) {
          normalized.push(formatDisplayMathContentLine(lines[j], bracketLine.prefix, indent));
        }
        if (closing.content) normalized.push(`${bracketLine.prefix}${indent}${closing.content}`);
        normalized.push(`${bracketLine.prefix}${indent}$$`);
        index = closing.index;
        continue;
      }
    }

    normalized.push(normalizeInlineLatexMath(line));
  }

  return { lines: normalized, committedLines, committedLength, committedState };
}

/**
 * A forward search that stopped on the last line, or never stopped: that line is
 * still growing, so what the search finds there — and the output of the line that
 * started it — can still change.
 */
function readsLastLine(search: { index: number } | null, lines: string[]): boolean {
  return !search || search.index >= lines.length - 1;
}

export function normalizeDisplayMath(markdown: string): string {
  const lineBreak = markdown.includes("\r\n") ? "\r\n" : "\n";
  return normalizeLines(markdown.split(/\r?\n/), 0, initialNormalizeState).lines.join(lineBreak);
}

function samePrefixLines(lines: string[], expected: string[], count: number): boolean {
  if (count >= lines.length) return false;
  for (let index = 0; index < count; index++) {
    if (lines[index] !== expected[index]) return false;
  }
  return true;
}

function resumableNormalize(
  previous: DisplayMathCheckpoint | null,
  lines: string[],
  lineBreak: string,
): { lineCount: number; state: NormalizeState; lines: string[] } {
  // The committed lines and the line ending they were split on are all a resume
  // needs: the text after them is read again either way, so a chunk that keeps
  // the prefix resumes exactly as one that extends it does.
  if (previous && previous.lineBreak === lineBreak
    && samePrefixLines(lines, previous.sourceLines, previous.lineCount)) {
    return { lineCount: previous.lineCount, state: previous.state, lines: previous.lines };
  }
  return { lineCount: 0, state: initialNormalizeState, lines: [] };
}

/**
 * `normalizeDisplayMath` for a text that only grows: the leading lines the
 * previous checkpoint committed keep their output and only the rest is
 * normalized again. A chunk that does not keep that prefix (an authoritative
 * replacement) is normalized whole, as a finished message is.
 */
export function normalizeDisplayMathIncremental(
  markdown: string,
  previous: DisplayMathCheckpoint | null,
): DisplayMathNormalization {
  const lineBreak = markdown.includes("\r\n") ? "\r\n" : "\n";
  const lines = markdown.split(/\r?\n/);
  const resume = resumableNormalize(previous, lines, lineBreak);
  const run = normalizeLines(lines, resume.lineCount, resume.state);
  const all = resume.lines.concat(run.lines);
  return {
    text: all.join(lineBreak),
    checkpoint: {
      source: markdown,
      lineCount: run.committedLines,
      sourceLines: lines.slice(0, run.committedLines),
      lines: all.slice(0, resume.lines.length + run.committedLength),
      state: run.committedState,
      lineBreak,
    },
  };
}

interface DisplayMathClose {
  index: number;
  content: string;
  glued: boolean;
  /** The closing `$$` was found at `index`; otherwise a block boundary was. */
  closed: boolean;
}

function findDisplayMathClose(
  lines: string[],
  startIndex: number,
  indent: string,
  unmatchedUntil: Map<string, number>,
  quoteDepth = 0,
): DisplayMathClose | null {
  const cacheKey = `${quoteDepth}:${indent}`;
  const knownUnmatchedUntil = unmatchedUntil.get(cacheKey);
  if (knownUnmatchedUntil !== undefined && startIndex < knownUnmatchedUntil) {
    return { index: knownUnmatchedUntil, content: "", glued: false, closed: false };
  }

  for (let index = startIndex; index < lines.length; index++) {
    const rawLine = lines[index];
    const quoted = quoteDepth > 0 ? splitBlockquote(rawLine) : { prefix: "", content: rawLine };
    if (quoteDepth > 0 && countBlockquoteDepth(quoted.prefix) !== quoteDepth) {
      unmatchedUntil.set(cacheKey, index);
      return { index, content: "", glued: false, closed: false };
    }
    const line = quoted.content;
    if (isDisplayMathFence(line, indent)) return { index, content: "", glued: false, closed: true };

    // A new Markdown block cannot belong to the preceding formula. In particular,
    // do not let a later sibling list item provide a closing `$$` for this block.
    if (isDisplayMathBlockBoundary(line) || isDisplayMathOpeningLine(line)) {
      unmatchedUntil.set(cacheKey, index);
      return { index, content: "", glued: false, closed: false };
    }

    const content = getDisplayMathGluedCloseContent(line, indent);
    if (content !== null) return { index, content, glued: true, closed: true };
  }

  // Multiple unmatched glued openers with the same indentation previously each
  // scanned to EOF. Cache this range so the overall search remains linear.
  unmatchedUntil.set(cacheKey, lines.length);
  return null;
}

function isDisplayMathFence(line: string, indent: string): boolean {
  if (indent === "") return /^ {0,3}\$\$\s*$/.test(line);
  return line.startsWith(indent) && /^\$\$\s*$/.test(line.slice(indent.length));
}

function getDisplayMathGluedCloseContent(line: string, indent: string): string | null {
  if (!line.startsWith(indent)) return null;

  const match = line.slice(indent.length).match(/^(.+?)\$\$\s*$/);
  if (!match) return null;

  const content = match[1].trimEnd();
  return content && !content.includes("$$") ? content : null;
}

function isDisplayMathOpeningLine(line: string): boolean {
  return /^ {0,3}\$\$(?:\S|[ \t]+\S)/.test(line);
}

function isDisplayMathBlockBoundary(line: string): boolean {
  return (
    /^ {0,3}(`{3,}|~{3,})/.test(line) ||
    /^[ \t]*(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/.test(line) ||
    /^ {0,3}#{1,6}(?:[ \t]+|$)/.test(line) ||
    /^ {0,3}>/.test(line) ||
    /<(code|pre|script|style)\b/i.test(line)
  );
}

function formatDisplayMathContentLine(line: string, quotePrefix: string, indent: string): string {
  if (!quotePrefix) return indentDisplayMathContent(line, indent);
  const quoted = splitBlockquote(line);
  if (!quoted.content) return quoted.prefix;
  return `${quotePrefix}${indentDisplayMathContent(quoted.content, indent)}`;
}

function indentDisplayMathContent(line: string, indent: string): string {
  if (!indent || !line || line.startsWith("\t")) return line;

  const leadingSpaces = line.match(/^ */)?.[0].length ?? 0;
  if (leadingSpaces >= indent.length) return line;
  return `${indent.slice(leadingSpaces)}${line}`;
}

interface BracketDisplayClose {
  /** The line the search stopped at. */
  index: number;
  /** The closing `\]` was found there; otherwise a block boundary was. */
  closed: boolean;
}

function findBracketDisplayClose(lines: string[], startIndex: number, blockquotePrefix = ""): BracketDisplayClose | null {
  for (let index = startIndex; index < lines.length; index++) {
    const raw = lines[index];
    if (blockquotePrefix && !raw.startsWith(blockquotePrefix)) return null;
    const line = blockquotePrefix ? raw.slice(blockquotePrefix.length) : raw;
    if (/^ {0,3}\\\][ \t]*$/.test(line)) return { index, closed: true };

    // Do not pair delimiters across another Markdown block boundary.
    if (
      /^ {0,3}(`{3,}|~{3,})/.test(line) ||
      /^ {0,3}\\\[[ \t]*$/.test(line) ||
      /<(code|pre|script|style)\b/i.test(line)
    ) {
      return { index, closed: false };
    }
  }

  return null;
}

/** Split a blockquote marker prefix (`> `, `> > `) from the line it precedes. */
function splitBlockquote(line: string): { prefix: string; content: string } {
  const match = line.match(/^((?: {0,3}>[ \t]?)+)(.*)$/);
  return match ? { prefix: match[1], content: match[2] } : { prefix: "", content: line };
}

function countBlockquoteDepth(prefix: string): number {
  return prefix.match(/>/g)?.length ?? 0;
}

function withoutBlockquotePrefix(line: string, prefix: string): string {
  return prefix && line.startsWith(prefix) ? line.slice(prefix.length) : line;
}

function updateInlineCodeMarker(line: string, initialMarkerSize: number, spans?: Array<[number, number]>): number {
  let markerSize = initialMarkerSize;
  let start = 0;
  for (let cursor = 0; cursor < line.length;) {
    if (line[cursor] !== "`") {
      cursor++;
      continue;
    }

    let end = cursor + 1;
    while (line[end] === "`") end++;
    const runSize = end - cursor;
    if (markerSize === 0) {
      start = cursor;
      markerSize = runSize;
    } else if (runSize === markerSize) {
      spans?.push([start, end]);
      markerSize = 0;
    }
    cursor = end;
  }
  if (markerSize) spans?.push([start, line.length]);
  return markerSize;
}

// `\(` … `\)` whose closing backslash is not itself escaped.
const inlineLatexMathPattern = /\\\(([^`\r\n$]*?[^`\r\n$\\])\\\)/y;

function inlineMathProtectedRanges(line: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const match of line.matchAll(/<!--[\s\S]*?-->|<\/?[A-Za-z][^>]*>/g)) {
    const start = match.index ?? 0;
    ranges.push([start, start + match[0].length]);
  }
  for (const match of line.matchAll(/\b(?:https?|file|mailto):[^\s<>]+/gi)) {
    const start = match.index ?? 0;
    ranges.push([start, start + match[0].length]);
  }
  // Inline link and image destinations, with the escapes and balanced parentheses
  // inside them: `[label](foo\(bar\))`. One pass, so many brackets stay cheap; a
  // parenthesis after a space (`[0, 1] (…)`) or never closed makes no link.
  const open: Array<{ at: number; afterBracket: boolean }> = [];
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (char === "\\") index++;
    else if (char === "(") open.push({ at: index, afterBracket: line[index - 1] === "]" && line[index - 2] !== "\\" });
    else if (char === ")") {
      const start = open.pop();
      if (start?.afterBracket) ranges.push([start.at, index + 1]);
    }
  }
  return ranges;
}

function normalizeInlineLatexMath(line: string, codeSpans?: readonly [number, number][]): string {
  if (/^\s{0,3}\[[^\]]+\]:/.test(line)) return line;

  if (/\b[A-Za-z]:\\/.test(line)) {
    // A map such as \(F:\Sigma\to S^3\) is not a drive path. Check only
    // outside paired math, retaining the delimiters so C:\(draft\) stays a path.
    const outsideMath = replaceNotPrecededBy(line, "\\(", "\\", inlineLatexMathPattern, () => "\\( \\)");
    if (/\b[A-Za-z]:\\/.test(outsideMath)) return line;
  }

  const protectedRanges = inlineMathProtectedRanges(line);
  // Matches and code spans are both in source order. Keep the whole line for
  // the existing link and path checks rather than normalizing fragments.
  let span = 0;
  const isProtected = (start: number, end: number): boolean => {
    if (codeSpans) {
      while (span < codeSpans.length && codeSpans[span][1] <= start) span++;
      if (span < codeSpans.length && codeSpans[span][0] < end) return true;
    }
    return protectedRanges.some(([rangeStart, rangeEnd]) => start < rangeEnd && end > rangeStart);
  };
  return replaceNotPrecededBy(
    line,
    "\\(",
    "\\",
    inlineLatexMathPattern,
    ([match, math]) => (math.trim() ? `$${math}$` : match),
    isProtected,
  );
}

function isLikelyMathExpression(value: string): boolean {
  return /\\[A-Za-z]+/.test(value) && !/\b(?:https?|file|mailto):|\b[A-Za-z]:\\|^\\\\/i.test(value);
}

// singleTilde:false requires ~~double~~ tildes for strikethrough. A single `~`
// is the standard CJK numeric-range separator (e.g. "5~7U", "100~200倍"), and
// GFM's default single-tilde strikethrough silently mangled such ranges (#385).
const remarkGfmOptions = { singleTilde: false } as const;

// GFM autolink literals (`https://…`, `www.…`) stop only at whitespace, and the
// trailing-punctuation trim knows only ASCII punctuation, so a URL glued to CJK
// prose swallows that prose: `https://a.com，见这里` becomes one link whose href
// is `https://a.com，见这里`, and clicking it goes nowhere.
//
// This is upstream behaviour rather than a bug in remark-gfm: it follows GitHub,
// which also terminates autolinks only on ASCII punctuation (remarkjs/remark-gfm#83
// was closed as not planned for exactly that reason, pointing at
// github/cmark-gfm#377 — the open spec request to accept non-ASCII terminators).
// Until that lands, split the literal here. CJK punctuation is the sentence
// boundary in Chinese/Japanese, so the URL stays clickable and the prose stays
// prose. Ideographs are deliberately NOT boundaries, so a genuine CJK path such
// as `https://zh.wikipedia.org/wiki/中文条目` keeps working.
const cjkPunctuationPattern =
  /[\u3001\u3002\u3008-\u3011\u3014-\u301B\uFF01\uFF08\uFF09\uFF0C\uFF1A\uFF1B\uFF1F\u2018\u2019\u201C\u201D\u2013\u2014\u2026\u00B7\uFF5E\u301C]/;

/**
 * Split every GFM autolink literal at its first CJK punctuation mark, turning the
 * trailing prose back into a plain text node.
 *
 * `source` must be the markdown the tree was parsed from. An autolink literal's
 * raw source **is** its text, while a hand-written `[text](url)` link's raw source
 * is `[text](url)` — comparing the two is what leaves explicit links untouched
 * even when their text happens to equal their url.
 */
export function splitAutolinkLiteralsAtCjkPunctuation(tree: Root, source: string): void {
  const walk = (node: Root | Parent): void => {
    const children = node.children as Content[];
    for (let index = 0; index < children.length; index++) {
      const child = children[index];
      if (child.type === "link") splitAutolinkLiteral(children, index, child, source);
      const current = children[index];
      if ("children" in current && Array.isArray(current.children)) walk(current as Parent);
    }
  };
  walk(tree);
}

function splitAutolinkLiteral(
  siblings: Content[],
  index: number,
  node: Link,
  source: string,
): void {
  if (node.title != null || node.children.length !== 1) return;
  const textNode = node.children[0];
  if (textNode.type !== "text") return;

  const start = node.position?.start;
  const end = node.position?.end;
  if (start?.offset == null || end?.offset == null) return;
  if (source.slice(start.offset, end.offset) !== textNode.value) return;

  const text = textNode.value;
  const cut = text.search(cjkPunctuationPattern);
  // `cut === 0` means the literal itself starts with punctuation — not a URL.
  if (cut <= 0 || !node.url.endsWith(text)) return;

  const head = text.slice(0, cut);
  const boundary = { line: start.line, column: start.column + cut, offset: start.offset + cut };
  // The url carries a `http://` (www.) or `mailto:` prefix the text does not.
  node.url = node.url.slice(0, node.url.length - text.length) + head;
  textNode.value = head;
  node.position = { start, end: boundary };
  siblings.splice(index + 1, 0, {
    type: "text",
    value: text.slice(cut),
    position: { start: boundary, end },
  });
}

// The autolink literal's trailing trim ends the URL only at ASCII punctuation,
// `<` or whitespace (the `trail` check in micromark-extension-gfm-autolink-literal),
// so in `**https://a.com/**（已确认）` the closing `**` is pulled into the URL
// instead of closing the emphasis: no pair forms and the opening `**` shows as
// text. GitHub renders the same. Once the split above has handed the prose back,
// peel a trailing `*` run off the URL and put the link in the emphasis the
// author asked for. The text right before the link must end with the same run:
// that is what marks the stars as an opener rather than real URL path.

/** Peels a swallowed emphasis closer back off every autolink literal. */
export function restoreEmphasisAroundAutolinkLiterals(tree: Root, source: string): void {
  const walk = (node: Root | Parent): void => {
    const children = node.children as Content[];
    for (let index = 0; index < children.length; index++) {
      const child = children[index];
      if (child.type === "link" && closeEmphasisOverLiteral(children, index, child, source)) {
        index -= 1; // the opener text node before this index was emptied and removed
      }
      const current = children[index];
      if ("children" in current && Array.isArray(current.children)) walk(current as Parent);
    }
  };
  walk(tree);
}

/** The `*` run closing `text`, 1 or 2; a run of three or more is left alone. */
function closingAsteriskRun(text: string): number {
  let run = 0;
  while (text.endsWith("*".repeat(run + 1))) run += 1;
  return run <= 2 ? run : 0;
}

/** `point` moved back `count` columns; a URL and the run before it never span a line break. */
function pointBefore(point: Point, count: number): Point {
  return { line: point.line, column: point.column - count, offset: point.offset! - count };
}

/** @returns whether the opener text node at `index - 1` was emptied and removed. */
function closeEmphasisOverLiteral(
  siblings: Content[],
  index: number,
  node: Link,
  source: string,
): boolean {
  if (node.title != null || node.children.length !== 1) return false;
  const textNode = node.children[0];
  if (textNode.type !== "text") return false;

  const start = node.position?.start;
  const end = node.position?.end;
  if (start?.offset == null || end?.offset == null) return false;
  if (source.slice(start.offset, end.offset) !== textNode.value) return false;

  const text = textNode.value;
  if (!node.url.endsWith(text)) return false;
  const run = closingAsteriskRun(text);
  if (run === 0) return false;

  const opener = siblings[index - 1];
  if (!opener || opener.type !== "text" || !opener.value.endsWith("*".repeat(run))) return false;
  if (opener.value.length > run && opener.value[opener.value.length - run - 1] === "*") return false;
  const openerPosition = opener.position;
  if (openerPosition?.start?.offset == null || openerPosition.end?.offset == null) return false;
  if (openerPosition.end.offset !== start.offset) return false;

  const runStart = pointBefore(openerPosition.end, run);
  node.url = node.url.slice(0, node.url.length - run);
  textNode.value = text.slice(0, -run);
  node.position = { start, end: pointBefore(end, run) };
  const emphasis: Emphasis | Strong = {
    type: run === 2 ? "strong" : "emphasis",
    children: [node],
    position: { start: runStart, end },
  };
  siblings[index] = emphasis;

  opener.value = opener.value.slice(0, -run);
  if (opener.value === "") {
    siblings.splice(index - 1, 1);
    return true;
  }
  opener.position = { start: openerPosition.start, end: runStart };
  return false;
}

function remarkRepairAutolinkLiterals() {
  return (tree: Root, file: { value?: unknown }): void => {
    const source = typeof file.value === "string" ? file.value : "";
    splitAutolinkLiteralsAtCjkPunctuation(tree, source);
    restoreEmphasisAroundAutolinkLiterals(tree, source);
  };
}

// Refuses a single-`$` pair that is not a formula, during tokenization, so the
// opening `$` never becomes a delimiter and the text after it is scanned from
// there: a price's next dollar would otherwise swallow the words up to the
// next formula. Prose that only looks like a formula is refused by
// `isProseMathText()` in `lib/markdown-prose-math.ts`.
const remarkNotMathPairs: Plugin = function () {
  remarkMath.call(this);
  const data = this.data() as { micromarkExtensions?: Extension[] };
  const extension = data.micromarkExtensions?.at(-1);
  const constructs = extension?.text?.[36];
  for (const construct of Array.isArray(constructs) ? constructs : constructs ? [constructs] : []) {
    if (construct.name !== "mathText") continue;
    const tokenize = construct.tokenize;
    construct.tokenize = function (effects, ok, nok) {
      const start = this.now();
      // Only the pair's content is judged below; the upstream tokenizer and
      // resolver stay in charge of real math, code, escapes and `$$`.
      return tokenize.call(this, effects, (code) => {
        const source = this.sliceSerialize({ start, end: this.now() });
        if (source.startsWith("$") && !source.startsWith("$$")) {
          const content = source.slice(1, -1);
          if (isProseMathText(content)) return nok(code);
          const startsWithAmount = /^\s*[+-]?(?:\d|\.\d)/.test(content);
          const closesBeforeNumber = code !== null && code >= 48 && code <= 57;
          const mismatchedPadding = /^\s/.test(content) !== /\s$/.test(content);
          // A price refuses the pair: an amount that closes before a number, or
          // a one-sided space next to an amount, is prose. Balanced padding
          // ($ x + y $) and multiline math stay supported.
          if (startsWithAmount && (closesBeforeNumber || mismatchedPadding)) return nok(code);
        }
        return ok(code);
      }, nok);
    };
  }
};

// Drive letters otherwise look like unknown URL schemes to the sanitizer.
// Rewrite Markdown link, definition and image destinations, before rehype and
// URL filtering (#1355, #2159).
function remarkWindowsFileLinks() {
  return (tree: Root): void => {
    const walk = (node: Root | Content): void => {
      if ((node.type === "link" || node.type === "definition" || node.type === "image") && /^\/?[A-Za-z]:\//.test(node.url)) {
        node.url = `file:///${node.url.replace(/^\//, "")}`;
      }
      if ("children" in node) node.children.forEach(walk);
    };
    walk(tree);
  };
}

// No front matter: a chat message is not a file, and a reply opening with a
// `---` line shows a rule over the rest, as pi's TUI does. Parsing front matter
// here hid everything up to the next `---` line (#2011).
export const markdownRemarkPlugins: ReactMarkdownOptions["remarkPlugins"] = [
  [remarkGfm, remarkGfmOptions],
  remarkCjkFriendly,
  remarkRepairAutolinkLiterals,
  remarkNotMathPairs,
  remarkProseDisplayMath,
  remarkWindowsFileLinks,
];

// A renderer that shows math as written needs nothing that makes a formula: with
// `remarkNotMathPairs` (the plugin registering remark-math) and the display-fence
// pass out of its remark list, `$…$` stays text; with the KaTeX transform and the
// LaTeX-source wrapper out of its rehype list, nothing typesets what never became
// a formula. Both cached per list: a parse is keyed on the array's identity.
const noMathRemarkVariants = new Map<ReactMarkdownOptions["remarkPlugins"], ReactMarkdownOptions["remarkPlugins"]>();
const noMathRehypeVariants = new Map<ReactMarkdownOptions["rehypePlugins"], ReactMarkdownOptions["rehypePlugins"]>();

/** `plugins` with the two that parse math taken out. */
export function markdownRemarkPluginsWithoutMath(plugins: ReactMarkdownOptions["remarkPlugins"]): ReactMarkdownOptions["remarkPlugins"] {
  if (!plugins) return plugins;
  let without = noMathRemarkVariants.get(plugins);
  if (!without) {
    without = plugins.filter((plugin) => plugin !== remarkNotMathPairs && plugin !== remarkProseDisplayMath);
    noMathRemarkVariants.set(plugins, without);
  }
  return without;
}

/** `plugins` with the two that draw a formula taken out. */
export function markdownRehypePluginsWithoutMath(plugins: ReactMarkdownOptions["rehypePlugins"]): ReactMarkdownOptions["rehypePlugins"] {
  if (!plugins) return plugins;
  let without = noMathRehypeVariants.get(plugins);
  if (!without) {
    without = plugins.filter((plugin) => plugin !== rehypeKatexWhenLoaded && plugin !== rehypeDisplayMathSource);
    noMathRehypeVariants.set(plugins, without);
  }
  return without;
}

// User messages keep every typed line break, as the TUI shows them (#680). The
// `.markdown-user-message p` pre-wrap rule only reaches paragraphs, so a soft
// break in a tight list item ("1. question\nA. option") or a heading collapsed
// into a space, and Chrome renders a lone `\r` as a space even under pre-wrap.
// Every line ending in text therefore becomes a <br>. It is a custom node that
// remark-rehype turns into a bare <br> through `data.hName`, not an mdast
// `break`: remark-rehype follows that <br> with a "\n" text node, which the
// pre-wrap rule renders as a second break, so hard breaks are swapped too. Code,
// inline code and math are other node types and keep their text.
interface MarkdownTreeNode {
  type: string;
  value?: string;
  children?: MarkdownTreeNode[];
  data?: { hName?: string };
  position?: { start: { line: number }; end: { line: number } };
}

const LINE_ENDING = /[ \t]*(?:\r\n|\r|\n)[ \t]*/;
// Containers whose children are blocks: an HTML block there becomes a paragraph.
const BLOCK_CONTAINER_TYPES = new Set(["root", "blockquote", "listItem", "footnoteDefinition"]);

function lineBreakNode(): MarkdownTreeNode {
  return { type: "lineBreak", data: { hName: "br" } };
}

// pi's TUI prints a user message's HTML as the characters typed (pi-tui's
// Markdown, `case "html"`), so a pasted `<TableOperator v-model="x" />` or
// `<textarea>` reads as written instead of being parsed by rehype-raw and
// stripped by the sanitizer (#1407). Runs before the line breaks are kept, so
// a multi-line tag breaks like any text.
function htmlAsText(parent: MarkdownTreeNode): void {
  if (!parent.children) return;
  const blockParent = BLOCK_CONTAINER_TYPES.has(parent.type);
  parent.children = parent.children.map((node) => {
    if (node.type !== "html") {
      htmlAsText(node);
      return node;
    }
    const text = { type: "text", value: node.value ?? "" };
    return blockParent ? { type: "paragraph", children: [text] } : text;
  });
}

function keepLineBreaks(parent: MarkdownTreeNode): void {
  if (!parent.children) return;
  parent.children = parent.children.flatMap((node) => {
    if (node.type === "break") return [lineBreakNode()];
    if (node.type !== "text" || !node.value) {
      keepLineBreaks(node);
      return [node];
    }
    return node.value.split(LINE_ENDING).flatMap((line, index) => [
      ...(index > 0 ? [lineBreakNode()] : []),
      ...(line ? [{ type: "text", value: line }] : []),
    ]);
  });
}

function remarkUserText() {
  return (tree: MarkdownTreeNode) => {
    htmlAsText(tree);
    keepLineBreaks(tree);
  };
}

// A custom message may be laid out for a terminal (a status box, aligned bars),
// and pi's TUI keeps a paragraph's line indents. The parser drops them from the
// text, so they come back from the source. Only a top-level paragraph: inside a
// list or a quote the source line's whitespace is part of the container's.
function restoreLineIndents(paragraph: MarkdownTreeNode, sourceLines: string[]): void {
  if (!paragraph.position) return;
  let lineIndex = paragraph.position.start.line - 1;
  const indentNode = (): MarkdownTreeNode[] => {
    const indent = /^[ \t]*/.exec(sourceLines[lineIndex] ?? "")?.[0];
    return indent ? [{ type: "text", value: indent }] : [];
  };
  const firstLineIndent = indentNode();
  const walk = (parent: MarkdownTreeNode) => {
    parent.children = parent.children?.flatMap((node) => {
      if (node.type === "lineBreak") {
        lineIndex += 1;
        return [node, ...indentNode()];
      }
      if (node.children) walk(node);
      // A code span or image may cross lines without a line break node.
      else if (node.position) lineIndex += node.position.end.line - node.position.start.line;
      return [node];
    });
  };
  walk(paragraph);
  paragraph.children = [...firstLineIndent, ...(paragraph.children ?? [])];
}

function remarkTextLayout() {
  return (tree: MarkdownTreeNode, file: { value: unknown }) => {
    htmlAsText(tree);
    keepLineBreaks(tree);
    const sourceLines = String(file.value).split(/\r\n|\r|\n/);
    for (const node of tree.children ?? []) {
      if (node.type === "paragraph") restoreLineIndents(node, sourceLines);
    }
  };
}

export const markdownUserRemarkPlugins: ReactMarkdownOptions["remarkPlugins"] = [
  ...(markdownRemarkPlugins ?? []),
  remarkUserText,
];
export const markdownTextLayoutRemarkPlugins: ReactMarkdownOptions["remarkPlugins"] = [
  ...(markdownRemarkPlugins ?? []),
  remarkTextLayout,
];
// A file preview parses as chat does: its metadata block is split off before
// (`splitMarkdownMetadata()` in lib/frontmatter.ts), so a leading `---` block
// that is not metadata renders as written.
export const markdownPreviewRemarkPlugins: ReactMarkdownOptions["remarkPlugins"] = markdownRemarkPlugins;

interface SanitizedNode {
  type?: string;
  properties?: Record<string, unknown>;
  children?: SanitizedNode[];
}

/**
 * Prefixes same-document fragment links with `markdownClobberPrefix` after
 * sanitizing, as unconditionally as `rehype-sanitize` prefixes ids, so an id
 * and an href that matched before sanitizing still match afterwards. GitHub
 * rewrites both sides. Footnote links, a bare `#`, and links to the page's own
 * elements: docs/agents/sessions.md, "Hand-written anchors".
 */
function rehypeMatchClobberedIds(): (tree: unknown) => void {
  return (tree: unknown): void => {
    const visit = (node: SanitizedNode): void => {
      if (!node || typeof node !== "object") return;
      const href = node.properties?.href;
      if (node.type === "element" && typeof href === "string" && href.startsWith("#") && href.length > 1) {
        node.properties!.href = `#${markdownClobberPrefix}${href.slice(1)}`;
      }
      for (const child of node.children ?? []) visit(child);
    };
    visit(tree as SanitizedNode);
  };
}

// rehype-sanitize reads `app.ts:42` as the unknown scheme `app.ts:` and drops
// the href before the URL filter, which alone knows whether the renderer opens
// local files. The bare form goes through the sanitizer behind an allowed
// `file:` prefix and comes back right after it; only hrefs that are the bare
// form are restored, so the prefix cannot unwrap anything else.
const BARE_FILE_LINE_PROTECTED = "file:bare-file-line:";

function rewriteHrefs(rewrite: (href: string) => string): () => (tree: unknown) => void {
  return () => (tree: unknown): void => {
    const visit = (node: SanitizedNode): void => {
      if (!node || typeof node !== "object") return;
      const href = node.properties?.href;
      if (node.type === "element" && typeof href === "string") node.properties!.href = rewrite(href);
      for (const child of node.children ?? []) visit(child);
    };
    visit(tree as SanitizedNode);
  };
}

const rehypeProtectBareFileLinks = rewriteHrefs((href) => (
  BARE_FILE_LINE_HREF.test(href) ? BARE_FILE_LINE_PROTECTED + href : href
));

const rehypeRestoreBareFileLinks = rewriteHrefs((href) => {
  const bare = href.startsWith(BARE_FILE_LINE_PROTECTED) ? href.slice(BARE_FILE_LINE_PROTECTED.length) : "";
  return BARE_FILE_LINE_HREF.test(bare) ? bare : href;
});

const markdownSanitizePlugins: NonNullable<ReactMarkdownOptions["rehypePlugins"]> = [
  rehypeProtectBareFileLinks,
  [rehypeSanitize, markdownSanitizeSchema],
  rehypeRestoreBareFileLinks,
];

function hastText(node: HastContent): string {
  return node.type === "text" ? node.value : node.type === "element" ? node.children.map(hastText).join("") : "";
}

/**
 * Display math (`$$…$$`, a ```math fence: `<pre><code class="language-math">`)
 * goes into a `<div data-math-source>` holding its LaTeX, which MarkdownBody
 * gives a Copy button (#1380). KaTeX then renders the formula inside the div;
 * its glyphs are no source to copy. Runs after sanitizing, so the attribute is
 * never one a user's own HTML could carry (the schema drops `data-*`), and
 * inline math (no `<pre>`) stays as it is.
 */
function rehypeDisplayMathSource() {
  return (tree: HastRoot): void => {
    const visit = (parent: HastRoot | HastElement): void => {
      parent.children = parent.children.map((child) => {
        if (child.type !== "element") return child;
        const code = child.tagName === "pre" && child.children.length === 1 ? child.children[0] : null;
        const classes = code?.type === "element" && code.tagName === "code" ? code.properties.className : null;
        if (Array.isArray(classes) && classes.includes("language-math")) {
          return {
            type: "element",
            tagName: "div",
            properties: { className: ["markdown-math-display"], dataMathSource: hastText(child).replace(/\n$/, "") },
            children: [child],
          };
        }
        visit(child);
        return child;
      });
    };
    visit(tree);
  };
}

/** Loads KaTeX once; a failed chunk load may be retried. */
export function loadKatex(): Promise<void> {
  return loadKatexPlugin();
}

/** rehype-katex, once it is loaded; `rehypeKatexWhenLoaded` is the same plugin. */
export const rehypeMath = rehypeKatexWhenLoaded;

// The HTML parser (parse5) is a twelfth of the page's JavaScript and few replies hold HTML, so it
// loads as KaTeX does. Markdown without any has nothing to parse and skips it for good.
type ParseHtml = ReturnType<typeof RehypeRaw>;

let parseHtml: ParseHtml | null = null;
let loadingHtmlParser: Promise<void> | null = null;

/** Loads the HTML parser once; a failed chunk load may be retried. */
export function loadHtmlParser(): Promise<void> {
  loadingHtmlParser ??= import("rehype-raw").then(
    (raw) => {
      parseHtml = raw.default();
    },
    (error: unknown) => {
      loadingHtmlParser = null;
      throw error;
    },
  );
  return loadingHtmlParser;
}

type RawNode = { type: "raw"; value: string };

/** Calls `visit` for each raw HTML node until it returns true. */
function someRawHtml(parent: HastRoot | HastElement, visit: (node: RawNode, siblings: HastContent[], index: number) => boolean): boolean {
  return parent.children.some((child, index) => {
    const node = child as HastContent | RawNode;
    if (node.type === "raw") return visit(node, parent.children as HastContent[], index);
    return node.type === "element" && someRawHtml(node, visit);
  });
}

/**
 * hast-util-raw 9.1.1+ drops the blank line a fence starts with: parse5 skips a newline right after
 * `<pre>`, and there `<code>` does not end that (syntax-tree/hast-util-raw#34). A comment does, and
 * the sanitizer that follows removes it.
 */
function keepLeadingBlankLines(parent: HastRoot | HastElement): void {
  for (const child of parent.children) {
    if (child.type !== "element") continue;
    const code = child.tagName === "pre" ? child.children[0] : undefined;
    if (code?.type !== "element") {
      keepLeadingBlankLines(child);
      continue;
    }
    const text = code.children[0];
    if (text?.type === "text" && text.value.startsWith("\n")) code.children.unshift({ type: "comment", value: "" });
  }
}

/** rehype-raw, once it is loaded; until then the HTML shows as written. */
export function rehypeRawHtml({ onLoaded }: { onLoaded?: () => void } = {}) {
  return (tree: HastRoot, file: Parameters<ParseHtml>[1]): HastRoot | undefined => {
    if (!someRawHtml(tree, () => true)) return undefined;
    if (parseHtml) {
      keepLeadingBlankLines(tree);
      return parseHtml(tree, file) as HastRoot;
    }
    someRawHtml(tree, ({ value }, siblings, index) => {
      siblings[index] = { type: "text", value };
      return false;
    });
    loadHtmlParser().then(onLoaded, () => { /* Stays as written; the next render with HTML retries. */ });
    return undefined;
  };
}

export const markdownRehypePlugins: ReactMarkdownOptions["rehypePlugins"] = [
  rehypeRawHtml,
  ...markdownSanitizePlugins,
  rehypeMatchClobberedIds,
  rehypeDisplayMathSource,
  rehypeKatexWhenLoaded,
];

/** GitHub's heading slugs for `#fragment` links, as a data attribute: two rendered documents never share an id. */
function markdownHeadingAnchors() {
  return (tree: HastRoot) => {
    const seen = new Map<string, number>();
    const visit = (node: HastRoot | HastElement) => node.children.forEach((child) => {
      if (child.type !== "element") return;
      if (/^h[1-6]$/.test(child.tagName)) {
        const base = hastText(child).toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, "").replace(/ /g, "-");
        // As github-slugger numbers repeats: "a", "a", "a-1" become a, a-1, a-1-1.
        let slug = base;
        while (seen.has(slug)) {
          seen.set(base, seen.get(base)! + 1);
          slug = `${base}-${seen.get(base)}`;
        }
        seen.set(slug, 0);
        child.properties.dataHeadingAnchor = slug;
      }
      visit(child);
    });
    visit(tree);
  };
}

// A document whose `#fragment` links lead to its headings (Settings › Skills).
// Anchors come before KaTeX, which writes each formula's text twice.
export const markdownDocumentRehypePlugins: ReactMarkdownOptions["rehypePlugins"] = [
  rehypeRawHtml,
  ...markdownSanitizePlugins,
  markdownHeadingAnchors,
  rehypeDisplayMathSource,
  rehypeKatexWhenLoaded,
];

export const markdownPreviewRehypePlugins: ReactMarkdownOptions["rehypePlugins"] = [
  rehypeRawHtml,
  ...markdownSanitizePlugins,
  rehypeMatchClobberedIds,
  markdownHeadingAnchors,
  rehypeKatexWhenLoaded,
];
