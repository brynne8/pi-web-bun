import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// `/` renders entirely on the client, so one chunk old Safari cannot parse is a
// blank page. Vite 8's baseline is newer than Safari 16.2, so `vite.config.ts`
// lowers the client graph for it; a dependency's pre-bundled code skips that
// lowering unless `next-config.ts` names it (mermaid's lazy chunks are).
// Lookbehind is linted (eslint.config.mjs).
const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const viteConfig = readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");
const nextConfig = readFileSync(new URL("../next-config.ts", import.meta.url), "utf8");

test("the client build targets Safari and iOS 16.2", () => {
  assert.deepEqual(packageJson.browserslist, ["chrome 111", "edge 111", "firefox 111", "safari 16.2", "ios_saf 16.2"]);
  assert.match(viteConfig, /build:\s*\{[\s\S]*?target:\s*"safari16\.2"/);
});

test("mermaid and its parser are transpiled for old Safari", () => {
  const list = nextConfig.match(/transpilePackages:\s*\[([^\]]*)\]/)?.[1] ?? "";
  for (const name of ["mermaid", "@mermaid-js/parser"]) assert.ok(list.includes(`"${name}"`), `${name} in transpilePackages`);
});
