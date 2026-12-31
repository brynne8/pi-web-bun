import { isInterruptKey, type InterruptKeyPress } from "./interrupt-key.ts";

// The composer's key handling: what Enter, Tab, the arrows and Escape do, and which of
// them a popup menu or an IME composition takes first. Kept out of the component so a
// test can drive it with a plain event object.

export const COMPOSITION_END_ENTER_GRACE_MS = 100;

/** The part of a keyboard event the composer's handler reads. */
export interface ComposerKeyEvent {
  key: string;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  nativeEvent: { isComposing?: boolean; keyCode?: number; code?: string };
  preventDefault(): void;
}

export interface ComposerKeyDownDeps<SlashCommand = unknown, AtMatch = unknown, HashMatch = unknown> {
  /** The extension slash-command argument list under the caret, when one can show. */
  argumentCompletion?: ComposerArgumentCompletionDeps;
  isMobile: boolean;
  enterSendMode: "enter" | "ctrlEnter";
  isStreaming: boolean;
  /** When the last IME composition ended, on `Date.now()`'s clock. */
  lastCompositionEndAtRef: { current: number };
  isComposingRef: { current: boolean };
  now: () => number;
  historyMenuOpen: boolean;
  extensionUiOpen: boolean;
  inputHistory: string[];
  historyActiveIndex: number;
  setHistoryActiveIndex: (index: number | ((index: number) => number)) => void;
  setHistoryMenuOpen: (open: boolean) => void;
  applyHistoryInput: (text: string) => void;
  slashMenuOpen: boolean;
  slashQuery: string | null;
  displayedSlashCommands: SlashCommand[];
  slashActiveIndex: number;
  setSlashActiveIndex: (index: number) => void;
  setSlashMenuOpen: (open: boolean) => void;
  getNextSlashIndex: (direction: "down" | "up" | "right" | "left") => number;
  applySlashCommand: (command: SlashCommand) => void;
  submitsSlashCommandOnEnter: (message: string, command: SlashCommand, isStreaming: boolean) => boolean;
  value: string;
  /** Tab on a Markdown list item: nests or moves it back out; false lets the key move focus. */
  indentList?: (direction: "indent" | "outdent") => boolean;
  atMenuOpen: boolean;
  atQuery: unknown;
  atMatches: AtMatch[];
  atActiveIndex: number;
  setAtActiveIndex: (index: number | ((index: number) => number)) => void;
  setAtMenuOpen: (open: boolean) => void;
  cycleListIndex: (index: number, length: number, delta: number) => number;
  applyAtCompletion: (match: AtMatch) => void;
  /** The `#` session menu: the @ menu's shape, over the sessions a quote can name. */
  hashMenuOpen: boolean;
  hashQuery: unknown;
  hashMatches: HashMatch[];
  hashActiveIndex: number;
  setHashActiveIndex: (index: number) => void;
  setHashMenuOpen: (open: boolean) => void;
  applyHashCompletion: (session: HashMatch) => void;
  onAbort?: () => void;
  /** PageUp / PageDown scroll the transcript above, as pi's fullscreen TUI does (#2351). */
  onScrollTranscript?: (direction: "up" | "down") => void;
  textareaRef?: { current: { scrollHeight?: number; clientHeight?: number; scrollTop?: number } | null };
  onSteer?: (...args: never[]) => void;
  onFollowUp?: (...args: never[]) => void;
  suggestionShown?: boolean;
  acceptSuggestion?: () => void;
  dismissSuggestion?: () => void;
  sendQueued: (mode: "steer" | "followup") => void;
  handleSend: (...args: never[]) => void;
}

export interface ComposerArgumentCompletionDeps {
  /** The snapshot the caret's argument names, or null when the caret is outside one. */
  snapshotForCaret(): string | null;
  /** Whether a result list is showing for that snapshot. */
  hasResults(snapshot: string): boolean;
  /** Whether Escape belongs to the completion: a list showing, a request in flight, or one suppressed. */
  ownsEscape(snapshot: string): boolean;
  /** Keeps a dismissed snapshot from reopening until the caret leaves it. */
  suppress(snapshot: string): void;
  invalidate(): void;
  items: Array<{ value: string; label: string }>;
  activeIndex: number;
  setActiveIndex(index: number | ((index: number) => number)): void;
  apply(item: { value: string; label: string }): void;
}

export function handleComposerKeyDown<SlashCommand, AtMatch, HashMatch>(
  e: ComposerKeyEvent,
  deps: ComposerKeyDownDeps<SlashCommand, AtMatch, HashMatch>,
): void {
  const nativeEvent = e.nativeEvent;
  const enterKey = e.key === "Enter" && !e.shiftKey;
  const sendShortcut = deps.enterSendMode === "ctrlEnter"
    ? enterKey && (e.ctrlKey || e.metaKey)
    : enterKey;
  // Popup menus and the IME guard take plain Enter in either send mode on a
  // desktop keyboard. On a phone they take the send shortcut: plain Enter
  // breaks the line there unless Enter is the one that sends.
  const acceptShortcut = deps.isMobile ? sendShortcut : enterKey;
  const recentlyComposed = deps.now() - deps.lastCompositionEndAtRef.current < COMPOSITION_END_ENTER_GRACE_MS;
  const isComposing =
    deps.isComposingRef.current ||
    nativeEvent.isComposing ||
    nativeEvent.keyCode === 229;

  if (acceptShortcut && (isComposing || recentlyComposed)) {
    if (recentlyComposed) e.preventDefault();
    return;
  }

  // An argument list the caret owns takes Escape before Esc can stop a run.
  const argumentCompletion = deps.argumentCompletion;
  if (argumentCompletion && e.key === "Escape" && !isComposing && !deps.extensionUiOpen) {
    const snapshot = argumentCompletion.snapshotForCaret();
    if (snapshot && argumentCompletion.ownsEscape(snapshot)) {
      e.preventDefault();
      argumentCompletion.suppress(snapshot);
      argumentCompletion.invalidate();
      return;
    }
  }

  // The same list takes the arrows and Tab/Enter before any menu below.
  if (argumentCompletion && !deps.extensionUiOpen && !isComposing) {
    const snapshot = argumentCompletion.snapshotForCaret();
    if (snapshot && argumentCompletion.hasResults(snapshot)) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const delta = e.key === "ArrowDown" ? 1 : -1;
        argumentCompletion.setActiveIndex(
          (index) => (index + delta + argumentCompletion.items.length) % argumentCompletion.items.length,
        );
        return;
      }
      if ((e.key === "Tab" || acceptShortcut) && argumentCompletion.items[argumentCompletion.activeIndex]) {
        e.preventDefault();
        argumentCompletion.apply(argumentCompletion.items[argumentCompletion.activeIndex]);
        return;
      }
    }
  }

  if (deps.historyMenuOpen && !deps.extensionUiOpen && !isComposing) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      deps.setHistoryActiveIndex((i) => Math.min(Math.max(0, deps.inputHistory.length - 1), i + 1));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      deps.setHistoryActiveIndex((i) => Math.max(0, i - 1));
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      deps.setHistoryMenuOpen(false);
      return;
    }
    if ((e.key === "Tab" || acceptShortcut) && deps.inputHistory[deps.historyActiveIndex]) {
      e.preventDefault();
      deps.applyHistoryInput(deps.inputHistory[deps.historyActiveIndex]);
      return;
    }
  }

  // A loading menu can be dismissed, but cannot navigate until it has rows.
  if (deps.slashMenuOpen && deps.slashQuery !== null && !deps.extensionUiOpen && !isComposing) {
    const selectedCommand = deps.displayedSlashCommands[deps.slashActiveIndex];
    if (e.key === "ArrowDown" && selectedCommand) {
      e.preventDefault();
      deps.setSlashActiveIndex(deps.getNextSlashIndex("down"));
      return;
    }
    if (e.key === "ArrowUp" && selectedCommand) {
      e.preventDefault();
      deps.setSlashActiveIndex(deps.getNextSlashIndex("up"));
      return;
    }
    if (e.key === "ArrowRight" && selectedCommand) {
      e.preventDefault();
      deps.setSlashActiveIndex(deps.getNextSlashIndex("right"));
      return;
    }
    if (e.key === "ArrowLeft" && selectedCommand) {
      e.preventDefault();
      deps.setSlashActiveIndex(deps.getNextSlashIndex("left"));
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      deps.setSlashMenuOpen(false);
      return;
    }
    if (e.key === "Tab" && selectedCommand) {
      e.preventDefault();
      deps.applySlashCommand(selectedCommand);
      return;
    }
    // A command that runs while a run streams takes Enter, as its menu row says.
    if (acceptShortcut && selectedCommand) {
      e.preventDefault();
      if (sendShortcut && deps.submitsSlashCommandOnEnter(deps.value, selectedCommand, deps.isStreaming)) {
        deps.setSlashMenuOpen(false);
        void deps.handleSend();
      } else {
        deps.applySlashCommand(selectedCommand);
      }
      return;
    }
  }

  // @ file menu — skip while composing so IME candidate navigation
  // (arrows/Enter/Tab) is never intercepted.
  if (deps.atMenuOpen && deps.atQuery !== null && !deps.extensionUiOpen && !isComposing) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      deps.setAtActiveIndex((i) => deps.cycleListIndex(i, deps.atMatches.length, 1));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      deps.setAtActiveIndex((i) => deps.cycleListIndex(i, deps.atMatches.length, -1));
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      deps.setAtMenuOpen(false);
      return;
    }
    if ((e.key === "Tab" || acceptShortcut) && deps.atMatches[deps.atActiveIndex]) {
      e.preventDefault();
      deps.applyAtCompletion(deps.atMatches[deps.atActiveIndex]);
      return;
    }
  }

  // # session menu — mirrors the @ file menu; skip while composing.
  if (deps.hashMenuOpen && deps.hashQuery !== null && !deps.extensionUiOpen && !isComposing) {
    if (e.key === "Escape") {
      e.preventDefault();
      deps.setHashMenuOpen(false);
      return;
    }
    if (deps.hashMatches[deps.hashActiveIndex] && e.key === "ArrowDown") {
      e.preventDefault();
      deps.setHashActiveIndex(deps.cycleListIndex(deps.hashActiveIndex, deps.hashMatches.length, 1));
      return;
    }
    if (deps.hashMatches[deps.hashActiveIndex] && e.key === "ArrowUp") {
      e.preventDefault();
      deps.setHashActiveIndex(deps.cycleListIndex(deps.hashActiveIndex, deps.hashMatches.length, -1));
      return;
    }
    if ((e.key === "Tab" || acceptShortcut) && deps.hashMatches[deps.hashActiveIndex]) {
      e.preventDefault();
      deps.applyHashCompletion(deps.hashMatches[deps.hashActiveIndex]);
      return;
    }
  }

  if ((e.key === "PageUp" || e.key === "PageDown") && !isComposing && deps.onScrollTranscript) {
    const modified = e.shiftKey || e.altKey || e.ctrlKey || e.metaKey;
    const menuOpen = !deps.extensionUiOpen
      && (Boolean(deps.argumentCompletion?.items.length) || deps.historyMenuOpen
        || deps.slashMenuOpen || deps.atMenuOpen || deps.hashMenuOpen);
    const ta = deps.textareaRef?.current;
    const draftScrolls = Boolean(ta && typeof ta.scrollHeight === "number" && typeof ta.clientHeight === "number" && ta.scrollHeight > ta.clientHeight);
    if (!modified && !menuOpen && !draftScrolls) {
      e.preventDefault();
      deps.onScrollTranscript(e.key === "PageUp" ? "up" : "down");
      return;
    }
  }

  // Tab nests the Markdown list items the selection touches; anywhere else the key
  // keeps its native focus move. Shift+Tab moves them back out one level. The menus
  // above have taken their keys already.
  if (e.key === "Tab" && !isComposing && !deps.extensionUiOpen && !e.ctrlKey && !e.metaKey && !e.altKey && deps.indentList) {
    if (deps.indentList(e.shiftKey ? "outdent" : "indent")) e.preventDefault();
    return;
  }

  if (e.key === "ArrowUp" && !isComposing && !deps.isStreaming && deps.inputHistory.length > 0 && deps.value.trim().length === 0) {
    e.preventDefault();
    deps.setSlashMenuOpen(false);
    deps.setAtMenuOpen(false);
    deps.setHashMenuOpen(false);
    deps.setHistoryActiveIndex(deps.inputHistory.length - 1);
    deps.setHistoryMenuOpen(true);
    return;
  }

  if (deps.suggestionShown && !isComposing && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
    if (e.key === "Tab" || e.key === "ArrowRight") {
      e.preventDefault();
      deps.acceptSuggestion?.();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      deps.dismissSuggestion?.();
      return;
    }
  }

  // Esc — or pi's app.interrupt binding — stops the agent when no menu or composition is active.
  const interrupt = isInterruptKey({
    key: e.key, code: nativeEvent.code, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
  } as InterruptKeyPress);
  if (interrupt && !isComposing && deps.isStreaming && deps.onAbort) {
    e.preventDefault();
    deps.onAbort();
    return;
  }

  if (sendShortcut) {
    e.preventDefault();
    if (deps.isStreaming && (deps.onSteer || deps.onFollowUp)) {
      deps.sendQueued((e.altKey && deps.onFollowUp) || !deps.onSteer ? "followup" : "steer");
    } else {
      deps.handleSend();
    }
  }
}
