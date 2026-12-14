import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const { createElement: h } = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ActivityPanel } = await jiti.import("./ActivityPanel.tsx");

function renderCommands(count) {
  const now = Date.now();
  const tasks = Array.from({ length: count }, (_, index) => ({
    id: `task-${index}`,
    sessionId: "chat",
    command: `command-${index}`,
    startedAtMs: now - (index + 2) * 1_000,
    lastOutputAtMs: now - 1_000,
    finishedAtMs: index < 2 ? null : now - 1_000,
    exitCode: index < 2 ? null : 0,
    killedByUser: false,
  }));
  return renderToStaticMarkup(h(I18nProvider, null, h(ActivityPanel, {
    tasks,
    taskStatus: "ready",
    notificationStatus: "ready",
    sessionTitles: new Map(),
    onOpenTask: () => {},
    onRefresh: () => {},
    readerRef: { current: null },
    selectedSessionId: "chat",
    sessions: [],
    agents: null,
    notifications: [],
    onOpenNotification: () => {},
  })));
}

const commandLabels = (html) => Array.from(html.matchAll(/aria-label="(command-\d+)"/g), ([, label]) => label);
const preview = ["command-0", "command-1", "command-2", "command-3", "command-4"];

test("the activity rail previews five commands and offers to expand the remainder", () => {
  const html = renderCommands(7);
  assert.deepEqual(commandLabels(html), preview);
  assert.match(html, /<button[^>]*aria-expanded="false"[^>]*>2 more commands<\/button>/);
});

test("five commands fit without a disclosure", () => {
  const html = renderCommands(5);
  assert.deepEqual(commandLabels(html), preview);
  assert.doesNotMatch(html, /more commands/);
});
