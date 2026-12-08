"use client";

import { useCallback, useEffect, useMemo, useRef } from "react";
import { flushSync } from "react-dom";
import { scrollParent } from "@/lib/scroll-parent";

/** A scroll has to settle before cards are folded, so a momentum scroll is never fought. */
const SETTLE_MS = 200;
/** Frames the view is held still for: a skipped row's own re-layout lands a frame late. */
const HOLD_FRAMES = 8;
/** Under this the reader's view has not moved. */
const STILL_PX = 0.5;

interface Item {
  elements: HTMLElement[];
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
 * Whether the whole card has gone out past the top of `box`, each of its boxes
 * read off the nearest box the browser laid out: a card inside a row whose layout
 * is skipped (`content-visibility`) has none of its own, and there the row
 * decides. A card the reader can still see, wholly or in part, keeps its state,
 * and so does one below them: the height that costs the page something is the
 * height they have read past, and folding one ahead of them would shorten the
 * transcript they have not reached and move the scrollbar for no reason.
 */
function passedAbove(elements: HTMLElement[], box: DOMRect): boolean {
  return elements.length > 0 && elements.every((element) => {
    for (let node: HTMLElement | null = element; node; node = node.parentElement) {
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      return rect.bottom <= box.top;
    }
    return false;
  });
}

/**
 * The element the reader's view is kept by: the deepest thing laid out at a
 * point inside the scroll container. A point below the top edge, not on it, so
 * every card the fold takes away — all of which are entirely out of view, hence
 * above the top edge — sits above it. A row whose layout is skipped answers with
 * its own box, which is that row's real top, and a card in it has no box to hit.
 */
function viewProbe(scroller: HTMLElement, box: DOMRect): HTMLElement | null {
  const fromPoint = document.elementsFromPoint;
  if (typeof fromPoint !== "function") return null;
  const x = box.left + box.width / 2;
  for (const share of [0.25, 0.4, 0.15, 0.55]) {
    for (const element of fromPoint.call(document, x, box.top + box.height * share)) {
      // The wrapper of all the rows answers a point that fell in a gap between
      // them: its own top is the content's top, which no fold above can move.
      if (!(element instanceof HTMLElement) || !scroller.contains(element) || element === scroller) continue;
      const position = getComputedStyle(element).position;
      if (position === "sticky" || position === "fixed" || position === "absolute") continue;
      if (element.getBoundingClientRect().height > box.height) continue;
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
    const live = item.elements.filter((element) => element.isConnected);
    if (live.length !== item.elements.length) root.items.delete(item);
    else if (passedAbove(live, box)) targets.push(item);
  }
  if (targets.length === 0) return;
  // With nothing to hold the view by, folding would move the reader's screen
  // with nothing to put it back: the next settle looks again.
  const probe = viewProbe(root.scroller, box);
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

function register(elements: HTMLElement[], collapse: () => void): (() => void) | null {
  const first = elements[0];
  if (!first) return null;
  const scroller = scrollParent(first);
  if (!scroller) return null;
  const root = roots.get(scroller) ?? createRoot(scroller);
  const item: Item = { elements, collapse };
  root.items.add(item);
  root.schedule();
  return () => {
    root.items.delete(item);
    if (root.items.size === 0) releaseRoot(root);
  };
}

/**
 * Folds a card the reader expanded once they have scrolled the whole of it out
 * past the top of the scroll container, and only then: one a part of which still
 * shows, and one still below them, keep their state. Folding shortens the
 * transcript above the reader, so the view is held by the element inside the
 * scroller and the scroll is corrected in the same frame — nothing the reader can
 * see moves. Returns the unregister.
 */
export function collapseOffscreen(elements: HTMLElement[], collapse: () => void): () => void {
  return register(elements, collapse) ?? (() => {});
}

/**
 * Hands the fold of an expanded card to `collapseOffscreen` while `active`, for
 * the element the returned ref goes on. `collapse` is read through a ref, so an
 * inline callback is not a new registration on every render.
 */
export function useOffscreenCollapse(active: boolean, collapse: () => void): (element: HTMLElement | null) => void {
  const [attach] = useOffscreenCollapseParts(active, collapse, 1);
  return attach!;
}

/**
 * The same for a row spread over several elements — a merged tool run is its
 * header and its calls as siblings, with no element around both — one ref per
 * part, and the row folds when every part has left the screen.
 */
export function useOffscreenCollapseParts(active: boolean, collapse: () => void, parts: number): ((element: HTMLElement | null) => void)[] {
  const nodes = useRef<(HTMLElement | null)[]>(Array.from({ length: parts }, () => null));
  const unregister = useRef<(() => void) | null>(null);
  const collapseRef = useRef(collapse);
  collapseRef.current = collapse;
  const activeRef = useRef(active);
  activeRef.current = active;

  const sync = useCallback(() => {
    unregister.current?.();
    unregister.current = null;
    const elements = nodes.current.filter((node): node is HTMLElement => node !== null);
    if (elements.length < parts || !activeRef.current) return;
    unregister.current = collapseOffscreen(elements, () => collapseRef.current());
  }, [parts]);

  const attachAll = useMemo(() => Array.from({ length: parts }, (_, index) => (node: HTMLElement | null) => {
    nodes.current[index] = node;
    sync();
  }), [parts, sync]);

  useEffect(() => {
    sync();
    return () => {
      unregister.current?.();
      unregister.current = null;
    };
  }, [active, sync]);

  return attachAll;
}
