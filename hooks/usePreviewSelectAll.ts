"use client";

import { useEffect, useRef, type RefObject } from "react";

interface PreviewSelectAllOptions {
  /**
   * Text Copy writes while the select-all selection stands: a windowed view
   * renders fewer lines than it holds. Return null to copy the selected DOM.
   */
  allText?: () => string | null;
}

/**
 * Cmd/Ctrl+A selects the preview's own content while focus is inside its shell,
 * not the whole page. Fields, editors and open menus inside it keep the native
 * shortcut. The content box carries `tabIndex={-1}`, so a click inside it moves
 * focus into the shell and the shortcut knows which preview the reader means.
 */
export function usePreviewSelectAll(
  shellRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
  options: PreviewSelectAllOptions = {},
): void {
  const allTextRef = useRef(options.allText);
  allTextRef.current = options.allText;

  useEffect(() => {
    // The text one select-all stood for: kept across repeated Copies, gone once
    // a pointer lands anywhere or another key is pressed.
    let copyAll: string | null = null;
    const clear = () => { copyAll = null; };

    const onKeyDown = (event: KeyboardEvent) => {
      // Pressing a chord fires a keydown for the modifier alone first: it changes
      // no selection, so it must not drop the pending Select-all text.
      if (event.key === "Meta" || event.key === "Control" || event.key === "Shift" || event.key === "Alt") return;
      const command = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
      // The Copy that spends the pending text starts with this keydown: keep it
      // for the copy event that follows.
      if (command && event.key.toLowerCase() === "c") return;
      if (!command || event.key.toLowerCase() !== "a") { clear(); return; }
      if (event.defaultPrevented) return;
      const shell = shellRef.current;
      const content = contentRef.current;
      const active = document.activeElement as HTMLElement | null;
      if (!shell || !content || shell.getClientRects().length === 0) return;
      if (!active || !shell.contains(active)) return;
      // A field, editor or open menu inside the shell owns its own select-all.
      if (typeof active.closest === "function"
        && active.closest("input, textarea, select, [contenteditable='true'], [role='menu'], [role='dialog']")) return;
      event.preventDefault();
      const selection = window.getSelection();
      if (!selection) return;
      const range = document.createRange();
      range.selectNodeContents(content);
      selection.removeAllRanges();
      selection.addRange(range);
      copyAll = allTextRef.current?.() ?? null;
    };

    const onCopy = (event: ClipboardEvent) => {
      if (copyAll === null) return;
      const text = copyAll;
      if (!event.clipboardData) return;
      event.preventDefault();
      event.clipboardData.setData("text/plain", text);
    };

    const onPointerDown = () => clear();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("copy", onCopy, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("copy", onCopy, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [shellRef, contentRef]);
}
