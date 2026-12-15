import { useLayoutEffect, useRef, type RefObject } from "react";

/** Owned by the shell for the lifetime of the current session, not persisted. */
export interface PanelReadingState {
  promptTop?: number;
  toolName?: string;
  toolTop?: number;
}

export interface ReadingProps {
  readingRef?: RefObject<PanelReadingState>;
  error?: boolean;
  onRetry?: () => void;
}

type ScrollKey = "promptTop" | "toolTop";

export function restorePanelScroll(el: HTMLElement, state: PanelReadingState, key: ScrollKey) {
  el.scrollTop = state[key] ?? 0;
  const save = () => { state[key] = el.scrollTop; };
  el.addEventListener("scroll", save);
  return () => el.removeEventListener("scroll", save);
}

export function usePanelScroll(readingRef: ReadingProps["readingRef"], key: ScrollKey) {
  const scroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scroll.current && readingRef?.current) {
      return restorePanelScroll(scroll.current, readingRef.current, key);
    }
  }, [readingRef, key]);
  return scroll;
}
