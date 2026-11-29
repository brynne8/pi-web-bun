/**
 * A background report's first paragraph is a guard for the model alone: it marks the text as
 * tool output carrying no new user intent. It stays in the session file and never reaches a
 * screen, so a path that prints a report's text takes it back off here — the chat card's
 * collapsed header (`getCustomMessagePreview()`) — and a path that would rather not print the
 * report at all asks `isBackgroundReportMessage()` first (the minimap's turn preview).
 */

import { BG_TASK_NOTIFICATION_CUSTOM_TYPE, stripBgTaskNotificationPrefix } from "./bg-task-notification.ts";
import { SETTLED_REPORTS_CUSTOM_TYPE } from "./settled-report.ts";
import { SUBAGENT_NOTIFICATION_CUSTOM_TYPE, stripSubagentNotificationPrefix } from "./subagent-notification.ts";
import type { AgentMessage } from "./types.ts";

/** A custom message's text as a person reads it: both reports' guards taken back off. */
export function stripReportGuards(text: string): string {
  return stripSubagentNotificationPrefix(stripBgTaskNotificationPrefix(text));
}

/**
 * The custom-message types whose text is a background report: pi-web's own two, and the batch a
 * settled-report note delivers them in. `@tintinweb/pi-subagents`' `subagent-notification` is
 * absent on purpose — it carries no guard, and its text is that extension's own to word.
 */
const REPORT_CUSTOM_TYPES: ReadonlySet<string> = new Set([
  BG_TASK_NOTIFICATION_CUSTOM_TYPE,
  SETTLED_REPORTS_CUSTOM_TYPE,
  SUBAGENT_NOTIFICATION_CUSTOM_TYPE,
]);

/** Whether the message is a background report, whose body belongs to its card and not to a list. */
export function isBackgroundReportMessage(message: { role?: AgentMessage["role"]; customType?: string }): boolean {
  return message.role === "custom" && message.customType !== undefined && REPORT_CUSTOM_TYPES.has(message.customType);
}
