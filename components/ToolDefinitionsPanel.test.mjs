import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  tryNative: false,
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const translate = (key) => key;
const { ToolDefinitionsPanel } = await jiti.import("./ToolDefinitionsPanel.tsx");
const render = (props) => renderToStaticMarkup(React.createElement(ToolDefinitionsPanel, { translate, ...props }));

test("tools restore the session selection among visible declarations and fall back to the first", () => {
  const tools = [
    { name: "off", active: false },
    { name: "hidden", active: true, declarationHidden: true },
    { name: "read", active: true, description: "Read description" },
    { name: "edit", active: true, description: "Edit description", parameters: {
      properties: { path: { type: "string" } }, required: ["path"],
    } },
  ];
  const selected = render({ tools, readingRef: { current: { toolName: "edit" } } });
  assert.equal(selected.match(/aria-pressed=/g).length, 2);
  assert.ok(selected.includes('aria-pressed="true"><code>edit</code>'));
  assert.match(selected, /Edit description/);
  assert.match(selected, /tools.required/);
  assert.match(render({ tools, readingRef: { current: { toolName: "hidden" } } }), /Read description/);
});

test("tools show one status for loading, no declarations, or a retryable error", () => {
  assert.match(render({ tools: null, loading: true }), /tools.loading/);
  const empty = render({ tools: [] });
  assert.equal(empty.match(/tools.noTools/g).length, 1);
  assert.match(render({ error: true, tools: null, onRetry() {} }), /system.retry/);
});
