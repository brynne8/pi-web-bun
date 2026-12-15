"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { initialPanelLayout, MOBILE_MAX_WIDTH, SPLIT_PANEL_MIN_WIDTH } from "@/lib/panel-layout";
import { sidebarOpenForBreakpoint, toggleSidebar } from "@/lib/sidebar-breakpoint";
import { readStoredWidth } from "./useResizablePanel";

export const LEFT_WIDTH_KEY = "pi-sidebar-width";
export const RIGHT_WIDTH_KEY = "pi-right-panel-width";
const keys = { left: "pi-web:desktop-left", right: "pi-web:desktop-right" };

type Side = keyof typeof keys;

function remembered(side: Side, fallback: boolean) {
  try {
    const value = window.sessionStorage.getItem(keys[side]);
    if (value !== null) return value === "open";
  } catch { /* storage is optional */ }
  return fallback;
}

export function rememberPanel(side: Side, open: boolean) {
  if (window.innerWidth < SPLIT_PANEL_MIN_WIDTH) return;
  try { window.sessionStorage.setItem(keys[side], open ? "open" : "closed"); }
  catch { /* storage is optional */ }
}

export function usePanelVisibility(
  collapsed: boolean, sidebarOpen: boolean, rightPanelOpen: boolean,
  setSidebarOpen: (open: boolean) => void, setRightPanelOpen: (open: boolean) => void,
) {
  const desktop = useRef({ left: !collapsed, right: false });
  const [split, setSplit] = useState(false);

  useLayoutEffect(() => {
    const media = window.matchMedia(`(min-width: ${SPLIT_PANEL_MIN_WIDTH}px)`);
    const layout = initialPanelLayout(window.innerWidth, readStoredWidth(LEFT_WIDTH_KEY), readStoredWidth(RIGHT_WIDTH_KEY));
    desktop.current = {
      left: !collapsed && remembered("left", layout.sidebarOpen),
      right: remembered("right", layout.rightPanelOpen),
    };
    function apply() {
      setSplit(media.matches);
      setSidebarOpen(sidebarOpenForBreakpoint(!media.matches, desktop.current.left));
      setRightPanelOpen(media.matches && desktop.current.right);
    }
    apply();
    const mobile = window.matchMedia(`(max-width: ${MOBILE_MAX_WIDTH}px)`);
    media.addEventListener("change", apply);
    mobile.addEventListener("change", apply);
    return () => {
      media.removeEventListener("change", apply);
      mobile.removeEventListener("change", apply);
    };
  }, [collapsed, setSidebarOpen, setRightPanelOpen]);

  // Only a split layout can replace the snapshot. A compact overlay is temporary.
  useLayoutEffect(() => {
    if (split) desktop.current = { left: sidebarOpen, right: rightPanelOpen };
  }, [split, sidebarOpen, rightPanelOpen]);

  const toggleLeft = useCallback(() => {
    const next = toggleSidebar({ isMobile: !split, sidebarOpen, desktopSidebarOpen: desktop.current.left });
    rememberPanel("left", next.sidebarOpen);
    setSidebarOpen(next.sidebarOpen);
  }, [sidebarOpen, split, setSidebarOpen]);

  return toggleLeft;
}
