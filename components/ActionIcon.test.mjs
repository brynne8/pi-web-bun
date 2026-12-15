import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { ActionIcon } = await jiti.import("./ActionIcon.tsx");

test("action glyphs keep their optical sizes and override the global stroke on the path", () => {
  const groups = [
    [14, ["external"]],
    [15, ["close", "copy"]],
    [16, ["branches", "tools", "history", "system", "title", "refresh"]],
    [17, ["model", "attachment", "skills", "controls", "changes", "compact", "terminal"]],
    [18, ["send"]],
  ];
  for (const [size, names] of groups) {
    for (const name of names) {
      const svg = renderToStaticMarkup(React.createElement(ActionIcon, { name }));
      assert.ok(svg.includes(`width="${size}" height="${size}" viewBox="0 0 24 24"`), name);
      assert.ok(svg.includes(`stroke-width="${name === "send" ? 2.2 : 1.8}"`), name);
      assert.match(svg, /stroke="currentColor".*stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"/, name);
      assert.match(svg, /<path d="[^"]+" style="stroke-width:inherit"/, name);
    }
  }
});
