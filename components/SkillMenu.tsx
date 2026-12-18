"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/hooks/useI18n";
import type { SlashCommandInfo } from "@/hooks/useAgentSession";
import { isDormantSkillCommand } from "@/lib/composer-slash-commands";
import { ComposerPopup } from "./ComposerPopup";
import { SelectorRow } from "./SelectorRow";
import { placeSidebarMenu } from "./SidebarMenu";

/** At this many skills the popup gets a filter field, as the model picker does. */
const SKILL_FILTER_MIN = 6;

interface Props {
  opener: HTMLButtonElement | null;
  rect: DOMRect;
  commands: SlashCommandInfo[];
  loading?: boolean;
  dormancy: Record<string, boolean>;
  onClose: () => void;
  onSelect: (command: SlashCommandInfo) => void;
  onManage: () => void;
}

export function filterSkills(commands: SlashCommandInfo[], query: string): SlashCommandInfo[] {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return commands;
  return commands.filter((command) => `/${command.name}`.toLowerCase().includes(wanted)
    || (command.description ?? "").toLowerCase().includes(wanted));
}

/**
 * The composer's desktop skills popup: the same shell as the model picker
 * (ComposerPopup + SelectorRow), with the filter in the fixed header, the
 * list scrolling in the middle, and Manage skills pinned in the footer.
 */
export function SkillMenu({ opener, rect, commands, loading, dormancy, onClose, onSelect, onManage }: Props) {
  const { t } = useI18n();
  const menuRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState("");
  const [active, setActive] = useState(0);
  const shown = useMemo(() => filterSkills(commands, filter), [commands, filter]);
  const showFilter = commands.length >= SKILL_FILTER_MIN;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    setActive(0);
  }, [filter, commands.length]);

  // Place above the trigger when there is no room below, clamped to the viewport.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const viewport = window.visualViewport;
    const position = () => {
      const box = menu.getBoundingClientRect();
      const { left, top } = placeSidebarMenu({ kind: "rect", rect, align: "start" }, { width: box.width, height: box.height }, {
        left: viewport?.offsetLeft ?? 0,
        top: viewport?.offsetTop ?? 0,
        width: viewport?.width ?? window.innerWidth,
        height: viewport?.height ?? window.innerHeight,
      });
      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
    };
    position();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(position);
    observer?.observe(menu);
    window.addEventListener("resize", position);
    viewport?.addEventListener("resize", position);
    viewport?.addEventListener("scroll", position);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", position);
      viewport?.removeEventListener("resize", position);
      viewport?.removeEventListener("scroll", position);
    };
  }, [rect, showFilter, commands.length]);

  useEffect(() => {
    if (showFilter) filterRef.current?.focus({ preventScroll: true });
    else menuRef.current?.focus({ preventScroll: true });
  }, [showFilter]);

  // Keys and outside presses reach the popup before the composer's own handlers.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (shown.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        setActive((index) => (event.key === "ArrowDown"
          ? (index + 1) % shown.length
          : (index - 1 + shown.length) % shown.length));
        return;
      }
      if (event.key === "Enter" && !event.isComposing && shown.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        const command = shown[Math.min(active, shown.length - 1)];
        if (command) {
          onCloseRef.current();
          onSelect(command);
        }
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!menuRef.current || (target && menuRef.current.contains(target))) return;
      if (target && opener?.contains(target)) return;
      onCloseRef.current();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [opener, shown, active, onSelect]);

  // Return focus to the trigger unless the user moved it elsewhere.
  useEffect(() => {
    const menu = menuRef.current;
    return () => {
      const current = document.activeElement;
      if (current && current !== document.body && menu && !menu.contains(current)) return;
      opener?.focus({ preventScroll: true });
    };
  }, [opener]);

  const maxHeight = "min(320px, calc(var(--app-viewport-height, 100dvh) * .4))";
  const header = showFilter ? (
    <div className="composer-popup-search">
      <input
        ref={filterRef}
        className="composer-popup-search-input"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        placeholder={t("chat.searchSkills")}
        aria-label={t("chat.searchSkills")}
        autoComplete="off"
        spellCheck={false}
      />
    </div>
  ) : undefined;

  return createPortal(
    <ComposerPopup
      ref={menuRef}
      role="listbox"
      aria-label={t("chat.skills")}
      tabIndex={-1}
      className="motion-open-up skill-menu"
      style={{
        position: "fixed", left: 0, top: 0, zIndex: 400,
        // Sized by its own rows, as the model picker is, not to a fixed width.
        width: "max-content",
        minWidth: Math.max(0, Math.min(rect.width, window.innerWidth - 16)),
        maxWidth: Math.max(0, Math.min(window.innerWidth - 16, window.innerWidth - rect.left - 8)),
        maxHeight,
      }}
      header={header}
      footer={<button type="button" className="composer-manage" onClick={() => { onClose(); onManage(); }}>{t("chat.manageSkills")}</button>}
    >
      {shown.length === 0 ? (
        <div style={{ padding: "8px 12px", color: "var(--text-dim)", fontSize: 12 }}>
          {t(loading ? "chat.loadingCommands" : "chat.noSkills")}
        </div>
      ) : shown.map((command, index) => {
        const dormant = isDormantSkillCommand(command, dormancy);
        const name = command.name.replace(/^skill:/, "");
        return (
          <SelectorRow
            key={command.name}
            active={index === Math.min(active, shown.length - 1)}
            onSelect={() => { onClose(); onSelect(command); }}
            trailing={dormant && <span className="composer-popup-row-note">{t("chat.manualSkill")}</span>}
          >
            <span className="composer-popup-row-label" title={command.description} onMouseEnter={() => setActive(index)}>/{name}</span>
          </SelectorRow>
        );
      })}
    </ComposerPopup>,
    document.body,
  );
}
