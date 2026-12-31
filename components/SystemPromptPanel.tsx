"use client";

import { Component, Fragment, memo, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { createPortal } from "react-dom";
import { copyText } from "@/lib/clipboard";
import { displayPathWithin } from "@/lib/display-path";
import { ActionIcon } from "./ActionIcon";
import { CheckIcon, CloseIcon, SearchIcon, SidePanelIcon } from "./SidebarIcons";
import { usePanelScroll, type ReadingProps } from "./panel-reading";
import type { Translate } from "@/lib/i18n/types";

interface Props extends ReadingProps {
  actionsHost?: HTMLDivElement | null;
  cwd?: string | null;
  loading: boolean;
  onOpenFile?: (filePath: string) => void;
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

interface PromptSection {
  name: string;
  attributes: string;
  start: number;
  body: number;
  end: number;
  after: number;
  children: PromptSection[];
}

// Only whole blocks delimit sections. Inline examples and fenced code belong to Markdown.
function promptSections(prompt: string) {
  const sections: PromptSection[] = [];
  const stack: PromptSection[] = [];
  let fence = "";
  for (const match of prompt.matchAll(/[^\r\n]+/g)) {
    const line = match[0].trim();
    if (fence) {
      if (line.startsWith(fence) && /^(?:`+|~+)$/.test(line)) fence = "";
      continue;
    }
    fence = /^(?:`{3,}|~{3,})/.exec(line)?.[0] ?? "";
    const open = /^<([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*>/.exec(line);
    const close = /<\/([\w.:-]+)\s*>$/.exec(line);
    if (!open && !close) continue;
    const start = match.index + match[0].indexOf(line);
    if (open) {
      if (close && (open[1] !== close[1] || line.indexOf(close[0]) !== close.index)) continue;
      if (stack.length >= 64) return [];
      const body = start + open[0].length;
      stack.push({ name: open[1], attributes: open[2].trim(), start, body, end: body, after: body, children: [] });
    }
    if (!close) continue;
    const index = stack.findLastIndex(section => section.name === close[1]);
    if (index < 0) continue;
    const section = stack[index];
    stack.length = index;
    section.end = start + close.index;
    section.after = start + line.length;
    (stack.at(-1)?.children ?? sections).push(section);
  }
  // An unmatched opener is prose; its complete child sections are still usable.
  for (const section of stack) sections.push(...section.children);
  return sections;
}

class PromptMarkdown extends Component<{ text: string }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    const { text } = this.props;
    if (this.state.failed) return <div className="prompt-plain">{decodePromptEntities(text)}</div>;
    return (
      <div className="markdown-body">
        <ReactMarkdown remarkPlugins={[remarkGfm]} components={{
          // Markdown decodes entities in prose but leaves code literal. Never fetch prompt images.
          code: ({ children, className }) => (
            <code className={className}>{typeof children === "string" ? decodePromptEntities(children) : children}</code>
          ),
          img: ({ alt, src }) => <span>{alt || String(src ?? "")}</span>,
        }}>
          {text}
        </ReactMarkdown>
      </div>
    );
  }
}

const PromptDocument = memo(function PromptDocument({ prompt, cwd, onOpenFile, translate }: { prompt: string; cwd?: string | null; onOpenFile?: (filePath: string) => void; translate: Translate }) {
  function render(start: number, end: number, sections: PromptSection[]) {
    const nodes: ReactNode[] = [];
    function prose(until: number) {
      const text = prompt.slice(start, until);
      if (text.trim()) nodes.push(<PromptMarkdown key={`${start}:${text}`} text={text} />);
    }
    for (const section of sections) {
      prose(section.start);
      const name = section.children.find(child => child.name === "name");
      const hint = section.attributes || (name && prompt.slice(name.body, name.end).trim());
      const instructionPath = section.name === "project_instructions"
        ? decodePromptEntities(/\bpath="([^"]*)"/.exec(section.attributes)?.[1] ?? "")
        : "";
      const instructionName = instructionPath ? displayPathWithin(instructionPath, cwd ?? "") : "";
      nodes.push(
        <details key={section.start}>
          <summary>
            {section.name}{hint && <span> {decodePromptEntities(hint)}</span>}
            {instructionPath && onOpenFile && (
              <button
                type="button"
                className="open-file-key"
                aria-label={translate("chat.openWrittenFile", { name: instructionName })}
                title={instructionName}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onOpenFile(instructionPath);
                }}
              >
                <SidePanelIcon size={14} />
              </button>
            )}
          </summary>
          <div className="prompt-section">{render(section.body, section.end, section.children)}</div>
        </details>,
      );
      start = section.after;
    }
    prose(end);
    return nodes;
  }
  return render(0, prompt.length, promptSections(prompt));
});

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

function PromptReader({ prompt, translate: t, actionsHost, cwd, onOpenFile, readingRef }: Omit<Props, "prompt" | "loading"> & { prompt: string }) {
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
          <div hidden={!!query}><PromptDocument prompt={prompt} cwd={cwd} onOpenFile={onOpenFile} translate={t} /></div>
          {query && <div className="prompt-plain">{parts.map((part, i) => (
            <Fragment key={i}>
              {part}
              {i < count && <mark ref={i === current ? mark : null} aria-current={i === current || undefined}>{query}</mark>}
            </Fragment>
          ))}</div>}
        </div>
      </div>
    </section>
  );
}
