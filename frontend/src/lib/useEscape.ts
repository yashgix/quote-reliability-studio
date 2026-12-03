import { useEffect } from "react";

/** Calls `onClose` on Escape. A `topmost` layer handles the key first and stops it reaching layers below. */
export function useEscape(onClose: () => void, topmost = false): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (topmost) event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, topmost);
    return () => window.removeEventListener("keydown", onKey, topmost);
  }, [onClose, topmost]);
}
