import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import test from "node:test";

/**
 * Every message key the client code asks for exists in the English package, checked once
 * across the tree.
 *
 * A missing key is silent in production and loud in development: `format.ts` returns
 * `[i18n] Missing translation: <key>` and warns only when `NODE_ENV` is not `production`,
 * so a typo reaches a user as that bracketed text in a tooltip. Before this scan, coverage
 * lived in per-area tests (`components/McpConfig.test.mjs`, `components/mcp-add-helpers.test.mjs`,
 * …) and `components/ActivityPanel.tsx` asked for a key none of them covered —
 * `bgTasks.sessionLabel`, printed whenever a command card's session had a title.
 *
 * Only a key written as a literal call argument is a key this can see: `t(key)` with a
 * computed name is not checkable here, and neither is a key stored in a table by a helper —
 * the per-area scans that extract those remain theirs, and this file cannot replace them.
 */

const ROOTS = ["components", "hooks", "app", "lib"];
const MESSAGE_DIR = "lib/i18n/messages/";
const CALL = /\b(?:t|translate)\(\s*"([^"]+)"/g;

const REPO_DIR = fileURLToPath(new URL("../", import.meta.url));

function clientFiles() {
  const files = [];
  for (const root of ROOTS) {
    for (const path of new Bun.Glob(`${root}/**/*.{ts,tsx}`).scanSync({ cwd: REPO_DIR })) {
      if (!path.startsWith(MESSAGE_DIR)) files.push(path);
    }
  }
  return files.sort();
}

const { enLocale } = await import("./i18n/messages/en.ts");
const { zhCNLocale } = await import("./i18n/messages/zh-CN.ts");
const { zhTWLocale } = await import("./i18n/messages/zh-TW.ts");
const { koLocale } = await import("./i18n/messages/ko.ts");

test("every key the client asks for is in the English package", async () => {
  const files = clientFiles();
  assert.ok(files.length > 400, `the scan found ${files.length} client files`);
  const missing = [];
  let asked = 0;
  for (const file of files) {
    const text = await Bun.file(join(REPO_DIR, file)).text();
    for (const key of new Set([...text.matchAll(CALL)].map((match) => match[1]))) {
      asked++;
      if (!(key in enLocale.messages)) missing.push(`${key}  ← ${file}`);
    }
  }
  assert.ok(asked > 1000, `the scan found ${asked} key uses — a scan that finds nothing checks nothing`);
  assert.deepEqual(missing, [], "each key the client asks for has English words");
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
