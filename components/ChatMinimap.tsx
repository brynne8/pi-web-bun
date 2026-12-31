"use client";

import { createContext, memo, useContext, useEffect, useRef, useState, useCallback, useMemo, type ReactNode, type RefObject } from "react";
import ReactMarkdown, { type Options as ReactMarkdownOptions } from "react-markdown";
import {
  markdownRemarkPlugins,
  normalizeDisplayMath,
  rehypeMath,
} from "@/lib/markdown";
import { outlineBlocks } from "@/lib/markdown-blocks";
import { hasTurnRef, isHiddenCustomMessage } from "@/lib/message-display";
import { isBackgroundReportMessage } from "@/lib/report-guards";
import { loadMinimapPreviewLocked, saveMinimapPreviewLocked } from "@/lib/minimap-preview-lock";
import type { AgentMessage, CustomMessage, UserMessage } from "@/lib/types";
import type { Translate } from "@/lib/i18n/types";
import { useI18n } from "@/hooks/useI18n";
import { useLazyMarkdownPlugins } from "@/hooks/useLazyMarkdownPlugins";
import { countToolCalls, getAssistantAnswerMarkdown, getUserPreview, type NodeInfo } from "@/hooks/useTurnNavigation";
import styles from "./ChatMinimap.module.css";
import { LockToggle } from "./LockToggle";
import { EntryLabelIcon } from "./EntryLabel";
export { countToolCalls } from "@/hooks/useTurnNavigation";

interface Props {
  messages: AgentMessage[];
  /** The reply being streamed, read when the turns are measured: it never re-renders the minimap. */
  getStreamingMessage: () => Partial<AgentMessage> | null;
  scrollContainer: RefObject<HTMLDivElement | null>;
  messageRefs: RefObject<(HTMLDivElement | null)[]>;
  onRevealHistory: () => void;
  /** Turns of the branch the server has not sent yet: numbers continue from it (#791). */
  turnsBefore: number;
  /** ChatWindow's getTurnAnchors() over `messages`: the minimap groups and reads refs as it renders. */
  turnAnchors: readonly boolean[];
  /** Each message's entry labels, index for index with `messages`. */
  messageLabels?: readonly (readonly string[] | undefined)[];
}

const MINIMAP_WIDTH = 36;
const MAX_NODE_GAP = 50;
const MINIMAP_PADDING = 12;
// The lock button sits at the bottom of the rail (6px inset + 30px): nodes stop
// above it so the last turn stays visible and clickable.
const MINIMAP_BOTTOM_PADDING = 36 + MINIMAP_PADDING;
const PREVIEW_HIDE_DELAY = 250;
const NAVIGATION_ACTIVE_LOCK_MS = 1600;
// Turns the hover preview renders around the hovered one.
const PREVIEW_WINDOW_RADIUS = 12;
const STREAM_MEASURE_DELAY = 400;

interface OutlineActions {
  onHeadingClick?: (headingIndex: number) => void;
  onAnswerClick?: () => void;
}

// A turn's DOM targets can change on remeasurement without changing its text.
// Only the jump buttons need the latest handlers, not the Markdown parser.
const OutlineActionsContext = createContext<OutlineActions>({});

function PreviewParagraph({ children }: { children?: ReactNode }) {
  const { onAnswerClick } = useContext(OutlineActionsContext);
  return <button type="button" className={styles.paragraph} dir="auto" onClick={onAnswerClick}>{children}</button>;
}

function PreviewHeading({
  level,
  children,
  headingIndex,
  className,
}: {
  level: 1 | 2 | 3;
  children: ReactNode;
  headingIndex: number | null;
  className: string;
}) {
  const { onHeadingClick } = useContext(OutlineActionsContext);
  return (
    <button
      type="button"
      className={className}
      dir="auto"
      data-level={level}
      data-preview-heading-index={headingIndex ?? undefined}
      disabled={headingIndex === null || !onHeadingClick}
      onClick={(event) => {
        event.stopPropagation();
        if (headingIndex !== null) onHeadingClick?.(headingIndex);
      }}
    >
      {children}
    </button>
  );
}

interface PreviewAstNode {
  type?: string;
  depth?: number;
  value?: string;
  children?: PreviewAstNode[];
  data?: {
    hProperties?: Record<string, unknown>;
  };
}

/**
 * Each Markdown heading's place among the h1-h3 the transcript renders, which is
 * what a jump counts (`useTurnNavigation()`). Headings the outline leaves out
 * count too: one in a quote or a list, and a raw `<h2>`.
 */
function renderedHeadingIndexes(nodes: readonly PreviewAstNode[]): Map<PreviewAstNode, number> {
  const indexes = new Map<PreviewAstNode, number>();
  let next = 0;
  const visit = (node: PreviewAstNode) => {
    // A footnote's text renders at the reply's end.
    if (node.type === "footnoteDefinition") return;
    if (node.type === "heading" && typeof node.depth === "number" && node.depth <= 3) indexes.set(node, next++);
    else if (node.type === "html") next += node.value?.replace(/<!--[\s\S]*?-->/g, "").match(/<h[1-3](?=[\s/>])/gi)?.length ?? 0;
    node.children?.forEach(visit);
  };
  nodes.forEach(visit);
  return indexes;
}

function remarkPreviewOutline() {
  return (tree: { children?: PreviewAstNode[] }) => {
    if (!Array.isArray(tree.children)) return;
    const indexes = renderedHeadingIndexes(tree.children);
    const headings = tree.children.filter((node) => (
      node.type === "heading" && typeof node.depth === "number" && node.depth <= 3
    ));
    if (headings.length > 0) {
      headings.forEach((node) => {
        node.data = {
          ...node.data,
          hProperties: {
            ...node.data?.hProperties,
            "data-preview-heading-index": indexes.get(node),
          },
        };
      });
      tree.children = headings;
      return;
    }
    const firstParagraph = tree.children.find((node) => node.type === "paragraph");
    tree.children = firstParagraph ? [firstParagraph] : [];
  };
}

const previewRemarkPlugins = [
  ...(markdownRemarkPlugins ?? []),
  remarkPreviewOutline,
];
const previewRehypePlugins: ReactMarkdownOptions["rehypePlugins"] = [
  rehypeMath,
];

function getPreviewHeadingIndex(node: unknown): number | null {
  const properties = (node as { properties?: Record<string, unknown> } | undefined)?.properties;
  const value = properties?.dataPreviewHeadingIndex ?? properties?.["data-preview-heading-index"];
  if (typeof value === "number") return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return null;
}

export const AssistantOutline = memo(function AssistantOutline({
  markdown,
  onHeadingClick,
  onAnswerClick,
}: {
  markdown: string;
  onHeadingClick?: (headingIndex: number) => void;
  onAnswerClick?: () => void;
}) {
  const actions = useMemo(() => ({ onHeadingClick, onAnswerClick }), [onHeadingClick, onAnswerClick]);
  return (
    <OutlineActionsContext.Provider value={actions}>
      <OutlineMarkdown markdown={markdown} />
    </OutlineActionsContext.Provider>
  );
});

const OutlineMarkdown = memo(function OutlineMarkdown({ markdown }: { markdown: string }) {
  const outlineMarkdown = useMemo(() => outlineBlocks(normalizeDisplayMath(markdown)), [markdown]);
  const rehypePlugins = useLazyMarkdownPlugins(previewRehypePlugins);
  if (!markdown) return null;
  return (
    <div className={styles.outline}>
      <ReactMarkdown
        remarkPlugins={previewRemarkPlugins}
        rehypePlugins={rehypePlugins}
        components={{
          h1: ({ children, node }) => <PreviewHeading className={styles.heading} level={1} headingIndex={getPreviewHeadingIndex(node)}>{children}</PreviewHeading>,
          h2: ({ children, node }) => <PreviewHeading className={styles.heading} level={2} headingIndex={getPreviewHeadingIndex(node)}>{children}</PreviewHeading>,
          h3: ({ children, node }) => <PreviewHeading className={styles.heading} level={3} headingIndex={getPreviewHeadingIndex(node)}>{children}</PreviewHeading>,
          h4: () => null,
          h5: () => null,
          h6: () => null,
          p: PreviewParagraph,
          blockquote: () => null,
          ul: () => null,
          ol: () => null,
          pre: () => null,
          table: () => null,
          hr: () => null,
          a: ({ children }) => <>{children}</>,
          code: ({ children }) => <>{children}</>,
        }}
      >
        {outlineMarkdown}
      </ReactMarkdown>
    </div>
  );
});

interface AssistantPreview {
  markdown: string;
  element: HTMLDivElement | null;
}

interface TurnInfo {
  userMessage: UserMessage | CustomMessage;
  assistantPreviews: AssistantPreview[];
  scrollTop: number | null;
  /** Tool calls issued anywhere in this turn's assistant replies. */
  toolCount: number;
  /** pi's entry labels on this turn's messages, in order. */
  labels: string[];
}

/**
 * What a preview row shows for its turn's anchor: a label for what an extension started, or the
 * message's own text. A background report gets the label and never its text — the panel is a
 * navigator, and a report's body is the card's to show, one click away.
 */
export function getTurnPreviewText(message: UserMessage | CustomMessage, t: Translate): string {
  if (isHiddenCustomMessage(message)) {
    return t("chatMinimap.extensionTurn", { type: (message as CustomMessage).customType ?? "" });
  }
  if (isBackgroundReportMessage(message)) return t("chatMinimap.backgroundReport");
  return getUserPreview(message);
}

function createTurnNodes(turns: TurnInfo[]): NodeInfo[] {
  return turns.map((turn, index) => ({
    topRatio: 0,
    targetTurn: turn,
    index,
  }));
}

interface NodeLayout {
  nodes: NodeInfo[];
  gap: number;
  fillsHeight: boolean;
}

function layoutNodes(allNodes: NodeInfo[], minimapHeight: number): NodeLayout {
  if (allNodes.length === 0) {
    return { nodes: [], gap: MAX_NODE_GAP, fillsHeight: false };
  }

  const height = Math.max(1, minimapHeight);
  const usableHeight = Math.max(0, height - MINIMAP_PADDING - MINIMAP_BOTTOM_PADDING);
  if (allNodes.length === 1) {
    return {
      nodes: [{ ...allNodes[0], topRatio: MINIMAP_PADDING / height }],
      gap: MAX_NODE_GAP,
      fillsHeight: false,
    };
  }

  const naturalGap = usableHeight / (allNodes.length - 1);
  const gap = Math.min(MAX_NODE_GAP, naturalGap);
  return {
    nodes: allNodes.map((node, index) => ({
      ...node,
      topRatio: (MINIMAP_PADDING + index * gap) / height,
    })),
    gap,
    fillsHeight: naturalGap <= MAX_NODE_GAP,
  };
}

/**
 * Whether the minimap has anything to list: a loaded turn, or turns above the
 * loaded page. A page that starts inside a long turn has only the latter (#2157).
 */
export function minimapHasRows(loadedTurns: number, turnsBefore: number): boolean {
  return loadedTurns > 0 || turnsBefore > 0;
}

export const ChatMinimap = memo(function ChatMinimap({
  messages,
  getStreamingMessage,
  scrollContainer,
  messageRefs,
  onRevealHistory,
  turnsBefore,
  turnAnchors,
  messageLabels,
}: Props) {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  const [allNodes, setAllNodes] = useState<NodeInfo[]>([]);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [minimapHeight, setMinimapHeight] = useState(600);
  const [minimapHovered, setMinimapHovered] = useState(false);
  const [locked, setLocked] = useState(loadMinimapPreviewLocked);
  const [mouseYRatio, setMouseYRatio] = useState<number | null>(null);
  const draggingRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const allNodesRef = useRef<NodeInfo[]>([]);
  const nodeLayoutRef = useRef<NodeLayout>({
    nodes: [],
    gap: MAX_NODE_GAP,
    fillsHeight: false,
  });
  const previewBoxRef = useRef<HTMLDivElement>(null);
  const previewItemRefs = useRef(new Map<number, HTMLDivElement>());
  const previewHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeNodeLockRef = useRef<{ index: number; until: number } | null>(null);
  /** The turn a click asked for while its element was not mounted yet. */
  const pendingNavigationRef = useRef<number | null>(null);

  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const turnAnchorsRef = useRef(turnAnchors);
  turnAnchorsRef.current = turnAnchors;
  const messageLabelsRef = useRef(messageLabels);
  messageLabelsRef.current = messageLabels;

  const nodeLayout = useMemo(
    () => layoutNodes(allNodes, minimapHeight),
    [allNodes, minimapHeight],
  );
  const { nodes: positionedNodes, gap: nodeGap } = nodeLayout;
  nodeLayoutRef.current = nodeLayout;

  const lockActiveNode = useCallback((index: number) => {
    activeNodeLockRef.current = {
      index,
      until: Date.now() + NAVIGATION_ACTIVE_LOCK_MS,
    };
    setActiveIndex(index);
  }, []);

  const syncActiveNode = useCallback((scrollEl: HTMLDivElement, nextNodes: NodeInfo[]) => {
    const activeLock = activeNodeLockRef.current;
    if (activeLock && Date.now() < activeLock.until) {
      setActiveIndex(activeLock.index);
      return;
    }
    activeNodeLockRef.current = null;

    const measuredNodes = nextNodes.filter((node) => node.targetTurn.scrollTop !== null);
    if (measuredNodes.length === 0) {
      setActiveIndex(null);
      return;
    }
    const focusTop = scrollEl.scrollTop + scrollEl.clientHeight * 0.3;
    const nextActiveNode = measuredNodes.reduce((bestNode, node) => (
      Math.abs((node.targetTurn.scrollTop ?? 0) - focusTop)
        < Math.abs((bestNode.targetTurn.scrollTop ?? 0) - focusTop)
        ? node
        : bestNode
    ), measuredNodes[0]);
    setActiveIndex(nextActiveNode.index);
  }, []);

  const updateScroll = useCallback(() => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    const scrollable = scrollEl.scrollHeight - scrollEl.clientHeight;
    const currentNodes = allNodesRef.current;
    setVisible(scrollable > 20);
    syncActiveNode(scrollEl, currentNodes);
  }, [scrollContainer, syncActiveNode]);

  const measureThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const streamMeasureRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const measureNodes = useCallback(() => {
    if (measureThrottleRef.current) return;
    measureThrottleRef.current = setTimeout(() => {
      measureThrottleRef.current = null;
      const minimapEl = containerRef.current;
      const streaming = Boolean(getStreamingMessage());
      if (streaming && minimapEl) setMinimapHeight(minimapEl.clientHeight);
      if (streaming) {
        if (streamMeasureRef.current) return;
        streamMeasureRef.current = setTimeout(() => {
          streamMeasureRef.current = null;
          measureNodes();
        }, STREAM_MEASURE_DELAY);
        return;
      }
      const scrollEl = scrollContainer.current;
      if (!scrollEl || !minimapEl) return;

      const refs = messageRefs.current;
      const containerRect = scrollEl.getBoundingClientRect();
      const turns: TurnInfo[] = [];
      let refIndex = 0;
      let currentTurn: TurnInfo | null = null;

      const streamingMessage = getStreamingMessage();
      const allMessages: (AgentMessage | Partial<AgentMessage>)[] = streamingMessage
        ? [...messagesRef.current, streamingMessage]
        : messagesRef.current;
      for (const [messageIdx, message] of allMessages.entries()) {
        // The streaming reply, past `messages`, is never an anchor.
        const isAnchor = turnAnchorsRef.current[messageIdx] === true;
        const labels = messageLabelsRef.current?.[messageIdx];
        if (!isAnchor && message.role !== "assistant") {
          // Neither a turn nor a reply (a tool result, a shell command): its labels count in its turn.
          if (labels) currentTurn?.labels.push(...labels);
          continue;
        }
        // ChatWindow's refs, in the same order: a hidden anchor renders nothing and has none.
        let element: HTMLDivElement | null = null;
        if (hasTurnRef(message, isAnchor)) {
          element = refs?.[refIndex] ?? null;
          refIndex++;
        }

        if (isAnchor) {
          const elementRect = element?.getBoundingClientRect();
          currentTurn = {
            userMessage: message as UserMessage | CustomMessage,
            assistantPreviews: [],
            scrollTop: elementRect
              ? elementRect.top - containerRect.top + scrollEl.scrollTop
              : null,
            toolCount: 0,
            labels: labels ? [...labels] : [],
          };
          turns.push(currentTurn);
          continue;
        }

        if (!currentTurn) continue;
        // A turn a hidden message opened starts where its first reply shows.
        if (currentTurn.scrollTop === null && element && isHiddenCustomMessage(currentTurn.userMessage)) {
          currentTurn.scrollTop = element.getBoundingClientRect().top - containerRect.top + scrollEl.scrollTop;
        }
        if (labels) currentTurn.labels.push(...labels);
        currentTurn.toolCount += countToolCalls(message);
        const answerMarkdown = getAssistantAnswerMarkdown(message);
        if (answerMarkdown) {
          currentTurn.assistantPreviews.push({
            markdown: answerMarkdown,
            element,
          });
        }
      }

      const nextNodes = createTurnNodes(turns);
      setMinimapHeight(minimapEl.clientHeight);
      allNodesRef.current = nextNodes;
      setAllNodes(nextNodes);
      setVisible(scrollEl.scrollHeight - scrollEl.clientHeight > 20);
      syncActiveNode(scrollEl, nextNodes);

      const pendingIndex = pendingNavigationRef.current;
      const pendingNode = pendingIndex === null ? null : nextNodes[pendingIndex];
      if (pendingNode && pendingNode.targetTurn.scrollTop !== null) {
        pendingNavigationRef.current = null;
        lockActiveNode(pendingNode.index);
        const targetOffset = scrollEl.clientHeight * 0.3;
        scrollEl.scrollTo({
          top: Math.max(0, pendingNode.targetTurn.scrollTop - targetOffset),
          behavior: "smooth",
        });
      }
    }, 150);
  }, [getStreamingMessage, lockActiveNode, messageRefs, scrollContainer, syncActiveNode]);

  useEffect(() => {
    const el = scrollContainer.current;
    if (!el) return;
    el.addEventListener("scroll", updateScroll, { passive: true });
    return () => el.removeEventListener("scroll", updateScroll);
  }, [scrollContainer, updateScroll]);

  useEffect(() => {
    const el = scrollContainer.current;
    if (!el) return;
    const syncLayout = () => {
      measureNodes();
      updateScroll();
    };
    const ro = new ResizeObserver(syncLayout);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    syncLayout();
    return () => {
      ro.disconnect();
      if (measureThrottleRef.current) {
        clearTimeout(measureThrottleRef.current);
        measureThrottleRef.current = null;
      }
      if (streamMeasureRef.current) {
        clearTimeout(streamMeasureRef.current);
        streamMeasureRef.current = null;
      }
    };
  }, [measureNodes, scrollContainer, updateScroll]);

  useEffect(() => {
    const timeout = setTimeout(() => {
      measureNodes();
      updateScroll();
    }, 50);
    return () => clearTimeout(timeout);
  }, [messages.length, turnAnchors, messageLabels, measureNodes, updateScroll]);

  const scrollToNode = useCallback((node: NodeInfo, behavior: ScrollBehavior) => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    lockActiveNode(node.index);
    if (node.targetTurn.scrollTop === null) {
      pendingNavigationRef.current = node.index;
      onRevealHistory();
      return;
    }
    const targetTop = Math.max(
      0,
      node.targetTurn.scrollTop - scrollEl.clientHeight * 0.3,
    );
    scrollEl.scrollTo({ top: targetTop, behavior });
  }, [lockActiveNode, onRevealHistory, scrollContainer]);

  const scrollToAssistant = useCallback((node: NodeInfo, assistantIndex: number) => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    const assistantElement = node.targetTurn.assistantPreviews[assistantIndex]?.element;
    if (!assistantElement) {
      pendingNavigationRef.current = node.index;
      onRevealHistory();
      return;
    }
    const containerRect = scrollEl.getBoundingClientRect();
    const assistantRect = assistantElement.getBoundingClientRect();
    const targetTop = (
      assistantRect.top
      - containerRect.top
      + scrollEl.scrollTop
      - scrollEl.clientHeight * 0.3
    );
    lockActiveNode(node.index);
    scrollEl.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
  }, [lockActiveNode, onRevealHistory, scrollContainer]);

  const scrollToHeading = useCallback((node: NodeInfo, assistantIndex: number, headingIndex: number) => {
    const scrollEl = scrollContainer.current;
    if (!scrollEl) return;
    const heading = node.targetTurn.assistantPreviews[assistantIndex]?.element
      ?.querySelectorAll<HTMLElement>("h1, h2, h3").item(headingIndex);
    if (!heading) {
      pendingNavigationRef.current = node.index;
      onRevealHistory();
      return;
    }
    const containerRect = scrollEl.getBoundingClientRect();
    const headingRect = heading.getBoundingClientRect();
    const targetTop = (
      headingRect.top
      - containerRect.top
      + scrollEl.scrollTop
      - scrollEl.clientHeight * 0.3
    );
    lockActiveNode(node.index);
    scrollEl.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
  }, [lockActiveNode, onRevealHistory, scrollContainer]);

  const findNearestNode = useCallback((ratio: number): NodeInfo | null => {
    const { nodes, gap, fillsHeight } = nodeLayoutRef.current;
    const height = containerRef.current?.clientHeight ?? 0;
    if (nodes.length === 0 || height <= 0) return null;

    const pointerY = Math.max(0, Math.min(height, ratio * height));
    const firstNodeY = nodes[0].topRatio * height;
    const rawIndex = gap > 0 ? Math.round((pointerY - firstNodeY) / gap) : 0;
    const nodeIndex = Math.max(0, Math.min(nodes.length - 1, rawIndex));
    const nearestNode = nodes[nodeIndex];

    if (!fillsHeight) {
      const nodeY = nearestNode.topRatio * height;
      const hitRadius = Math.max(10, gap / 2);
      if (Math.abs(pointerY - nodeY) > hitRadius) return null;
    }
    return nearestNode;
  }, []);

  const cancelPreviewHide = useCallback(() => {
    if (!previewHideTimerRef.current) return;
    clearTimeout(previewHideTimerRef.current);
    previewHideTimerRef.current = null;
  }, []);

  const showPreview = useCallback(() => {
    if (locked) return;
    cancelPreviewHide();
    setMinimapHovered(true);
  }, [cancelPreviewHide, locked]);

  const toggleLock = useCallback(() => {
    const next = !locked;
    setLocked(next);
    saveMinimapPreviewLocked(next);
    if (next) {
      cancelPreviewHide();
      setMinimapHovered(false);
      setMouseYRatio(null);
    }
  }, [cancelPreviewHide, locked]);

  const schedulePreviewHide = useCallback(() => {
    cancelPreviewHide();
    previewHideTimerRef.current = setTimeout(() => {
      previewHideTimerRef.current = null;
      setMinimapHovered(false);
      setMouseYRatio(null);
    }, PREVIEW_HIDE_DELAY);
  }, [cancelPreviewHide]);

  useEffect(() => () => cancelPreviewHide(), [cancelPreviewHide]);

  const handleMouseDown = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (!visible) return;

    draggingRef.current = true;
    showPreview();
    const rect = event.currentTarget.getBoundingClientRect();
    const pointerRatio = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    setMouseYRatio(pointerRatio);
    const jumpToPointer = (clientY: number, behavior: ScrollBehavior) => {
      const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      const node = findNearestNode(ratio);
      if (node) {
        scrollToNode(node, behavior);
      }
    };

    // With no loaded turn, the rail's only target is the earlier turns, even
    // while a locked preview stays closed (#2157).
    if (allNodes.length === 0) {
      if (turnsBefore > 0) scrollContainer.current?.scrollTo({ top: 0, behavior: "smooth" });
      draggingRef.current = false;
      return;
    }
    jumpToPointer(event.clientY, "smooth");
    const onMove = (moveEvent: MouseEvent) => {
      if (!draggingRef.current) return;
      jumpToPointer(moveEvent.clientY, "auto");
    };
    const onUp = () => {
      draggingRef.current = false;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, [allNodes.length, findNearestNode, scrollContainer, scrollToNode, showPreview, turnsBefore, visible]);

  const nearestNode = mouseYRatio === null ? null : findNearestNode(mouseYRatio);
  const nearestNodeIndex = nearestNode?.index ?? null;

  const centerPreviewOn = useCallback((nodeIndex: number | null) => {
    if (nodeIndex === null) return;
    const previewBox = previewBoxRef.current;
    const previewItem = previewItemRefs.current.get(nodeIndex);
    if (!previewBox || !previewItem) return;
    const targetTop = previewItem.offsetTop
      - (previewBox.clientHeight - previewItem.offsetHeight) / 2;
    previewBox.scrollTop = Math.max(0, targetTop);
  }, []);

  // The preview opens at the turn being read. A rail its nodes do not fill has none
  // under the pointer below the last one, and the list stood at its first turn (#2244).
  // Only on opening: the reading turn moves with every jump and while a reply streams.
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;
  useEffect(() => {
    if (minimapHovered) centerPreviewOn(activeIndexRef.current);
  }, [centerPreviewOn, minimapHovered]);

  // Not on every measuring of the turns, several a second while a reply streams: the
  // list went back to this turn under a reader scrolling it.
  useEffect(() => {
    if (minimapHovered && nearestNodeIndex !== null) centerPreviewOn(nearestNodeIndex);
  }, [centerPreviewOn, minimapHovered, nearestNodeIndex]);

  if (!visible) return null;

  const previewCenterIndex = nearestNodeIndex ?? activeIndex ?? 0;
  const previewWindowStart = Math.max(0, previewCenterIndex - PREVIEW_WINDOW_RADIUS);
  const previewWindowEnd = Math.min(
    positionedNodes.length - 1,
    previewCenterIndex + PREVIEW_WINDOW_RADIUS,
  );
  const previewNodes = positionedNodes.slice(previewWindowStart, previewWindowEnd + 1);

  const lastNodeTop = positionedNodes.length > 0
    ? positionedNodes[positionedNodes.length - 1].topRatio * minimapHeight
    : MINIMAP_PADDING;
  const railHeight = Math.max(1, lastNodeTop - MINIMAP_PADDING);

  return (
    <div
      ref={containerRef}
      onMouseDown={handleMouseDown}
      onMouseEnter={showPreview}
      onMouseLeave={schedulePreviewHide}
      onMouseMove={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        setMouseYRatio((event.clientY - rect.top) / rect.height);
      }}
      style={{
        width: MINIMAP_WIDTH,
        flexShrink: 0,
        position: "relative",
        cursor: "pointer",
        userSelect: "none",
        borderLeft: "1px solid var(--border)",
        background: "var(--bg-panel)",
        overflow: "visible",
      }}
    >
      {turnsBefore > 0 && (
        <div
          data-minimap-earlier=""
          style={{
            position: "absolute",
            left: "50%",
            top: 0,
            height: MINIMAP_PADDING,
            width: 1,
            background: "repeating-linear-gradient(to bottom, var(--text-dim) 0 2px, transparent 2px 4px)",
            transform: "translateX(-50%)",
            zIndex: 0,
          }}
        />
      )}
      <div
        style={{
          position: "absolute",
          left: "50%",
          top: MINIMAP_PADDING,
          height: railHeight,
          width: 1,
          background: "var(--border)",
          transform: "translateX(-50%)",
          zIndex: 0,
        }}
      />

      {positionedNodes.map((node) => {
        const isNearest = minimapHovered && nearestNode?.index === node.index;
        const isActive = activeIndex === node.index;
        const labelled = node.targetTurn.labels.length > 0;

        return (
          <div
            key={node.index}
            data-minimap-node-index={node.index}
            data-minimap-node-active={isActive ? "" : undefined}
            data-minimap-node-labelled={labelled ? "" : undefined}
            style={{
              position: "absolute",
              top: `${node.topRatio * 100}%`,
              transform: "translateY(-50%)",
              left: 0,
              right: 0,
              height: Math.max(1, nodeGap),
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              pointerEvents: "none",
              zIndex: 2,
            }}
          >
            <div
              style={{
                width: 8,
                height: 8,
                borderRadius: 2,
                background: labelled ? "var(--accent)" : isActive ? "rgba(128,128,128,0.42)" : "rgba(128,128,128,0.16)",
                border: `1.5px solid ${labelled ? "var(--accent)" : isActive ? "rgba(128,128,128,0.95)" : "rgba(128,128,128,0.58)"}`,
                boxShadow: isActive ? "0 0 0 2px var(--bg-panel)" : "none",
                transition: "transform 0.1s, background 0.1s",
                transform: isNearest ? "scale(1.25)" : "scale(1)",
              }}
            />
          </div>
        );
      })}

      <LockToggle
        locked={locked}
        className={styles.lock}
        data-minimap-lock={locked ? "on" : "off"}
        title={t(locked ? "chatMinimap.unlockPreview" : "chatMinimap.lockPreview")}
        aria-label={t("chatMinimap.lockPreview")}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          toggleLock();
        }}
      />

      {minimapHovered && minimapHasRows(allNodes.length, turnsBefore) && (
        <div
          ref={previewBoxRef}
          className={styles.preview}
          data-minimap-preview-box=""
          onMouseEnter={showPreview}
          onMouseDown={(event) => event.stopPropagation()}
          onMouseMove={(event) => event.stopPropagation()}
        >
          <ChatMinimapTurnsList
            nodes={previewNodes}
            turnsBefore={turnsBefore}
            activeIndex={nearestNodeIndex ?? activeIndex}
            // The chat's top sentinel pages the older history in.
            onEarlier={() => scrollContainer.current?.scrollTo({ top: 0, behavior: "smooth" })}
            onSelectTurn={(node) => scrollToNode(node, "smooth")}
            onSelectAssistant={(node, assistantIndex) => scrollToAssistant(node, assistantIndex)}
            onSelectHeading={(node, assistantIndex, headingIndex) => scrollToHeading(node, assistantIndex, headingIndex)}
            registerNodeRef={(node, element) => {
              if (element) previewItemRefs.current.set(node.index, element);
              else previewItemRefs.current.delete(node.index);
            }}
          />
        </div>
      )}
    </div>
  );
});

interface ChatMinimapTurnsListProps {
  nodes: readonly NodeInfo[];
  turnsBefore: number;
  activeIndex: number | null;
  touch?: boolean;
  emptyLabel?: string;
  onEarlier: () => void;
  onSelectTurn: (node: NodeInfo) => void;
  /** The phone panel passes the jump targets its navigation hook offers; the list keeps to turns. */
  onSelectAssistant?: (node: NodeInfo, assistantIndex: number) => void;
  onSelectHeading?: (node: NodeInfo, assistantIndex: number, headingIndex: number) => void;
  registerNodeRef?: (node: NodeInfo, element: HTMLDivElement | null) => void;
}

/** The turn list shared by the desktop hover preview and the phone's full-screen minimap. */
export const ChatMinimapTurnsList = memo(function ChatMinimapTurnsList({
  nodes,
  turnsBefore,
  activeIndex,
  touch = false,
  emptyLabel,
  onEarlier,
  onSelectTurn,
  onSelectAssistant,
  onSelectHeading,
  registerNodeRef,
}: ChatMinimapTurnsListProps) {
  const { t } = useI18n();
  const preview = !touch;
  return (
    <div className={styles.list} data-touch={touch ? "true" : undefined}>
      {turnsBefore > 0 && (
        <button
          type="button"
          className={styles.earlier}
          data-minimap-preview-earlier={preview ? "" : undefined}
          data-turn-earlier={touch ? "" : undefined}
          onClick={onEarlier}
        >
          {t("chatMinimap.earlierTurns", { count: turnsBefore })}
        </button>
      )}
      {nodes.length === 0 && turnsBefore === 0 && emptyLabel ? (
        <div className={styles.empty}>{emptyLabel}</div>
      ) : nodes.map((node) => {
        const isActive = activeIndex === node.index;
        const toolCount = node.targetTurn.toolCount;
        const assistants = node.targetTurn.assistantPreviews;
        return (
          <div
            key={node.index}
            ref={registerNodeRef ? (element) => registerNodeRef(node, element) : undefined}
            className={styles.turn}
            data-turn-index={node.index}
            data-minimap-preview-index={preview ? node.index : undefined}
            data-located={preview && isActive ? "true" : undefined}
            data-turn-active={touch && isActive ? "" : undefined}
          >
            <span className={styles.number}>
              <span aria-hidden="true">
                {String(turnsBefore + node.index + 1).padStart(2, "0")}
              </span>
              {toolCount > 0 && (
                <span
                  className={styles.toolBadge}
                  role="img"
                  title={t("chatMinimap.toolCalls", { count: toolCount })}
                  aria-label={t("chatMinimap.toolCalls", { count: toolCount })}
                >
                  {toolCount > 99 ? "99+" : toolCount}
                </span>
              )}
            </span>
            <div className={styles.content}>
              <button
                type="button"
                className={styles.user}
                data-minimap-preview-user={preview ? node.index : undefined}
                aria-current={touch && isActive ? "location" : undefined}
                onClick={() => onSelectTurn(node)}
              >
                <span className={styles.userText}>
                  {getTurnPreviewText(node.targetTurn.userMessage, t)}
                </span>
              </button>
              {node.targetTurn.labels.map((label, labelIndex) => (
                <div key={labelIndex} className={styles.label} data-turn-label="" title={t("chat.entryLabel", { label })}>
                  <EntryLabelIcon size={10} />
                  <span dir="auto">{label}</span>
                </div>
              ))}
              {assistants.map((assistant, assistantIndex) => (
                <div
                  key={assistantIndex}
                  className={styles.assistant}
                  data-turn-assistant={touch ? `${node.index}-${assistantIndex}` : undefined}
                >
                  <button
                    type="button"
                    className={styles.assistantJump}
                    data-minimap-preview-assistant={preview ? `${node.index}-${assistantIndex}` : undefined}
                    onClick={() => onSelectAssistant?.(node, assistantIndex)}
                    aria-label={t("chatMinimap.locateAssistant")}
                    title={t("chatMinimap.locateAssistant")}
                  >
                    A
                  </button>
                  <AssistantOutline
                    markdown={assistant.markdown}
                    onAnswerClick={() => onSelectAssistant?.(node, assistantIndex)}
                    onHeadingClick={(headingIndex) => (
                      onSelectHeading?.(node, assistantIndex, headingIndex)
                    )}
                  />
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
});

// Hook to create a stable array of refs for messages
export function useMessageRefs(count: number): RefObject<(HTMLDivElement | null)[]> {
  const refs = useRef<(HTMLDivElement | null)[]>([]);
  refs.current = Array(count).fill(null).map((_, i) => refs.current[i] ?? null);
  return refs;
}
