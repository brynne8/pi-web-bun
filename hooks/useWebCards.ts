"use client";

import { useEffect, useState } from "react";

/** What a card's registration said about its tool: `outcome` reports a result the reader has to see. */
export type WebCardFlag = { outcome: boolean };

/** This session's web cards: tool name → what its card is for (ADR 0008). */
export type WebCards = ReadonlyMap<string, WebCardFlag>;

const NO_CARDS: WebCards = new Map();

function sameCards(one: WebCards, other: WebCards): boolean {
  if (one.size !== other.size) return false;
  for (const [tool, flag] of other) {
    if (one.get(tool)?.outcome !== flag.outcome) return false;
  }
  return true;
}

/**
 * The tools with a web card in this session (ADR 0008, `GET /api/web-plugins`), with what
 * each registration said about them. Asked again when `revision` moves: the event stream
 * reconnected, so the runtime may be new.
 */
export function useWebCards(sessionId: string | undefined, cwd: string | undefined, revision: number): WebCards {
  const [state, setState] = useState<{ key: string; cards: WebCards } | null>(null);
  const key = sessionId && cwd ? `${sessionId}\u0000${cwd}` : null;
  useEffect(() => {
    if (!sessionId || !cwd) return;
    const requestKey = `${sessionId}\u0000${cwd}`;
    const controller = new AbortController();
    const params = new URLSearchParams({ session: sessionId, cwd });
    fetch(`/api/web-plugins?${params}`, { cache: "no-store", signal: controller.signal })
      .then((response) => response.ok ? response.json() as Promise<{ cards?: unknown }> : { cards: [] })
      .then((body) => {
        const cards: Map<string, WebCardFlag> = new Map();
        for (const item of Array.isArray(body.cards) ? body.cards : []) {
          const { tool, outcome } = (item ?? {}) as { tool?: unknown; outcome?: unknown };
          if (typeof tool !== "string" || tool.length === 0) continue;
          cards.set(tool, { outcome: outcome === true });
        }
        setState((previous) => previous && sameCards(previous.cards, cards) && previous.key === requestKey
          ? previous
          : { key: requestKey, cards });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [cwd, revision, sessionId]);
  return state && state.key === key ? state.cards : NO_CARDS;
}
