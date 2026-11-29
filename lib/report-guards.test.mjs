import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true, tryNative: false });
const { isBackgroundReportMessage, stripReportGuards } = await jiti.import("@/lib/report-guards.ts");
const { BG_TASK_NOTIFICATION_PREFIX } = await jiti.import("@/lib/bg-task-notification.ts");
const { SUBAGENT_NOTIFICATION_PREFIX } = await jiti.import("@/lib/subagent-notification.ts");

test("names the custom types whose text is a background report", () => {
  for (const customType of ["pi-web:bg-task-notification", "pi-web:settled-reports", "pi-web:subagent-notification"]) {
    assert.equal(isBackgroundReportMessage({ role: "custom", customType }), true, customType);
  }
  // No guard of its own, and its wording is that extension's: not pi-web's report to relabel.
  assert.equal(isBackgroundReportMessage({ role: "custom", customType: "subagent-notification" }), false);
  assert.equal(isBackgroundReportMessage({ role: "custom", customType: "compaction" }), false);
  assert.equal(isBackgroundReportMessage({ role: "user" }), false);
  assert.equal(isBackgroundReportMessage({ role: "assistant" }), false);
});

test("takes both reports' guards back off a report's text", () => {
  assert.equal(
    stripReportGuards(`${SUBAGENT_NOTIFICATION_PREFIX}The explorer read the auth module.`),
    "The explorer read the auth module.",
  );
  assert.equal(
    stripReportGuards(`${BG_TASK_NOTIFICATION_PREFIX}Background bash task completed in 12.4s.\nCommand: bun run dev`),
    "Background bash task completed in 12.4s.\nCommand: bun run dev",
  );
  // A message that is not a report is handed back untouched.
  assert.equal(stripReportGuards("plain **note**"), "plain **note**");
  assert.equal(stripReportGuards(`${SUBAGENT_NOTIFICATION_PREFIX}`), "");
});
