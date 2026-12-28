import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

// The minimap imports a CSS module: its class names stand for themselves. Node needs the
// hook to answer that import; Bun loads CSS modules itself and exports no registerHooks,
// so the hook is installed only where it exists.
const { registerHooks } = createRequire(import.meta.url)("node:module");
if (typeof registerHooks === "function") {
  registerHooks({
    load(url, context, nextLoad) {
      if (!url.endsWith(".module.css")) return nextLoad(url, context);
      return {
        format: "module",
        shortCircuit: true,
        source: "export default new Proxy({}, { get: (_, key) => String(key) });",
      };
    },
  });
}

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const { AssistantOutline, ChatMinimapTurnsList, countToolCalls, getTurnPreviewText, minimapHasRows } = await jiti.import("./ChatMinimap.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { BG_TASK_NOTIFICATION_PREFIX } = await jiti.import("@/lib/bg-task-notification");
const { SUBAGENT_NOTIFICATION_PREFIX } = await jiti.import("@/lib/subagent-notification");

// The keys stand in for the strings: a row is asserted by what it decides to show, not by a
// catalog's wording, so a translation cannot fail this file.
const t = (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key);

test("previews a turn by the message a person sent", () => {
  assert.equal(getTurnPreviewText({ role: "user", content: "  fix the login page  " }, t), "fix the login page");
  assert.equal(
    getTurnPreviewText({ role: "user", content: [{ type: "text", text: "first" }, { type: "text", text: "second" }] }, t),
    "first\nsecond",
  );
});

test("labels a background report instead of previewing its text", () => {
  for (const customType of ["pi-web:bg-task-notification", "pi-web:settled-reports", "pi-web:subagent-notification"]) {
    const row = getTurnPreviewText({
      role: "custom",
      customType,
      display: true,
      content: `${SUBAGENT_NOTIFICATION_PREFIX}The explorer read the auth module and reported its findings.`,
    }, t);
    assert.equal(row, "chatMinimap.backgroundReport", customType);
    // Neither report's guard, nor the report's body, reaches the panel.
    assert.doesNotMatch(row, /Pi Web|Treat it as tool output|no new user goals|auth module/);
  }
});

test("labels an anchor that shows nothing, and previews any other custom message's text", () => {
  assert.equal(
    getTurnPreviewText({ role: "custom", customType: "pi-web:wake-up", display: false, content: "wake" }, t),
    'chatMinimap.extensionTurn:{"type":"pi-web:wake-up"}',
  );
  // A compaction summary is prose a person navigates by, so the row keeps it.
  assert.equal(
    getTurnPreviewText({ role: "custom", customType: "compaction", display: true, content: "E2E compaction anchor" }, t),
    "E2E compaction anchor",
  );
  // `@tintinweb/pi-subagents`' completion carries no guard: its text is its own.
  assert.equal(
    getTurnPreviewText({ role: "custom", customType: "subagent-notification", display: true, content: "Subagent finished" }, t),
    "Subagent finished",
  );
});

test("never previews a report the guard would have leaked into", () => {
  const row = getTurnPreviewText({
    role: "custom",
    customType: "pi-web:bg-task-notification",
    display: true,
    content: `${BG_TASK_NOTIFICATION_PREFIX}Background bash task completed in 12.4s.\nCommand: bun run dev\nResult: get_result("bash-devlog")\n\nOutput tail:\n\`\`\`\nok\n\`\`\``,
  }, t);
  assert.doesNotMatch(row, /Pi Web|Treat it as tool output|bun run dev|get_result/);
});
const { MarkdownBody } = await jiti.import("./MarkdownBody.tsx");
const { loadHtmlParser, loadKatex } = await jiti.import("@/lib/markdown");
await Promise.all([loadKatex(), loadHtmlParser()]);

test("renders math in headings without disabling heading navigation", () => {
  const html = renderToStaticMarkup(
    React.createElement(AssistantOutline, {
      markdown: String.raw`# Inline $f_{k,t+1}$

## Parentheses \(x^2 + y^2\)`,
      onHeadingClick() {},
    }),
  );

  assert.match(html, /class="katex"/);
  assert.match(html, /data-preview-heading-index="0"/);
  assert.match(html, /data-preview-heading-index="1"/);
  assert.doesNotMatch(html, /disabled=""/);
});

test("an outline heading names its own place among the headings the reply renders", () => {
  const text = (html) => html.replace(/<[^>]*>/g, "");
  for (const markdown of [
    "# One\n\n## Two\n\n#### Deep\n\n### Three",
    "> ## Quoted\n\n## Real one\n\n## Real two",
    "- item\n\n  ## In a list\n\n## Real one",
    "<h2>Raw</h2>\n\n## Real one",
    "text <h3>inline</h3>\n\n## Real one",
    "<!-- <h2>gone</h2> -->\n\n## Real one",
    "```html\n<h2>code</h2>\n```\n\n## Real one",
    "note[^1]\n\n[^1]: ## Footnote\n\n## Real one",
  ]) {
    const outline = renderToStaticMarkup(React.createElement(AssistantOutline, { markdown, onHeadingClick() {} }));
    const reply = renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(MarkdownBody, null, markdown)));
    // What a jump counts: useTurnNavigation()'s querySelectorAll("h1, h2, h3").
    const rendered = [...reply.matchAll(/<h([1-3])\b[^>]*>(.*?)<\/h\1>/g)].map((match) => text(match[2]));
    const buttons = [...outline.matchAll(/data-preview-heading-index="(\d+)"[^>]*>(.*?)<\/button>/g)];
    assert.ok(buttons.length > 0, markdown);
    for (const [, index, label] of buttons) assert.equal(rendered[Number(index)], text(label), markdown);
  }
});

test("counts tool calls per assistant reply, including replies that also answer", () => {
  // A reply can both answer and call tools, so counting text-less messages
  // would undercount this turn.
  assert.equal(countToolCalls({
    role: "assistant",
    content: [
      { type: "text", text: "Let me check that file." },
      { type: "toolCall", toolCallId: "1", toolName: "read", input: {} },
      { type: "toolCall", toolCallId: "2", toolName: "grep", input: {} },
    ],
  }), 2);

  assert.equal(countToolCalls({
    role: "assistant",
    content: [{ type: "toolCall", toolCallId: "3", toolName: "bash", input: {} }],
  }), 1);

  assert.equal(countToolCalls({
    role: "assistant",
    content: [{ type: "text", text: "Done." }],
  }), 0);
});

test("counts no tool calls for non-assistant or string-content messages", () => {
  assert.equal(countToolCalls({ role: "user", content: "run the tests" }), 0);
  assert.equal(countToolCalls({ role: "assistant", content: "plain string" }), 0);
  assert.equal(countToolCalls({ role: "assistant" }), 0);
});

test("the shared outline renders headings and first paragraphs as jump buttons", () => {
  const headings = renderToStaticMarkup(
    React.createElement(AssistantOutline, {
      markdown: "# Heading",
      onAnswerClick() {},
    }),
  );
  assert.match(headings, /class="[^"]*heading/);
  assert.match(headings, /data-preview-heading-index="0"/);
  const paragraph = renderToStaticMarkup(
    React.createElement(AssistantOutline, {
      markdown: "Paragraph text",
      onAnswerClick() {},
    }),
  );
  assert.match(paragraph, /class="[^"]*paragraph/);
});

test("a page that starts inside a long turn still offers the earlier turns (#2157)", () => {
  const render = (props) => renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(ChatMinimapTurnsList, {
      nodes: [],
      activeIndex: null,
      emptyLabel: "No turns yet",
      onEarlier() {},
      onSelectTurn() {},
      onSelectAssistant() {},
      onSelectHeading() {},
      ...props,
    })));
  for (const touch of [false, true]) {
    const html = render({ turnsBefore: 3, touch });
    assert.match(html, /class="[^"]*earlier/);
    assert.doesNotMatch(html, /No turns yet/);
    assert.match(render({ turnsBefore: 0, touch }), /No turns yet/);
  }
});

test("the minimap has rows for loaded turns or turns above the page (#2157)", () => {
  assert.equal(minimapHasRows(0, 0), false);
  assert.equal(minimapHasRows(2, 0), true);
  assert.equal(minimapHasRows(0, 3), true);
});

test("a turn's entry labels show under its prompt, on the desktop preview and the phone list", () => {
  const turn = (text, labels) => ({ userMessage: { role: "user", content: text }, assistantPreviews: [], scrollTop: 0, toolCount: 0, labels });
  for (const touch of [false, true]) {
    const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
      React.createElement(ChatMinimapTurnsList, {
        nodes: [
          { index: 0, topRatio: 0, targetTurn: turn("first prompt", ["start", "result"]) },
          { index: 1, topRatio: 1, targetTurn: turn("second prompt", []) },
        ],
        turnsBefore: 0,
        activeIndex: null,
        touch,
        onEarlier() {},
        onSelectTurn() {},
        onSelectAssistant() {},
        onSelectHeading() {},
      })));
    assert.equal((html.match(/data-turn-label=""/g) ?? []).length, 2);
    assert.ok(html.indexOf("first prompt") < html.indexOf(">start<"));
    assert.ok(html.indexOf(">result<") < html.indexOf("second prompt"));
    assert.match(html, /class="label(?:_[^"]*)?"[^>]*title="Label: start"/);
  }
});
