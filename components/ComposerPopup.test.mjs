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
const { ComposerPopup } = await jiti.import("./ComposerPopup.tsx");

test("composer popup pins its header and footer around one scrollable body", () => {
  const html = renderToStaticMarkup(React.createElement(
    ComposerPopup,
    { header: React.createElement("span", null, "header"), footer: React.createElement("button", null, "Manage") },
    React.createElement("span", null, "rows"),
  ));
  assert.match(html, /^<div class="composer-popup"><div class="composer-popup-header"><span>header<\/span><\/div><div class="composer-popup-body"><span>rows<\/span><\/div><div class="composer-popup-footer"><button>Manage<\/button><\/div><\/div>$/);
});

test("composer popup omits empty header and footer slots", () => {
  const html = renderToStaticMarkup(React.createElement(ComposerPopup, null, React.createElement("span", null, "rows")));
  assert.equal(html, '<div class="composer-popup"><div class="composer-popup-body"><span>rows</span></div></div>');
});
