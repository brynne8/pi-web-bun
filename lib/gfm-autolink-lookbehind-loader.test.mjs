import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";

import loader from "./gfm-autolink-lookbehind-loader.cjs";

const { rewriteGfmAutolinkLookbehind } = loader;

const LOOKBEHIND = /\(\?<[=!]/;
const entry = new URL(import.meta.resolve("mdast-util-gfm-autolink-literal"));
const upstreamSource = readFileSync(new URL("./lib/index.js", entry), "utf8");

/** A pattern pair as upstream writes it, for a source the loader reads and refuses. */
function pair(literal, find = "findFoo") {
  return `function transform(tree) {\n  findAndReplace(tree, [\n    ${literal}, ${find}\n  ])\n}\n`;
}

/**
 * Text chosen where the lookbehinds decide: an address or a host that a preceding word
 * character, digit, or a `mailto:` / `xmpp:` prefix should keep unlinked, and the same one with
 * a space, a CJK letter, or nothing before it, which should be linked.
 */
const CORPUS = [
  "a@b.com",
  "see a@b.com",
  "see a@b.com, c@d.org",
  "-a@b.com",
  "me+tag@sub.example.com",
  "a@b-c.com",
  "中文a@b.com",
  "mailto:a@b.com",
  "see mailto:a@b.com",
  "xmailto:a@b.com",
  "x.xmpp:a@b.com",
  "xmpp:a@b.com",
  "notxmpp:a@b.com",
  "see xmpp:a@b.com/resource",
  "xmpp:a@b.com/r@",
  "http://example.com",
  "see http://example.com",
  "Ahttp://example.com",
  "1http://example.com",
  "中文http://example.com",
  "https://example.com/x?a=1&b=2.",
  "www.example.com",
  "Awww.example.com",
  "1www.example.com/x",
  "(www.example.com)",
  "visit www.example.com/x, then go",
  "www.example.co.uk.",
  "e.g. a@b.com and https://example.com",
  "a@b.com。中文后面",
];

/** The autolink transform's own tree: one text node, so only the patterns decide what shows. */
function autolinks(patched, text) {
  const tree = { type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: text }] }] };
  patched.gfmAutolinkLiteralFromMarkdown().transforms[0](tree);
  return JSON.parse(JSON.stringify(tree.children[0].children));
}

/** The loader's output as a live module: bare imports point at the installed files it reads. */
function resolvedSource(source) {
  return source.replace(
    /^(import .* from )'([^.][^']*)'$/gm,
    (_line, head, specifier) => `${head}${JSON.stringify(import.meta.resolve(specifier))}`,
  );
}

let rewritten = null;
async function rewrittenModule() {
  if (rewritten) return rewritten;
  const path = join(tmpdir(), `pi-web-gfm-autolink-${process.pid}-${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(path, resolvedSource(rewriteGfmAutolinkLookbehind(upstreamSource)));
  try {
    rewritten = await import(pathToFileURL(path).href);
  } finally {
    rmSync(path, { force: true });
  }
  return rewritten;
}

const upstream = import(entry.href);

describe("gfm-autolink-lookbehind-loader", () => {
  it("leaves no lookbehind in the installed package and rebuilds every pattern of it", () => {
    // A new lookbehind, or one in a shape this loader has not read, fails here and the build.
    assert.equal(LOOKBEHIND.test(upstreamSource), true);
    const source = rewriteGfmAutolinkLookbehind(upstreamSource);
    assert.equal(LOOKBEHIND.test(source), false);
    assert.equal(source.match(/piWebGfmAutolinkPair\("/g).length, 4);
    // findUrl's previous() is the guard for its own pattern, so that pair is rebuilt bare.
    assert.match(source, /piWebGfmAutolinkPair\("\(https\?:.*", "gi", null, findUrl\)/);
    assert.throws(() => rewriteGfmAutolinkLookbehind("export const text = /a@b\\.com/g;"), /no longer has the shape/);
  });

  it("refuses a lookbehind whose decision nobody has written down", () => {
    assert.throws(() => rewriteGfmAutolinkLookbehind(pair("/(?<![A-Z])a/g")), /no longer has the shape/);
  });

  it("refuses a lookbehind that is not the pattern's first token", () => {
    const body = String.raw`/(?<![\w+\-.@])y(?<![\w+\-.@])/g`;
    assert.throws(() => rewriteGfmAutolinkLookbehind(pair(body)), /no longer has the shape/);
  });

  it("refuses a pattern whose find function it cannot reach", () => {
    const body = String.raw`/(?<![\w+\-.@])y/g`;
    assert.throws(() => rewriteGfmAutolinkLookbehind(pair(body, "[findFoo]")), /no longer has the shape/);
  });

  it("links what upstream links and leaves what upstream leaves", async () => {
    const patched = await rewrittenModule();
    const linked = (text) => autolinks(patched, text).filter((node) => node.type === "link").map((node) => node.url);
    assert.deepEqual(linked("see a@b.com"), ["mailto:a@b.com"]);
    assert.deepEqual(linked("a@b.com"), ["mailto:a@b.com"]);
    assert.deepEqual(linked("中文a@b.com"), ["mailto:a@b.com"]);
    assert.deepEqual(linked("see http://example.com"), ["http://example.com"]);
    assert.deepEqual(linked("visit www.example.com/x, then go"), ["http://www.example.com/x"]);
    assert.deepEqual(linked("see xmpp:a@b.com/resource"), ["xmpp:a@b.com/resource"]);
    assert.deepEqual(linked("see mailto:a@b.com"), ["mailto:a@b.com"]);
    // The lookbehinds' own decisions: a word character or a protocol prefix before the match.
    assert.deepEqual(linked("Ahttp://example.com"), []);
    assert.deepEqual(linked("1www.example.com/x"), []);
    assert.deepEqual(linked("xmailto:a@b.com"), ["mailto:a@b.com"]);
    assert.deepEqual(linked("x.xmpp:a@b.com"), []);
    // A guard that reads one character too far would take the space with the match.
    assert.deepEqual(autolinks(patched, "see a@b.com")[0], { type: "text", value: "see " });
  });

  it("decides every corpus string exactly as the installed package does", async () => {
    const patched = await rewrittenModule();
    for (const text of CORPUS) {
      assert.deepEqual(autolinks(patched, text), autolinks(await upstream, text), text);
    }
  });
});
