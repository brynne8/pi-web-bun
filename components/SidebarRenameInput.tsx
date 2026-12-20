import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";

// Move only the owning list. scrollIntoView can also pan the drawer and page.
export function trackRename(input: HTMLInputElement, list: HTMLElement) {
  const original = list.scrollTop;
  const reveal = () => {
    const field = input.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    if (!list.clientHeight) return;
    if (field.bottom > box.bottom) list.scrollTop += field.bottom - box.bottom + 6;
    else if (field.top < box.top) list.scrollTop -= box.top - field.top + 6;
  };
  const observer = new ResizeObserver(reveal);
  observer.observe(list);
  reveal();
  return () => {
    observer.disconnect();
    list.scrollTop = original;
  };
}

export function SidebarRenameInput({ initialValue, label, maxLength, onCommit, onCancel, file }: {
  initialValue: string;
  label: string;
  maxLength?: number;
  onCommit: (value: string) => void;
  onCancel: () => void;
  file?: "directory" | "file";
}) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const input = inputRef.current!;
    const list = input.closest<HTMLElement>(".session-tree-scroll, .sidebar-files-scroll");
    const restore = list && trackRename(input, list);
    setFooter(list?.parentElement ?? null);
    input.focus({ preventScroll: !!list });
    // Select a filename without its extension, but keep dotfiles whole.
    const dot = file === "file" ? initialValue.lastIndexOf(".") : -1;
    input.setSelectionRange(0, dot > 0 ? dot : initialValue.length);
    return restore ?? undefined;
  }, [initialValue, file]);

  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const value = inputRef.current!.value;
    if (save) onCommit(value);
    else onCancel();
  };
  return <>
    <input
      ref={inputRef}
      className={file ? "file-tree-rename" : "session-tree-rename"}
      dir="auto"
      aria-label={label}
      maxLength={maxLength}
      defaultValue={initialValue}
      spellCheck={file ? false : undefined}
      onClick={event => event.stopPropagation()}
      onBlur={() => finish(true)}
      onKeyDown={event => {
        if (file || event.key === "Escape") event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault();
          finish(event.key === "Enter");
        }
      }}
    />
    {footer && createPortal(
      <div className="sidebar-rename-actions" onPointerDown={event => event.preventDefault()}
        onClick={event => event.stopPropagation()}>
        <button type="button" onClick={() => finish(false)}>{t("i18n.cancel")}</button>
        <button type="button" onClick={() => finish(true)}>{t("i18n.save")}</button>
      </div>, footer)}
  </>;
}
