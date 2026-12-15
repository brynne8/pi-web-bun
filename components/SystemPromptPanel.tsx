"use client";

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { copyText } from "@/lib/clipboard";
import { ActionIcon } from "./ActionIcon";
import { CheckIcon, CloseIcon, SearchIcon } from "./SidebarIcons";
import { usePanelScroll, type ReadingProps } from "./panel-reading";
import type { Translate } from "@/lib/i18n/types";

interface Props extends ReadingProps {
  actionsHost?: HTMLDivElement | null;
  loading: boolean;
  prompt: string | null;
  translate: Translate;
}

// pi escapes the <available_skills> block as XML, so every quote in a skill
// description reaches us as &quot;. This panel is for reading the prompt, so
// unfold those entities back. One pass, left to right: "&amp;quot;" came from a
// literal "&quot;" in the source and must not unfold a second time.
const promptEntities = /&(?:amp|lt|gt|quot|#39|apos);/g;
const promptEntityText: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
};

export function decodePromptEntities(text: string): string {
  return text.replace(promptEntities, (entity) => promptEntityText[entity] ?? entity);
}

export function SystemPromptPanel({ prompt, loading, translate, error, onRetry, ...props }: Props) {
  if (!prompt || error) {
    return (
      <div role="status" className="system-prompt-empty">
        {error ? translate("system.readError") : prompt === "" ? translate("system.empty")
          : loading ? translate("system.loading") : translate("system.load")}
        {error && onRetry && <button type="button" onClick={onRetry}>{translate("system.retry")}</button>}
      </div>
    );
  }
  return <PromptReader {...props} prompt={prompt} translate={translate} />;
}

export function nextPromptMatch(index: number, delta: number, count: number) {
  return count ? (index + delta + count) % count : 0;
}

function PromptReader({ prompt, translate: t, actionsHost, readingRef }: Omit<Props, "prompt" | "loading"> & { prompt: string }) {
  const text = useMemo(() => decodePromptEntities(prompt), [prompt]);
  const [query, setQuery] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [copy, setCopy] = useState<"idle" | "done" | "failed">("idle");
  const findButton = useRef<HTMLButtonElement>(null);
  const manualCopy = useRef<HTMLTextAreaElement>(null);
  const mark = useRef<HTMLElement>(null);
  const scroll = usePanelScroll(readingRef, "promptTop");
  const parts = useMemo(() => query ? text.split(query) : [text], [query, text]);
  const count = parts.length - 1;
  const current = index < count ? index : 0;
  const move = (delta: number) => setIndex(nextPromptMatch(current, delta, count));
  const toggleFind = () => {
    setIndex(0);
    setQuery(query === null ? "" : null);
    if (query !== null) findButton.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el || !mark.current) return;
    el.scrollTop += mark.current.getBoundingClientRect().top - el.getBoundingClientRect().top - el.clientHeight / 3;
  }, [parts, current, scroll]);

  useEffect(() => {
    if (copy === "failed") {
      manualCopy.current?.focus({ preventScroll: true });
      manualCopy.current?.select();
    }
    if (copy !== "done") return;
    const timer = window.setTimeout(() => setCopy("idle"), 1800);
    return () => window.clearTimeout(timer);
  }, [copy]);

  const actions = (
    <div className="prompt-actions">
      <button type="button" ref={findButton} title={t("system.find")} aria-label={t("system.find")}
        aria-expanded={query !== null} onClick={toggleFind}><SearchIcon size={16} /></button>
      <button type="button" title={t("system.copy")} aria-label={t("system.copy")}
        onClick={async () => {
          try {
            await copyText(text);
            setCopy("done");
          } catch {
            setCopy("failed");
          }
        }}>
        {copy === "done" ? <CheckIcon size={16} /> : <ActionIcon name="copy" size={16} />}
      </button>
      <span role="status" className="prompt-copy-status">{copy === "done" && t("i18n.copied")}</span>
    </div>
  );

  return (
    <section className="system-prompt-panel" aria-label={t("system.prompt")}>
      {actionsHost ? createPortal(actions, actionsHost) : actionsHost === undefined && actions}
      {query !== null && (
        <div className="prompt-search">
          <input autoFocus value={query} aria-label={t("system.find")} placeholder={t("system.find")}
            onChange={(event) => { setQuery(event.target.value); setIndex(0); }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              move(event.shiftKey ? -1 : 1);
            }} />
          <span role="status">{count ? `${current + 1}/${count}` : "0"}</span>
          <button type="button" aria-label={t("system.previousMatch")} title={t("system.previousMatch")} disabled={!count} onClick={() => move(-1)}>↑</button>
          <button type="button" aria-label={t("system.nextMatch")} title={t("system.nextMatch")} disabled={!count} onClick={() => move(1)}>↓</button>
          <button type="button" data-end-prompt-find aria-label={t("system.endFind")} title={t("system.endFind")} onClick={toggleFind}><CloseIcon size={16} /></button>
        </div>
      )}
      {copy === "failed" && (
        <label className="system-prompt-empty">
          {t("system.manualCopy")}
          <textarea readOnly rows={2} ref={manualCopy} value={text} onBlur={() => setCopy("idle")} />
        </label>
      )}
      <div className="system-prompt-scroll" tabIndex={0} ref={scroll}>
        <div className="system-prompt-text">
          {parts.map((part, i) => (
            <Fragment key={i}>
              {part}
              {i < count && <mark ref={i === current ? mark : null} aria-current={i === current || undefined}>{query}</mark>}
            </Fragment>
          ))}
        </div>
      </div>
    </section>
  );
}
