"use client";

import { ActionIcon } from "./ActionIcon";
import { workspaceDisplayPath } from "@/lib/project-groups";

import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";
import { useIsMobile } from "@/hooks/useIsMobile";
import { hasUnsavedFileDraft, isFileDraftDirty, useFileDraft } from "@/lib/file-drafts";
import { CheckIcon, ChevronIcon } from "./SidebarIcons";
import { SidebarMenu } from "./SidebarMenu";
import { getFileIcon } from "./FileIcons";
import { useHorizontalStrip } from "@/hooks/useHorizontalStrip";
import { useI18n } from "@/hooks/useI18n";
import type { FileLineRange } from "@/lib/file-links";
import type { FileViewerDisplayMode, FileViewerState } from "@/lib/file-viewer-state";

export interface Tab {
  id: string;
  label: string;
  filePath: string;
  /** File tabs carry no kind: the panel's other tabs are a terminal, a sub-agent's work, a side chat, one read's slice, one turn's changed files, or one task's log. */
  kind?: "terminal" | "agent" | "side" | "read-snapshot" | "turn-changes" | "bg-output" | "extension";
  readRange?: string;
  closing?: boolean;
  sourceSessionId?: string | null;
  initialDisplayMode?: FileViewerDisplayMode;
  /** PDF page requested by the link that opened this tab (`#page=N`). */
  page?: number;
  /** Lines requested by the link that opened this tab (`:42`, `:10-20`); dropped once its viewer reports. */
  lines?: FileLineRange;
  viewerState?: FileViewerState;
  viewerRevision?: number;
}

export interface TabBarProps {
  tabs: Tab[];
  activeTabId: string;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onReorderTab?: (source: string, target: string, after: boolean) => void;
}

// Only the active viewer owns navigation. Kept viewers must not leave a
// portaled menu or keyboard handler behind when another tab takes over.
export const FileTabsContext = createContext<TabBarProps | null>(null);

export function fileTabLabel(tab: Tab, tabs: Tab[]): string {
  const label = workspaceDisplayPath(tab.label);
  if (tab.kind) return label;
  const parts = (path: string) => path.split(/[\\/]+/).filter(Boolean);
  const siblings = tabs.filter(other => !other.kind && other.id !== tab.id && other.label === tab.label);
  if (!siblings.length) return label;
  const displayPath = workspaceDisplayPath(tab.filePath);
  const path = parts(displayPath);
  const others = siblings.map(other => parts(workspaceDisplayPath(other.filePath)));
  for (let count = 2; count <= path.length; count++) {
    const suffix = path.slice(-count).join("/");
    if (!others.some(other => other.slice(-count).join("/") === suffix)) return suffix;
  }
  return displayPath;
}

// The next viewer owns a different toolbar. Never steal focus from a dialog or editor.
function focusNextPreview(control: ".file-picker-trigger" | ".file-viewer-close") {
  requestAnimationFrame(() => {
    if (document.activeElement === document.body) {
      const panel = document.querySelector("#file-panel.right-panel-open");
      const next = panel?.querySelector<HTMLElement>(`${control}, [role="tab"][aria-selected="true"]`)
        ?? panel?.querySelector<HTMLElement>(".workspace-rail-head strong");
      next?.focus({ preventScroll: true });
    }
  });
}

export function CloseCurrentFileButton() {
  const tabs = useContext(FileTabsContext);
  const { t } = useI18n();
  if (!tabs) return null;
  const label = t("files.closeCurrent");
  const close = () => {
    tabs.onCloseTab(tabs.activeTabId);
    focusNextPreview(".file-viewer-close");
  };
  return (
    <button type="button" className="file-viewer-close" data-file-hint={label} aria-label={label} onClick={close}>
      <ActionIcon name="close" size={17} />
    </button>
  );
}

export function FilePickerFallback() {
  const tabs = useContext(FileTabsContext);
  const toolbar = useRef<HTMLDivElement>(null);
  // An evicted preview replaces its loading toolbar once the file arrives.
  useLayoutEffect(() => () => {
    const focused = document.activeElement;
    if (!focused || !toolbar.current?.contains(focused)) return;
    focusNextPreview(focused.matches(".file-viewer-close") ? ".file-viewer-close" : ".file-picker-trigger");
  }, []);
  if (!tabs) return null;
  return (
    <div ref={toolbar} className="file-viewer-toolbar">
      <div className="file-viewer-controls">
        <FilePicker {...tabs} />
        <CloseCurrentFileButton />
      </div>
    </div>
  );
}

export function FilePicker({ tabs, activeTabId, onSelectTab, onCloseTab, onReorderTab, mode }: TabBarProps & { mode?: string }) {
  const { t } = useI18n();
  const mobile = useIsMobile();
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  const active = tabs.find(tab => tab.id === activeTabId)!;
  const draft = useFileDraft(active.filePath);
  const dirty = !active.kind && isFileDraftDirty(draft);
  const name = fileTabLabel(active, tabs);
  const basename = workspaceDisplayPath(active.label);
  const directory = name === basename ? "" : name.slice(0, -basename.length - 1);
  const view = active.kind === "read-snapshot" ? t("readPanel.snapshot") : mode;
  const detail = [directory, view].filter(Boolean).join(" · ");
  const label = t("activity.openTabs") + " · " + tabs.length;
  const rect = opener?.getBoundingClientRect();
  const activate = (id: string, close = false) => {
    setOpener(null);
    if (close) onCloseTab(id);
    else onSelectTab(id);
    focusNextPreview(".file-picker-trigger");
  };
  return (
    <>
      <button type="button" className="file-picker-trigger" aria-haspopup="dialog" aria-expanded={!!opener}
        data-file-hint={workspaceDisplayPath(active.filePath)} aria-label={label + ": " + name + (view ? " · " + view : "")}
        onClick={event => setOpener(event.currentTarget)}
        onKeyDown={event => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpener(event.currentTarget);
          }
        }}
        onAuxClick={event => { if (event.button === 1) activate(activeTabId, true); }}>
        <span className="file-picker-text">
          <bdi><span>{basename}</span></bdi>
          {detail && <small>{detail}</small>}
        </span>
        {dirty && <span className="file-picker-dirty">●</span>}
        <span style={{ transform: "rotate(90deg)" }}><ChevronIcon size={14} /></span>
      </button>
      {opener && rect && (
        <SidebarMenu open sheet={mobile} title={label} ariaLabel={label} cancelLabel={t("sidebar.cancel")}
          width={Math.min(420, opener.parentElement?.clientWidth ?? 300)}
          anchor={{ kind: "rect", rect, align: "start" }} returnFocusTo={opener} onClose={() => setOpener(null)}>
          <div className="file-picker-list" style={mobile ? undefined : { maxHeight: Math.min(336, window.innerHeight - rect.bottom - 24) }}>
            {!mobile && <div className="sidebar-menu-header">{label}</div>}
            <FilePickerRows tabs={tabs} activeTabId={activeTabId} onReorderTab={onReorderTab}
              onSelectTab={activate} onCloseTab={id => activate(id, true)} />
          </div>
        </SidebarMenu>
      )}
    </>
  );
}

export function FilePickerRows({ tabs, activeTabId, onSelectTab, onCloseTab, onReorderTab }: TabBarProps) {
  const { t } = useI18n();
  const dragging = useRef<string | null>(null);
  return tabs.map(tab => {
    const current = tab.id === activeTabId;
    const path = workspaceDisplayPath(tab.filePath);
    const itemName = workspaceDisplayPath(tab.label);
    const folder = path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
    const description = tab.kind === "terminal" ? t("terminal.tabLabel", { name: itemName })
      : tab.kind === "agent" ? t("subagent.tabLabel", { name: itemName })
      : tab.kind === "side" ? t("sideChat.tabLabel")
      : tab.kind === "read-snapshot" ? [tab.readRange ? t("readPanel.range", { lines: tab.readRange }) : t("readPanel.snapshot"), folder].filter(Boolean).join(" · ")
      : tab.kind === "turn-changes" ? t("chat.turnChangesTitle")
      : tab.kind === "extension" ? t("chat.extensionPanel")
      : tab.kind ? t("activity.tab") : folder;
    const accessibleName = !tab.kind ? path
      : tab.kind === "read-snapshot" ? itemName + " · " + description
      : tab.kind === "turn-changes" ? itemName + " · " + description
      : ["terminal", "agent"].includes(tab.kind) ? description
      : description + ": " + itemName;
    const close = t(tab.kind === "terminal" ? "terminal.close" : "i18n.close");
    return (
      <div key={tab.id} className={current ? "file-picker-row is-current" : "file-picker-row"} data-kind={tab.kind ?? "file"}
        draggable={!!onReorderTab} onDragStart={event => {
          dragging.current = tab.id;
          event.dataTransfer.setData("text/plain", path);
          event.dataTransfer.effectAllowed = "move";
        }} onDragEnd={() => { dragging.current = null; }}
        onDragOver={event => { if (dragging.current) event.preventDefault(); }}
        onDrop={event => {
          if (!dragging.current) return;
          event.preventDefault();
          event.stopPropagation();
          const box = event.currentTarget.getBoundingClientRect();
          onReorderTab?.(dragging.current, tab.id, event.clientY >= box.top + box.height / 2);
          dragging.current = null;
        }}>
        <button type="button" data-sidebar-menu-item="" data-sidebar-menu-autofocus={current ? "" : undefined}
          aria-current={current || undefined} title={path} aria-label={accessibleName}
          onFocus={event => event.currentTarget.scrollIntoView({ block: "nearest" })}
          onClick={() => onSelectTab(tab.id)}
          onAuxClick={event => { if (event.button === 1 && !tab.closing) onCloseTab(tab.id); }}
          onKeyDown={event => {
            if (event.key === "Delete" && !tab.closing) { event.preventDefault(); onCloseTab(tab.id); }
          }}>
          <span>{current && <CheckIcon size={14} />}</span>
          <span className="file-picker-text"><bdi>{itemName}{!tab.kind && hasUnsavedFileDraft(tab.filePath) && " •"}</bdi>
            {description && <small><span>{description}</span></small>}
          </span>
        </button>
        <button type="button" disabled={tab.closing} data-file-hint={close} aria-label={close + " " + (tab.kind ? itemName : path)}
          onClick={() => onCloseTab(tab.id)}><ActionIcon name="close" /></button>
      </div>
    );
  });
}

export function TabBar({ tabs, activeTabId, onSelectTab, onCloseTab, onReorderTab }: TabBarProps) {
  const { t } = useI18n();
  const [hoveredClose, setHoveredClose] = useState<string | null>(null);
  // The strip has no scrollbar (globals.css): a vertical wheel scrolls it
  // sideways, and an opened or selected tab is brought into view.
  const listRef = useHorizontalStrip<HTMLDivElement>('[role="tab"][aria-selected="true"]', `${tabs.length}\n${activeTabId}`);
  const draggedId = useRef<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; after: boolean } | null>(null);

  return (
    <div
      ref={listRef}
      role="tablist"
      className="tabbar-scroll"
      style={{
        // The scrollbar is hidden (globals.css): it would take its height out
        // of the bar (--top-bar-height), squeezing the tabs or clipping their tops (#1225).
        display: "flex",
        alignItems: "stretch",
        background: "var(--bg-panel)",
        overflowX: "auto",
        overflowY: "hidden",
        flexShrink: 0,
        height: "var(--top-bar-height)",
      }}
    >
      {tabs.map((tab) => {
        const isActive = tab.id === activeTabId;
        const label = fileTabLabel(tab, tabs);
        const directory = label === workspaceDisplayPath(tab.label) ? "" : label.slice(0, label.lastIndexOf("/"));
        return (
          <div
            key={tab.id}
            role="tab"
            title={workspaceDisplayPath(tab.filePath)}
            data-kind={tab.kind ?? "file"}
            aria-label={tab.kind === "terminal" ? t("terminal.tabLabel", { name: tab.label }) : tab.kind === "agent" ? t("subagent.tabLabel", { name: tab.label }) : tab.kind === "read-snapshot" ? t("readPanel.tabLabel", { name: tab.label }) : tab.kind === "side" ? t("sideChat.tabLabel") : label}
            aria-selected={isActive}
            draggable={Boolean(onReorderTab)}
            onDragStart={(event) => {
              if (!onReorderTab) return;
              draggedId.current = tab.id;
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", workspaceDisplayPath(tab.filePath));
            }}
            onDragOver={(event) => {
              if (!draggedId.current || draggedId.current === tab.id) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              const rect = event.currentTarget.getBoundingClientRect();
              const after = event.clientX >= rect.left + rect.width / 2;
              setDropTarget((prev) => prev?.id === tab.id && prev.after === after ? prev : { id: tab.id, after });
            }}
            onDrop={(event) => {
              if (!draggedId.current || draggedId.current === tab.id) return;
              event.preventDefault();
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              onReorderTab?.(draggedId.current, tab.id, event.clientX >= rect.left + rect.width / 2);
              draggedId.current = null;
              setDropTarget(null);
            }}
            onDragLeave={(event) => {
              if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
              setDropTarget((prev) => prev?.id === tab.id ? null : prev);
            }}
            onDragEnd={() => { draggedId.current = null; setDropTarget(null); }}
            tabIndex={isActive || (!activeTabId && tabs[0].id === tab.id) ? 0 : -1}
            onKeyDown={(event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onSelectTab(tab.id);
              } else if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
                event.preventDefault();
                const index = tabs.findIndex((item) => item.id === tab.id);
                const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
                  : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
                onSelectTab(tabs[next].id);
                (event.currentTarget.parentElement?.children[next] as HTMLElement)?.focus();
              }
            }}
            onClick={() => onSelectTab(tab.id)}
            onMouseDown={(e) => {
              if (e.button === 1) e.preventDefault();
            }}
            onAuxClick={(e) => {
              if (e.button !== 1) return;
              e.preventDefault();
              e.stopPropagation();
              if (!tab.closing) onCloseTab(tab.id);
            }}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "var(--tab-gap, 6px)",
              paddingInline: "var(--tab-padding, 12px 6px)",
              borderRight: "1px solid var(--border)",
              background: isActive ? "var(--bg)" : "var(--bg-panel)",
              cursor: "pointer",
              fontSize: 12,
              color: isActive ? "var(--text)" : "var(--text-muted)",
              whiteSpace: "nowrap",
              maxWidth: "var(--tab-max, 180px)",
              minWidth: "var(--tab-min, 80px)",
              flexShrink: 0,
              userSelect: "none",
              boxShadow: dropTarget?.id === tab.id ? `inset ${dropTarget.after ? "-2px" : "2px"} 0 var(--accent)` : undefined,
            }}
          >
            <span className="panel-tab-icon" style={{ flexShrink: 0, opacity: isActive ? 1 : 0.7 }}>
              {tab.kind === "bg-output" ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" />
                </svg>
              ) : tab.kind === "terminal" ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" />
                </svg>
              ) : tab.kind === "agent" ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="5" y="7" width="14" height="11" rx="2" /><path d="M9 11h.01M15 11h.01M9 15h6M12 7V4M10 4h4" />
                </svg>
              ) : tab.kind === "side" ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 12a8 8 0 0 1-8 8H5.5a2 2 0 0 1-1.4-3.4A8 8 0 1 1 21 12z" />
                </svg>
              ) : tab.kind === "extension" ? (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M10 3h4v3a2 2 0 1 0 4 0V3h3v7h-3a2 2 0 1 0 0 4h3v7h-7v-3a2 2 0 1 0-4 0v3H3v-7h3a2 2 0 1 0 0-4H3V3h7z" />
                </svg>
              ) : getFileIcon(tab.label, 13)}
            </span>
            <span
              dir="auto"
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                flex: 1,
                fontWeight: isActive ? 500 : 400,
              }}
            >
              {directory ? (
                <>
                  <span className="panel-tab-wide">{label}</span>
                  <span className="panel-tab-compact">{workspaceDisplayPath(tab.label)}<small>{directory}</small></span>
                </>
              ) : label}
            </span>
            <button
              draggable={false}
              onDragStart={(event) => event.stopPropagation()}
              disabled={tab.closing}
              onClick={(e) => { e.stopPropagation(); onCloseTab(tab.id); }}
              onMouseEnter={() => setHoveredClose(tab.id)}
              onMouseLeave={() => setHoveredClose(null)}
              style={{
                display: "flex", alignItems: "center", justifyContent: "center",
                width: 24, height: 24,
                background: hoveredClose === tab.id ? "var(--bg-hover)" : "transparent",
                border: "none",
                borderRadius: 4,
                color: hoveredClose === tab.id ? "var(--text)" : "var(--text-dim)",
                cursor: "pointer",
                padding: 0,
                flexShrink: 0,
              }}
               title={t(tab.kind === "terminal" ? "terminal.close" : "i18n.close")}
               aria-label={`${t(tab.kind === "terminal" ? "terminal.close" : "i18n.close")} ${label}`}
            >
              <ActionIcon name="close" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
