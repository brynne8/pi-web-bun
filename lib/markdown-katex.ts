import type { Element as HastElement, Root as HastRoot } from "hast";
import type { VFile } from "vfile";
import type { Options as ReactMarkdownOptions } from "react-markdown";

type RehypePlugins = ReactMarkdownOptions["rehypePlugins"];
type KatexPlugin = (options?: unknown) => (tree: HastRoot, file: VFile) => void;

const katexOptions = { throwOnError: false, strict: false };

let katexPlugin: KatexPlugin | null = null;
let katexLoading: Promise<void> | null = null;

/** The `rehype-katex` plugin, in a chunk of its own, fetched the first time a rendered block holds math. */
export function loadKatexPlugin(): Promise<void> {
  katexLoading ??= import("rehype-katex").then(
    (module) => {
      katexPlugin = module.default as KatexPlugin;
    },
    (error: unknown) => {
      katexLoading = null;
      throw error;
    },
  );
  return katexLoading;
}

export function katexPluginReady(): boolean {
  return katexPlugin !== null;
}

const katexVariants = new WeakMap<object, RehypePlugins>();

/**
 * `plugins` with KaTeX's transform in place of the waiting plugin, cached per
 * list: react-markdown re-parses when the array identity changes, so the
 * variants are built once and the swap is what re-renders a gated block.
 */
export function markdownRehypePluginsWithKatex(plugins: RehypePlugins): RehypePlugins {
  if (!katexPlugin || !plugins) return plugins;
  let withKatex = katexVariants.get(plugins);
  if (!withKatex) {
    withKatex = [...plugins.filter((plugin) => plugin !== rehypeKatexWhenLoaded), [katexPlugin, katexOptions]];
    katexVariants.set(plugins, withKatex);
  }
  return withKatex;
}

// The classes `rehype-katex` renders: remark-math's two, and a ```math fence's.
const mathClassNames = ["language-math", "math-display", "math-inline"];

function isMathElement(element: HastElement): boolean {
  const classes = element.properties.className;
  return Array.isArray(classes) && mathClassNames.some((name) => classes.includes(name));
}

/** Puts each formula's LaTeX in its place as plain text; false when the tree has none. */
function showMathSource(parent: HastRoot | HastElement): boolean {
  let found = false;
  parent.children.forEach((child, index) => {
    if (child.type !== "element") return;
    const only = child.tagName === "pre" && child.children.length === 1 ? child.children[0] : null;
    const math = only?.type === "element" && isMathElement(only) ? only : isMathElement(child) ? child : null;
    if (!math) {
      found = showMathSource(child) || found;
      return;
    }
    found = true;
    parent.children[index] = { type: "element", tagName: "span", properties: { dir: "ltr" }, children: math.children };
  });
  return found;
}

/**
 * `rehype-katex` as a rehype plugin that waits for its chunk: a formula shows its
 * LaTeX until then, and fetching starts when a tree holds one. The `onLoaded`
 * callback lets the component render again once the chunk landed.
 */
export function rehypeKatexWhenLoaded({ onLoaded }: { onLoaded?: () => void } = {}) {
  return (tree: HastRoot, file: VFile): void => {
    // The loader is reached from a render, not from a module every session
    // evaluates, so a page with no math never fetches the chunk. A renderer
    // with a gate of its own (MarkdownBody) swaps in the transform instead,
    // through markdownRehypePluginsWithKatex().
    if (katexPlugin) {
      katexPlugin(katexOptions)(tree, file);
      return;
    }
    if (!showMathSource(tree)) return;
    loadKatexPlugin().then(onLoaded, () => { /* Stays LaTeX; the next render with a formula retries. */ });
  };
}

// After `normalizeDisplayMath()` every math delimiter in the text is a `$`:
// `\(…\)` and `\[…\]` are rewritten to `$…$` and `$$…$$`, and a bare `[ … ]`
// line holding a formula to `$$…$$`. A ```math fence is the one form that
// carries no dollar, and a hand-written `class="math-inline"` survives the
// sanitizer, so both are matched as written.
const mathFencePattern = /(?:`{3,}|~{3,})[ \t]*math\b/;
const mathClassPattern = /\b(?:language-math|math-inline|math-display)\b/;

/** Whether a rendered text can hold a math node: the gate that keeps KaTeX out of the first-load graph. */
export function hasMathDelimiter(markdown: string): boolean {
  return markdown.includes("$") || mathFencePattern.test(markdown) || mathClassPattern.test(markdown);
}
