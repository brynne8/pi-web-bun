import { useRef, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";

/**
 * Light dismiss for a modal surface: a press that starts and ends on the
 * backdrop (outside the element's own box) calls `onDismiss`. Browsers with
 * native `closedby="any"` handle this themselves and also fire `close`; this
 * handler is what gives Safari, which has no `closedBy`, the same behaviour.
 * A press that began inside (e.g. selecting text and releasing outside) never
 * dismisses, and a click on the element's own padding is not the backdrop.
 */
export function useBackdropDismiss(onDismiss: () => void) {
  const pressedBackdrop = useRef(false);
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  return {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      pressedBackdrop.current = event.target === event.currentTarget;
    },
    onPointerCancel: () => {
      pressedBackdrop.current = false;
    },
    onClick: (event: ReactMouseEvent<HTMLElement>) => {
      const startedOnBackdrop = pressedBackdrop.current;
      pressedBackdrop.current = false;
      if (!startedOnBackdrop || event.target !== event.currentTarget) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const inside = event.clientX >= rect.left && event.clientX <= rect.right
        && event.clientY >= rect.top && event.clientY <= rect.bottom;
      if (!inside) dismiss.current();
    },
  };
}
