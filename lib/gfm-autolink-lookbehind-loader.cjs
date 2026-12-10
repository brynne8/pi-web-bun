"use strict";

// Bundler loader for mdast-util-gfm-autolink-literal, which remark-gfm uses to find bare URLs,
// emails and xmpp addresses. Since 2.0.1 each of its patterns starts with a RegExp lookbehind,
// which Safari parses only from 16.4: a literal it cannot parse is a SyntaxError for the whole
// chunk, and this one ships in the first load of `/`, so iOS 16.2 showed a blank page (#753).
//
// A pair whose pattern carries one is rebuilt here from the pattern's source, and the
// lookbehind's decision moves into the find function: it reads the text before the match and
// returns false, which makes find-and-replace retry one character later, exactly what a failing
// lookbehind does to the engine. The guard is that lookbehind's own body anchored to the end of
// the preceding text, so the two decide alike; the table below carries the one that needs no
// guard. Vite's transform runs this over the dependency's source (AGENTS.md, "Old Safari (iOS
// 16.2)"), and a pattern this loader has not read fails the build rather than ship a lookbehind.

const LOOKBEHIND = /\(\?<[=!]/;
// Where upstream lists a pattern: `[ /…/flags, findFn ]`. A guard reads the text before a match
// starts, so it can only take a lookbehind that opens the pattern; any other one stops the build.
const PAIR_OPEN = /\[\s*\//g;
const PAIR_TAIL = /^\s*,\s*([A-Za-z_$][\w$]*)\s*\]/;
const FLAGS = /^[dgimsuvy]*/;

// Each lookbehind this loader has read, mapped to a pattern matching the text before a match
// exactly where the lookbehind refused it. null is one the find function already enforces.
const GUARDS = new Map([
  // findUrl rejects any match that does not start the text or follow whitespace or punctuation,
  // and no ASCII letter or digit does either, so this lookbehind never decided anything of its own.
  [String.raw`(?<![\da-z])`, null],
  [String.raw`(?<![\w+\-.@])`, String.raw`[\w+\-.@]$`],
  [
    String.raw`(?<![\w+\-.]|(?:^|[^\d@A-Za-z])(?:mailto|xmpp):)`,
    String.raw`(?:[\w+\-.]|(?:^|[^\d@A-Za-z])(?:mailto|xmpp):)$`,
  ],
]);

// Appended to the module: rebuilds one pair, and guards the find function where asked.
const HELPER = `
function piWebGfmAutolinkPair(source, flags, guard, find) {
  const pattern = new RegExp(source, flags)
  if (!guard) return [pattern, find]
  const preceded = new RegExp(guard)
  return [pattern, function (...args) {
    const match = args[args.length - 1]
    if (preceded.test(match.input.slice(0, match.index))) return false
    return find(...args)
  }]
}
`;

const CHANGED =
  "mdast-util-gfm-autolink-literal no longer has the shape that " +
  "lib/gfm-autolink-lookbehind-loader.cjs rewrites. Check whether its new code still uses RegExp " +
  "lookbehind (unparseable before Safari 16.4, #753), then update or remove the loader.";

/** The regex literal opening at `open`, with its body, flags and end, or null past a line end. */
function readRegexLiteral(text, open) {
  let index = open + 1;
  let inClass = false;
  while (index < text.length) {
    const char = text[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "\n") return null;
    if (inClass) {
      if (char === "]") inClass = false;
      index++;
      continue;
    }
    if (char === "[") {
      inClass = true;
      index++;
      continue;
    }
    if (char === "/") break;
    index++;
  }
  if (index >= text.length) return null;
  const flags = FLAGS.exec(text.slice(index + 1))[0];
  return { body: text.slice(open + 1, index), flags, end: index + 1 + flags.length };
}

/** The end of the group a pattern body opens with, or -1 where it opens with no group. */
function leadingGroupEnd(body) {
  if (!body.startsWith("(?<")) return -1;
  let depth = 0;
  let inClass = false;
  for (let index = 0; index < body.length; index++) {
    const char = body[index];
    if (char === "\\") {
      index++;
      continue;
    }
    if (inClass) {
      if (char === "]") inClass = false;
      continue;
    }
    if (char === "[") {
      inClass = true;
      continue;
    }
    if (char === "(") depth++;
    else if (char === ")") {
      depth--;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

function rewriteGfmAutolinkLookbehind(source) {
  const sites = [];
  PAIR_OPEN.lastIndex = 0;
  for (let open = PAIR_OPEN.exec(source); open; open = PAIR_OPEN.exec(source)) {
    const literal = readRegexLiteral(source, open.index + open[0].length - 1);
    if (!literal || !LOOKBEHIND.test(literal.body)) continue;
    const groupEnd = leadingGroupEnd(literal.body);
    const tail = PAIR_TAIL.exec(source.slice(literal.end));
    const lookbehind = groupEnd === -1 ? "" : literal.body.slice(0, groupEnd);
    // A lookbehind elsewhere in the pattern, in a pair this loader does not read, or one whose
    // decision nobody has written down: all of them need a person, not a rewrite.
    if (!tail || groupEnd === -1 || LOOKBEHIND.test(literal.body.slice(groupEnd)) || !GUARDS.has(lookbehind)) {
      throw new Error(CHANGED);
    }
    const guard = GUARDS.get(lookbehind);
    sites.push({
      start: open.index,
      end: literal.end + tail[0].length,
      call:
        `piWebGfmAutolinkPair(${JSON.stringify(literal.body.slice(groupEnd))}, ` +
        `${JSON.stringify(literal.flags)}, ${guard === null ? "null" : JSON.stringify(guard)}, ${tail[1]})`,
    });
  }
  if (sites.length === 0) throw new Error(CHANGED);

  let rewritten = source;
  for (const site of sites.reverse()) {
    rewritten = rewritten.slice(0, site.start) + site.call + rewritten.slice(site.end);
  }
  if (LOOKBEHIND.test(rewritten)) throw new Error(CHANGED);
  return rewritten + HELPER;
}

module.exports = function gfmAutolinkLookbehindLoader(source) {
  return rewriteGfmAutolinkLookbehind(source);
};
module.exports.rewriteGfmAutolinkLookbehind = rewriteGfmAutolinkLookbehind;
