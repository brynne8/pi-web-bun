import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const ts = require("typescript");

/**
 * A relative import that keeps no extension, of the kind Node's resolver cannot follow.
 * Only a runtime import is reported: a type-only statement is erased before anything reads
 * it. The server's own modules — `lib/` and a route — are loaded natively by Node in the
 * tests that import them directly, so one of these breaks `npm run test:node` and nothing
 * local: Bun resolves both forms, and upstream writes them without the extension, so a
 * merge is what grows this list. `hooks/` and `components/` are out of scope: a bundler
 * compiles those, and their tests reach them through jiti.
 */
function extensionlessRuntimeImports(source, path) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found = [];
  for (const statement of file.statements) {
    const isImport = ts.isImportDeclaration(statement);
    if (!isImport && !ts.isExportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (!specifier || !ts.isStringLiteral(specifier)) continue;
    const text = specifier.text;
    if (!text.startsWith(".") || text.split("/").pop().includes(".")) continue;
    const typeOnly = isImport ? !!statement.importClause?.isTypeOnly : !!statement.isTypeOnly;
    if (typeOnly) continue;
    found.push(`${path}: ${text}`);
  }
  return found;
}

function scanTree(dir, keep) {
  const found = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry === "__fixtures__") continue;
      found.push(...scanTree(path, keep));
    } else if (keep(path)) {
      found.push(...extensionlessRuntimeImports(readFileSync(path, "utf8"), path));
    }
  }
  return found;
}

const isModule = (path) => path.endsWith(".ts") && !path.endsWith(".d.ts");

test("every runtime import in the server graph names its file with its extension", () => {
  const root = resolve(import.meta.dirname, "..");
  const found = [
    ...scanTree(resolve(root, "lib"), isModule),
    ...scanTree(resolve(root, "app"), (path) => isModule(path) && path.endsWith("route.ts")),
  ];
  assert.deepEqual(found, [], `Node cannot resolve these (write "./name.ts"):\n${found.join("\n")}`);
});

test("the scan reports a runtime import and spares the forms Node never resolves", () => {
  const reported = extensionlessRuntimeImports(
    'import { a } from "./sibling";\nexport { b } from "../other";\n',
    "lib/subject.ts",
  );
  assert.deepEqual(reported, ["lib/subject.ts: ./sibling", "lib/subject.ts: ../other"]);

  const spared = extensionlessRuntimeImports(
    [
      'import type { A } from "./types";',
      'import { a } from "./sibling.ts";',
      'export type { A } from "./types";',
      'import { readFileSync } from "node:fs";',
      'import { p } from "@/lib/package-name";',
    ].join("\n") + "\n",
    "lib/subject.ts",
  );
  assert.deepEqual(spared, []);
});
