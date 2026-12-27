"use client";

import { useMemo } from "react";
import type { BranchPreview, SessionEntry, SessionTreeNode } from "@/lib/types";
import { useI18n } from "@/hooks/useI18n";
import type { EntryLabels } from "@/lib/entry-labels";
import { EntryLabelIcon } from "./EntryLabel";

interface Props {
  tree: SessionTreeNode[];
  activeLeafId: string | null;
  onLeafChange: (leafId: string | null) => void;
  /** Only the panel, under `containerRef`: the top bar draws its button itself */
  inline?: boolean;
  /** When inline, use this ref's bounding rect to size/position the panel */
  containerRef?: React.RefObject<HTMLElement | null>;
  /** Controlled open state for inline mode */
  open?: boolean;
  /** Whether a session is currently active (used to show appropriate empty reason) */
  hasSession?: boolean;
  /** The session is running: the tree stays readable but branches cannot be switched */
  locked?: boolean;
  /** pi's entry labels: a row shows those of the entries it stands for, as `/tree` shows them */
  labels?: EntryLabels;
}

// Find the visible entry IDs on the path from root to activeLeafId.
// Iterative DFS: a linear session degrades into a chain whose depth equals the
// entry count, so a recursive search overflows the call stack. Walk with an
// explicit stack instead (paths accumulate depth, not the call stack).
export function buildActivePath(nodes: SessionTreeNode[], targetId: string | null): Set<string> {
  if (!targetId) return new Set();
  const target = targetId;
  const stack: { node: SessionTreeNode; path: string[] }[] = nodes.map((n) => ({ node: n, path: [n.entry.id] }));
  while (stack.length > 0) {
    const { node, path } = stack.pop()!;
    if (node.entry.id === target || node.compressedEntryIds?.includes(target)) {
      return new Set(path);
    }
    for (const child of node.children) {
      stack.push({ node: child, path: [...path, child.entry.id] });
    }
  }
  return new Set();
}

// Transcript system messages hold the prompt, not a turn, so they never label a branch.
function isMessageEntry(entry: SessionEntry): boolean {
  return entry.type === "message" && "message" in entry && entry.message.role !== "system";
}

// Compress a visible linear chain into the first branching/leaf node.
// Server-side compressed IDs also count as skipped nodes.
// branchPreview is the bounded preview of the first message on the source
// chain. labelEntry keeps unprojected/test shapes working as a fallback.
// entryIds are every entry the row stands for, in order, the server's
// compressed ones included.
export function compressChain(node: SessionTreeNode): {
  node: SessionTreeNode;
  skipped: number;
  branchPreview?: BranchPreview;
  labelEntry: SessionEntry;
  entryIds: string[];
} {
  let current = node;
  let branchPreview = current.branchPreview;
  let labelEntry: SessionEntry | null = isMessageEntry(current.entry) ? current.entry : null;
  let skipped = current.compressedEntryIds?.length ?? 0;
  const entryIds = [...(current.compressedEntryIds ?? []), current.entry.id];
  while (current.children.length === 1) {
    current = current.children[0];
    branchPreview ??= current.branchPreview;
    if (!labelEntry && isMessageEntry(current.entry)) labelEntry = current.entry;
    skipped += 1 + (current.compressedEntryIds?.length ?? 0);
    entryIds.push(...(current.compressedEntryIds ?? []), current.entry.id);
  }
  return { node: current, skipped, branchPreview, labelEntry: labelEntry ?? current.entry, entryIds };
}

/** The entry labels of a row's entries, in their order. */
export function rowEntryLabels(entryIds: readonly string[], labels: EntryLabels | undefined): string[] {
  if (!labels) return [];
  const rowLabels: string[] = [];
  for (const entryId of entryIds) {
    const label = labels[entryId];
    if (label) rowLabels.push(label);
  }
  return rowLabels;
}

// Top-level rows of the panel: with multiple roots (a branch was started from
// the very first message) the roots themselves are the branches; otherwise the
// children of the first branching node.
export function selectTopLevelBranches(tree: SessionTreeNode[]): SessionTreeNode[] {
  if (tree.length > 1) return tree;
  if (tree.length === 0) return [];
  const first = compressChain(tree[0]).node;
  return first.children.length > 1 ? first.children : [];
}

function getLabel(entry: SessionEntry): string {
  if (entry.type === "message" && isMessageEntry(entry)) {
    const msg = entry.message as { role: string; content: unknown };
    const content = msg.content;
    let text = "";
    if (typeof content === "string") {
      text = content;
    } else if (Array.isArray(content)) {
      text = content
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join(" ");
    }
    // Cut by code points: a cut through an emoji would show half of it.
    const points = Array.from(text);
    if (points.length > 40) text = points.slice(0, 40).join("") + "…";
    if (text) return text;
    if (msg.role === "assistant") return "[assistant]";
  }
  return entry.type;
}

// Does the tree have any branching at all? Iterative: a linear chain has no
// branching but recursing over it would overflow the stack, so walk with a stack.
export function hasSessionBranches(nodes: SessionTreeNode[]): boolean {
  // Sessions branched from the very first message have multiple root nodes.
  if (nodes.length > 1) return true;
  const stack: SessionTreeNode[] = [...nodes];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.children.length > 1) return true;
    for (const child of node.children) stack.push(child);
  }
  return false;
}

interface TreeNodeProps {
  node: SessionTreeNode;
  activePathIds: Set<string>;
  isLast: boolean;
  parentLines: boolean[]; // whether ancestor at each depth has more siblings after
  /** Absent while switching is locked */
  onSelect?: (id: string) => void;
  labels?: EntryLabels;
}

function TreeNodeView({ node, activePathIds, isLast, parentLines, onSelect, labels }: TreeNodeProps) {
  const { t } = useI18n();
  const { node: rep, skipped, branchPreview, labelEntry, entryIds } = compressChain(node);
  const entryLabels = rowEntryLabels(entryIds, labels);
  const isOnPath = activePathIds.has(node.entry.id) || activePathIds.has(rep.entry.id);
  const isActive = isOnPath && !rep.children.some((child) => activePathIds.has(child.entry.id));
  const label = branchPreview?.text ?? getLabel(labelEntry);
  const role = branchPreview
    ? branchPreview.role ?? null
    : isMessageEntry(labelEntry)
      ? (labelEntry as { message: { role: string } }).message.role
      : null;

  return (
    <div>
      <button
        type="button"
        className="branch-navigator-row"
        aria-current={isActive || undefined}
        disabled={!onSelect}
        title={label}
        style={{ cursor: onSelect ? "pointer" : "default" }}
        onClick={onSelect ? () => onSelect(rep.entry.id) : undefined}
      >
        {/* Indent guide lines */}
        {parentLines.map((hasLine, i) => (
          <span key={i} style={{ width: 16, flexShrink: 0, position: "relative", height: "100%", alignSelf: "stretch" }}>
            {hasLine && (
              <span style={{
                position: "absolute",
                left: 7,
                top: 0,
                bottom: 0,
                width: 1,
                background: "var(--border)",
              }} />
            )}
          </span>
        ))}

        {/* Branch connector */}
        <span style={{ width: 16, flexShrink: 0, position: "relative", height: "100%", alignSelf: "stretch" }}>
          {/* vertical line up (to parent) */}
          <span style={{
            position: "absolute",
            left: 7,
            top: 0,
            bottom: isLast ? "50%" : 0,
            width: 1,
            background: "var(--border)",
          }} />
          {/* horizontal line to node */}
          <span style={{
            position: "absolute",
            left: 7,
            top: "50%",
            width: 9,
            height: 1,
            background: "var(--border)",
          }} />
        </span>

        {/* Node dot */}
        <span style={{
          width: 7,
          height: 7,
          borderRadius: "50%",
          flexShrink: 0,
          background: isActive ? "var(--accent)" : isOnPath ? "var(--text-muted)" : "var(--border)",
          border: isActive ? "none" : "1px solid var(--text-dim)",
          marginRight: 6,
          transition: "background 0.12s",
        }} />

        {/* Role badge */}
        {role && (
          <span style={{
            fontSize: 9,
            fontFamily: "var(--font-mono)",
            color: role === "user" ? "var(--accent)" : "var(--text-dim)",
            background: role === "user" ? "rgba(37,99,235,0.08)" : "var(--bg-hover)",
            border: `1px solid ${role === "user" ? "rgba(37,99,235,0.2)" : "var(--border)"}`,
            borderRadius: 3,
            padding: "0 4px",
            marginRight: 5,
            flexShrink: 0,
            lineHeight: "16px",
          }}>
            {role === "user" ? "U" : "A"}
          </span>
        )}

        {/* Skipped indicator */}
        {skipped > 0 && (
          <span style={{ fontSize: 10, color: "var(--text-dim)", marginRight: 5, flexShrink: 0 }}>
            +{skipped}
          </span>
        )}

        {/* pi's entry labels, before the text as /tree puts them */}
        {entryLabels.length > 0 && (
          <span
            data-branch-entry-labels=""
            title={entryLabels.map((entryLabel) => t("chat.entryLabel", { label: entryLabel })).join("\n")}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              minWidth: 0,
              maxWidth: "50%",
              marginRight: 6,
              fontSize: 11,
              color: "var(--accent)",
            }}
          >
            <EntryLabelIcon size={10} />
            <span dir="auto" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {entryLabels.join(" · ")}
            </span>
          </span>
        )}

        {/* Label */}
        <span style={{
          fontSize: 13,
          color: isActive ? "var(--accent)" : "var(--text)",
          fontWeight: isActive ? 500 : 400,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          flex: 1,
          minWidth: 0,
        }}>
          {label}
        </span>
        {isActive && <small>{t("i18n.currentBranch")}</small>}
      </button>

      {/* Children */}
      {rep.children.map((child, idx) => (
        <TreeNodeView
          key={child.entry.id}
          node={child}
          activePathIds={activePathIds}
          isLast={idx === rep.children.length - 1}
          parentLines={[...parentLines, !isLast]}
          onSelect={onSelect}
          labels={labels}
        />
      ))}
    </div>
  );
}

export function BranchNavigator({ tree, activeLeafId, onLeafChange, hasSession, locked = false, labels }: Props) {
  const { t } = useI18n();
  const activePathIds = useMemo(
    () => buildActivePath(tree, activeLeafId),
    [tree, activeLeafId]
  );

  const selectBranch = locked ? undefined : onLeafChange;

  const lockedNotice = locked && (
    <div style={{ padding: "2px 0 4px", fontSize: 11, color: "var(--text-dim)", fontStyle: "italic" }}>
      {t("i18n.branchesLockedWhileRunning")}
    </div>
  );

  const noBranchReason = !hasSession
    ? t("i18n.noActiveSession")
    : !hasSessionBranches(tree)
      ? t("i18n.noBranches")
      : null;

  const topLevel = selectTopLevelBranches(tree);
  const hasContent = !noBranchReason && topLevel.length > 0;

  return (
    <div className="branch-navigator-content" tabIndex={0}>
      {hasContent ? (
        <>
          {lockedNotice}
          {topLevel.map((child, idx) => (
            <TreeNodeView
              key={child.entry.id}
              node={child}
              activePathIds={activePathIds}
              isLast={idx === topLevel.length - 1}
              parentLines={[]}
              onSelect={selectBranch}
              labels={labels}
            />
          ))}
        </>
      ) : noBranchReason ?? t("i18n.noBranches")}
    </div>
  );
}
