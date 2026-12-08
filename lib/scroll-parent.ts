/**
 * The nearest ancestor that scrolls vertically, if any. A transcript row is
 * inside the chat's scroller, so a hook that has to know what the reader can
 * see reads the box of that element, never the window's.
 */
export function scrollParent(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const overflow = getComputedStyle(parent).overflowY;
    if (overflow === "auto" || overflow === "scroll") return parent;
  }
  return null;
}
