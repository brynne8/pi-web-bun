import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { createJiti } from "jiti";

// tryNative: false — under Bun jiti would import MessageView.tsx natively, and
// its `@/hooks/useI18n` would be a second copy of the module: the component and
// the provider above would read two Context instances (`useI18n must be used
// inside I18nProvider`).
const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
  tryNative: false,
});
const React = await jiti.import("react");
// Through this jiti: `lib/message-keys.ts` imports its sibling by its extensionless name,
// which only a loader that fills the extension in resolves (docs/agents/tests.md).
const { blockRenderKey } = await jiti.import("../lib/message-keys.ts");
// The bash tool's own exec, so a card's promise is checked against what reaches pi.
const { createProjectCommandBashOperations } = await jiti.import("../lib/project-command-env.ts");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const {
  AssistantMessageHeader,
  CompactionSummaryDetails,
  MessageView,
  PatchDiffFiles,
  ThinkingBlock,
  customMessagePreview,
  formatToolDuration,
  getCustomMessagePreview,
  getModelDisplayName,
  getTokenEstimateText,
  getToolCallInputText,
  readImageUnsupportedModel,
  replaceUserMessageText,
} = await jiti.import("./MessageView.tsx");
const { BG_TASK_NOTIFICATION_CUSTOM_TYPE, BG_TASK_NOTIFICATION_PREFIX, buildBgTaskNotification } = await jiti.import("@/lib/bg-task-notification");
const { SUBAGENT_NOTIFICATION_PREFIX } = await jiti.import("@/lib/subagent-notification");
const { ContextWindowContext } = await jiti.import("./context-window.ts");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { splitTurnSegments } = await jiti.import("@/lib/turn-segments");
const { clearExpandedToolCalls, setToolCallExpanded } = await jiti.import("@/lib/tool-call-expansion");
const { parseUnifiedPatch } = await jiti.import("@/lib/patch");
const { WebCardContext } = await jiti.import("./web-card-context.ts");

function renderMessage(message, props = {}, contextWindow) {
  return renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(ContextWindowContext.Provider, { value: contextWindow }, React.createElement(MessageView, { message, ...props })),
    ),
  );
}

function settledBatchMessage() {
  return {
    role: "custom",
    customType: "pi-web:settled-reports",
    display: true,
    content: [
      {
        type: "text",
        text: `${BG_TASK_NOTIFICATION_PREFIX}Background bash task completed in 12s.\nCommand: bun test\nResult: get_result("bash-abcdef12")\n\nOutput tail:\n\`\`\`\nok\n\`\`\``,
      },
      // Both guards are written into the text the model reads, so a fixture without them would
      // let the screen assertions below pass on a card that prints them.
      { type: "text", text: `${SUBAGENT_NOTIFICATION_PREFIX}Subagent abc123 completed.\n\nParser found` },
    ],
    details: {
      kind: "pi-web-settled-reports",
      notificationId: "n1",
      reports: [
        { customType: BG_TASK_NOTIFICATION_CUSTOM_TYPE },
        { customType: "pi-web:subagent-notification" },
      ],
    },
  };
}

test("a batch of settled reports renders one card per report", () => {
  // One queue element, N cards: each report keeps the header, the collapse and the copy its own
  // card always had. One merged card, or the whole batch as a single Markdown body, both lose
  // that — and the batch's own header named an internal type nobody reads.
  const html = renderMessage(settledBatchMessage());
  assert.equal(html.split("pi-web:bg-task-notification").length - 1, 1, "the background task's own card");
  assert.equal(html.split("pi-web:subagent-notification").length - 1, 1, "the subagent's own card");
  assert.ok(!html.includes("pi-web:settled-reports"), "the batch itself is not a card");
  assert.equal(html.split("Outcome").length - 1, 1);
  assert.match(html, /bun test/);
  assert.match(html, /Parser found/, "the subagent's report");
  // The model-only prefix belongs to the text, never to the screen.
  assert.ok(!html.includes("not a message from the user"));
});

test("a report the build does not know still shows its text", () => {
  const message = settledBatchMessage();
  message.details.reports[1].customType = "pi-web:something-new";
  const html = renderMessage(message);
  assert.match(html, /Parser found/);
});

test("a single-report message keeps rendering as the one card it always was", () => {
  const html = renderMessage({
    role: "custom",
    customType: BG_TASK_NOTIFICATION_CUSTOM_TYPE,
    display: true,
    content: `${BG_TASK_NOTIFICATION_PREFIX}Background bash task completed in 3s.\nCommand: ls\nResult: get_result("bash-abcdef12")\n\nOutput tail:\n\`\`\`\nfile\n\`\`\``,
  });
  assert.equal(html.split("Outcome").length - 1, 1);
  assert.match(html, /ls/);
});

test("updates a reused message when it gains or loses its place in a turn", () => {
  const props = { message: { role: "assistant", content: [] } };
  assert.equal(MessageView.compare(props, props), true);
  // A cached message copy is the same object whether or not the turn was split
  // into segments: ignoring this would keep a footer painted that no longer belongs.
  assert.equal(MessageView.compare({ ...props, isTurnPart: true }, props), false);
});

test("a collapsed grep card shows what was searched for", () => {
  const html = renderMessage({ role: "assistant", content: [{ type: "toolCall", toolCallId: "grep-preview", toolName: "grep", input: { path: "src", pattern: "TODO" } }] });
  assert.match(html, />TODO<\/span>/);
  assert.doesNotMatch(html, />src<\/span>/);
});

test("updates a reused message when its written files change", () => {
  const props = { message: { role: "assistant", content: [] } };
  assert.equal(MessageView.compare(props, props), true);
  // A cached message copy is the same object whether or not the turn was split
  // into segments: ignoring this would keep a footer painted that no longer belongs.
  assert.equal(MessageView.compare({ ...props, isTurnPart: true }, props), false);
});

test("the phone disclosure groups the same actions as the desktop user row", () => {
  const html = renderMessage({ role: "user", content: "Hi", timestamp: 1 }, { entryId: "entry", onFork: () => {}, onEditContent: () => {} });
  assert.equal(html.match(/class="message-action-label"/g)?.length, 3);
  for (const title of ["Copy message", "Edit from here — branches within this session", "New session — creates an independent copy from here"]) {
    assert.ok(html.includes(`title="${title}"`), title);
  }
  assert.match(html, /class="message-more" aria-label="More actions" aria-expanded="false"/);
  assert.match(html, /class="message-user-actions"[^>]*>.*class="message-copy".*Edit from here.*New session/);
  const editing = renderMessage({ role: "user", content: "Hi" }, {
    entryId: "entry", onEditContent() {}, isEditing: true, onCancelEdit() {}, onFork() {}, forking: true,
  });
  assert.match(editing, /class="chat-user-bubble" data-editing="true"/);
  assert.match(editing, /class="message-user-actions" data-pinned="true".*Copy message.*aria-label="Cancel".*disabled=""/);
});

test("focus reveals desktop actions and touch exposes reply Copy without hover", () => {
  const reply = renderMessage({ role: "assistant", content: [{ type: "text", text: "Done" }] });
  assert.match(reply, /style="margin-bottom:16px" class="message-action-host".*class="message-copy"/);
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.message-user-actions:is\(:focus-within,[^{]+\.message-action-host \.message-copy:focus \{\s*opacity: 1;\s*pointer-events: auto;/);
  assert.match(css, /@media [^{]*\(pointer: coarse\)[^{]*\{\s*\.message-action-host \.message-copy,\s*\.message-user-actions \{\s*opacity: 1;\s*pointer-events: auto;/);
  assert.match(css, /\.message-more,\s*\.message-copy,\s*\.message-user-actions button \{\s*min-width: 44px;\s*min-height: 44px;/);
  assert.match(css, /\.message-user-actions\[data-side\] \{ display: flex;/);
});

test("code Copy reads like the language label and gets a larger touch target", () => {
  const reply = renderMessage({ role: "assistant", content: [{ type: "text", text: "~~~ts\nconst n = 1;\n~~~" }] });
  assert.match(reply, /class="markdown-code-action markdown-code-copy">Copy</);
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const design = readFileSync(new URL("../app/new_design.css", import.meta.url), "utf8");
  assert.match(design, /\.markdown-code-action\.markdown-code-copy \{\s*color: var\(--nd-muted\);\s*opacity: 1;/);
  assert.match(css, /\.markdown-code-copy \{\s*min-width: 44px;\s*min-height: 28px;/);
  assert.match(css, /@media [^{]*\(pointer: coarse\)[^{]*\{\s*\.markdown-code-copy \{ min-height: 44px;/);
});

test("a prompt sent during the run offers New session from the entry the wrapper named, not Edit (#1746)", () => {
  const props = { forkEntryId: "live-entry", onFork: () => {}, onEditContent: () => {} };
  const html = renderMessage({ role: "user", content: "Hi", timestamp: 1 }, props);
  assert.ok(html.includes('title="New session — creates an independent copy from here"'));
  assert.ok(!html.includes('title="Edit from here — branches within this session"'));
  const without = renderMessage({ role: "user", content: "Hi", timestamp: 1 }, { onFork: () => {} });
  assert.ok(!without.includes('title="New session — creates an independent copy from here"'));
  const message = { role: "user", content: "Hi", timestamp: 1 };
  assert.equal(MessageView.compare({ message, onFork: props.onFork }, { message, ...props, onEditContent: undefined }), false);
});

test("markdown media in messages carries the session id for local files outside the allowed roots", () => {
  const sessionId = "01a2c0cd-bc59-7230-88b7-dd75a3f59e93";
  const markdown = "![ide](/tmp/abm-78022-76006-ide/ide-01.png)";
  const expected = `/api/files/tmp/abm-78022-76006-ide/ide-01.png?type=read&amp;sessionId=${sessionId}`;
  const assistant = renderMessage({ role: "assistant", content: [{ type: "text", text: markdown }] }, { sessionId, cwd: "/work/project" });
  assert.ok(assistant.includes(`src="${expected}"`));
  const user = renderMessage({ role: "user", content: markdown }, { sessionId, cwd: "/work/project" });
  assert.ok(user.includes(`src="${expected}"`));
});

test("streaming headers preserve counts and speed without showing empty metrics", () => {
  const renderHeader = (props) => renderToStaticMarkup(React.createElement(
    I18nProvider, null, React.createElement(AssistantMessageHeader, { modelName: "Test Model", ...props }),
  ));
  for (const props of [{}, { estimatedTokens: 0, tps: 20 }]) {
    const html = renderHeader(props);
    assert.match(html, />Test Model<\/span>/);
    assert.doesNotMatch(html, /t\/s|Estimated token count while streaming/);
  }
  const tokensOnly = renderHeader({ estimatedTokens: 100 });
  assert.match(tokensOnly, />100<\/span>/);
  assert.doesNotMatch(tokensOnly, /t\/s/);
  const streaming = renderHeader({ estimatedTokens: 1234567, tps: 12345.6 });
  assert.match(streaming, />1234567<\/span>/);
  assert.match(streaming, /12345\.6 t\/s/);

  const message = { role: "assistant", provider: "test", model: "model", content: [{ type: "text", text: "Response" }] };
  const complete = renderMessage(message);
  assert.doesNotMatch(complete, /Estimated token count while streaming/);
  assert.match(renderMessage(message, { isStreaming: true }), /Estimated token count while streaming/);
});

test("matches response model aliases and otherwise includes the provider", () => {
  const names = {
    "gateway:claude-sonnet-5": "Sonnet 5",
    "custom-api:GLM-5.3": "GLM 5.3",
  };

  assert.equal(getModelDisplayName("gateway", "anthropic/claude-sonnet-5", names), "Sonnet 5");
  assert.equal(getModelDisplayName("CUSTOM-API", "glm-5.3", names), "GLM 5.3");
  assert.equal(getModelDisplayName("gateway", "unknown-model", names), "gateway/unknown-model");
});

test("previews the first thinking line and reveals the full text with the saved default", () => {
  const previousWindow = globalThis.window;
  try {
    for (const expanded of [false, true]) {
      globalThis.window = { localStorage: { getItem: () => String(expanded) } };
      const html = renderToStaticMarkup(React.createElement(
        I18nProvider,
        null,
        React.createElement(ThinkingBlock, {
          block: { type: "thinking", thinking: "**Independent reasoning**\n\nDetailed second line." },
          blockIndex: 2,
          duration: 3,
        }),
      ));
      assert.match(html, new RegExp(`aria-expanded="${expanded}"`));
      assert.equal((html.match(/>[^<]*Independent reasoning[^<]*</g) ?? []).length, 1);
      assert.equal(html.includes("Detailed second line."), expanded);
      assert.match(html, /aria-label="Thinking: /);
      assert.match(html, /3s/);
    }
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("a reply's terminal escape sequences are not shown as text (#1753)", () => {
  const previousWindow = globalThis.window;
  try {
    for (const expanded of [false, true]) {
      globalThis.window = { localStorage: { getItem: () => String(expanded) } };
      const html = renderToStaticMarkup(React.createElement(
        I18nProvider,
        null,
        React.createElement(ThinkingBlock, {
          block: { type: "thinking", thinking: "\x1b[38;5;5mThinking:\x1b[39m \x1b[39m\x1b[2mInteresting: a plan\nSecond\x1b[22m line" },
          blockIndex: 0,
        }),
      ));
      assert.doesNotMatch(html, /\x1b|\[\d+(?:;\d+)*m/);
      assert.match(html, /Thinking: Interesting: a plan/);
      assert.equal(html.includes("Second line"), expanded);
    }
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
  const answer = renderMessage({ role: "assistant", content: [{ type: "text", text: "\x1b[1mDone\x1b[0m: **ok**" }] });
  assert.doesNotMatch(answer, /\x1b|\[\d+m/);
  assert.match(answer, /Done: <strong>ok<\/strong>/);
});

test("a collapsed thinking preview is plain text, so a chunk does not re-parse it", () => {
  const previousWindow = globalThis.window;
  try {
    globalThis.window = { localStorage: { getItem: () => "false" } };
    const html = renderToStaticMarkup(React.createElement(
      I18nProvider,
      null,
      React.createElement(ThinkingBlock, {
        block: { type: "thinking", thinking: "Find the **needle** here\nsecond line" },
        blockIndex: 0,
      }),
    ));
    // Upstream's preview strips the markup to plain text (a ReactMarkdown with
    // allowedElements={[]}), so the row reads the words, not the emphasis.
    assert.match(html, />[^<]*needle[^<]*</);
    assert.doesNotMatch(html.replace(/aria-label="[^"]*"/g, ""), /\*\*needle\*\*|<code>|<strong>/);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("renders the thinking body as markdown without growing past the card's type", () => {
  const previousWindow = globalThis.window;
  try {
    globalThis.window = { localStorage: { getItem: () => "true" } };
    const html = renderToStaticMarkup(React.createElement(
      I18nProvider,
      null,
      React.createElement(ThinkingBlock, {
        block: { type: "thinking", thinking: "Two options:\n\n- **keep** the fold\n- drop it" },
        blockIndex: 0,
      }),
    ));
    // The body goes through the same markdown pipeline as an answer, tagged with
    // the class the card's own size comes from.
    assert.match(html, /class="markdown-body markdown-bidi markdown-thinking"/);
    assert.match(html, /<li><strong>keep<\/strong> the fold<\/li>/);

    // The card is 11px mono, so nothing the markdown brings may set a larger size:
    // the body, its headings, its inline code and a fenced block all keep the card's.
    const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
    for (const rule of [
      /\.markdown-body\.markdown-thinking\s*\{[^}]*font-size:\s*inherit/,
      /\.markdown-body\.markdown-thinking :is\(h1[^)]*\)\s*\{[^}]*font-size:\s*inherit/,
      /\.markdown-body\.markdown-thinking \.markdown-inline-code\s*\{[^}]*font-size:\s*inherit/,
      /\.markdown-body\.markdown-thinking \.markdown-code-block :is\(pre, code\)\s*\{[^}]*font-size:\s*inherit !important/,
    ]) {
      assert.match(css, rule);
    }
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("a newly released thinking paragraph fades in where it lands", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

  // A streaming thought arrives a paragraph at a time (lib/thinking-flush.ts), so the body's
  // last child is the only new one: a paragraph already released keeps its node, and an
  // animation on the body itself would play it once per paragraph for all of them.
  assert.match(css, /\.markdown-body\.markdown-thinking-live > :last-child\s*\{\s*animation:\s*thinking-paragraph-in/);
  const keyframes = css.slice(
    css.indexOf("@keyframes thinking-paragraph-in"),
    css.indexOf(".markdown-body.markdown-thinking-live > :last-child"),
  );
  assert.match(keyframes, /from \{ opacity: 0; \}\s*to \{ opacity: 1; \}/);
  // Only opacity: the tail follow is already moving the content up, and a shift of its own
  // would read as a second motion under the first.
  assert.doesNotMatch(keyframes, /transform|translate/);
  assert.match(
    css,
    /@media \(prefers-reduced-motion: reduce\) \{\s*\.markdown-body\.markdown-thinking-live > :last-child \{\s*animation: none;/,
  );
  // The live class, not the card's: a finished thought's last child is not an arrival, so a
  // card the page mounts — one expanded, one scrolled to — would replay the fade.
  assert.doesNotMatch(css, /\.markdown-body\.markdown-thinking > :last-child/);
  assert.match(
    readFileSync(new URL("./MessageView.tsx", import.meta.url), "utf8"),
    /className=\{`markdown-thinking\$\{isStreaming \? " markdown-thinking-live" : ""\}`\}/,
  );
});

test("shows deferred thinking previews without loading the full content", () => {
  const html = renderMessage({
    role: "assistant",
    content: [{ type: "thinking", thinking: "Historical first line", deferred: true }],
  });
  assert.match(html, />Historical first line<\/span>/);
  assert.match(html, /aria-expanded="false"/);
});

test("keys an assistant message's blocks by their place, not the entry id (#1184)", () => {
  // A message of the running turn gets its entry id when the file is read again.
  // A block keyed by it remounted then: open thinking closed, a tool output's
  // scroll went back to the top. ThinkingBlock drops what it loaded for another id.
  assert.equal(blockRenderKey(0), 0);
  assert.equal(blockRenderKey(7), 7);
});

test("toggling hidden reasoning updates a cached part without hiding its tool call", () => {
  const message = { role: "assistant", content: [
    { type: "thinking", thinking: "Inspect the manifest" },
    { type: "toolCall", toolCallId: "read-1", toolName: "read", input: { path: "manifest.json" } },
  ] };
  const shown = { message, isTurnPart: true, hideFinishedThinking: false };
  const hidden = { ...shown, hideFinishedThinking: true };
  assert.equal(MessageView.compare(shown, hidden), false);
  assert.match(renderMessage(message, shown), /Inspect the manifest/);
  const html = renderMessage(message, hidden);
  assert.doesNotMatch(html, /Inspect the manifest/);
  assert.match(html, /manifest\.json/);
});

test("marks only the matched text block in the part of the turn that carries it", () => {
  const message = {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "" },
      { type: "thinking", thinking: "Thinking about the result" },
      { type: "text", text: "A real answer, long enough to be one and not a note beside a call. A real answer, long enough to be one and not a note beside a call. A real answer, long enough to be one and not a note beside a call. A real answer, long enough to be one and not a note beside a call. A real answer, long enough to be one and not a note beside a call." },
      { type: "toolCall", toolCallId: "read-1", toolName: "read", input: {} },
      { type: "text", text: "A real answer, long enough to be one and not a note beside a call. A real answer, long enough to be one and not a note beside a call. A real answer, long enough to be one and not a note beside a call. A real answer, long enough to be one and not a note beside a call. A real answer, long enough to be one and not a note beside a call." },
      { type: "text", text: "Matched pi-cwd-spark " + "A real answer, long enough to be one and not a note beside a call. A real answer, long enough to be one and not a note beside a call. A real answer, long enough to be one and not a note beside a call. A real answer, long enough to be one and not a note beside a call. A real answer, long enough to be one and not a note beside a call." },
    ],
  };
  // A turn renders as the segments the chat shows: two text parts here, with the
  // text written before the tool call in a part of its own rather than in a fold.
  const parts = splitTurnSegments([message], 0, 1)
    .filter((segment) => segment.kind === "answer")
    .flatMap((segment) => segment.parts);
  assert.deepEqual(parts.map((part) => [part.start, part.end]), [[2, 3], [4, 6]]);

  for (const part of parts) {
    const content = message.content.slice(part.start, part.end);
    for (const index of [2, 4, 5]) {
      const searchBlock = message.content[index];
      const html = renderMessage({ ...message, content }, { searchBlock });
      const owned = index >= part.start && index < part.end;
      assert.equal((html.match(/data-search-target="true"/g) ?? []).length, owned ? 1 : 0);
      if (owned) {
        assert.match(html, new RegExp(`data-search-target="true">(?:(?!data-message-text)[\\s\\S])*${searchBlock.text}`));
      }
    }
  }
});
test("an empty turn renders nothing, streaming or not", () => {
  // pi opens an assistant entry before the model writes anything (a turn Stop
  // started again from a restored custom message), and the wrapper used to stay:
  // a 16px box around an empty 8px-gapped column, one per empty entry.
  const message = { role: "assistant", provider: "anthropic", model: "claude-test", content: [] };
  assert.equal(renderMessage(message, { isStreaming: true }), "");
  assert.equal(renderMessage(message), "");
  // A turn with something to report still renders, empty content or not (a
  // provider error is held back while the run is still live).
  const failed = { ...message, errorMessage: "upstream exploded", stopReason: "error" };
  assert.match(renderMessage(failed), /upstream exploded/);
});

test("keeps streamed tool input out of collapsed markup while counting it", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-write-1",
    toolName: "write",
    input: {},
    rawInput: '{"path":"/tmp/file","content":"secret-stream-fragment',
  };
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, { isStreaming: true });

  assert.match(html, /write/);
  assert.match(html, /Generating parameters/);
  assert.doesNotMatch(html, /secret-stream-fragment/);
  assert.equal(getToolCallInputText(block), block.rawInput);
  assert.equal(getTokenEstimateText(block), block.rawInput);
});

test("renders a write as its file text, not as a JSON blob or argument table", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-write-file",
    toolName: "write",
    input: { path: "src/example.ts", content: "first line\nsecond line\n" },
  };
  clearExpandedToolCalls();
  setToolCallExpanded(block.toolCallId, true);
  try {
    const html = renderMessage({
      role: "assistant",
      provider: "anthropic",
      model: "claude-test",
      content: [block],
    });

    // The header names the file; the body is the text alone, as pi's TUI shows it.
    assert.ok(html.includes("src/example.ts"));
    assert.match(html, /first line\nsecond line\n/);
    assert.doesNotMatch(html, /"content":/);
    assert.ok(!html.includes("<table"));
  } finally {
    clearExpandedToolCalls();
  }
});

test("every flat argument gets a row, so an extra one cannot hide", () => {
  const cases = [
    { id: "call-write-mode", input: { path: "notes.md", content: "text", mode: "append"}, expect: "append" },
    { id: "call-write-empty", input: { path: "empty.txt", content: "" }, expect: "(empty)" },
  ];
  for (const { id, input, expect } of cases) {
    const block = { type: "toolCall", toolCallId: id, toolName: "write", input };
    clearExpandedToolCalls();
    setToolCallExpanded(id, true);
    try {
      const html = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [block] });
      assert.ok(textOf(html).includes(expect), id);
      assert.doesNotMatch(html, /"path":/, id);
    } finally {
      clearExpandedToolCalls();
    }
  }
});

test("streaming input shows the rows pi's partial parse has so far, else its raw text", () => {
  const cases = [
    // A multi-line command cut mid-escape: its lines, not `\n` escapes.
    { id: "call-bash-streaming", toolName: "bash", rawInput: "{\"command\":\"cd /tmp\\nls -l\\", rows: ["command", "cd /tmp\nls -l"] },
    { id: "call-bash-timeout", toolName: "bash", rawInput: "{\"command\":\"sleep 5\",\"timeout\":3", rows: ["timeout", "3"] },
    // Nothing parsed yet, or a nested argument begun: the raw text, as before.
    { id: "call-bash-empty", toolName: "bash", rawInput: "{\"comm", rows: null },
    { id: "call-edit-streaming", toolName: "edit", rawInput: "{\"path\":\"a.ts\",\"edits\":[{\"oldText\":\"x", rows: null },
  ];
  for (const { id, toolName, rawInput, rows } of cases) {
    const block = { type: "toolCall", toolCallId: id, toolName, input: {}, rawInput };
    clearExpandedToolCalls();
    setToolCallExpanded(id, true);
    try {
      const html = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [block] });
      if (rows) {
        assert.ok(html.includes("<table"), id);
        for (const text of rows) assert.ok(textOf(html).includes(text), id);
      } else {
        assert.ok(!html.includes("<table"), id);
        assert.ok(textOf(html).includes(getToolCallInputText(block)), id);
      }
    } finally {
      clearExpandedToolCalls();
    }
  }
});

test("a nested argument keeps the JSON body: a row cannot hold a subtree", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-mcp-nested",
    toolName: "mcp__issues__search",
    input: { query: "open bugs", filter: { labels: ["bug"], assignee: "me" }, limit: 10 },
  };
  clearExpandedToolCalls();
  setToolCallExpanded(block.toolCallId, true);
  try {
    const html = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [block] });
    assert.ok(!html.includes("<table"));
    assert.ok(textOf(html).includes('"filter"'));
    assert.ok(textOf(html).includes('"labels"'));
  } finally {
    clearExpandedToolCalls();
  }
});

test("an edit call shows no table: its arguments are a list of patches", () => {
  const input = {
    path: "src/app/page.tsx",
    edits: [{ oldText: "const a = 1", newText: "const a = 2" }],
  };
  const block = { type: "toolCall", toolCallId: "call-edit-nested", toolName: "edit", input };
  clearExpandedToolCalls();
  setToolCallExpanded(block.toolCallId, true);
  try {
    const html = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [block] });
    assert.ok(!html.includes("<table"));
  } finally {
    clearExpandedToolCalls();
  }
});

test("a shell card keeps the highlighted command in place of a table", () => {
  // Flat arguments would table, but this card's own view is the command itself.
  const block = {
    type: "toolCall",
    toolCallId: "call-bash-flat-args",
    toolName: "bash",
    input: { command: "bun test", timeout: 120, run_in_background: false },
  };
  clearExpandedToolCalls();
  setToolCallExpanded(block.toolCallId, true);
  try {
    const html = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [block] });
    assert.ok(!html.includes("<table"));
    assert.ok(textOf(html).includes("bun test"));
  } finally {
    clearExpandedToolCalls();
  }
});

test("a pending edit previews its edits as a diff until the result's diff replaces it (#1625)", (t) => {
  const block = {
    type: "toolCall",
    toolCallId: "call-edit-pending",
    toolName: "edit",
    input: { path: "src/a.ts", edits: [{ oldText: "const keep = 0;\nconst a = 1;", newText: "const keep = 0;\nconst a = 2;" }] },
  };
  setToolCallExpanded(block.toolCallId, true);
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const message = { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] };

  const pending = textOf(renderMessage(message, { toolResults: new Map() }));
  assert.ok(pending.includes("const a = 1;"));
  assert.ok(pending.includes("const a = 2;"));
  assert.ok(pending.includes("const keep = 0;"));
  assert.ok(!pending.includes('"edits"'), "the diff, not the input JSON");

  const result = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    toolName: "edit",
    content: [{ type: "text", text: "Successfully replaced 1 block(s) in src/a.ts." }],
    details: { diff: "", patch: "--- src/a.ts\n+++ src/a.ts\n@@ -7,1 +7,1 @@\n-const a = 1;\n+const a = 3;\n" },
    isError: false,
  };
  const done = textOf(renderMessage(message, { toolResults: new Map([[block.toolCallId, result]]) }));
  assert.ok(done.includes("const a = 3;"));
  assert.ok(!done.includes("const a = 2;"), "the preview is gone once the result arrives");

  const failed = { ...result, content: [{ type: "text", text: "Could not find the exact text" }], details: undefined, isError: true };
  const error = textOf(renderMessage(message, { toolResults: new Map([[block.toolCallId, failed]]) }));
  assert.ok(error.includes("Could not find the exact text"));
  assert.match(error, /Failed.*No exact match/);
  assert.ok(!error.includes("const a = 2;"));
});

test("a tool card stays neutral until its call has a final result, as pi's TUI pending box (#2062)", () => {
  const block = { type: "toolCall", toolCallId: "call-bash-state", toolName: "bash", input: { command: "sleep 5" } };
  const message = { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] };
  const stateOf = (props) => renderMessage(message, props).match(/data-tool-state="(\w+)"/)?.[1];
  const output = (isError) => ({ role: "toolResult", toolCallId: block.toolCallId, toolName: "bash", content: [{ type: "text", text: "out" }], isError });

  assert.equal(stateOf({ toolResults: new Map() }), "pending", "no result yet");
  // A shell's live output arrives as a partial result while its clock still ticks.
  assert.equal(stateOf({ toolResults: new Map([[block.toolCallId, output(false)]]), toolClocks: new Map([[block.toolCallId, { startedAt: 0 }]]) }), "pending");
  assert.equal(stateOf({ toolResults: new Map([[block.toolCallId, output(false)]]), toolClocks: new Map([[block.toolCallId, { durationMs: 5000 }]]) }), "done");
  assert.equal(stateOf({ toolResults: new Map([[block.toolCallId, output(false)]]) }), "done");
  assert.equal(stateOf({ toolResults: new Map([[block.toolCallId, output(true)]]) }), "error");
  // pi runs none of an aborted message's calls: no result will come, so it is not "running".
  assert.equal(stateOf({ toolResults: new Map(), message: { ...message, stopReason: "aborted", errorMessage: "stop" } }), "done");
});

test("an edit in an aborted or failed message gets no preview: pi never runs it", (t) => {
  for (const stopReason of ["aborted", "error"]) {
    const block = {
      type: "toolCall",
      toolCallId: `call-edit-${stopReason}`,
      toolName: "edit",
      input: { path: "src/a.ts", edits: [{ oldText: "const a = 1;", newText: "const a = 2;" }] },
    };
    setToolCallExpanded(block.toolCallId, true);
    t.after(() => setToolCallExpanded(block.toolCallId, false));
    const message = { role: "assistant", provider: "anthropic", model: "claude-test", content: [block], stopReason, errorMessage: "boom" };
    const html = textOf(renderMessage(message, { toolResults: new Map() }));
    assert.ok(!html.includes("const a = 2;"), stopReason);
    assert.ok(!html.includes("const a = 1;"), stopReason);
  }
});

test("a pending edit with no edits to preview shows its input instead of nothing", (t) => {
  const block = { type: "toolCall", toolCallId: "call-edit-other", toolName: "str_replace_editor", input: { path: "f", old_str: "a", new_str: "b" } };
  setToolCallExpanded(block.toolCallId, true);
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const html = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [block] }, { toolResults: new Map() });
  assert.ok(textOf(html).includes("old_str"));
});

test("a read, a subagent and a flat MCP call show one row per argument", (t) => {
  const cases = [
    { id: "call-read-rows", toolName: "read", input: { path: "lib/tool-fields.ts", offset: 120, limit: 80 }, expect: [">path</td>", "lib/tool-fields.ts", ">120</td>"] },
    { id: "call-agent-rows", toolName: "Agent", input: { subagent_type: "Explore", prompt: "Find the parser" }, expect: [">subagent_type</td>", "Find the parser"] },
    { id: "call-mcp-flat-rows", toolName: "mcp__issues__search", input: { query: "open bugs", limit: 10 }, expect: [">query</td>", "open bugs", ">10</td>"] },
  ];
  for (const { id, toolName, input, expect } of cases) {
    const block = { type: "toolCall", toolCallId: id, toolName, input };
    setToolCallExpanded(id, true);
    t.after(() => setToolCallExpanded(id, false));
    const html = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [block] });
    assert.ok(html.includes("<table"), id);
    for (const needle of expect) assert.ok(html.includes(needle), `${id}: ${needle}`);
  }
});

test("a long or multi-line value stays inside the card", (t) => {
  const content = Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\n");
  const block = {
    type: "toolCall",
    toolCallId: "call-agent-long",
    toolName: "Agent",
    input: { subagent_type: "a".repeat(200), prompt: content },
  };
  setToolCallExpanded(block.toolCallId, true);
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const html = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [block] });
  // A single-line value wraps in its cell; a value with lines of its own scrolls in a block.
  assert.ok(html.includes("<table"));
  assert.match(html, /overflow-wrap:anywhere/);
  // The card keeps its own compact size rather than the chat's (README: the card's own size).
  assert.match(html, /font-size:12px/);
  assert.match(html, /max-height:260px/);
  assert.match(html, /overflow:auto/);
  assert.ok(textOf(html).includes("line 39"));
});

test("renders subagents as standard tool calls with only an extra side-panel button", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-agent-1",
    toolName: "Agent",
    input: {
      subagent_type: "Explore",
      prompt: "Find the parser",
      description: "Find parser",
    },
  };
  const result = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [{ type: "text", text: "Parser is in lib/parser.ts" }],
    details: {
      kind: "pi-web-subagent",
      sessionId: "child-session",
      profile: "Explore",
      description: "Find parser",
      status: "completed",
      runInBackground: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  };
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, {
    toolResults: new Map([[block.toolCallId, result]]),
    onOpenSubagent() {},
  });

  assert.match(html, /border:1px solid rgba\(34,197,94,0\.25\)/);
  assert.match(html, />Agent</);
  assert.match(html, />Explore</);
  assert.match(html, /aria-label="View sub-agent work in side panel"/);
  assert.doesNotMatch(html, />completed</);
  assert.doesNotMatch(html, />Find parser</);

  const ordinaryHtml = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [{ ...block, toolCallId: "call-extension-1", toolName: "extension_tool" }],
  }, {
    toolResults: new Map(),
    onOpenSubagent() {},
  });
  assert.doesNotMatch(ordinaryHtml, /View sub-agent work in side panel/);
});

test("renders a subagent's report as Markdown, and another tool's result verbatim", (t) => {
  // The child writes its report to be read: headings, lists and code fences are
  // Markdown, and a card that prints their markup hides what the run produced.
  const block = { type: "toolCall", toolCallId: "call-agent-markdown", toolName: "Agent", input: { subagent_type: "Explore", prompt: "Find the parser" } };
  const report = "Subagent child-session completed.\n\n## Findings\n\n- parser is in `lib/parser.ts`";
  const subagentResult = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [{ type: "text", text: report }],
    details: {
      kind: "pi-web-subagent",
      sessionId: "child-session",
      profile: "Explore",
      description: "Find parser",
      status: "completed",
      runInBackground: false,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  };
  setToolCallExpanded(block.toolCallId, true);
  t.after(() => clearExpandedToolCalls());
  const html = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [block] }, {
    toolResults: new Map([[block.toolCallId, subagentResult]]),
    onOpenSubagent() {},
  });
  assert.match(html, /class="[^"]*markdown-tool-result/);
  assert.match(html, /<h2>Findings<\/h2>/);
  assert.match(html, /<li>parser is in <code[^>]*>lib\/parser\.ts<\/code><\/li>/);
  assert.doesNotMatch(html, /## Findings/);

  // Every other tool's result is raw output and stays that way: a grep hit holding
  // `*` or `_` must not turn into emphasis.
  const bashBlock = { type: "toolCall", toolCallId: "call-bash-raw", toolName: "bash", input: { command: "grep -n x a.txt" } };
  setToolCallExpanded(bashBlock.toolCallId, true);
  const rawHtml = renderMessage({ role: "assistant", provider: "anthropic", model: "claude-test", content: [bashBlock] }, {
    toolResults: new Map([[bashBlock.toolCallId, {
      role: "toolResult",
      toolCallId: bashBlock.toolCallId,
      toolName: "bash",
      content: [{ type: "text", text: "## not a heading\n- not a list" }],
    }]]),
  });
  assert.doesNotMatch(rawHtml, /markdown-tool-result/);
  assert.match(rawHtml, /## not a heading/);
});

test("a tool card shows the run time pi recorded, else the timestamps' difference, never a tiny one", () => {
  const block = { type: "toolCall", toolCallId: "call-duration-1", toolName: "bash", arguments: { command: "make" } };
  const message = { role: "assistant", provider: "anthropic", model: "claude-test", content: [block], timestamp: 1_000_000, durationMs: 4_000 };
  const header = (result) => renderMessage(message, { toolResults: new Map([[block.toolCallId, result]]) });
  const result = { role: "toolResult", toolCallId: block.toolCallId, toolName: "bash", content: [], isError: false };
  // pi 1.1 records the execution itself; the timestamps would count the model's 4 s of generation too.
  assert.match(header({ ...result, timestamp: 1_006_400, durationMs: 2_400 }), />2\.4s</);
  // A result saved before pi recorded durations falls back to the timestamps.
  assert.match(header({ ...result, timestamp: 1_006_400 }), />6\.4s</);
  assert.doesNotMatch(header({ ...result, timestamp: 1_006_400, durationMs: 40 }), />\d+\.\ds</);

  assert.equal(formatToolDuration(400), "0.4s");
  assert.equal(formatToolDuration(59_940), "59.9s");
  assert.equal(formatToolDuration(185_000), "3m 5s");
  assert.equal(formatToolDuration(3_725_000), "1h 2m 5s");
});

const COMPLETE_SKILL_EXPANSION = `<skill name="review" location="/skills/review/SKILL.md">
References are relative to /skills/review.

Review the supplied files.
</skill>

src/main.ts`;

test("a reply's usage line reads like pi's TUI footer", () => {
  const usage = { input: 1_234, output: 567, cacheRead: 85_312, cacheWrite: 12, cost: { total: 0.00362 } };
  const html = renderMessage(
    { role: "assistant", provider: "anthropic", model: "claude-test", content: [{ type: "text", text: "Done." }], stopReason: "stop", usage },
  );
  // The arrows are drawn as SVG; their characters stay as font-size 0 text, so a
  // copied selection reads like the footer. The turn's time is the footer's own.
  assert.equal(html.match(/[↑↓]<\/span><svg[^>]*aria-hidden="true"/g)?.length, 2);
  const text = html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<span style="font-size:0">([^<]*)<\/span>/g, "$1");
  // Each count is its own span; the spaces between them stay in the text.
  assert.match(text, /<span>↑1\.2k<\/span> <span>↓567<\/span> <span>R85k<\/span> <span>W12<\/span> <span>\$0\.0036<\/span>/);
  // Zero counts are left out, as in the footer.
  const bare = renderMessage({
    role: "assistant", provider: "anthropic", model: "claude-test", content: [{ type: "text", text: "Done." }], stopReason: "stop",
    usage: { input: 12_000_000, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
  });
  assert.match(bare.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<span style="font-size:0">([^<]*)<\/span>/g, "$1"), /<span>↑12M<\/span><\/div>/);
});

test("renders a provider error when the assistant message has no content", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [],
    stopReason: "error",
    errorMessage: "OpenAI API error (403): <html>request forbidden</html>",
  });

  assert.match(html, /role="alert"/);
  assert.match(html, /Error: OpenAI API error \(403\)/);
  assert.match(html, /&lt;html&gt;request forbidden&lt;\/html&gt;/);
});

test("renders a truncation notice for stopReason length", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [{ type: "thinking", thinking: "Long reasoning chain" }],
    stopReason: "length",
  });

  assert.match(html, /role="alert"/);
  assert.match(html, /output limit was reached before an answer/i);
  assert.doesNotMatch(html, /follow-up/i);
});

test("keeps the follow-up hint when a truncated response already has text", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [{ type: "text", text: "Partial answer" }],
    stopReason: "length",
  });

  assert.match(html, /Partial answer/);
  assert.match(html, /follow-up/i);
  assert.doesNotMatch(html, /Compact context/);
});

test("offers compaction on an unanswered truncation and keeps its error with the reply", async () => {
  const { AssistantNotice } = await jiti.import("@/components/MessageView");
  let compacted = 0;
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(AssistantNotice, {
      message: { role: "assistant", provider: "anthropic", model: "claude-test", content: [], stopReason: "length" },
      onCompact: () => { compacted += 1; },
      compactError: "Summarization failed: generation hit the token cap",
    })));

  assert.match(html, /Compact context/);
  assert.match(html, /generation hit the token cap/);
  // Static markup cannot fire the click handler; the wiring is what is pinned.
  assert.equal(compacted, 0);
});

test("a part of a turn shows no failure notice, because the turn shows it once", async () => {
  // ChatWindow renders the notice at the turn's end, below a folded group. A part
  // that printed its own would put it back where the fold hides it (#906).
  const message = {
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [{ type: "toolCall", toolCallId: "call-notice", toolName: "read", input: { path: "a.ts" } }],
    stopReason: "error",
    errorMessage: "429: rate limited",
  };
  assert.doesNotMatch(renderMessage(message, { isTurnPart: true }), /rate limited/);
  assert.match(renderMessage(message), /rate limited/);

  const { AssistantNotice } = await jiti.import("@/components/MessageView");
  assert.equal(
    renderToStaticMarkup(React.createElement(I18nProvider, null,
      React.createElement(AssistantNotice, { message: { ...message, stopReason: "stop" } }))),
    "");
  });
test("a reply that thought its whole output away with room in the window is not told to compact", () => {
  // The numbers of #2530, then the same session's next turn, which pi had clamped.
  const render = (usage, contextWindow, props = { onCompact: () => {} }) => renderMessage({
    role: "assistant",
    provider: "vllm",
    model: "reasoner",
    content: [{ type: "thinking", thinking: "Loop" }],
    stopReason: "length",
    usage: { cacheRead: 0, cacheWrite: 0, cost: {}, ...usage },
  }, props, contextWindow);

  const roomy = render({ input: 236_000, output: 384_000, reasoning: 384_000 }, 1_000_000);
  assert.match(roomy, /lower the thinking level/i);
  assert.doesNotMatch(roomy, /compact/i);
  // An older turn has no button; its notice says the same.
  assert.equal(render({ input: 236_000, output: 384_000, reasoning: 384_000 }, 1_000_000, {}), roomy);

  const full = render({ input: 650_000, output: 298_352, reasoning: 298_352 }, 1_000_000);
  assert.match(full, /nearly full context/i);
  assert.match(full, /Compact context/);

  // No runtime yet, so no window to compare with.
  assert.match(render({ input: 236_000, output: 384_000, reasoning: 384_000 }), /Compact context/);
});

test("the Compact context button does not hand its click event to the compaction", () => {
  // onClick={onCompact} passed the React click event as the compaction's
  // instructions. The event is not JSON-serializable, so the POST failed with
  // "Converting circular structure to JSON" and nothing was compacted.
  const source = ts.createSourceFile("MessageView.tsx", readFileSync(new URL("./MessageView.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const buttons = [];
  (function visit(node) {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === "button"
      && node.getText(source).includes("chat.compactContext")) {
      buttons.push(node);
    }
    ts.forEachChild(node, visit);
  })(source);
  assert.equal(buttons.length, 1, "the truncation notice keeps one Compact context button");
  const onClick = buttons[0].openingElement.attributes.properties
    .filter(ts.isJsxAttribute)
    .find((attribute) => attribute.name.getText(source) === "onClick");
  assert.ok(
    onClick?.initializer && ts.isJsxExpression(onClick.initializer)
      && onClick.initializer.expression && ts.isArrowFunction(onClick.initializer.expression),
    "the Compact context button must call the compaction without its click event",
  );
});

test("renders partial assistant content before the provider error", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [{ type: "text", text: "Partial response" }],
    stopReason: "error",
    errorMessage: "Connection closed",
  });

  assert.match(html, /Partial response/);
  assert.match(html, /Error: Connection closed/);
});

test("a stopped reply says Stopped, never the abort error its provider's client threw", () => {
  for (const errorMessage of ["Request aborted", "This operation was aborted", "OpenAI Responses stream ended before a terminal response event"]) {
    const html = renderMessage({
      role: "assistant",
      provider: "openai",
      model: "gpt-test",
      content: [{ type: "text", text: "Partial response" }],
      stopReason: "aborted",
      errorMessage,
    });
    assert.match(html, /Partial response/);
    assert.match(html, />Stopped</);
    assert.ok(!html.includes(errorMessage), errorMessage);
  }

  // Stopped while it streamed a tool call's arguments: the call never ran, so
  // its card has no result, and the line under it says why.
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [
      { type: "text", text: "Writing the file." },
      { type: "toolCall", toolCallId: "call-stopped-write", toolName: "write", input: { path: "a.txt" } },
    ],
    stopReason: "aborted",
    errorMessage: "This operation was aborted",
  }, { toolResults: new Map() });
  assert.ok(html.indexOf(">Stopped<") > html.indexOf("a.txt"));
});

test("a stopped reply's mark leads its usage line instead of a line of its own", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [{ type: "text", text: "Partial response" }],
    stopReason: "aborted",
    errorMessage: "This operation was aborted",
    usage: { input: 1200, output: 34, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
  }, { turnDurationMs: 12_000 });
  assert.match(html, /<span>Stopped<\/span> <span>·<\/span> <span><span[^>]*>↑<\/span>/);
  assert.equal(html.split(">Stopped<").length, 2);
});

test("marks persisted assistant messages with their source entry", () => {
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [{ type: "text", text: "Select this response" }],
  }, { entryId: "assistant-entry" });

  assert.match(html, /data-message-role="assistant"/);
  assert.match(html, /data-entry-id="assistant-entry"/);
});

test("renders a complete SDK skill expansion as a collapsed skill block, as pi's TUI does", () => {
  const html = renderMessage({
    role: "user",
    content: COMPLETE_SKILL_EXPANSION,
  });

  assert.match(html, /Skill: /);
  assert.match(html, />review</);
  assert.match(html, /<p>src\/main\.ts<\/p>/);
  assert.match(html.split('class="message-user-footer"')[0], /aria-expanded="false"/);
  assert.doesNotMatch(html, /Review the supplied files/);
  assert.doesNotMatch(html, /&lt;skill/);
});

test("a session quoted in a skill's arguments shows as its own block", () => {
  const html = renderMessage({
    role: "user",
    content: COMPLETE_SKILL_EXPANSION.replace(
      "src/main.ts",
      'src/main.ts\n\n<session-reference title="甲" id="01a1d03f-83b1-7311-b88e-4fa7a73ace2f" path="/x.jsonl" messages="2">\nUser: hi\n</session-reference>',
    ),
  });

  assert.match(html, /<p>src\/main\.ts<\/p>/);
  assert.match(html, />甲</);
  assert.equal(html.split('class="message-user-footer"')[0].match(/aria-expanded="false"/g)?.length, 2);
  assert.doesNotMatch(html, /session-reference/);
  assert.doesNotMatch(html, /User: hi/);
});

test("does not collapse incomplete skill-looking user text", () => {
  const html = renderMessage({
    role: "user",
    content: '<skill name="review" location="/skills/review/SKILL.md">\nordinary user text',
  });

  assert.match(html, /ordinary user text/);
  assert.doesNotMatch(html.split('class="message-user-footer"')[0], /aria-expanded/);
});

test("shows every line of pasted plain text in a user message (#680)", () => {
  const lines = [
    "第1题（看门狗）",
    "嵌入式系统中，看门狗（WatchDog）的基本工作原理是（ ）",
    "A. 监控系统温度，过热时自动降频",
    "B. 计数器自动计数，程序定期将其重置；若程序跑飞计数器溢出，则系统复位重启",
  ];
  const expected = `<p>${lines.join("<br/>")}</p>`;

  for (const lineEnding of ["\n", "\r\n", "\r"]) {
    const html = renderMessage({ role: "user", content: lines.join(lineEnding) });
    assert.ok(html.includes(expected), JSON.stringify(lineEnding));
    assert.doesNotMatch(html, /\r/);
  }

  const listHtml = renderMessage({
    role: "user",
    content: [{ type: "text", text: "1. 看门狗的原理是（ ）\nA. 监控温度\nB. 计数器" }],
  });
  assert.match(listHtml, /<li>看门狗的原理是（ ）<br\/>A\. 监控温度<br\/>B\. 计数器<\/li>/);
});

test("keeps assistant soft line breaks as Markdown paragraphs", () => {
  const html = renderMessage({ role: "assistant", content: [{ type: "text", text: "one\ntwo" }] });

  assert.match(html, /<p>one\ntwo<\/p>/);
  assert.doesNotMatch(html, /<br/);
});

test("renders lone carriage returns in a skill's arguments as line breaks", () => {
  const html = renderMessage({
    role: "user",
    content: COMPLETE_SKILL_EXPANSION.replace("src/main.ts", "src/main.ts\rsrc/app.ts"),
  });

  assert.match(html, /src\/main\.ts<br\/>src\/app\.ts/);
  assert.doesNotMatch(html, /\r/);
});

test("keeps attached images when restoring a compact command for editing", () => {
  const image = {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "QUJDRA==" },
  };
  const restored = replaceUserMessageText({
    role: "user",
    content: [{ type: "text", text: COMPLETE_SKILL_EXPANSION }, image],
  }, "/skill:review src/main.ts");

  assert.deepEqual(restored.content, [
    { type: "text", text: "/skill:review src/main.ts" },
    image,
  ]);
});

test("renders user-message images as buttons that open a larger preview", () => {
  const html = renderMessage({
    role: "user",
    content: [
      { type: "text", text: "inspect this" },
      { type: "image", data: "YWJj", mimeType: "image/png" },
    ],
    timestamp: Date.now(),
  });

  assert.match(html, /<button[^>]+aria-label="Preview image"[^>]*>/);
  assert.match(html, /<img[^>]+src="data:image\/png;base64,YWJj"/);
});

test("marks apply_patch returned failures as errors even when isError is unset", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-patch-1",
    toolName: "apply_patch",
    input: {
      input: "*** Begin Patch\n*** Update File: src/a.ts\n-old\n+new\n*** End Patch",
    },
  };
  const failed = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [{ type: "text", text: "apply_patch failed.\nRecovery: MUST read src/a.ts before retrying." }],
    details: {
      result: { appliedFiles: [], failures: [{ filePath: "src/a.ts", message: "context mismatch" }] },
    },
  };
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [block],
  }, { toolResults: new Map([[block.toolCallId, failed]]) });

  assert.match(html, /data-tool-state="error"/);
  assert.match(html, />apply_patch</);
  assert.match(html, /class="tool-status is-failure"[^>]*>[\s\S]*?Failed<\/span>/);
});

test("labels the missing old side of a file an apply_patch adds", () => {
  const block = {
    type: "toolCall",
    toolCallId: "call-patch-2",
    toolName: "apply_patch",
    input: {
      input: "*** Begin Patch\n*** Add File: src/new.ts\n+fresh\n*** Update File: src/kept.ts\n-old\n+new\n*** End Patch",
    },
  };
  clearExpandedToolCalls();
  setToolCallExpanded(block.toolCallId, true);
  try {
    const html = renderMessage({
      role: "assistant",
      provider: "openai",
      model: "gpt-test",
      content: [block],
    });

    assert.match(html, /title="New file"/);
    assert.match(html, /title="src\/new\.ts"/);
    assert.equal(html.split('title="src/kept.ts"').length - 1, 2, "the updated file names both columns");
    assert.doesNotMatch(html, /title="Before"|title="After"/);
  } finally {
    clearExpandedToolCalls();
  }
});

test("collapses a displayed custom message from its header alone", () => {
  const custom = (props) => renderMessage({
    role: "custom",
    customType: "extension",
    display: true,
    timestamp: Date.now(),
    ...props,
  });
  // The header is the card's first button and the only one holding the title.
  const header = (html) => html.slice(0, html.indexOf("</button>"));

  // The header is the toggle, so a message with no `details` can collapse too.
  const shown = custom({ content: [{ type: "text", text: "a message with no details" }] });
  assert.match(header(shown), /aria-expanded="true"/);
  assert.match(header(shown), />extension</);
  // The footer is for details only; it is not a second way to collapse.
  assert.doesNotMatch(shown, /Show details|Hide details/);

  // It starts expanded, as pi's TUI draws a displayed custom message in full.
  assert.match(shown, /a message with no details/);
  // A message with no text (images only) can collapse too.
  assert.match(header(custom({ content: [] })), /aria-expanded="true"/);

  // A message that does carry details keeps that button, for its details.
  assert.match(
    custom({ content: [{ type: "text", text: "a message with details" }], details: { files: ["a.ts"] } }),
    /Show details/,
  );
});

test("shows the applied diff in two columns only when the tool call is expanded", (t) => {
  const block = {
    type: "toolCall",
    toolCallId: "call-edit-1",
    toolName: "edit",
    input: { path: "/tmp/file.txt", edits: [{ oldText: "two", newText: "TWO" }] },
  };
  const result = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [{ type: "text", text: "ok" }],
    details: {
      patch: [
        "--- /tmp/file.txt",
        "+++ /tmp/file.txt",
        "@@ -1,2 +1,2 @@",
        " one",
        "-two",
        "+TWO",
      ].join("\n"),
    },
  };
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const render = () => renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, { toolResults: new Map([[block.toolCallId, result]]) });

  const collapsed = render();
  assert.match(collapsed, /file\.txt/);
  assert.doesNotMatch(collapsed, />two<|>TWO</);

  setToolCallExpanded(block.toolCallId, true);
  const html = render();
  // The diff stands in for the input, which is the same change.
  assert.doesNotMatch(html, /oldText/);
  assert.match(html, /var\(--danger\)/);
  assert.match(html, /var\(--success\)/);
  assert.match(html, />two</);
  assert.match(html, />TWO</);
});

test("renders custom-message images as buttons that open a larger preview", () => {
  const html = renderMessage({
    role: "custom",
    customType: "extension",
    content: [{ type: "image", data: "YWJj", mimeType: "image/png" }],
    timestamp: Date.now(),
  });

  assert.match(html, /<button[^>]+aria-label="Preview image"[^>]*>/);
  assert.match(html, /<img[^>]+src="data:image\/png;base64,YWJj"/);
});

test("shows tool-result images only when the tool call is expanded", (t) => {
  const block = {
    type: "toolCall",
    toolCallId: "call-shot-1",
    toolName: "page_screenshot",
    input: { tabId: 7 },
  };
  const result = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [
      { type: "text", text: "captured-1280x720" },
      { type: "image", data: "YWJj", mimeType: "image/png" },
    ],
  };
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const render = () => renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, { toolResults: new Map([[block.toolCallId, result]]) });

  const collapsed = render();
  assert.match(collapsed, /page_screenshot/);
  assert.doesNotMatch(collapsed, /<img|captured-1280x720/);

  setToolCallExpanded(block.toolCallId, true);
  const html = render();
  assert.match(html, /<button[^>]+aria-label="Preview image"[^>]*>/);
  assert.match(html, /<img[^>]+src="data:image\/png;base64,YWJj"/);
  assert.match(html, /captured-1280x720/);
});

test("user and tool-result images load lazily and decode off the main thread", (t) => {
  const userHtml = renderMessage({
    role: "user",
    content: [
      { type: "text", text: "inspect this" },
      { type: "image", data: "YWJj", mimeType: "image/png" },
    ],
    timestamp: Date.now(),
  });
  assert.match(userHtml, /<img[^>]+loading="lazy"/);
  assert.match(userHtml, /<img[^>]+decoding="async"/);

  const block = { type: "toolCall", toolCallId: "call-img-lazy", toolName: "page_screenshot", input: {} };
  const result = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [{ type: "image", data: "YWJj", mimeType: "image/png" }],
  };
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  setToolCallExpanded(block.toolCallId, true);
  const toolHtml = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, { toolResults: new Map([[block.toolCallId, result]]) });
  assert.match(toolHtml, /<img[^>]+loading="lazy"/);
  assert.match(toolHtml, /<img[^>]+decoding="async"/);
});

test("uses the unanswered truncation notice for an empty length reply", () => {
  // A nearly full context can clamp the output so far that nothing, not even
  // thinking, comes back; the notice must not blame thinking alone.
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [],
    stopReason: "length",
  });

  assert.match(html, /output limit was reached before an answer/i);
  assert.match(html, /nearly full context/i);
  assert.doesNotMatch(html, /follow-up/i);
});

function textOf(html) {
  return html.replace(/<[^>]+>/g, "").replace(/&quot;/g, "\"").replace(/&amp;/g, "&").replace(/&#x27;/g, "'");
}

/**
 * A card's frame reads the page's theme while it renders, so the two globals it reads are
 * stood in for the length of the render and taken back afterwards; nothing is fetched (the
 * module arrives in an effect).
 */
function withCardHost(renderCard) {
  const restore = new Map();
  const stub = (name, value) => {
    restore.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  };
  stub("document", { documentElement: { style: {} } });
  stub("getComputedStyle", () => ({ getPropertyValue: () => "", colorScheme: "light" }));
  try {
    return renderCard();
  } finally {
    for (const [name, descriptor] of restore) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

function codemodeCall(toolCallId, code) {
  return { type: "toolCall", toolCallId, toolName: "codemode", input: { code } };
}

function renderCodemode(block, result) {
  return renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, { toolResults: new Map(result ? [[block.toolCallId, result]] : []) });
}

const CODEMODE_SCRIPT = "// @options: {\"timeoutMs\": 5000}\nconst files = await tools.ls({ path: \".\" });\nreturn files.length;";

test("collapses a codemode call to its first script line and call count", (t) => {
  const block = codemodeCall("call-codemode-collapsed", CODEMODE_SCRIPT);
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const html = renderCodemode(block, {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [{ type: "text", text: "Script completed\nWall time 0.1 seconds\nOutput:\n" }, { type: "text", text: "3" }],
    details: {
      calls: [
        { id: "call-codemode-collapsed/1", name: "ls", args: "{\"path\":\".\"}", status: "ok", durationMs: 4 },
        { id: "call-codemode-collapsed/2", name: "read", args: "{\"path\":\"a\"}", status: "ok", durationMs: 2 },
      ],
    },
  });
  const text = textOf(html);
  assert.match(text, /codemode/);
  assert.match(text, /const files = await tools\.ls\(\{ path: "\." \}\);/);
  assert.match(text, /2 calls/);
  assert.doesNotMatch(text, /@options/);
  assert.doesNotMatch(text, /"code"/);
  assert.doesNotMatch(text, /Tool calls/);
});

test("expands a codemode call into its script, its calls, and the output without the header", (t) => {
  const block = codemodeCall("call-codemode-expanded", CODEMODE_SCRIPT);
  setToolCallExpanded(block.toolCallId, true);
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const calls = Array.from({ length: 23 }, (_, index) => ({
    id: `call-codemode-expanded/${index + 1}`,
    name: index === 22 ? "bash" : "read",
    args: `{"path":"file-${index + 1}"}`,
    status: index === 22 ? "error" : "ok",
    durationMs: 1500,
    ...(index === 22 ? { error: "exit code 2" } : {}),
  }));
  calls.push(
    { id: "call-codemode-expanded/24", name: "models.classify", args: "", status: "ok", cost: 0.004 },
    { id: "call-codemode-expanded/25", name: "models.classify", args: "", status: "ok", cost: 0.006 },
  );
  const html = renderCodemode(block, {
    role: "toolResult",
    toolCallId: block.toolCallId,
    isError: true,
    content: [
      { type: "text", text: "Script failed\nWall time 4.2 seconds\nOutput:\n" },
      { type: "text", text: "Script error:\nError: exit code 2" },
    ],
    details: { calls },
  });
  const text = textOf(html);

  // The script sits in the plain box any tool's input uses, not a highlighted code block.
  assert.doesNotMatch(html, /markdown-code-block/);
  assert.equal(textOf(html.match(/<pre[^>]*>([\s\S]*?)<\/pre>/)[1]), CODEMODE_SCRIPT);
  assert.match(text, /Tool calls/);
  assert.match(text, /Show 5 earlier calls/);
  // The newest 20 of 25 calls are listed; the 5 oldest are folded.
  assert.doesNotMatch(text, /"file-5"/);
  assert.match(text, /"file-6"/);
  assert.match(text, /bash\{"path":"file-23"\}1\.5s/);
  assert.match(text, /exit code 2/);
  assert.match(html, /aria-label="Failed"/);
  assert.match(text, /Model calls: \$0\.01/);
  assert.match(text, /Script error:\nError: exit code 2/);
  assert.doesNotMatch(text, /Wall time/);
  assert.doesNotMatch(text, /"code":/);
});

test("shows a running script's calls without an empty output", (t) => {
  const block = codemodeCall("call-codemode-running", "await tools.read({ path: \"a\" })");
  setToolCallExpanded(block.toolCallId, true);
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const html = renderCodemode(block, {
    role: "toolResult",
    toolCallId: block.toolCallId,
    content: [],
    details: {
      calls: [{ id: "call-codemode-running/201", name: "read", args: "{\"path\":\"a\"}", status: "running" }],
      omittedCalls: 200,
    },
  });
  const text = textOf(html);
  assert.match(text, /201 calls/);
  assert.match(text, /200 earlier calls not shown/);
  assert.match(html, /aria-label="Running"/);
  assert.doesNotMatch(text, /No output/i);
});

test("keeps the generic view for a codemode call whose input is still streaming or has no script", (t) => {
  const streaming = { ...codemodeCall("call-codemode-streaming", ""), input: {}, rawInput: "{\"code\":\"const secret" };
  setToolCallExpanded(streaming.toolCallId, true);
  t.after(() => setToolCallExpanded(streaming.toolCallId, false));
  const streamingText = textOf(renderCodemode(streaming));
  assert.match(streamingText, /Generating parameters/);
  // The script so far, through the partial parse, rather than its JSON.
  assert.match(streamingText, /codeconst secret/);
  assert.doesNotMatch(streamingText, /\{"code"/);
  assert.doesNotMatch(streamingText, /Tool calls/);

  const other = { type: "toolCall", toolCallId: "call-codemode-other", toolName: "codemode", input: { script: "x" } };
  setToolCallExpanded(other.toolCallId, true);
  t.after(() => setToolCallExpanded(other.toolCallId, false));
  // An argument this view does not understand is still an argument: no script box,
  // but the flat row shows it.
  const otherHtml = renderCodemode(other);
  assert.match(otherHtml, /<table/);
  assert.match(otherHtml, />x<\/td>/);
  assert.doesNotMatch(textOf(otherHtml), /"script": "x"/);
});

test("labels an MCP call server/tool and indents a JSON result", (t) => {
  const block = {
    type: "toolCall",
    toolCallId: "call-mcp-1",
    toolName: "mcp__docs_v2__search",
    input: { query: "codemode" },
  };
  setToolCallExpanded(block.toolCallId, true);
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, {
    toolResults: new Map([[block.toolCallId, {
      role: "toolResult",
      toolCallId: block.toolCallId,
      content: [{ type: "text", text: "{\"hits\":[{\"title\":\"Code mode\"}]}" }],
      details: { server: "docs.v2", tool: "search" },
    }]]),
  });
  const text = textOf(html);
  assert.match(text, /docs\.v2\/search/);
  assert.match(html, /title="mcp__docs_v2__search"/);
  assert.match(text, /\{\n {2}"hits": \[\n {4}\{\n {6}"title": "Code mode"/);
});

function shellCommandText(html) {
  const header = html.match(/<span[^>]*class="shell-command"[^>]*>([\s\S]*?)<\/button>/)[1];
  return textOf(header).replace(/Running$/, "");
}

test("a shell card's header is its command, not the tool name", (t) => {
  const block = {
    type: "toolCall",
    toolCallId: "call-bash-1",
    toolName: "bash",
    input: { command: 'git commit -m "fix: $HOME" --amend', timeout: 30 },
  };
  const collapsedHtml = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, { toolResults: new Map() });
  const collapsed = textOf(collapsedHtml);

  // The header leads with the command in its own colours; no `bash` label sits
  // in front of it, on a card of its own or under a merged run's `bash ×N`.
  assert.match(collapsed, /git commit -m "fix: \$HOME" --amend/);
  assert.doesNotMatch(collapsedHtml, /font-weight:600;font-size:11px[^>]*>bash</);
  // Hover and assistive tech get the whole command too.
  assert.match(collapsedHtml, /title="git commit -m &quot;fix: \$HOME&quot; --amend"/);
  assert.match(collapsedHtml, /aria-label="git commit -m &quot;fix: \$HOME&quot; --amend, Running"/);

  setToolCallExpanded(block.toolCallId, true);
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const html = renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, { toolResults: new Map() });

  // Expanded, the command is coloured in place — the tokens themselves, not a
  // code block.
  assert.match(html, /<span class="shell-executable" style="color:var\(--syntax-command\);font-weight:600">git<\/span>/);
  assert.match(html, /<span style="color:var\(--syntax-string\)">&quot;fix: <\/span><span style="color:var\(--syntax-variable\)">\$HOME<\/span><span style="color:var\(--syntax-string\)">&quot;<\/span>/);
  assert.match(html, /<span style="color:var\(--syntax-flag\)">--amend<\/span>/);
  // Expanded: the command itself, not the input JSON, and its timeout kept.
  assert.equal(shellCommandText(html), 'git commit -m "fix: $HOME" --amend (timeout 30s)');
  assert.doesNotMatch(html, /&quot;command&quot;/);
});

test("a multiline shell command unfolds once above its independently copyable output", (t) => {
  const command = "echo first\n  echo second";
  const block = { type: "toolCall", toolCallId: "shell-lines", toolName: "bash", input: { command } };
  const message = { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] };
  const render = (text, isError = false) => renderMessage(message, {
    toolResults: new Map([[block.toolCallId, { role: "toolResult", toolName: "bash", toolCallId: block.toolCallId,
      content: [{ type: "text", text }], isError }]]),
  });
  const collapsed = render("first\nsecond");
  assert.match(collapsed, /aria-expanded="false"/);
  assert.match(collapsed, /class="shell-command"[^>]*white-space:nowrap/);
  assert.match(collapsed, /aria-label="Copy Command"/);
  assert.match(textOf(render("Command exited with code 2", true)), /exit 2/);
  assert.match(textOf(render("Command aborted", true)), /Stopped/);
  const failure = "bun test v1.3.2\nExpected: 4200\nReceived: 5800\n1 fail\n\nCommand exited with code 1";
  for (const output of [failure, "Command exited with code 1", "no matches\r\n\r\nCommand exited with code 1"]) {
    const row = render(output, true);
    assert.match(textOf(row), /exit 1/);
    assert.match(row, /class="tool-status is-failure"><svg/);
    assert.doesNotMatch(row, /Failed|tool-failure-reason|Expected 4200/);
  }
  assert.match(render("unrecognized output", true), /class="tool-status is-failure"/);
  assert.doesNotMatch(render("Command aborted", true), /is-failure|Failed/);

  setToolCallExpanded(block.toolCallId, true);
  t.after(() => clearExpandedToolCalls());
  const failed = render(failure, true);
  assert.match(textOf(failed), /Expected 4200, received 5800/);
  assert.match(failed, /class="tool-failure-value">Received: 5800/);
  assert.ok(textOf(failed).includes(failure));
  const open = render("first\nsecond");
  assert.match(open, /class="shell-command"[^>]*white-space:pre-wrap/);
  assert.equal(textOf(open).split(command).length, 2);
  for (const html of [collapsed, open]) {
    assert.deepEqual([...html.matchAll(/<span class="shell-executable"[^>]*>([^<]+)<\/span>/g)].map(m => m[1]), ["echo", "echo"]);
  }
  assert.deepEqual([...open.matchAll(/<pre[^>]*>([\s\S]*?)<\/pre>/g)].map(m => textOf(m[1])), ["first\nsecond"]);
  assert.deepEqual([...open.matchAll(/aria-label="(Copy [^"]+)"/g)].map(m => m[1]), ["Copy Command", "Copy Output"]);
  assert.match(open, /data-tool-state="done"[^>]*border:1px solid var\(--border\)/);
  assert.match(render("(no output)"), /font-style:italic/);
  assert.doesNotMatch(render("(no output)"), /aria-label="Copy Output"/);
});

test("a local command keeps its exit code and truncated-output links under the log", (t) => {
  setToolCallExpanded("bash-1234", true);
  t.after(() => clearExpandedToolCalls());
  const html = renderMessage({
    role: "bashExecution", command: "bun test", timestamp: 1234, excludeFromContext: true,
    output: "last line", exitCode: 3, truncated: true, fullOutputPath: "/tmp/output.log",
  }, { sessionId: "session" });
  assert.match(textOf(html), /bun testexit 3last lineOutput truncated/);
  assert.match(html, /class="tool-status is-failure"><svg/);
  assert.doesNotMatch(html, /Failed/);
  assert.match(html, /view full output/);
  assert.match(html, /bash-output\?path=%2Ftmp%2Foutput.log&amp;download=1/);
});

test("marks a shell call that asked to run in the background, collapsed and expanded", (t) => {
  // `{command, timeout?, run_in_background?}` is what the tool takes with the
  // background-bash switch on (lib/project-command-env.ts); the card prints the
  // command itself, so the parameter has to be shown or it is simply lost.
  const block = {
    type: "toolCall",
    toolCallId: "call-bash-background",
    toolName: "bash",
    input: { command: "npm run dev", timeout: 60, run_in_background: true },
  };
  const render = () => renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, { toolResults: new Map() });

  const collapsed = textOf(render());
  const markerAt = collapsed.indexOf("(background)");
  assert.notEqual(markerAt, -1, "a collapsed header hints at the background handoff");
  assert.ok(collapsed.indexOf("npm run dev") < markerAt, "the marker follows its command");

  setToolCallExpanded(block.toolCallId, true);
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const html = render();
  assert.equal(
    shellCommandText(html),
    "npm run dev (timeout 60s) (background)",
  );
  // Only the parameter itself marks it: the same command without it, and one
  // that says so with any other value, read as a plain foreground call.
  for (const input of [
    { command: "npm run dev", timeout: 60 },
    { command: "npm run dev", run_in_background: false },
    { command: "npm run dev", run_in_background: "true" },
  ]) {
    const plain = textOf(renderMessage({
      role: "assistant",
      provider: "anthropic",
      model: "claude-test",
      content: [{ ...block, input }],
    }, { toolResults: new Map() }));
    assert.ok(!plain.includes("(background)"), `${JSON.stringify(input)} is not a background call`);
  }
});

test("prints a timeout only where the command gets one", async (t) => {
  // lib/project-command-env.ts forwards a timeout to pi exec only when it is a
  // finite positive number, so anything else runs with no limit at all. A dim
  // `(timeout 0s)` on such a card promises a hard limit the process does not have.
  const expandedTextOf = (timeout) => {
    const block = {
      type: "toolCall",
      toolCallId: `call-bash-timeout-${String(timeout)}`,
      toolName: "bash",
      input: { command: "sleep 1", timeout },
    };
    setToolCallExpanded(block.toolCallId, true);
    t.after(() => setToolCallExpanded(block.toolCallId, false));
    const html = renderMessage({
      role: "assistant",
      provider: "anthropic",
      model: "claude-test",
      content: [block],
    }, { toolResults: new Map() });
    return shellCommandText(html);
  };

  assert.equal(expandedTextOf(30), "sleep 1 (timeout 30s)");
  assert.equal(expandedTextOf(0.5), "sleep 1 (timeout 0.5s)");
  for (const timeout of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, "30", null, undefined]) {
    assert.equal(expandedTextOf(timeout), "sleep 1", `${String(timeout)} is no timeout`);
  }

  // The display and the sanitizer are one rule, not two that happen to agree: each value above
  // goes through the tool's own exec, and what reaches pi has to be exactly what the card
  // promised. No source read — the sanitizer is reached by calling it.
  for (const timeout of [30, 0.5, 0, -5, Number.NaN, Number.POSITIVE_INFINITY, "30", null, undefined]) {
    let received;
    const operations = createProjectCommandBashOperations({
      baseEnvironment: process.env,
      localOperations: {
        async exec(command, cwd, options) {
          received = options;
          options.onData(Buffer.from(""));
          return { exitCode: 0, content: [{ type: "text", text: "" }] };
        },
      },
    });
    await operations.exec("sleep 1", process.cwd(), { timeout });
    const promised = expandedTextOf(timeout).match(/\(timeout ([\d.]+)s\)/);
    assert.equal(
      received.timeout,
      promised ? Number(promised[1]) : undefined,
      `${String(timeout)}: pi gets what the card promised`,
    );
  }
});

test("keeps the registered name where no result names the server and tool", (t) => {
  // Sanitizing maps docs.v2/search.pages and docs_v2/search_pages to one name, so it is not split.
  const block = { type: "toolCall", toolCallId: "call-mcp-running", toolName: "mcp__docs_v2__search_pages", input: {} };
  const running = textOf(renderMessage({
    role: "assistant",
    provider: "anthropic",
    model: "claude-test",
    content: [block],
  }, { toolResults: new Map() }));
  assert.match(running, /mcp__docs_v2__search_pages/);
  assert.doesNotMatch(running, /docs_v2\//);

  // A codemode script's calls carry only that name, which is also what the script calls.
  const script = codemodeCall("call-codemode-mcp", "await tools.mcp__docs_v2__search_pages({})");
  setToolCallExpanded(script.toolCallId, true);
  t.after(() => setToolCallExpanded(script.toolCallId, false));
  const html = renderCodemode(script, {
    role: "toolResult",
    toolCallId: script.toolCallId,
    content: [{ type: "text", text: "Script completed\nWall time 0.1 seconds\nOutput:\n" }],
    details: { calls: [{ id: "call-codemode-mcp/1", name: "mcp__docs_v2__search_pages", args: "{}", status: "ok" }] },
  });
  assert.match(textOf(html), /mcp__docs_v2__search_pages\{\}/);
});

test("collapses the compaction summary to its title and token count, as pi's TUI does (#1026)", () => {
  const summary = "## Goal\n\nShip the parser fix.\n\n<read-files>\nlib/read.ts\n</read-files>\n\n<modified-files>\nlib/changed.ts\n</modified-files>";
  const message = {
    role: "custom",
    customType: "compaction",
    content: summary,
    display: true,
    details: { tokensBefore: 123456, firstKeptEntryId: "kept0001" },
  };
  const html = renderMessage(message);

  assert.match(html, /<button type="button" aria-expanded="false" title="Expand"/);
  assert.match(html, /Conversation compacted/);
  assert.ok(html.includes(`Compacted from ${(123456).toLocaleString()} tokens`));
  assert.doesNotMatch(html, /Ship the parser fix|following summary|File context|lib\/read\.ts|lib\/changed\.ts/);
  assert.doesNotMatch(renderMessage({ ...message, details: undefined }), /Compacted from/);

  // What the toggle reveals.
  const details = renderToStaticMarkup(React.createElement(
    I18nProvider,
    null,
    React.createElement(CompactionSummaryDetails, { summary }),
  ));
  // The header already says it was compacted; the summary follows with no sentence restating that.
  assert.doesNotMatch(details, /following summary/);
  assert.match(details, /Ship the parser fix/);
  assert.match(details, /File context: 1 read, 1 modified/);
  assert.match(details, /lib\/read\.ts/);
  assert.match(details, /lib\/changed\.ts/);
});

test("renders a settled background task as its fields, and never the guard written for the model", () => {
  const report = buildBgTaskNotification({
    command: "bun run dev",
    logPath: "/tmp/pi-web-bg-tasks/dev.log",
    startedAtMs: 1_000,
    finishedAtMs: 13_400,
    exitCode: 0,
  }, "ready in 42ms");
  const html = renderMessage({
    role: "custom",
    customType: BG_TASK_NOTIFICATION_CUSTOM_TYPE,
    content: report,
    display: true,
    timestamp: Date.now(),
  });
  const text = textOf(html);
  assert.match(text, /completed in 12\.4s/);
  assert.match(text, /bun run dev/);
  // The card shows the handle's fetch hint, not the log's path: the model never got a path to read.
  assert.match(text, /get_result\("bash-devlog"\)/);
  assert.match(text, /Output tail/);
  assert.match(html, /<pre[^>]*>ready in 42ms<\/pre>/);
  // The report's first paragraph is for the model alone.
  assert.doesNotMatch(text, /Pi Web|Treat it as tool output|no new user goals/);

  // Collapsed, the header prints the preview line, so that line is covered too.
  const preview = getCustomMessagePreview(report);
  assert.doesNotMatch(preview, /Pi Web|Treat it as tool output/);
  assert.match(preview, /^Background bash task completed in 12\.4s\. Command: bun run dev/);
  assert.equal(getCustomMessagePreview("plain **note**"), "plain **note**");
});

test("keeps chat markdown for a custom message that is not a background report", () => {
  const html = renderMessage({
    role: "custom",
    customType: "my-extension:note",
    content: "**note** text",
    display: true,
    timestamp: Date.now(),
  });
  assert.match(html, /<strong>note<\/strong>/);
});

test("shows a background report this build cannot parse as its raw text", () => {
  // A report written by a newer build: this one's parser does not know the shape,
  // and rendering nothing would drop the only thing worth reading.
  const newer = `${BG_TASK_NOTIFICATION_PREFIX}Background bash task finished in 3s.\nOutcome: ok\nOutput:\n\`\`\`\nstill running\n\`\`\``;
  const text = textOf(renderMessage({
    role: "custom",
    customType: BG_TASK_NOTIFICATION_CUSTOM_TYPE,
    content: newer,
    display: true,
    timestamp: Date.now(),
  }));
  assert.match(text, /Background bash task finished in 3s\./);
  assert.match(text, /still running/);
  // Raw, but still without the paragraph only the model is meant to read.
  assert.doesNotMatch(text, /Pi Web|Treat it as tool output/);
});

test("no part of a segmented turn shows the turn's footer", async () => {
  const content = [
    { type: "text", text: "First sentence." },
    { type: "toolCall", toolCallId: "call-footer", toolName: "bash", input: { command: "ls" } },
    { type: "text", text: "Last sentence." },
  ];
  const usage = { input: 213902, output: 725, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } };
  const message = { role: "assistant", provider: "anthropic", model: "claude-test", content, usage };
  const parts = [
    { start: 0, end: 1 },  // the turn's opening sentence
    { start: 2, end: 3 },  // the part that ends it
  ];

  const rendered = parts.map((part) => renderMessage(
    { ...message, content: content.slice(part.start, part.end) },
    { blockIndexOffset: part.start, isTurnPart: true },
  ));

  // A part is not the turn: Copy, the file list and the token counts come once,
  // from the turn's footer at its end. pi-web stores one assistant entry per tool
  // call, so a per-part footer repeated down the turn — and sat under a sentence in
  // the middle when the turn ends on thinking or a tool call.
  for (const [index, html] of rendered.entries()) {
    assert.doesNotMatch(html, /Copy message/, `copy ${index}`);
    assert.doesNotMatch(html, /214k/, `usage ${index}`);
  }

  // A whole message, which is what every other caller passes, keeps its footer.
  const whole = renderMessage(message);
  assert.match(whole, /Copy message/);
  assert.match(whole, /214k/);

  // The time follows the same rule: a part of a turn never shows one, whether it is
  // a slice of history or the entry that has just finished streaming.
  const timed = { role: "assistant", provider: "anthropic", model: "claude-test", timestamp: new Date("2026-10-10T08:52:00").getTime(), content: [{ type: "text", text: "Done." }] };
  const { formatTime } = await jiti.import("@/components/MessageView");
  assert.ok(!renderMessage(timed, { isTurnPart: true, showTimestamp: true }).includes(formatTime(timed.timestamp)));
  assert.ok(renderMessage(timed, { showTimestamp: true }).includes(formatTime(timed.timestamp)));
});

test("the turn's footer collects its copy, its files and its numbers", async () => {
  const { TurnFooter } = await jiti.import("@/components/TurnFooter");
  const usage = { input: 213902, output: 725, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } };
  const { formatTime } = await jiti.import("@/components/MessageView");
  const timestamp = new Date("2026-10-10T08:52:00").getTime();
  const html = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(TurnFooter, {
      usage,
      timestamp,
      text: "First sentence.\n\nLast sentence.",
      writtenFiles: [{ filePath: "src/a.ts" }],
    })));
  assert.match(html, /214k/);
  assert.match(html, /Copy message/);
  assert.match(html, /src\/a\.ts/);
  assert.ok(html.includes(formatTime(timestamp)), "the turn's time sits with its numbers");

  // A turn that wrote nothing to copy gets no button, and a footer with nothing in
  // it renders nothing at all.
  const wordsOnly = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(TurnFooter, { text: "Just words." })));
  assert.match(wordsOnly, /class="message-action-host".*Copy message.*class="message-copy"/);
  assert.doesNotMatch(wordsOnly, /214k/);
  // A time of its own is no footer.
  const empty = renderToStaticMarkup(React.createElement(I18nProvider, null,
    React.createElement(TurnFooter, { timestamp: new Date("2026-10-10T08:52:00").getTime() })));
  assert.equal(empty, "");
});

// ── A tool card's patch: two columns where there is room, one where there is not ──

const EDIT_PATCH = `--- a/src/demo.ts
+++ b/src/demo.ts
@@ -10,3 +10,3 @@
 const keep = true;
-const value = "old";
+const value = "new";
done();
`;

const TWO_COLUMN_GRID = "grid-template-columns:minmax(0, 1fr) minmax(0, 1fr)";

function renderPatchFiles(files, layout) {
  return renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(PatchDiffFiles, { files, layout })),
  );
}

function countIn(haystack, needle) {
  return haystack.split(needle).length - 1;
}

// pi-hashline-edit-pro's insert/replace address lines by anchor and name no file (#1460).
test("a call that names no file is labelled with the one file its result's patch changed", () => {
  const block = { type: "toolCall", toolCallId: "call-insert-path", toolName: "insert", input: { anchor: "kqzmv", direction: "after", text: "x" } };
  const resultWith = (patch) => ({
    role: "toolResult",
    toolCallId: block.toolCallId,
    toolName: "insert",
    content: [{ type: "text", text: "Successfully inserted in src/demo.ts." }],
    details: { patch },
  });
  const render = (result) => renderMessage(
    { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] },
    { toolResults: result ? new Map([[block.toolCallId, result]]) : new Map() },
  );

  const html = render(resultWith(EDIT_PATCH.replace("--- a/", "--- ").replace("+++ b/", "+++ ")));
  assert.match(html, />src\/demo\.ts</);
  assert.doesNotMatch(html, />kqzmv</);

  // No result yet, or a patch over two files: the first argument, as before.
  assert.match(render(undefined), />kqzmv</);
  const onePatch = (file) => `--- ${file}\n+++ ${file}\n@@ -1,1 +1,1 @@\n-old\n+new\n`;
  const twoFiles = onePatch("src/demo.ts") + onePatch("src/other.ts");
  assert.match(render(resultWith(twoFiles)), />kqzmv</);
});

test("a call's own path stays its label over its result's patch", () => {
  const block = { type: "toolCall", toolCallId: "call-edit-own-path", toolName: "edit", input: { path: "src/given.ts" } };
  const result = { role: "toolResult", toolCallId: block.toolCallId, toolName: "edit", content: [{ type: "text", text: "ok" }], details: { patch: EDIT_PATCH } };
  const html = renderMessage(
    { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] },
    { toolResults: new Map([[block.toolCallId, result]]) },
  );
  assert.match(html, />src\/given\.ts</);
});

test("an edit card draws the applied patch in two columns while there is room", () => {
  const block = { type: "toolCall", toolCallId: "call-edit-columns", toolName: "edit", input: { path: "src/demo.ts" } };
  const result = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    toolName: "edit",
    content: [{ type: "text", text: "ok" }],
    details: { patch: EDIT_PATCH },
  };
  setToolCallExpanded(block.toolCallId, true);
  try {
    const html = renderMessage(
      { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] },
      { toolResults: new Map([[block.toolCallId, result]]) },
    );
    assert.ok(html.includes(TWO_COLUMN_GRID), "the card reaches the patch view");
    assert.ok(html.includes("const value = &quot;new&quot;;"));
  } finally {
    clearExpandedToolCalls();
  }
});

test("the same patch in one column: no line twice, the removed line above what replaces it", () => {
  const stacked = renderPatchFiles(parseUnifiedPatch(EDIT_PATCH), "stacked");

  assert.ok(!stacked.includes("grid-template-columns"), "nothing stands beside anything");
  assert.equal(countIn(stacked, "const keep = true;"), 1);
  assert.equal(countIn(stacked, "const value = &quot;old&quot;;"), 1);
  assert.equal(countIn(stacked, "const value = &quot;new&quot;;"), 1);
  assert.ok(stacked.indexOf("&quot;old&quot;;") < stacked.indexOf("&quot;new&quot;;"));

  // The two columns pay for themselves by printing every context line twice.
  const split = renderPatchFiles(parseUnifiedPatch(EDIT_PATCH), "split");
  assert.ok(split.includes(TWO_COLUMN_GRID));
  assert.equal(countIn(split, "const keep = true;"), 2);
});

test("one column names a file section by the file's own path, not by Before and After", () => {
  const files = parseUnifiedPatch(`--- a/one.ts
+++ b/one.ts
@@ -1 +1 @@
-a
+b
--- a/two.ts
+++ b/two.ts
@@ -1 +1 @@
-c
+d
`);
  const html = renderPatchFiles(files, "stacked");

  assert.ok(html.includes(">one.ts<"), "the first file names its section");
  assert.ok(html.includes(">two.ts<"), "the second file names its section");
  assert.ok(!html.includes(">Before<") && !html.includes(">After<"), "two labels over one column read as two columns");
});

test("the layout is the viewport's choice, taken once for both the patch input and the patch result", () => {
  const source = readFileSync(new URL("./MessageView.tsx", import.meta.url), "utf8");

  // The applied-patch card, a result's patch and a pending edit's preview all
  // render through SplitFilesView, so a phone never gets one of each.
  assert.match(source, /const layout: PatchDiffLayout = useIsMobile\(\) \? "stacked" : "split";/);
  assert.equal(countIn(source, "<SplitFilesView"), 3);
});

test("a powershell card draws its output's colours; every other card prints it raw", () => {
  // The `\x1b[2K` opens the second row, as an animated frame erases before it writes; an
  // erase really erases, so a sequence after the text would take that row off the card.
  const output = "SQLite\x1b[7mError:\x1b[0m no such column: model_name\n\x1b[2K\x1b[31m1 fail\x1b[0m";
  const render = (toolName) => {
    const block = { type: "toolCall", toolCallId: `call-${toolName}`, toolName, input: { command: "bun test" } };
    const result = { role: "toolResult", toolCallId: block.toolCallId, content: [{ type: "text", text: output }], isError: true };
    clearExpandedToolCalls();
    setToolCallExpanded(block.toolCallId, true);
    try {
      return renderMessage(
        { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] },
        { toolResults: new Map([[block.toolCallId, result]]) },
      );
    } finally {
      clearExpandedToolCalls();
    }
  };

  const powershell = render("powershell");
  assert.ok(textOf(powershell).includes("no such column: model_name"));
  assert.match(powershell, /background-color:var\(--ansi-fg/);
  assert.match(powershell, /color:var\(--ansi-1,/);
  // A sequence is never printed: no parameters, and no ESC to hide them behind.
  assert.ok(!powershell.includes("[7m"));
  assert.ok(!powershell.includes("\x1b"));

  // The scope is the one tool: a bash card still shows the text as it came.
  for (const toolName of ["bash", "mcp__srv__run"]) {
    const html = render(toolName);
    assert.ok(html.includes("[7mError:"), toolName);
    assert.ok(!html.includes("var(--ansi-"), toolName);
  }
});

test("a shell card shows the screen a command left, not every frame it drew", () => {
  const frames =
    "\x1b[?25l│\n◒  Cloning repository…\x1b[1G\x1b[J◐  Cloning repository…\x1b[1G\x1b[J◇  Repository cloned\x1b[?25h\n";
  const render = (toolName, output = frames) => {
    const block = { type: "toolCall", toolCallId: `call-${toolName}`, toolName, input: { command: "npx skills add x" } };
    const result = { role: "toolResult", toolCallId: block.toolCallId, content: [{ type: "text", text: output }], isError: false };
    clearExpandedToolCalls();
    setToolCallExpanded(block.toolCallId, true);
    try {
      return renderMessage(
        { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] },
        { toolResults: new Map([[block.toolCallId, result]]) },
      );
    } finally {
      clearExpandedToolCalls();
    }
  };

  for (const toolName of ["bash", "powershell"]) {
    const html = render(toolName);
    assert.ok(textOf(html).includes("Repository cloned"), toolName);
    assert.ok(!textOf(html).includes("Cloning repository"), toolName);
    assert.ok(!html.includes("[?25l"), toolName);
  }

  // The pass runs before the colours, so a powershell card keeps drawing them.
  const colored = render("powershell", "\x1b[32m◐ building\x1b[1G\x1b[J\x1b[31m✗ failed\x1b[0m");
  assert.ok(textOf(colored).includes("✗ failed"));
  assert.match(colored, /color:var\(--ansi-1,/);

  // Every other tool's result is text, not a screen: it stays as it came.
  assert.ok(textOf(render("mcp__srv__run")).includes("Cloning repository"));
});

test("releases a streamed thought a paragraph at a time", () => {
  // The gate is on ThinkingBlock, so these assert the wiring, not just the
  // pure function in lib/thinking-flush.ts.
  const growing = (text) => renderMessage({
    role: "assistant",
    content: [{ type: "thinking", thinking: text }],
  }, { isStreaming: true });

  // nothing before the first paragraph is complete
  assert.match(growing("still typing the first line"), /<span[^>]*>\.\.\.<\/span>/);
  // the finished paragraph shows whole; the one still arriving does not
  const partial = growing("one\n\ntwo\n\nthree is still arriving");
  assert.match(partial, />one<\/span>/);
  assert.doesNotMatch(partial, /three is still arriving/);
  // a settled message releases all of it
  assert.match(renderMessage({
    role: "assistant",
    content: [{ type: "thinking", thinking: "one\n\ntwo\n\nthree" }],
  }), />one<\/span>/);
});

test("keeps a deferred thought's preview out of the paragraph gate", () => {
  // A deferred block is history: its `thinking` is the preview the session file
  // kept, and its body arrives separately, so nothing is held back.
  const html = renderMessage({
    role: "assistant",
    content: [{ type: "thinking", thinking: "Historical first line", deferred: true }],
  });
  assert.match(html, />Historical first line<\/span>/);
});

test("a read image the model saw as a placeholder says so on the card, collapsed or not", (t) => {
  const block = { type: "toolCall", toolCallId: "read-image-unsupported", toolName: "read", input: { path: "red.png" } };
  t.after(() => setToolCallExpanded(block.toolCallId, false));
  const message = { role: "assistant", provider: "fake", model: "text-only", content: [block] };
  // What pi 1.6's read tool returns for a model without image input.
  const result = {
    role: "toolResult",
    toolCallId: block.toolCallId,
    toolName: "read",
    content: [{ type: "text", text: "Read image file [image/png]" }, { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }],
    details: { imageUnsupportedByModel: "text-only" },
    isError: false,
  };
  const notice = "[text-only does not support images; it saw a placeholder instead]";
  for (const expanded of [false, true]) {
    setToolCallExpanded(block.toolCallId, expanded);
    const html = renderMessage(message, { toolResults: new Map([[block.toolCallId, result]]) });
    assert.ok(textOf(html).includes(notice), expanded ? "expanded" : "collapsed");
    assert.equal(/<img/.test(html), expanded, "the image shows only when expanded");
  }

  setToolCallExpanded(block.toolCallId, true);
  const seen = renderMessage(message, { toolResults: new Map([[block.toolCallId, { ...result, details: undefined }]]) });
  assert.ok(!textOf(seen).includes("does not support images"), "a vision model's read has no notice");
});

test("readImageUnsupportedModel reads only a read result's model name", () => {
  assert.equal(readImageUnsupportedModel("read", { imageUnsupportedByModel: "m" }), "m");
  assert.equal(readImageUnsupportedModel("bash", { imageUnsupportedByModel: "m" }), null);
  assert.equal(readImageUnsupportedModel("read", { imageUnsupportedByModel: "" }), null);
  assert.equal(readImageUnsupportedModel("read", { imageUnsupportedByModel: 3 }), null);
  assert.equal(readImageUnsupportedModel("read", undefined), null);
});

test("a pinned card is up without being opened, and only the reader closes it", (t) => {
  const block = { type: "toolCall", toolCallId: "call-goal", toolName: "finish_goal", input: { summary: "every requirement verified" } };
  const result = { role: "toolResult", toolCallId: "call-goal", content: [{ type: "text", text: "RECORDED: awaiting review" }] };
  t.after(() => clearExpandedToolCalls());

  const renderCard = (pin) => withCardHost(() => renderToStaticMarkup(
    React.createElement(
      I18nProvider,
      null,
      React.createElement(
        WebCardContext.Provider,
        {
          value: {
            sessionId: "s-1", cwd: "/p", cards: new Map([["finish_goal", { pin }]]),
            waits: new Map(), answer: () => {}, fallBack: () => {},
          },
        },
        React.createElement(MessageView, {
          message: { role: "assistant", provider: "anthropic", model: "claude-test", content: [block] },
          toolResults: new Map([[block.toolCallId, result]]),
        }),
      ),
    ),
  ));
  const frame = (html) => /<iframe[^>]*data-web-card="finish_goal"/.test(html);

  clearExpandedToolCalls();
  assert.ok(frame(renderCard(true)), "nothing was unfolded, and the report is on the page anyway");

  // What the reader did outranks what the registration said: a report they put away is not
  // reopened by the next redraw of the chat.
  setToolCallExpanded(block.toolCallId, false);
  assert.ok(!frame(renderCard(true)), "the reader closed it, and it stays closed");
  assert.ok(!textOf(renderCard(true)).includes("RECORDED: awaiting review"), "with its body, as any folded card's");

  setToolCallExpanded(block.toolCallId, true);
  assert.ok(frame(renderCard(true)), "opened again it is up, as it was before they touched it");

  // The same tool without the registration is an ordinary card: folded until opened.
  clearExpandedToolCalls();
  assert.ok(!frame(renderCard(false)), "an ordinary card, nothing pinned, waits to be opened");
});

test("a collapsed custom message's preview never ends in half an emoji", () => {
  // 299 letters, then an emoji whose two UTF-16 halves straddle the 300th place.
  const preview = customMessagePreview(`${"a".repeat(299)}\u{1F680} and more`);
  assert.equal(preview, "a".repeat(299));
  assert.equal(preview.isWellFormed(), true);
  assert.equal(customMessagePreview(`${"a".repeat(298)}\u{1F680} and more`), `${"a".repeat(298)}\u{1F680}`);
});

test("an apply_patch header's file list never ends in half an emoji", () => {
  // The joined paths are cut at 120 units: 119 letters, then an emoji across the cut.
  const html = renderMessage({
    role: "assistant",
    provider: "openai",
    model: "gpt-test",
    content: [{
      type: "toolCall",
      toolCallId: "call-patch-emoji",
      toolName: "apply_patch",
      input: { input: `*** Begin Patch\n*** Add File: ${"a".repeat(119)}\u{1F680}.md\n+x\n*** End Patch` },
    }],
  });
  assert.match(html, new RegExp(`${"a".repeat(119)}<`));
  assert.doesNotMatch(html, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
});
