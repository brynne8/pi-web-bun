"use client";

import { useCallback, useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { scrollParent } from "@/lib/scroll-parent";

/** A scroll has to settle before cards are folded, so a momentum scroll is never fought. */
const SETTLE_MS = 200;
/** Frames the view is held still for: a skipped row's own re-layout lands a frame late. */
const HOLD_FRAMES = 8;
/** Under this the reader's view has not moved. */
const STILL_PX = 0.5;

interface Item {
  element: HTMLElement;
  collapse: () => void;
}

interface Root {
  scroller: HTMLElement;
  items: Set<Item>;
  timer: ReturnType<typeof setTimeout> | null;
  schedule: () => void;
}

const roots = new Map<HTMLElement, Root>();

/**
 * Whether the card is entirely outside `box`, read off the nearest box the
 * browser laid out: a card inside a row whose layout is skipped (`content-visibility`)
 * has none of its own, and there the row decides. A row the reader can still
 * see keeps every card in it as it is.
 */
function outside(element: HTMLElement, box: DOMRect): boolean {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const rect = node.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    return rect.bottom <= box.top || rect.top >= box.bottom;
  }
  return false;
}

/** An element the reader's view is kept by: the one at the top edge of the scroller, never a pinned one. */
function topProbe(scroller: HTMLElement, box: DOMRect): HTMLElement | null {
  const fromPoint = document.elementsFromPoint;
  if (typeof fromPoint !== "function") return null;
  const x = box.left + box.width / 2;
  for (const y of [box.top + 4, box.top + box.height * 0.25, box.top + box.height / 2]) {
    for (const element of fromPoint.call(document, x, y)) {
      if (!(element instanceof HTMLElement) || !scroller.contains(element)) continue;
      const position = getComputedStyle(element).position;
      if (position === "sticky" || position === "fixed" || position === "absolute") continue;
      return element;
    }
  }
  return null;
}

function afterFrame(callback: () => boolean): void {
  let frames = 0;
  let stopped = false;
  const tick = () => {
    if (stopped || frames++ >= HOLD_FRAMES || !callback()) {
      stopped = true;
      return;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/**
 * Puts the view back where it was after the cards folded. Nothing is read
 * before the commit, so the first correction runs in a microtask: a skipped
 * row's re-layout is delivered there too, and this way the fold and its
 * correction reach the same frame, never a frame apart.
 */
function holdStill(scroller: HTMLElement, probe: HTMLElement, top: number): void {
  let held: number | null = null;
  const correct = () => {
    if (!probe.isConnected) return false;
    // Someone else moved the scroll — the reader, or the live follow: theirs wins.
    if (held !== null && Math.abs(scroller.scrollTop - held) > STILL_PX) return false;
    const moved = probe.getBoundingClientRect().top - top;
    if (Math.abs(moved) > STILL_PX) scroller.scrollTop += moved;
    held = scroller.scrollTop;
    return true;
  };
  queueMicrotask(() => {
    if (correct()) afterFrame(correct);
  });
}

function foldOutOfView(root: Root): void {
  const box = root.scroller.getBoundingClientRect();
  if (box.height === 0) return;
  const targets: Item[] = [];
  for (const item of root.items) {
    if (!item.element.isConnected) root.items.delete(item);
    else if (outside(item.element, box)) targets.push(item);
  }
  if (targets.length === 0) return;
  // With nothing to hold the view by, folding would move the reader's screen
  // with nothing to put it back: the next settle looks again.
  const probe = topProbe(root.scroller, box);
  if (!probe) return;
  const top = probe.getBoundingClientRect().top;
  flushSync(() => {
    for (const item of targets) item.collapse();
  });
  holdStill(root.scroller, probe, top);
}

function createRoot(scroller: HTMLElement): Root {
  const root: Root = {
    scroller,
    items: new Set(),
    timer: null,
    schedule: () => {
      if (root.timer !== null) clearTimeout(root.timer);
      root.timer = setTimeout(() => {
        root.timer = null;
        foldOutOfView(root);
      }, SETTLE_MS);
    },
  };
  scroller.addEventListener("scroll", root.schedule, { passive: true });
  window.addEventListener("resize", root.schedule);
  roots.set(scroller, root);
  return root;
}

function releaseRoot(root: Root): void {
  if (root.timer !== null) clearTimeout(root.timer);
  root.scroller.removeEventListener("scroll", root.schedule);
  window.removeEventListener("resize", root.schedule);
  roots.delete(root.scroller);
}

function register(element: HTMLElement, collapse: () => void): (() => void) | null {
  const scroller = scrollParent(element);
  if (!scroller) return null;
  const root = roots.get(scroller) ?? createRoot(scroller);
  const item: Item = { element, collapse };
  root.items.add(item);
  root.schedule();
  return () => {
    root.items.delete(item);
    if (root.items.size === 0) releaseRoot(root);
  };
}

/**
 * Folds a card the reader expanded once the whole card has left the scroll
 * container, and only then: a card a part of which still shows keeps its
 * state. Folding shortens the transcript above the reader, so the view is held
 * by the element at the scroller's top edge and the scroll is corrected in the
 * same frame — nothing the reader can see moves. Returns the unregister.
 */
export function collapseOffscreen(element: HTMLElement, collapse: () => void): () => void {
  return register(element, collapse) ?? (() => {});
}

/**
 * Hands the fold of an expanded card to `collapseOffscreen` while `active`,
 * for the element the returned ref goes on. `collapse` is read through a ref,
 * so an inline callback is not a new registration on every render.
 */
export function useOffscreenCollapse(active: boolean, collapse: () => void): (element: HTMLElement | null) => void {
  const element = useRef<HTMLElement | null>(null);
  const unregister = useRef<(() => void) | null>(null);
  const collapseRef = useRef(collapse);
  collapseRef.current = collapse;
  const activeRef = useRef(active);
  activeRef.current = active;

  const sync = useCallback(() => {
    unregister.current?.();
    unregister.current = null;
    const node = element.current;
    if (!node || !activeRef.current) return;
    unregister.current = collapseOffscreen(node, () => collapseRef.current());
  }, []);

  const attach = useCallback((node: HTMLElement | null) => {
    element.current = node;
    sync();
  }, [sync]);

  useEffect(() => {
    sync();
    return () => {
      unregister.current?.();
      unregister.current = null;
    };
  }, [active, sync]);

  return attach;
}
