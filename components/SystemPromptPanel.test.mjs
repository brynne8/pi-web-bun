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
const { SystemPromptPanel, decodePromptEntities: decode, nextPromptMatch } = await jiti.import("./SystemPromptPanel.tsx");
const { restorePanelScroll } = await jiti.import("./panel-reading.ts");

test("prompt entities unfold once, never twice", () => {
  // What pi's escapeXml leaves behind in the skills block.
  assert.equal(decode(`<description>Triggers on &quot;add a transition&quot;.</description>`),
    `<description>Triggers on "add a transition".</description>`);
  assert.equal(decode("it&#39;s &lt;fine&gt; &amp; stable"), "it's <fine> & stable");

  // A source that already contained the literal entity text must survive one round, intact.
  assert.equal(decode("&amp;quot;"), "&quot;");
  assert.equal(decode("&amp;#39;"), "&#39;");

  // Unknown or malformed entities are left as written.
  assert.equal(decode("&nbsp; &#8212; &amp"), "&nbsp; &#8212; &amp");

  assert.equal(decode(""), "");
});

test("prompt navigation wraps in either direction and handles no matches", () => {
  assert.equal(nextPromptMatch(0, -1, 3), 2);
  assert.equal(nextPromptMatch(2, 1, 3), 0);
  assert.equal(nextPromptMatch(0, 1, 3), 1);
  assert.equal(nextPromptMatch(0, -1, 0), 0);
});

test("the reader offers find and copy and displays decoded markup as plain text", () => {
  const render = (props) => renderToStaticMarkup(React.createElement(SystemPromptPanel, { translate, ...props }));
  const html = render({ prompt: "&lt;script&gt;" });
  assert.match(html, /aria-label="system.find"/);
  assert.match(html, /aria-label="system.copy"/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(render({ loading: true }), /system.loading/);
  assert.match(render({ prompt: "" }), /system.empty/);
  assert.match(render({ error: true, onRetry() {} }), /system.retry/);
});

test("scroll is restored independently for tools and prompt and detached on close", () => {
  const state = { toolTop: 50, toolName: "read" };
  const panel = new EventTarget();
  const close = restorePanelScroll(panel, state, "promptTop");
  panel.scrollTop = 123;
  panel.dispatchEvent(new Event("scroll"));
  close();
  panel.scrollTop = 0;
  panel.dispatchEvent(new Event("scroll"));
  assert.deepEqual(state, { toolTop: 50, toolName: "read", promptTop: 123 });
  restorePanelScroll(panel, state, "promptTop")();
  assert.equal(panel.scrollTop, 123);
  restorePanelScroll(panel, state, "toolTop")();
  assert.equal(panel.scrollTop, 50);
  restorePanelScroll(panel, {}, "toolTop")();
  assert.equal(panel.scrollTop, 0);
});
