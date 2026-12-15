import { useEffect } from "react";

/** The picker list is portaled outside the panel. One hint follows both surfaces. */
export function useFileHints(activeId: string | null) {
  useEffect(() => {
    if (!activeId) return;
    const hint = document.createElement("div");
    hint.className = "file-action-hint";
    hint.id = "file-action-hint";
    hint.setAttribute("role", "tooltip");
    let anchor: HTMLElement | null = null;
    let timer: number | undefined;

    function hide() {
      window.clearTimeout(timer);
      if (anchor?.getAttribute("aria-describedby") === hint.id) anchor.removeAttribute("aria-describedby");
      anchor = null;
      hint.remove();
    }

    function show(button: HTMLElement) {
      const label = button.dataset.fileHint;
      if (!label || !button.getClientRects().length || button.matches('[aria-haspopup][aria-expanded="true"]')) return hide();
      hint.textContent = label;
      document.body.append(hint);
      if (label !== button.getAttribute("aria-label") && !button.hasAttribute("aria-describedby")) {
        button.setAttribute("aria-describedby", hint.id);
      }
      const rect = button.getBoundingClientRect();
      const { width, height } = hint.getBoundingClientRect();
      const left = Math.min(window.innerWidth - width - 8, rect.left + (rect.width - width) / 2);
      // Inactive file viewers stay mounted in tab order; the first toolbar can be hidden.
      const rail = button.closest(".workspace-rail-head")?.parentElement;
      let bottom = rect.bottom;
      for (const toolbar of rail?.querySelectorAll(".file-viewer-toolbar") ?? []) {
        bottom = Math.max(bottom, toolbar.getBoundingClientRect().bottom);
      }
      const above = bottom + height + 14 > window.innerHeight && rect.top >= height + 14;
      hint.style.left = `${Math.max(8, left)}px`;
      hint.style.top = `${above ? rect.top - height - 6 : bottom + 6}px`;
      hint.classList.toggle("is-above", above);
    }

    function enter(event: PointerEvent | FocusEvent) {
      if (event instanceof PointerEvent && event.pointerType !== "mouse") return;
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLElement>("[data-file-hint]");
      if (!button || (event.type === "focusin" && !button.matches(":focus-visible"))) return;
      if (button === anchor && hint.isConnected) {
        window.clearTimeout(timer);
        return;
      }
      const delay = event.type === "focusin" ? 0 : hint.isConnected ? 60 : 320;
      hide();
      anchor = button;
      timer = window.setTimeout(() => show(button), delay);
    }

    function leave(event: PointerEvent) {
      if (!anchor || !(event.target instanceof Node) || !anchor.contains(event.target)) return;
      if (event.relatedTarget instanceof Node && anchor.contains(event.relatedTarget)) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(hide, 100);
    }

    function keydown(event: KeyboardEvent) {
      if (event.key !== "Escape" || !hint.isConnected) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      hide();
    }

    hint.onpointerenter = () => window.clearTimeout(timer);
    hint.onpointerleave = hide;
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    document.addEventListener("pointerover", enter, options);
    document.addEventListener("pointerout", leave, options);
    document.addEventListener("focusin", enter, options);
    document.addEventListener("focusout", hide, options);
    document.addEventListener("pointerdown", hide, options);
    document.addEventListener("click", hide, options);
    window.addEventListener("keydown", keydown, options);
    window.addEventListener("scroll", hide, options);
    window.addEventListener("resize", hide, options);
    window.addEventListener("blur", hide, { signal: controller.signal });
    return () => {
      controller.abort();
      hide();
    };
  }, [activeId]);
}
