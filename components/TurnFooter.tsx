"use client";

import { Fragment } from "react";
import type { FileLinkTarget } from "@/lib/file-links";
import { useI18n } from "@/hooks/useI18n";
import { formatTurnDuration } from "@/lib/turn-duration";
import { formatTime, formatUsage, MessageCopyButton, UsagePart, type StatPart } from "./MessageView";
import { TurnWrittenFiles } from "./TurnWrittenFiles";
import type { WrittenFile } from "@/lib/turn-written-files";
import type { AssistantMessage } from "@/lib/types";

/**
 * The turn's footer, once at its end: what the turn cost, how long it took,
 * what it changed on disk, and a Copy of everything it wrote.
 *
 * Deliberately not a message's footer: a turn renders as segments, so every
 * part would show its own copy, and a run stopped mid-thinking ends on a
 * folded group, where a footer is one nobody can reach.
 */
export function TurnFooter({ usage, timestamp, durationMs, text, writtenFiles = [], aborted = false, onOpenFile, onOpenChanges }: {
  usage?: AssistantMessage["usage"];
  /** When the turn's last response began, which is the time a message used to show. */
  timestamp?: number;
  /** How long the turn took, from its anchor to its last response's end (#1222). */
  durationMs?: number;
  /** Everything the turn wrote, which is what Copy hands over. */
  text?: string;
  writtenFiles?: WrittenFile[];
  /** The turn was cut off by Stop, which pi's TUI marks as the turn ends. */
  aborted?: boolean;
  onOpenFile?: (filePath: string, target?: FileLinkTarget) => void;
  /** Open this turn's own diff for one of its changed files. */
  onOpenChanges?: (filePath: string) => void;
}) {
  const { t, locale } = useI18n();
  const usageParts: StatPart[] = usage ? formatUsage(usage) : [];
  const stopText = aborted ? t("chat.operationAborted") : "";
  const durationText = durationMs !== undefined ? t("chat.turnDuration", { time: formatTurnDuration(durationMs, locale) }) : "";
  const timeText = formatTime(timestamp);
  // A time on its own is no footer: a turn with nothing else about it shows nothing.
  if (usageParts.length === 0 && !stopText && !durationText && !text && writtenFiles.length === 0) return null;

  return (
    <div
      className="message-action-host"
      style={{
        // Tucked under the block that precedes it rather than sitting a full block
        // gap below: it describes the turn above, not a new one.
        marginTop: -8,
        marginBottom: 16,
      }}
    >
      {writtenFiles.length > 0 && <TurnWrittenFiles files={writtenFiles} onOpenFile={onOpenFile} onOpenChanges={onOpenChanges} />}
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
        {(stopText || usageParts.length > 0) && (
          // One item per count: a single space at 11px ran them together. The
          // spaces stay in the text for copying; the flex gap draws the room.
          <div style={{ display: "flex", flexWrap: "wrap", columnGap: 7, fontSize: 11, color: "var(--text-dim)", fontVariantNumeric: "tabular-nums" }}>
            {stopText && <span>{usageParts.length > 0 ? `${stopText} ·` : stopText}</span>}
            {usageParts.map((part, index) => (
              <Fragment key={index}>{index > 0 && " "}<UsagePart part={part} /></Fragment>
            ))}
          </div>
        )}
        {durationText && (
          <div style={{ fontSize: 11, color: "var(--text-dim)" }}>{durationText}</div>
        )}
        {text && <MessageCopyButton text={text} />}
        {timeText && (
          <span style={{ fontSize: 10, color: "var(--text-dim)", marginLeft: "auto" }}>{timeText}</span>
        )}
      </div>
    </div>
  );
}
