import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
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
const { getTurnPreviewText } = await jiti.import("./ChatMinimap.tsx");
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
