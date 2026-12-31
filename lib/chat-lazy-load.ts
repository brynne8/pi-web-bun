/** The user and assistant messages a read of the history's end holds (the session routes' own default). */
export const HISTORY_PAGE_SIZE = 50;
/** The transcript's visible window page, kept for the fork's paging helpers. */
export const VISIBLE_PAGE_SIZE = HISTORY_PAGE_SIZE;
export const CHAT_SCROLL_TAIL_TOLERANCE = 8;
export const CHAT_SCROLL_REATTACH_TOLERANCE = 96;

export function getVisibleRenderWindow(totalCount: number, visibleCount: number): {
  startIndex: number;
  hasMore: boolean;
} {
  const clampedVisibleCount = Math.min(Math.max(visibleCount, 0), Math.max(totalCount, 0));
  const startIndex = Math.max(0, totalCount - clampedVisibleCount);
  return { startIndex, hasMore: startIndex > 0 };
}

/**
 * The first rendered entry to keep when the window holds `visibleCount` messages.
 *
 * The window counts messages, never rendered entries: one message can render as several entries
 * — a turn's words, each group of its workings, its footer — so slicing by entry count dropped
 * `entries - visibleCount` entries off the top even while every loaded message was inside the
 * window, and a prepended page lost its own first message from the DOM (sessions.md).
 */
export function getVisibleEntryStart<T extends { messageIdx: number }>(
  entries: readonly T[],
  messageCount: number,
  visibleCount: number,
): number {
  const startMessageIdx = Math.max(0, messageCount - Math.max(visibleCount, 0));
  const first = entries.findIndex((entry) => entry.messageIdx >= startMessageIdx);
  return first === -1 ? entries.length : first;
}

export function getNextVisibleCount(currentVisibleCount: number, pageSize = VISIBLE_PAGE_SIZE): number {
  return currentVisibleCount + pageSize;
}

/**
 * The window a revealed entry needs: from the entry to the tail, plus one page
 * above it, so a reading position restored from a saved scroll anchor, a search
 * hit or a minimap jump lands with history above it rather than at the very top
 * of the window. An entry that is not loaded reveals everything that is.
 */
export function getAnchorRevealVisibleCount(entryCount: number, anchorIndex: number, pageSize = VISIBLE_PAGE_SIZE): number {
  const total = Math.max(entryCount, 0);
  if (anchorIndex < 0) return total;
  return Math.min(Math.max(total - anchorIndex + Math.max(pageSize, 0), 0), total);
}

export function captureScrollDistance(scrollHeight: number, scrollTop: number): number {
  return scrollHeight - scrollTop;
}

export function restoreScrollTop(scrollHeight: number, savedDistance: number): number {
  return Math.max(0, scrollHeight - savedDistance);
}

/** A stretch of steps inside a running turn, whose rows are one level down (`components/TranscriptRows.tsx`). */
export const TRANSCRIPT_STEPS_CLASS = "transcript-steps";

/**
 * The transcript's rows in order, those inside a stretch of steps with the rest.
 * With `viewportTop`, a stretch that ends above the view is left out: measuring
 * a row inside one that is skipped off screen lays the whole stretch out.
 */
function* transcriptRowElements(rows: Element, viewportTop = -Infinity): Generator<HTMLElement> {
  for (const row of Array.from(rows.children) as HTMLElement[]) {
    if (!row.classList.contains(TRANSCRIPT_STEPS_CLASS)) yield row;
    else if (viewportTop === -Infinity || row.getBoundingClientRect().bottom > viewportTop + 1) yield* Array.from(row.children) as HTMLElement[];
  }
}

/** The row of an entry, if it is on the page and not folded into its turn. */
export function transcriptEntryRow(rows: Element, entryId: string): HTMLElement | undefined {
  for (const row of transcriptRowElements(rows)) {
    if (row.dataset.entryId === entryId) return row;
  }
  return undefined;
}

/** The entry rows and where they are, down to the first below the view's top: what a scroll position is read from. */
export function transcriptScrollCandidates(rows: Element, viewportTop: number): { entryId: string; top: number; bottom: number }[] {
  const candidates = [];
  for (const row of transcriptRowElements(rows, viewportTop)) {
    const { entryId } = row.dataset;
    if (!entryId) continue;
    const { top, bottom } = row.getBoundingClientRect();
    candidates.push({ entryId, top, bottom });
    if (top > viewportTop) break;
  }
  return candidates;
}

/**
 * Where the reader is while rows are about to land above them: the entry row at
 * the top of the view, named by its entry id rather than its DOM node, and its
 * offset from the view's top. A page that lands brings the turn's missing anchor
 * and merges a leading segment into it, so React rebuilds that segment's DOM
 * row; the entry id finds the row wherever it is. A reader at the tail (rows
 * keep landing below them) falls back to the distance from the bottom, and so
 * does a view with no entry row in it.
 */
export interface ScrollAnchor {
  entryId: string | null;
  offset: number;
  distance: number;
}

/** The reader's place in the transcript, to put back once rows land above it. */
export function captureScrollAnchor(container: Element, rows: Element): ScrollAnchor {
  const { scrollTop, clientHeight, scrollHeight } = container;
  const distance = captureScrollDistance(scrollHeight, scrollTop);
  const fromTheBottom = { entryId: null, offset: 0, distance };
  if (isScrollAtTail(scrollTop, clientHeight, scrollHeight)) return fromTheBottom;
  const viewportTop = container.getBoundingClientRect().top;
  for (const row of transcriptRowElements(rows, viewportTop)) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= viewportTop + 1) continue;
    const { entryId } = row.dataset;
    if (entryId) return { entryId, offset: rect.top - viewportTop, distance };
  }
  return fromTheBottom;
}

/** Puts the reader back where they were: their entry row, else by the distance from the bottom. */
export function restoreScrollAnchor(container: Element, rows: Element, anchor: ScrollAnchor): void {
  const row = anchor.entryId ? transcriptEntryRow(rows, anchor.entryId) : undefined;
  if (row) {
    container.scrollTop = Math.max(
      0,
      row.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - anchor.offset,
    );
    return;
  }
  container.scrollTop = restoreScrollTop(container.scrollHeight, anchor.distance);
}

export function isScrollAtTail(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  tolerance = CHAT_SCROLL_TAIL_TOLERANCE,
): boolean {
  return scrollTop + clientHeight >= scrollHeight - tolerance;
}

export function getLiveFollowAttached(
  wasAttached: boolean,
  previousScrollTop: number,
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  reattachTolerance = CHAT_SCROLL_REATTACH_TOLERANCE,
): boolean {
  if (isScrollAtTail(scrollTop, clientHeight, scrollHeight)) return true;
  if (scrollTop < previousScrollTop) return false;
  if (
    !wasAttached
    && scrollTop > previousScrollTop
    && isScrollAtTail(scrollTop, clientHeight, scrollHeight, reattachTolerance)
  ) return true;
  return wasAttached;
}

/** The share of the remaining distance a live follow closes in one 60 fps frame. */
export const CHAT_TAIL_FOLLOW_EASE = 0.3;

/** Below this the follow is already at the tail: landing beats chasing a fraction of a pixel. */
const CHAT_TAIL_FOLLOW_LAND_PX = 1;
/** One frame at 60 fps: the length the ease is tuned for, and a chase's first frame. */
export const CHAT_TAIL_FOLLOW_FRAME_MS = 1000 / 60;
/** Past this a frame is a stall (a hidden page, a breakpoint), not a fast frame. */
const MAX_FRAME_MS = 50;

/**
 * The scrollTop one frame of the live follow moves to: the distance to `targetTop`
 * closed by `CHAT_TAIL_FOLLOW_EASE` scaled to that frame's length, so the slide runs
 * at one speed on a 120 Hz display and on a frame that took twice as long. A gap of
 * more than the viewport is a move rather than a slide (a session read that landed
 * many messages), so it lands at once, and so does a gap of a pixel.
 */
export function getTailFollowScrollTop(
  scrollTop: number,
  targetTop: number,
  clientHeight: number,
  frameMs: number,
  ease = CHAT_TAIL_FOLLOW_EASE,
): number {
  const gap = targetTop - scrollTop;
  if (gap <= CHAT_TAIL_FOLLOW_LAND_PX || gap > clientHeight) return targetTop;
  const frames = Math.min(Math.max(frameMs, 0), MAX_FRAME_MS) / CHAT_TAIL_FOLLOW_FRAME_MS;
  return scrollTop + gap * (1 - Math.pow(1 - ease, frames));
}

export function shouldShowScrollToLatest(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  tolerance = CHAT_SCROLL_TAIL_TOLERANCE,
): boolean {
  if (scrollHeight <= clientHeight) return false;
  return !isScrollAtTail(scrollTop, clientHeight, scrollHeight, tolerance);
}

export function getPromptAnchorSpacerHeight(
  targetTop: number,
  contentEnd: number,
  clientHeight: number,
): number {
  const clampedTargetTop = Math.max(0, targetTop);
  if (clampedTargetTop === 0) return 0;

  return Math.max(0, Math.ceil(
    clampedTargetTop + clientHeight - Math.max(0, contentEnd),
  ));
}

/**
 * What the sentinel coming into view asks for: the older page to fetch, or nothing,
 * because a reading position is still restoring, a page is already loading, that page
 * already landed, or there is no session to ask. `widen` means every message is loaded
 * and the window grows instead.
 */
export function olderPageRequest(input: {
  pendingScrollRestore: unknown;
  loadingOlder: boolean;
  hasEarlierMessages: boolean;
  historyCursor: string | null;
  requestedCursor: string | null;
  sessionId: string | null;
}): { kind: "none" } | { kind: "widen" } | { kind: "fetch"; sessionId: string; before: string } {
  // A reading position that has not landed yet outranks the sentinel. While a restore is
  // pending, every page this callback asks for is prepended with its own distance-from-
  // bottom restore, which holds the *bottom* of the content and therefore shoves the
  // viewport back to the top of everything loaded — and with the sentinel still in view,
  // it asks again, page after page. The restore fetches whatever pages it needs itself.
  if (input.pendingScrollRestore) return { kind: "none" };
  // Skip while a page is already loading.
  if (input.loadingOlder) return { kind: "none" };
  if (!input.hasEarlierMessages) {
    // Everything is loaded, yet the sentinel shows: the messages render as more rows
    // than the window holds (an answer and its thinking are two), so widen the window.
    // The observer is renewed with it, in case the sentinel stays in view.
    return { kind: "widen" };
  }
  // Its page already landed; the next cursor has not rendered yet.
  const oldestId = input.historyCursor;
  if (!oldestId || oldestId === input.requestedCursor) return { kind: "none" };
  if (!input.sessionId) return { kind: "none" };
  return { kind: "fetch", sessionId: input.sessionId, before: oldestId };
}

/**
 * The window after a page landed above it. A page prepended above the window widens it
 * by that page, so what the reader was looking at stays mounted and the scroll restore
 * has the same content to hold. Appends (a run's own messages) need nothing: the window
 * always ends at the tail, and a shorter history (a branch switch) leaves it alone.
 */
export function nextVisibleCountForHead(input: {
  previousHead: string | null;
  head: string;
  previousLength: number;
  length: number;
  currentVisibleCount: number;
  pageSize?: number;
}): number {
  const prepended = input.previousHead === null ? 0 : input.length - input.previousLength;
  if (input.previousHead === null || prepended <= 0 || input.previousHead === input.head) {
    return input.currentVisibleCount;
  }
  return input.currentVisibleCount + Math.max(input.pageSize ?? VISIBLE_PAGE_SIZE, prepended);
}

/**
 * The cursor of the page asked for last, kept until the next cursor renders. A page that
 * did not land may be asked for again; a cursor another call set meanwhile stands.
 */
export function nextRequestedCursor(input: {
  before: string;
  landed: unknown;
  requestedCursor: string | null;
}): string | null {
  if (input.requestedCursor !== input.before) return input.requestedCursor;
  return input.landed ? input.before : null;
}

/** A stretch of the active branch: its messages, their entry ids, and what is above it. */
export interface HistoryWindow {
  messages: readonly unknown[];
  entryIds: readonly string[];
  oldestEntryId: string | null;
  hasMore: boolean;
  turnsBefore: number;
}

/**
 * A new read of the branch, starting where the loaded history starts: a reader
 * up there keeps their place, with nothing gone or added above them. What is
 * above an entry never changes, so the loaded part stands as it is. A read that
 * shares no entry with it (another branch, more new messages than one read
 * holds) stays as it came.
 */
export function fromLoadedStart<W extends HistoryWindow>(read: W, loaded: Pick<W, keyof HistoryWindow>): W {
  const above = loaded.entryIds.indexOf(read.entryIds[0]);
  const extra = read.entryIds.indexOf(loaded.entryIds[0]);
  if (above < 0 && extra < 0) return read;
  return {
    ...read,
    messages: [...loaded.messages.slice(0, Math.max(above, 0)), ...read.messages.slice(Math.max(extra, 0))],
    entryIds: [...loaded.entryIds.slice(0, Math.max(above, 0)), ...read.entryIds.slice(Math.max(extra, 0))],
    oldestEntryId: loaded.oldestEntryId,
    hasMore: loaded.hasMore,
    turnsBefore: loaded.turnsBefore,
  };
}

/** How many messages an older page put above the ones `shown`; 0 when anything else changed too. */
export function messagesAddedAbove(
  shown: Pick<HistoryWindow, "messages" | "entryIds">,
  now: Pick<HistoryWindow, "messages" | "entryIds">,
): number {
  const added = now.entryIds.indexOf(shown.entryIds[0]);
  return added > 0 && now.messages.length === added + shown.messages.length && now.messages.at(-1) === shown.messages.at(-1) ? added : 0;
}

// Older history, page by page. The cursor of the older page asked for last is
// kept until the next cursor renders: the page lands, and loadingOlderRef
// clears, a moment before that render, and an observer report in between still
// holds this cursor.

/** Loads the older page before `before`, noting it as the page asked for last. */
export async function loadOlderHistoryPage<T>(
  requestedCursorRef: { current: string | null },
  before: string,
  load: () => Promise<T>,
): Promise<T> {
  requestedCursorRef.current = before;
  const context = await load();
  // Nothing landed, so the same page may be asked for again.
  if (!context && requestedCursorRef.current === before) requestedCursorRef.current = null;
  return context;
}

/** A new cursor rendered: forget the page asked for unless it is that one. */
export function forgetRequestedCursor(requestedCursorRef: { current: string | null }, historyCursor: string | null | undefined): void {
  // A reloaded history can come back to a cursor asked for before.
  if (historyCursor !== requestedCursorRef.current) requestedCursorRef.current = null;
}

/** What the sentinel at the top of the message list acts on when it comes into view. */
export interface HistorySentinelState {
  loadingOlderRef: { current: boolean };
  /** Notes where the reader is, to put them back once rows land above them. */
  captureScrollAnchor: () => void;
  requestedCursorRef: { current: string | null };
  hasEarlierMessages: boolean;
  historyCursor: string | null | undefined;
  /** Read when the sentinel shows. */
  sessionId: () => string | null | undefined;
  setVisibleCount?: (update: (current: number) => number) => void;
  loadOlderPage: (sessionId: string, before: string) => Promise<unknown>;
}

/** The sentinel's IntersectionObserver report: load the next page of older messages. */
export function onHistorySentinel(entries: readonly { isIntersecting: boolean }[], state: HistorySentinelState): void {
  const { loadingOlderRef } = state;
  // One callback can carry several reports, oldest first: a landed page pushed the
  // sentinel out of view and the reader was back at the top before it ran. The
  // last is where the sentinel is now, and no other report comes while it stays.
  if (!entries[entries.length - 1]?.isIntersecting) return;
  // Skip while a page is already loading.
  if (loadingOlderRef.current) return;
  if (!state.hasEarlierMessages) {
    // Everything is loaded, yet the sentinel shows: the window grows over rows
    // still hidden instead of fetching again.
    if (!state.setVisibleCount) return;
    state.captureScrollAnchor();
    state.setVisibleCount((current) => getNextVisibleCount(current));
    return;
  }
  // Fetch the previous page from the server and prepend it (loadContext
  // handles prepend + scroll anchoring).
  const oldestId = state.historyCursor;
  // Its page already landed; the next cursor has not rendered yet.
  if (!oldestId || oldestId === state.requestedCursorRef.current) return;
  const sid = state.sessionId();
  if (!sid) return;
  loadingOlderRef.current = true;
  state.captureScrollAnchor();
  void state.loadOlderPage(sid, oldestId).finally(() => {
    loadingOlderRef.current = false;
  });
}
