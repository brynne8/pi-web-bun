"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { copyText } from "@/lib/clipboard";
import type { ContextUsage, SessionStatsInfo } from "@/lib/pi-types";
import { isManagedWorkspace } from "@/lib/project-groups";
import { contextPercent, formatActiveDuration } from "@/lib/session-stats-format";
import type { SessionInfo } from "@/lib/types";
import { sessionTitle } from "./AgentSessionPanel";
import { CheckIcon } from "./SidebarIcons";

interface Props {
  stats: SessionStatsInfo | null;
  usage?: ContextUsage | null;
  session: SessionInfo | null;
  catalog: SessionInfo[];
  onSelectSession: (session: SessionInfo) => void;
}

function Detail({ label, value, copyLabel, onOpen }: {
  label: string; value: string; copyLabel?: string; onOpen?: () => void;
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<"copied" | "failed" | null>(null);
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), 1800);
    return () => clearTimeout(timer);
  }, [result]);

  async function copy() {
    try {
      await copyText(value);
      setResult("copied");
    } catch {
      setResult("failed");
    }
  }

  return (
    <div className="session-stats-detail">
      <span>{label}</span>
      {onOpen ? <button className="session-info-link" type="button" onClick={onOpen}>{value}</button> : <code>{value}</code>}
      {copyLabel && (
        <button className="session-stats-copy" type="button" onClick={copy} title={copyLabel} aria-label={copyLabel}>
          {result === "copied" ? <CheckIcon size={17} /> : (
            <svg width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.7" aria-hidden="true">
              <rect x="8" y="8" width="13" height="13" rx="2" />
              <path d="M16 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2" />
            </svg>
          )}
        </button>
      )}
      {result && <span role="status">{t(result === "copied" ? "session.copied" : "session.copyFailed")}</span>}
    </div>
  );
}

export function SessionStatsContent({ stats, usage, session, catalog, onSelectSession }: Props) {
  const { locale, t } = useI18n();
  const count = (value?: number | null) => value == null ? "—" : value.toLocaleString(locale);
  const row = (label: string, value: string, total = false) => (
    <div className={total ? "session-stats-row total" : "session-stats-row"}>
      <span>{label}</span><span>{value}</span>
    </div>
  );
  const pct = contextPercent(usage);
  const remaining = usage?.contextWindow && usage.tokens != null ? Math.max(0, usage.contextWindow - usage.tokens) : null;
  const tokens = stats?.tokens;
  const origin = session?.relation?.kind === "fork" ? session.relation.originSessionId : null;
  const parent = origin ? catalog.find(item => item.id === origin) : null;
  const project = session && !isManagedWorkspace(session.cwd) ? session : null;

  return (
    <div className="session-stats-content">
      {(stats || usage?.contextWindow) ? (
        <div className="session-stats-grid">
          <div>
            <div className="session-stats-usage">
              <h3>{t("session.currentContext")}</h3>
              <div className="session-stats-number">
                <b>{count(usage?.tokens)}</b><span>/ {count(usage?.contextWindow || null)}</span>
                {pct != null && <small>({pct.toFixed(1)}%)</small>}
              </div>
              <div className="session-stats-track" aria-hidden="true">
                <div style={{ width: Math.max(0, Math.min(100, pct ?? 0)) + "%" }} />
              </div>
            </div>
            {row(t("session.remaining"), count(remaining))}
            {stats?.totalActiveMs != null && row(t("session.totalActive"), formatActiveDuration(stats.totalActiveMs, locale))}
          </div>
          {stats && tokens && (
            <>
              <div>
                <h3>{t("session.cumulativeTokens")}</h3>
                {row(t("session.total"), count(tokens.total), true)}
                {stats.cost > 0 && row(t("session.cost"), "$" + stats.cost.toLocaleString(locale, { minimumFractionDigits: 4, maximumFractionDigits: 4 }))}
                {tokens.cacheRead + tokens.cacheWrite > 0 && row(t("session.cacheHitRate"),
                  (100 * tokens.cacheRead / (tokens.input + tokens.cacheRead + tokens.cacheWrite)).toFixed(1) + "%")}
                {row(t("session.input"), count(tokens.input))}
                {row(t("session.output"), count(tokens.output))}
                {tokens.cacheRead > 0 && row(t("session.cacheRead"), count(tokens.cacheRead))}
                {tokens.cacheWrite > 0 && row(t("session.cacheWrite"), count(tokens.cacheWrite))}
              </div>
              <div>
                <h3>{t("session.messages")}</h3>
                {row(t("session.user"), count(stats.userMessages))}
                {row(t("session.assistant"), count(stats.assistantMessages))}
                {row(t("session.toolCalls"), count(stats.toolCalls))}
                {row(t("session.toolResults"), count(stats.toolResults))}
                {row(t("session.total"), count(stats.totalMessages), true)}
              </div>
            </>
          )}
        </div>
      ) : null}
      {stats ? (
        <details className="session-stats-details">
          <summary>{t("session.details")}</summary>
          {stats.sessionName && <Detail label={t("session.name")} value={stats.sessionName} />}
          <Detail label={t("session.file")} value={stats.sessionFile || t("session.inMemory")} copyLabel={stats.sessionFile ? t("session.copyFile") : undefined} />
          <Detail label={t("session.id")} value={stats.sessionId} copyLabel={t("session.copyId")} />
          {parent && <Detail label={t("session.forkedFrom")} value={sessionTitle(parent)} onOpen={() => onSelectSession(parent)} />}
          {project && <Detail label={t("session.projectDir")} value={project.projectRoot ?? project.cwd} copyLabel={t("session.copyProjectDir")} />}
          {project?.branch && <Detail label={t("session.gitBranch")} value={project.branch} copyLabel={t("session.copyGitBranch")} />}
          {project?.isWorktree && <Detail label={t("session.gitWorktree")} value={project.cwd} copyLabel={t("session.copyGitWorktree")} />}
        </details>
      ) : <div className="session-stats-empty">{t("session.load")}</div>}
    </div>
  );
}
