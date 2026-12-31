"use client";

import { useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { countRunningSubagents, sideChatTitle } from "@/lib/session-family";
import { MAX_SESSION_STATS_IDS, type SessionUsageSummary } from "@/lib/session-stats";
import type { Locale } from "@/lib/i18n/types";
import { formatActiveDuration, formatCompactCount, formatCostShort } from "@/lib/session-stats-format";
import type { SessionInfo, SubagentSessionStatus } from "@/lib/types";

/** The family the Agents section lists, as the sidebar's catalog and running poll know them. */
export interface ActivityAgentsProps {
  rootSession: SessionInfo;
  subagents: SessionInfo[];
  selectedSessionId: string;
  runningSessionIds: ReadonlySet<string>;
  onSelectSession: (session: SessionInfo) => void;
  /** Subagents with a viewer tab in the open right panel. */
  openSubagentTabIds: ReadonlySet<string>;
  /** Opens a family member's tab in the right panel (the row's button), or closes it when open. */
  onToggleSubagentTab: (sessionId: string, label: string, side?: boolean) => void;
}

const STATS_POLL_MS = 3000;
/** Subagent rows shown before the list folds. */
const COLLAPSED_SUBAGENT_LIMIT = 10;

/**
 * Usage of every agent in the family, as the toolbar's stats popover counts
 * it. Read on open and whenever a run starts or ends; polled while one runs,
 * on a visible page, one request at a time.
 */
function useAgentUsage(ids: readonly string[], runningKey: string): Record<string, SessionUsageSummary> {
  const [usage, setUsage] = useState<Record<string, SessionUsageSummary>>({});
  const idsKey = ids.join(",");
  useEffect(() => {
    const requested = idsKey ? idsKey.split(",") : [];
    if (requested.length === 0) return;
    const controller = new AbortController();
    let inFlight = false;
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        // The route takes at most MAX_SESSION_STATS_IDS ids, so a larger family goes in
        // batches of that size, one after another: one request for every id lost all the
        // rows' numbers once a session passed 200 subagents (#1728). A failed batch keeps
        // the last numbers rather than dropping half the family.
        const merged: Record<string, SessionUsageSummary> = {};
        for (let start = 0; start < requested.length; start += MAX_SESSION_STATS_IDS) {
          const res = await fetch("/api/sessions/stats", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ids: requested.slice(start, start + MAX_SESSION_STATS_IDS) }),
            signal: controller.signal,
            cache: "no-store",
          });
          if (!res.ok) return;
          const data = await res.json() as { stats?: Record<string, SessionUsageSummary> };
          if (controller.signal.aborted) return;
          Object.assign(merged, data.stats);
        }
        setUsage(merged);
      } catch {
        /* best-effort: rows keep their last numbers */
      } finally {
        inFlight = false;
      }
    };
    void load();
    if (!runningKey) return () => controller.abort();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, STATS_POLL_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [idsKey, runningKey]);
  return usage;
}

function usageTooltip(usage: SessionUsageSummary, t: (key: string) => string, locale: Locale): string {
  const { tokens } = usage;
  return [
    `${t("session.totalActive")}: ${formatActiveDuration(usage.totalActiveMs, locale)}`,
    `${t("session.input")}: ${tokens.input.toLocaleString(locale)}`,
    `${t("session.output")}: ${tokens.output.toLocaleString(locale)}`,
    ...(tokens.cacheRead > 0 ? [`${t("session.cacheRead")}: ${tokens.cacheRead.toLocaleString(locale)}`] : []),
    ...(tokens.cacheWrite > 0 ? [`${t("session.cacheWrite")}: ${tokens.cacheWrite.toLocaleString(locale)}`] : []),
    `${t("session.total")}: ${tokens.total.toLocaleString(locale)}`,
    ...(usage.cost > 0 ? [`${t("session.cost")}: $${usage.cost.toFixed(4)}`] : []),
    `${t("session.toolCalls")}: ${usage.toolCalls.toLocaleString(locale)}`,
  ].join("\n");
}

function UsageLine({ usage, style }: { usage: SessionUsageSummary; style?: React.CSSProperties }) {
  const { locale, t } = useI18n();
  const cost = formatCostShort(usage.cost);
  return (
    <span
      title={usageTooltip(usage, t, locale)}
      style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, color: "var(--text-dim)", fontSize: 11, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", ...style }}
    >
      {usage.totalActiveMs > 0 && (
        <span style={{ display: "flex", alignItems: "center", gap: 3 }}>
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
          </svg>
          {formatActiveDuration(usage.totalActiveMs, locale)}
        </span>
      )}
      {usage.tokens.total > 0 && (
        <span>{t("agentSwitcher.tokens", { count: formatCompactCount(usage.tokens.total) })}</span>
      )}
      {cost && <span style={{ color: "var(--text-muted)" }}>{cost}</span>}
    </span>
  );
}

function hasUsage(usage: SessionUsageSummary | undefined): usage is SessionUsageSummary {
  return Boolean(usage && (usage.tokens.total > 0 || usage.totalActiveMs > 0));
}

function sessionTitle(session: SessionInfo): string {
  return session.name || session.firstMessage || session.id.slice(0, 12);
}

/**
 * A subagent row's first line: the session's name, which a spawn sets to the task's description
 * and a resume with a new description renames (#1735), else that first description.
 */
export function subagentTitle(session: SessionInfo): string {
  const relation = session.relation?.kind === "subagent" ? session.relation : null;
  return session.name || relation?.description || sessionTitle(session);
}

/** A row's icon: a person for the main agent, a bubble for a side chat, a robot for a subagent. */
export function AgentKindIcon({ kind, size }: { kind: "main" | "side" | "subagent"; size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {kind === "main" ? (
        <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>
      ) : kind === "side" ? (
        <path d="M21 12a8 8 0 0 1-8 8H5.5a2 2 0 0 1-1.4-3.4A8 8 0 1 1 21 12z" />
      ) : (
        <><rect x="5" y="7" width="14" height="11" rx="2" /><path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4" /></>
      )}
    </svg>
  );
}

function formatRelativeTime(value: string, locale: string): string {
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return "";
  const elapsedSeconds = Math.round((timestamp - Date.now()) / 1000);
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (Math.abs(elapsedSeconds) < 60) return formatter.format(elapsedSeconds, "second");
  const elapsedMinutes = Math.round(elapsedSeconds / 60);
  if (Math.abs(elapsedMinutes) < 60) return formatter.format(elapsedMinutes, "minute");
  const elapsedHours = Math.round(elapsedMinutes / 60);
  if (Math.abs(elapsedHours) < 24) return formatter.format(elapsedHours, "hour");
  return formatter.format(Math.round(elapsedHours / 24), "day");
}

/** The run's state as a mark. A `label` makes it an image saying which state; alone it is decor. */
export function StatusIcon({ status, label }: { status: SubagentSessionStatus; label?: string }) {
  const named = label ? { role: "img" as const, "aria-label": label } : { "aria-hidden": true as const };
  const marks: Record<string, React.ReactNode> = {
    running: <><circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" opacity="0.25" /><path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></>,
    failed: <><circle cx="12" cy="12" r="9" /><path d="m9 9 6 6M15 9l-6 6" /></>,
    stopped: <><circle cx="12" cy="12" r="9" /><path d="M9 9h6v6H9z" /></>,
    completed: <><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></>,
  };
  const kind = status === "running" || status === "starting" ? "running"
    : status === "failed" ? "failed"
      : status === "aborted" || status === "interrupted" ? "stopped" : "completed";
  return (
    <svg
      className={kind === "running" ? "animate-spin motion-reduce:animate-none" : undefined}
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      {...named}
    >
      {marks[kind]}
    </svg>
  );
}

interface RowProps {
  session: SessionInfo;
  /** A side chat's row title: the family's creation-order number, since every side chat shares a name. */
  sideTitle?: string;
  /** The family's root: the chat on screen, or the session its subagents belong to. */
  main?: boolean;
  selected: boolean;
  running: boolean;
  usage?: SessionUsageSummary;
  onSelect(): void;
  tabShown?: boolean;
  onToggleTab?(): void;
}

/** The family's root, drawn where a subagent row shows its run's mark. */
function MainGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" />
    </svg>
  );
}

/**
 * One agent on one line: its state as a mark, what it is, what it cost. The tooltip carries what
 * the line has no room for — the profile, the model and its reasoning level, when the session last
 * moved, the usage breakdown — the way a task card's line names the command and its tooltip holds
 * the whole one.
 */
function AgentRow({ session, sideTitle, main, selected, running, usage, onSelect, tabShown, onToggleTab }: RowProps) {
  const { locale, t } = useI18n();
  const relation = session.relation?.kind === "subagent" ? session.relation : null;
  // A side chat is a family member too (ADR 0007), so it gets a row here: its
  // own name, and words of its own rather than a subagent's.
  const side = session.relation?.kind === "side";
  const status: SubagentSessionStatus = running ? "running" : relation?.status ?? "completed";
  const statusLabel = t(`agentSwitcher.status.${status}`);
  const primary = main
    ? t("agentSwitcher.main")
    : side
      ? sideTitle ?? t("agentSwitcher.sideChat")
      : subagentTitle(session);
  const profile = side ? t("agentSwitcher.sideChat") : relation?.profile ?? t("agentSwitcher.subagent");
  const model = usage?.model ? `${usage.model.provider}/${usage.model.modelId}` : null;
  const thinkingLevel = usage?.thinkingLevel && usage.thinkingLevel !== "off" ? usage.thinkingLevel : null;
  const tip = [
    main ? sessionTitle(session) : [profile, model, thinkingLevel].filter(Boolean).join(" · "),
    statusLabel,
    formatRelativeTime(session.modified, locale),
    usage ? usageTooltip(usage, t, locale) : null,
  ].filter(Boolean).join("\n");
  return (
    <div className={`agent-row${selected ? " is-selected" : ""}`} title={tip}>
      <button type="button" role="option" aria-selected={selected} className="agent-open" onClick={onSelect}>
        <span className={`agent-glyph${running ? " is-running" : ""}${main ? " is-main" : ""}`}>
          {main ? <MainGlyph /> : <StatusIcon status={status} label={statusLabel} />}
        </span>
        <span className="agent-name">{primary}</span>
        <span className="agent-state">{statusLabel}</span>
      </button>
      {onToggleTab && (
        <button
          type="button"
          className={`agent-tab${tabShown ? " is-shown" : ""}`}
          onClick={onToggleTab}
          title={t(tabShown ? (side ? "sideChat.closeTab" : "subagent.closeTab") : side ? "sideChat.openTab" : "subagent.openTab")}
          aria-label={t(tabShown ? (side ? "sideChat.closeTab" : "subagent.closeTab") : side ? "sideChat.openTab" : "subagent.openTab")}
          aria-pressed={tabShown}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" /><path d="M15 4v16" />
            {tabShown && <path d="M15 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4z" fill="currentColor" />}
          </svg>
        </button>
      )}
    </div>
  );
}

/**
 * The activity view's Agents section: the session on screen and every subagent it delegated, one
 * row each. A row opens that session in the chat; its side button toggles that session's tab in the
 * rail. The numbers are the family's own — the rows' and the header's sum — counted the
 * way the session info popover counts them, so the run's cost is readable without opening it.
 */
export function ActivityAgents({
  rootSession,
  subagents,
  selectedSessionId,
  runningSessionIds,
  onSelectSession,
  openSubagentTabIds,
  onToggleSubagentTab,
}: ActivityAgentsProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const sortedSubagents = useMemo(() => [...subagents].sort((a, b) => {
    const aRunning = runningSessionIds.has(a.id);
    const bRunning = runningSessionIds.has(b.id);
    if (aRunning !== bRunning) return aRunning ? -1 : 1;
    return b.modified.localeCompare(a.modified);
  }), [runningSessionIds, subagents]);
  const normalizedQuery = query.trim().toLowerCase();
  const visibleSubagents = normalizedQuery
    ? sortedSubagents.filter((session) => {
        const relation = session.relation?.kind === "subagent" ? session.relation : null;
        return [relation?.description, relation?.profile, session.name, session.firstMessage]
          .some((value) => value?.toLowerCase().includes(normalizedQuery));
      })
    : sortedSubagents;
  const listedSubagents = normalizedQuery || showAll
    ? visibleSubagents
    : visibleSubagents.slice(0, COLLAPSED_SUBAGENT_LIMIT);
  const foldable = !normalizedQuery && visibleSubagents.length > COLLAPSED_SUBAGENT_LIMIT;
  const runningCount = countRunningSubagents(subagents, runningSessionIds);
  const familyIds = useMemo(() => [rootSession.id, ...subagents.map((session) => session.id)], [rootSession.id, subagents]);
  const runningKey = familyIds.filter((id) => runningSessionIds.has(id)).join(",");
  const usage = useAgentUsage(familyIds, runningKey);
  const familyUsage = useMemo(() => {
    const listed = familyIds.map((id) => usage[id]).filter(hasUsage);
    if (listed.length === 0) return null;
    const total: SessionUsageSummary = {
      tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      cost: 0,
      toolCalls: 0,
      totalActiveMs: 0,
    };
    for (const item of listed) {
      total.tokens.input += item.tokens.input;
      total.tokens.output += item.tokens.output;
      total.tokens.cacheRead += item.tokens.cacheRead;
      total.tokens.cacheWrite += item.tokens.cacheWrite;
      total.tokens.total += item.tokens.total;
      total.cost += item.cost;
      total.toolCalls += item.toolCalls;
      total.totalActiveMs += item.totalActiveMs;
    }
    return total;
  }, [familyIds, usage]);

  return (
    <section className="activity-section" role="listbox" aria-label={t("agentSwitcher.title")}>
      <div className="activity-section-head">
        <span className="activity-section-title">{t("agentSwitcher.title")}</span>
        <span className={`activity-section-count${runningCount > 0 ? " is-running" : ""}`}>
          {t("agentSwitcher.count", { count: subagents.length })}
          {runningCount > 0 && ` · ${t("agentSwitcher.runningCount", { count: runningCount })}`}
        </span>
        {familyUsage && (
          <span className="agent-total" title={t("agentSwitcher.totalUsageHint")}>
            <span className="agent-total-label">{t("agentSwitcher.totalUsage")}</span>
            <UsageLine usage={familyUsage} />
          </span>
        )}
      </div>
      {subagents.length > 8 && (
        <input
          type="search"
          className="agent-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("agentSwitcher.search")}
          aria-label={t("agentSwitcher.search")}
        />
      )}
      <div className="agent-rows">
        <AgentRow
          session={rootSession}
          main
          selected={rootSession.id === selectedSessionId}
          running={runningSessionIds.has(rootSession.id)}
          usage={usage[rootSession.id]}
          onSelect={() => onSelectSession(rootSession)}
        />
        {listedSubagents.map((session) => (
          <AgentRow
            key={session.id}
            session={session}
            sideTitle={session.relation?.kind === "side" ? sideChatTitle(session, t("agentSwitcher.sideChat"), subagents) : undefined}
            selected={session.id === selectedSessionId}
            running={runningSessionIds.has(session.id)}
            usage={usage[session.id]}
            onSelect={() => onSelectSession(session)}
            tabShown={openSubagentTabIds.has(session.id)}
            onToggleTab={() => {
              const relation = session.relation?.kind === "subagent" ? session.relation : null;
              onToggleSubagentTab(
                session.id,
                session.name || relation?.description || relation?.profile || sessionTitle(session),
                session.relation?.kind === "side",
              );
            }}
          />
        ))}
        {visibleSubagents.length === 0 && (
          <div className="agent-empty">{t("agentSwitcher.noMatches")}</div>
        )}
        {foldable && (
          <button
            type="button"
            className="agent-fold"
            onClick={() => setShowAll((open) => !open)}
            aria-expanded={showAll}
          >
            {showAll
              ? t("agentSwitcher.showLess")
              : t("agentSwitcher.showAll", { count: visibleSubagents.length })}
          </button>
        )}
      </div>
    </section>
  );
}
