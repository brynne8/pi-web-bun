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

test("a context file in the prompt carries a key that opens it", () => {
  const opened = [];
  const html = renderToStaticMarkup(React.createElement(SystemPromptPanel, {
    cwd: "/repo",
    loading: false,
    onOpenFile: (filePath) => opened.push(filePath),
    translate: (key, params) => params ? `${key} ${params.name}` : key,
    prompt: '<project_context>\nInstructions:\n\n<project_instructions path="/repo/AGENTS.md">\nMine\n</project_instructions>\n</project_context>',
  }));
  assert.match(html, /class="open-file-key" aria-label="chat.openWrittenFile \.\/AGENTS\.md"/);
  assert.match(html, /title="\.\/AGENTS\.md"/);
  assert.match(html, /<details><summary>project_instructions/);
  assert.match(html, /<details><summary>project_instructions/);
  assert.deepEqual(opened, []);
});

test("prompt navigation wraps in either direction and handles no matches", () => {
  assert.equal(nextPromptMatch(0, -1, 3), 2);
  assert.equal(nextPromptMatch(2, 1, 3), 0);
  assert.equal(nextPromptMatch(0, 1, 3), 1);
  assert.equal(nextPromptMatch(0, -1, 0), 0);
});

test("prompt sections keep Markdown in order, including nested and multiline skill fields", () => {
  const prompt = ["# Start", '<rules path="one &amp; two">', "- **First**", "<skill>",
    "  <name>demo</name>", "  <description>Read", "*carefully*</description>",
    "</skill>", "</rules>", "After `rules`"].join("\n");
  const html = renderToStaticMarkup(React.createElement(SystemPromptPanel, { translate, prompt }));
  assert.match(html, /<h1>Start<\/h1>.*<details><summary>rules<span> path=&quot;one &amp; two&quot;.*<strong>First<\/strong>.*<summary>skill<span> demo<\/span><\/summary>.*<summary>name<\/summary>.*<p>demo<\/p>.*<summary>description<\/summary>.*<em>carefully<\/em>.*<\/details>.*After <code>rules<\/code>/s);
});

test("fenced examples, escaped tags and unpaired tags stay readable", () => {
  const prompt = ["```xml", "<sample>example</sample>", "```", "&lt;foo&gt;literal&lt;/foo&gt;", "", "<unclosed>", "still here"].join("\n");
  const html = renderToStaticMarkup(React.createElement(SystemPromptPanel, { translate, prompt }));
  assert.match(html, /<code class="language-xml">&lt;sample&gt;example&lt;\/sample&gt;/);
  assert.match(html, /&lt;foo&gt;literal&lt;\/foo&gt;.*&lt;unclosed&gt;.*still here/s);
});

test("the reader offers find and copy and displays decoded markup as plain text", () => {
  const render = (props) => renderToStaticMarkup(React.createElement(SystemPromptPanel, { translate, ...props }));
  const html = render({ prompt: "&lt;script&gt; &amp;quot; `&lt;tag&gt;`" });
  assert.match(html, /&amp;quot; <code>&lt;tag&gt;<\/code>/);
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
