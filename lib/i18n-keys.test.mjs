import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { enLocale } from "./i18n/messages/en.ts";
import { zhCNLocale } from "./i18n/messages/zh-CN.ts";
import { zhTWLocale } from "./i18n/messages/zh-TW.ts";
import { koLocale } from "./i18n/messages/ko.ts";

/**
 * Every message key the client code asks for exists in the English package, and no sentence is
 * written into the markup instead of it — both checked once across the tree.
 *
 * A missing key is silent in production and loud in development: `format.ts` returns the
 * key itself when no package holds it and warns `[i18n] Missing translation: <key>` only
 * when `NODE_ENV` is not `production`, so a typo reaches a user as that key standing where
 * copy should be. Before this scan, coverage lived in per-area tests
 * (`components/McpConfig.test.mjs`, `components/mcp-add-helpers.test.mjs`, …) and
 * `components/ActivityPanel.tsx` asked for a key none of them covered —
 * `bgTasks.sessionLabel`, shown whenever a command card's session had a title.
 *
 * Only a key written as a literal call argument is a key this can see: `t(key)` with a
 * computed name is not checkable here, and neither is a key stored in a table by a helper —
 * the per-area scans that extract those remain theirs, and this file cannot replace them.
 */

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const ROOTS = ["components", "hooks", "app", "lib"];
const MESSAGE_DIR = "lib/i18n/messages/";
const CALL = /\b(?:t|translate)\(\s*"([^"]+)"/g;
/** The directories whose files draw markup: a sentence written into JSX can only sit in one of these. */
const MARKUP_DIRS = ["components/", "app/"];
/** One sentence between tags — the regex the three per-area copies of this rule shared. */
const SENTENCE_IN_MARKUP = />\s*[A-Z][a-z]+(?: [a-z]+){2,}[.:]?\s*</;

/** Walks a source tree without a runtime-specific glob, so both runners read the same set. */
function walk(directory, files) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walk(path, files);
    else if (/\.tsx?$/.test(entry.name)) files.push(path);
  }
  return files;
}

function clientFiles() {
  const files = [];
  for (const root of ROOTS) {
    for (const path of walk(join(ROOT, root), [])) {
      // ROOT keeps its trailing slash, so the relative name starts at ROOT.length: cut one
      // further and every name loses its first letter, which mangles a failure's file name and
      // makes the MESSAGE_DIR check below never match.
      const relative = path.slice(ROOT.length).replaceAll("\\", "/");
      if (!relative.startsWith(MESSAGE_DIR)) files.push({ relative, absolute: path });
    }
  }
  return files.sort((a, b) => (a.relative < b.relative ? -1 : 1));
}

test("every key the client asks for is in the English package", () => {
  const files = clientFiles();
  assert.ok(files.length > 400, `the scan found ${files.length} client files`);
  const missing = [];
  let asked = 0;
  for (const { relative, absolute } of files) {
    const text = readFileSync(absolute, "utf8");
    for (const key of new Set([...text.matchAll(CALL)].map((match) => match[1]))) {
      asked++;
      if (!(key in enLocale.messages)) missing.push(`${key}  ← ${relative}`);
    }
  }
  assert.ok(asked > 1000, `the scan found ${asked} key uses — a scan that finds nothing checks nothing`);
  assert.deepEqual(missing, [], "each key the client asks for has English words");
});

// Source text, on purpose, and tree-wide: a hard-coded sentence draws its words just as happily
// as a key does, so no render can show that the copy never reached a locale file — only a read of
// the markup's own text can. The rule is the repository's, not one component's, so it is landed
// once here rather than copied into each area that grew one: `McpConfig.test.mjs`,
// `mcp-add-helpers.test.mjs` and `McpSignIn.test.mjs` each carried this same regex, and a
// component added after those three was unchecked by any of them.
test("no English sentence is written into the markup instead of the locale files", () => {
  const files = clientFiles().filter(
    ({ relative }) => relative.endsWith(".tsx") && MARKUP_DIRS.some((dir) => relative.startsWith(dir)),
  );
  assert.ok(files.length > 80, `the scan found ${files.length} files that draw markup — a scan that finds nothing checks nothing`);
  const offenders = files
    .filter(({ absolute }) => SENTENCE_IN_MARKUP.test(readFileSync(absolute, "utf8")))
    .map(({ relative }) => relative);
  assert.deepEqual(offenders, [], "a new sentence belongs in the locale files, not between tags");
});

test("no locale carries a key the English package does not have", () => {
  // Every package spreads `enLocale.messages` and overrides what it translates, so a key
  // named only in one locale is dead text: no code asks for it without falling back to
  // English, and the entry never shows.
  const locales = [["zh-CN", zhCNLocale], ["zh-TW", zhTWLocale], ["ko", koLocale]];
  for (const [name, locale] of locales) {
    const extra = Object.keys(locale.messages).filter((key) => !(key in enLocale.messages));
    assert.deepEqual(extra, [], `${name} adds no key of its own`);
  }
});
