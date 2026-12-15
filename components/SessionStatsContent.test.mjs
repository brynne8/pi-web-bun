import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const { createElement: h } = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { getLocalePlugin } = await jiti.import("@/lib/i18n/registry.ts");
const { SessionStatsContent } = await jiti.import("./SessionStatsContent.tsx");

const stats = {
  sessionId: "review-0", sessionFile: "/tmp/a long path/session.jsonl", totalActiveMs: 226000,
  tokens: { input: 55200, output: 6648, cacheRead: 273408, cacheWrite: 0, total: 335256 },
  cost: 1284.3999, userMessages: 5, assistantMessages: 19, toolCalls: 15, toolResults: 15, totalMessages: 40,
};
const usage = { tokens: 32142, contextWindow: 272000, percent: 11.8 };
function render(props = {}) {
  return renderToStaticMarkup(h(I18nProvider, null, h(SessionStatsContent, {
    stats, usage, session: { cwd: "/store" }, catalog: [], ...props,
  })));
}

test("current context and remaining precede cumulative billing, messages and collapsed details", () => {
  const html = render();
  const fragments = ["Current context", "32,142", "272,000", "11.8%", "Remaining", "239,858", "3m 46s",
    "Cumulative tokens", "335,256", "$1,284.3999", "83.2%", "Messages", "40", '<details class="session-stats-details">'];
  let start = 0;
  for (const fragment of fragments) {
    const index = html.indexOf(fragment, start);
    assert.notEqual(index, -1, fragment);
    start = index + fragment.length;
  }
  assert.doesNotMatch(html, /Cache Write/);
  assert.match(html, /<code>\/tmp\/a long path\/session\.jsonl<\/code>.*aria-label="Copy file path".*review-0.*aria-label="Copy session ID".*\/store.*aria-label="Copy project directory"/);
});

test("unknown context is not empty; remaining and bar never exceed their bounds", () => {
  const unknown = render({ usage: { ...usage, tokens: null, percent: null } });
  assert.match(unknown, /<b>—<\/b>.*Remaining<\/span><span>—/);
  assert.ok(!unknown.includes("(0.0%)"));
  assert.match(render({ usage: { ...usage, tokens: 300000, percent: 110.3 } }), /width:100%.*Remaining<\/span><span>0/);
  assert.match(render({ stats: null }), /32,142.*239,858.*session-stats-empty/);
  assert.doesNotMatch(render({ stats: null, usage: null }), /<details|session-stats-grid/);
});

test("copy targets exclude in-memory placeholders and managed roots but include branch and worktree", () => {
  const memory = render({ stats: { ...stats, sessionFile: undefined }, session: { cwd: "/workspaces/pi-web-12345678", branch: "dev" } });
  assert.match(memory, /In-memory/);
  assert.deepEqual(memory.match(/aria-label="[^"]+"/g), ['aria-label="Copy session ID"']);
  const worktree = render({ session: { cwd: "/worktree", projectRoot: "/repo", isWorktree: true, branch: "dev" } });
  assert.match(worktree, /<code>\/repo<\/code>.*<code>dev<\/code>.*Copy git branch.*<code>\/worktree<\/code>.*Copy worktree path/);
});

test("all five locales provide the stats and clipboard labels directly", () => {
  for (const locale of ["en", "zh-CN", "zh-TW", "ko", "ru"]) {
    for (const key of ["currentContext", "remaining", "cumulativeTokens", "details", "id", "copyFailed"]) {
      assert.ok(getLocalePlugin(locale).messages["session." + key], locale + ": " + key);
    }
  }
});
