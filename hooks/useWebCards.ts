"use client";

import { useEffect, useState } from "react";

/** What a card's registration said about its tool: `pin` keeps the card at the transcript's top level. */
export type WebCardFlag = { pin: boolean };

/** Tool names with a web card, and the customTypes pinned without a card (ADR 0008). */
export type WebCards = ReadonlyMap<string, WebCardFlag>;
export type WebCardPins = ReadonlySet<string>;
export type WebCardState = { cards: WebCards; pins: WebCardPins };

const NO_CARDS: WebCards = new Map();
const NO_PINS: WebCardPins = new Set();
const NO_STATE: WebCardState = { cards: NO_CARDS, pins: NO_PINS };

function sameCards(one: WebCards, other: WebCards, onePins: WebCardPins, otherPins: WebCardPins): boolean {
  if (one.size !== other.size || onePins.size !== otherPins.size) return false;
  for (const [tool, flag] of other) {
    if (one.get(tool)?.pin !== flag.pin) return false;
  }
  for (const customType of otherPins) {
    if (!onePins.has(customType)) return false;
  }
  return true;
}

/**
 * This session's web cards and custom-type pins (ADR 0008, `GET /api/web-plugins`), asked
 * again when `revision` moves: the event stream reconnected, so the runtime may be new.
 */
export function useWebCards(sessionId: string | undefined, cwd: string | undefined, revision: number): WebCardState {
  const [state, setState] = useState<{ key: string; cards: WebCards; pins: WebCardPins } | null>(null);
  const key = sessionId && cwd ? `${sessionId}\u0000${cwd}` : null;
  useEffect(() => {
    if (!sessionId || !cwd) return;
    const requestKey = `${sessionId}\u0000${cwd}`;
    const controller = new AbortController();
    const params = new URLSearchParams({ session: sessionId, cwd });
    fetch(`/api/web-plugins?${params}`, { cache: "no-store", signal: controller.signal })
      .then((response) => response.ok ? response.json() as Promise<{ cards?: unknown; pins?: unknown }> : { cards: [], pins: [] })
      .then((body) => {
        const cards: Map<string, WebCardFlag> = new Map();
        for (const item of Array.isArray(body.cards) ? body.cards : []) {
          const { tool, pin } = (item ?? {}) as { tool?: unknown; pin?: unknown };
          if (typeof tool !== "string" || tool.length === 0) continue;
          cards.set(tool, { pin: pin === true });
        }
        const pins: Set<string> = new Set();
        for (const customType of Array.isArray(body.pins) ? body.pins : []) {
          if (typeof customType === "string" && customType.length > 0) pins.add(customType);
        }
        setState((previous) => previous && sameCards(previous.cards, cards, previous.pins, pins) && previous.key === requestKey
          ? previous
          : { key: requestKey, cards, pins });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [cwd, revision, sessionId]);
  return state && state.key === key ? state : NO_STATE;
}
