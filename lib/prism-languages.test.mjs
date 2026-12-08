import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { refractor } from "refractor/core";

// Bun runs the whole suite in one process with one module registry. Drop this
// module's cached state; refractor/core itself is shared, so compare its registry
// before and after rather than assuming this file starts cold.
const nodeRequire = createRequire(import.meta.url);
delete nodeRequire.cache[realpathSync(fileURLToPath(new URL("./prism-languages.ts", import.meta.url)))];
const jiti = createJiti(import.meta.url);
const { loadPrismLanguage, prismLanguageReady } = await jiti.import("./prism-languages.ts");
const { PRISM_LANGUAGE_ALIASES, PRISM_LANGUAGE_MODULES } = await jiti.import("./prism-language-table.ts");

test("a fence loads its own language into the core PrismLight renders with, and only that", async () => {
  // PrismLight (react-syntax-highlighter/dist/esm/prism-light) highlights with refractor/core.
  assert.equal(prismLanguageReady(undefined), true, "no language: plain text");
  assert.equal(prismLanguageReady("text"), true);
  assert.equal(prismLanguageReady("not-a-language"), true, "a name Prism lacks renders as text at once");
  const pythonBefore = refractor.registered("python");

  // Two names of one module share a single load. The pair is chosen from a module nothing has
  // registered yet, because a language already in `refractor` short-circuits to `Promise.resolve()`
  // and two of those are never the same object — under Bun's runner the earlier files in the suite
  // have already rendered fences, so "ts" itself is exactly the case that cannot be compared here.
  const [coldSource, coldAlias] = Object.entries(PRISM_LANGUAGE_ALIASES)
    .find(([alias, source]) => !refractor.registered(alias) && !refractor.registered(source)
      && PRISM_LANGUAGE_MODULES[source]) ?? [];
  if (coldSource) {
    const firstLoad = loadPrismLanguage(coldSource);
    assert.equal(loadPrismLanguage(coldAlias), firstLoad, "one load per module, by any of its names");
    await firstLoad;
    assert.equal(refractor.registered(coldSource), true);
    assert.equal(refractor.registered(coldAlias), true, "both names of it render");
  }
  const first = loadPrismLanguage("ts");
  await first;
  assert.equal(prismLanguageReady("ts"), true);
  assert.equal(prismLanguageReady("typescript"), true);
  assert.equal(refractor.registered("javascript"), true, "with the language it builds on");
  assert.equal(refractor.registered("python"), pythonBefore, "and nothing else");
  const tree = refractor.highlight("const a: number = 1;", "ts");
  assert.ok(tree.children.some((node) => node.type === "element"), "ts is tokenized");

  for (const name of ["tsx", "bash", "sh", "shell", "python", "py", "json", "yaml", "yml", "css", "html", "xml", "svg", "diff", "rust", "go", "dockerfile"]) {
    await loadPrismLanguage(name);
    assert.equal(refractor.registered(name), true, `${name} is registered`);
  }
});

// The table matches the installed refractor: every language module that names a
// language, and every other name a module adds, found by registering each module
// after the ones it imports. Run in a child process, whose refractor starts empty.
test("the language table matches the installed refractor", () => {
  const derive = `
    const require = createRequire(${JSON.stringify(join(process.cwd(), "package.json"))});
    const langDir = join(dirname(require.resolve("refractor/core")), "../lang");
    const { refractor } = await import(pathToFileURL(require.resolve("refractor/core")).href);
    const files = readdirSync(langDir).filter((f) => f.endsWith(".js")).map((f) => f.slice(0, -3));
    const deps = new Map(files.map((n) => [n, [...readFileSync(join(langDir, n + ".js"), "utf8").matchAll(/^import \\w+ from '\\.\\/([\\w-]+)\\.js'$/gm)].map((m) => m[1])]));
    const owner = new Map();
    const done = new Set();
    async function visit(n) {
      if (done.has(n)) return;
      done.add(n);
      for (const d of deps.get(n)) await visit(d);
      const before = new Set(refractor.listLanguages());
      refractor.register((await import(pathToFileURL(join(langDir, n + ".js")).href)).default);
      for (const name of refractor.listLanguages()) if (!before.has(name) && !owner.has(name)) owner.set(name, n);
    }
    for (const n of files) await visit(n);
    console.log(JSON.stringify([...owner]));
  `;
  const imports = `import { readdirSync, readFileSync } from "node:fs"; import { createRequire } from "node:module"; import { dirname, join } from "node:path"; import { pathToFileURL } from "node:url";`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `${imports}\n${derive}`], { encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  const owner = new Map(JSON.parse(child.stdout));
  const modules = [...new Set(owner.values())].sort();
  assert.deepEqual(Object.keys(PRISM_LANGUAGE_MODULES).sort(), modules, "a loader for every module that names a language");
  const aliases = Object.fromEntries([...owner].filter(([name, module]) => name !== module).sort(([a], [b]) => a.localeCompare(b)));
  assert.deepEqual({ ...PRISM_LANGUAGE_ALIASES }, aliases, "each other name maps to the module that registers it");
});
