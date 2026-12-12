import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Default-closed panels: nothing on the first page needs their code, so AppShell
// loads each through `lazy()` and never imports it as a value.
const LAZY_PANELS = [
  "FileViewer",
  "SettingsPanel",
  "ProjectTrustDialog",
  "SystemPromptPanel",
  "ToolDefinitionsPanel",
  "TerminalPanel",
];

test("AppShell lazily loads default-closed heavy panels without static value imports", async () => {
  const shellSource = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");

  for (const name of LAZY_PANELS) {
    const lazyDeclaration = new RegExp(
      `const ${name} = lazy\\(\\(\\) =>\\s*import\\("\\./${name}"\\)\\.then\\(\\(module\\) => \\(\\{ default: module\\.${name} \\}\\)\\),\\s*\\);`,
    );
    assert.match(shellSource, lazyDeclaration, `${name} should be loaded through lazy()`);

    const staticValueImport = new RegExp(
      `^import\\s+(?!type\\b)[^;]*?from\\s+["']\\./${name}["'];`,
      "m",
    );
    assert.doesNotMatch(
      shellSource,
      staticValueImport,
      `${name} must not have a static value import in AppShell.tsx`,
    );
  }
});
