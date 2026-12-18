"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { SlashCommandInfo } from "@/hooks/useAgentSession";
import { ComposerPopup } from "./ComposerPopup";

interface Props {
  opener: HTMLButtonElement;
  commands: SlashCommandInfo[];
  loading?: boolean;
  dormancy: Record<string, boolean>;
  subscribeHeight: (panel: HTMLElement, update: (height: number) => void) => () => void;
  onClose: () => void;
  onSelect: (command: SlashCommandInfo) => void;
  onManage: () => void;
}

export function mobileSkillHeight(viewport: number, available: number, keyboardOpen: boolean) {
  // Search bar, pinned Manage skills footer, panel borders and list padding;
  // snap the rest to whole touch rows.
  const chrome = keyboardOpen ? 93 : 105;
  const cap = Math.min(viewport * (keyboardOpen ? 0.5 : 0.4), available);
  const rows = Math.max(1, Math.min(5, Math.floor((cap - chrome) / 44)));
  return Math.min(cap, chrome + rows * 44);
}

export function filterMobileSkills(commands: SlashCommandInfo[], query: string) {
  const term = query.trim().toLowerCase();
  return term ? commands.filter(command => `/${command.name}`.toLowerCase().includes(term)) : commands;
}

export function MobileSkillPicker({ opener, commands, loading, dormancy, subscribeHeight, onClose, onSelect, onManage }: Props) {
  const { t } = useI18n();
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const results = filterMobileSkills(commands, query);

  useLayoutEffect(() => {
    const panel = panelRef.current!;
    // Focus the dialog, not the search field: browsing shouldn't summon the IME.
    panel.focus({ preventScroll: true });
    const unsubscribe = subscribeHeight(panel, height => {
      const viewport = window.visualViewport?.height ?? window.innerHeight;
      const keyboardOpen = document.documentElement.hasAttribute("data-keyboard-open");
      panel.style.maxHeight = `${mobileSkillHeight(viewport, height, keyboardOpen)}px`;
    });
    function dismissOutside(event: Event) {
      const target = event.target as Node;
      if (!panel.contains(target) && !opener.contains(target)) onClose();
    }
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside);
    return () => {
      unsubscribe();
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside);
    };
  }, [opener, subscribeHeight, onClose]);

  function dismiss() {
    onClose();
    opener.focus({ preventScroll: true });
  }

  return (
    <ComposerPopup
      ref={panelRef}
      className="mobile-skill-picker"
      role="dialog"
      aria-label={t("chat.skills")}
      tabIndex={-1}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          dismiss();
        }
      }}
      header={(
        <div className="mobile-skill-search">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="10.5" cy="10.5" r="7" /><path d="m16 16 5 5" />
          </svg>
          <input type="search" placeholder={t("chat.searchSkills")} aria-label={t("chat.searchSkills")}
            autoComplete="off" autoCapitalize="none" spellCheck={false} value={query}
            onChange={event => {
              setQuery(event.currentTarget.value);
              listRef.current!.scrollTop = 0;
            }} />
          <span aria-live="polite">{t("chat.skillCount", { count: results.length })}</span>
          <button type="button" aria-label={t("chat.close")} onClick={dismiss}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
      )}
      bodyRef={listRef}
      bodyClassName="mobile-skill-list"
      footer={(
        <button type="button" className="mobile-skill-manage" onClick={() => {
          onClose();
          onManage();
        }}>{t("chat.manageSkills")}</button>
      )}
    >
      {results.map(command => {
        const name = command.name.replace(/^skill:/, "");
        return (
          <button type="button" key={command.name} title={command.description} onClick={() => {
            onClose();
            onSelect(command);
          }}>
            <span>{name}</span>
            {dormancy[name] === true && <small>{t("chat.manualSkill")}</small>}
          </button>
        );
      })}
      {!results.length && <p>{t(loading ? "chat.loadingCommands" : "chat.noSkills")}</p>}
    </ComposerPopup>
  );
}
