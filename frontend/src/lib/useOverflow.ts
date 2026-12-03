import { useEffect, useState, type RefObject } from "react";

export interface Overflow {
  left: boolean;
  right: boolean;
}

/** Whether a horizontally scrolling element has hidden content on either side, kept current on scroll and resize. */
export function useOverflow(ref: RefObject<HTMLElement | null>): Overflow {
  const [overflow, setOverflow] = useState<Overflow>({ left: false, right: false });
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = () =>
      setOverflow({
        left: element.scrollLeft > 1,
        right: element.scrollLeft + element.clientWidth < element.scrollWidth - 1,
      });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener("scroll", measure);
    };
  }, [ref]);
  return overflow;
}

/** Room kept on the right so a revealed cell is not under the fade that marks more columns. */
const FADE_WIDTH = 48;

/** Scrolls `cell` horizontally into view inside `scroller`, clear of a sticky first column and the right fade. */
export function revealColumn(scroller: HTMLElement, cell: HTMLElement, stickyWidth: number): void {
  const left = cell.offsetLeft;
  const right = left + cell.offsetWidth;
  if (right + FADE_WIDTH > scroller.scrollLeft + scroller.clientWidth) {
    scroller.scrollLeft = right + FADE_WIDTH - scroller.clientWidth;
  } else if (left - stickyWidth < scroller.scrollLeft) {
    scroller.scrollLeft = left - stickyWidth;
  }
}
