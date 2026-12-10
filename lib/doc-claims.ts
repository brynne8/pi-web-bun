/**
 * Rules behind `lib/doc-claims.test.mjs`: what an agent-facing Markdown file is
 * allowed to claim about the tree, and when two notes say the same sentence. A link
 * reaching its heading is already `lib/readme-sync.test.mjs`'s, so nothing is checked
 * twice here. Pure string work — the test owns the file reads and the git listing.
 */

import { markdownLines } from "./readme-sync.ts";

/** A documented path that no tracked file answers. */
export interface StaleCitation {
  file: string;
  line: number;
  /** The citation as written, punctuation trimmed. */
  path: string;
}

/** One sentence that two documents both carry, whole. */
export interface SharedProse {
  /** Each `file:line` carrying it, in the order the files were given. */
  places: string[];
  words: number;
  bytes: number;
  text: string;
}

/**
 * Inline opt-out: `<!-- docs-lint: ignore -->` on the line itself excuses that line
 * only, so an illustrative path or a quoted upstream sentence stays.
 */
const IGNORE = /docs-lint:\s*ignore/;

const CITATION = /(?:lib|components|hooks|bin|app)\/[\w./*[\]-]+/g;
/** A citation opens at a word's start: `ourlib/x.ts` and `../lib/x.ts` name no path of ours. */
const CITATION_BOUNDARY = /[\w/.\\-]/;

/** The citation's own text, without the sentence's punctuation behind it. */
function trimCitation(raw: string): string {
  let end = raw.length;
  while (end > 0 && /[.,;:!?)\]}"']/.test(raw[end - 1]!)) end--;
  return raw.slice(0, end);
}

/** Every documented path on a line, punctuation trimmed and duplicates of one line dropped. */
export function codePathsIn(text: string): string[] {
  const out = new Set<string>();
  for (const match of text.matchAll(CITATION)) {
    // A lookbehind is refused in this tree (Safari < 16.4 cannot parse it), so the
    // character before the match decides here.
    const before = match.index > 0 ? text[match.index - 1]! : "";
    if (before && CITATION_BOUNDARY.test(before)) continue;
    out.add(trimCitation(match[0]));
  }
  return [...out];
}

/**
 * Whether a tracked-file listing answers a citation. A trailing `/` is a folder, a
 * `*` a pattern, and a path with no extension the stem of a family
 * (`lib/session-fork` covers `lib/session-fork-name.ts`), which is how these notes
 * name a group of modules. A `[id]` segment is a folder's own name rather than a
 * character class, so it is matched as written.
 */
export function resolveCitation(path: string, tracked: Iterable<string>): boolean {
  const set = tracked instanceof Set ? tracked : new Set(tracked);
  if (set.has(path)) return true;
  if (path.endsWith("/")) {
    for (const file of set) if (file.startsWith(path)) return true;
    return false;
  }
  if (path.includes("*")) {
    for (const file of set) if (globToRegExp(path).test(file)) return true;
    return false;
  }
  if (/\.\w+$/.test(path)) return false;
  for (const file of set) {
    if (file.startsWith(`${path}.`) || file.startsWith(`${path}-`) || file.startsWith(`${path}/`)) return true;
  }
  return false;
}

/**
 * A citation's pattern as a matcher, segment by segment: `**` as its own segment
 * reaches any depth including none, so `components/**` stands for the folder's own
 * files and every folder below it; a bare `*` runs to the end of one name without
 * crossing a folder. A `[id]` segment is a folder's own name.
 */
export function globToRegExp(pattern: string): RegExp {
  const segments = pattern.split("/");
  let body = "";
  for (let i = 0; i < segments.length; i++) {
    const last = i === segments.length - 1;
    if (segments[i] === "**") {
      // The `**` stands for the folders themselves, so it takes its separator with it.
      body += last ? ".*" : "(?:[^/]+/)*";
      continue;
    }
    body += segments[i]!.replace(/[.+?${}()|[\]\\]/g, "\\$&").replace(/\*+/g, "[^/]*");
    if (!last) body += "/";
  }
  return new RegExp(`^${body}$`);
}

/** Stale citations across documents, skipping fenced blocks and opted-out lines. */
export function findStaleCitations(
  docs: Iterable<{ file: string; markdown: string }>,
  tracked: Iterable<string>,
): StaleCitation[] {
  const set = tracked instanceof Set ? tracked : new Set(tracked);
  const findings: StaleCitation[] = [];
  for (const doc of docs) {
    for (const { text, plain, fenced, line } of markdownLines(doc.markdown)) {
      if (fenced || IGNORE.test(text) || IGNORE.test(plain)) continue;
      for (const path of codePathsIn(plain)) {
        if (!resolveCitation(path, set)) findings.push({ file: doc.file, line, path });
      }
    }
  }
  return findings;
}

/**
 * Lines long enough to be a sentence rather than a label, with backticks dropped and
 * whitespace collapsed, so the same words twice are found however they were wrapped.
 */
function sharedKey(line: string): string | null {
  const norm = line
    .replace(/`/g, "")
    .replace(/^\s*(?:[-*]|\d+\.)\s+/, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  const words = norm === "" ? 0 : norm.split(" ").length;
  return words >= 12 ? norm : null;
}

/**
 * Sentences that more than one document carries whole. A note that repeats another
 * note's words is a second copy to keep in step, and it drifts: the two halves of a
 * split disagree in wording, then in fact.
 */
export function findSharedProse(docs: Iterable<{ file: string; markdown: string }>): SharedProse[] {
  const seen = new Map<string, { file: string; line: number }[]>();
  const textOf = new Map<string, string>();
  const bytesOf = new Map<string, number>();
  for (const doc of docs) {
    for (const { plain, fenced, line } of markdownLines(doc.markdown)) {
      if (fenced || IGNORE.test(plain)) continue;
      const key = sharedKey(plain);
      if (key === null) continue;
      const places = seen.get(key) ?? [];
      if (places.length === 0) {
        textOf.set(key, plain.trim());
        bytesOf.set(key, Buffer.byteLength(plain.trim()));
      }
      places.push({ file: doc.file, line });
      seen.set(key, places);
    }
  }
  const out: SharedProse[] = [];
  for (const [key, places] of seen) {
    const files = new Set(places.map((p) => p.file));
    if (files.size < 2) continue;
    out.push({
      places: places.map((p) => `${p.file}:${p.line}`),
      words: key.split(" ").length,
      bytes: bytesOf.get(key) ?? 0,
      text: textOf.get(key) ?? "",
    });
  }
  return out.sort((a, b) => b.bytes - a.bytes || a.places[0]!.localeCompare(b.places[0]!));
}