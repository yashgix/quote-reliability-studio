import type { CSSProperties } from "react";
import type { BBox } from "../api";

export interface PageSize {
  width: number;
  height: number;
}

/** A rectangle of the page in PDF points; a whole page is a frame at the origin. */
export interface Frame extends PageSize {
  x?: number;
  y?: number;
}

const percent = (part: number, whole: number) => `${(part / whole) * 100}%`;

/** Places a PDF-point box over an image of `frame`, independent of the rendered size. */
export function boxStyle([x0, top, x1, bottom]: BBox, frame: Frame): CSSProperties {
  const x = frame.x ?? 0;
  const y = frame.y ?? 0;
  return {
    left: percent(x0 - x, frame.width),
    top: percent(top - y, frame.height),
    width: percent(x1 - x0, frame.width),
    height: percent(bottom - top, frame.height),
  };
}

const PAD_Y = 40;
const PAD_LEFT = 8;
const PAD_RIGHT = 24;
/** Narrower crops would be enlarged past the 2x page image and blur, and look out of scale beside wide ones. */
const MIN_WIDTH = 420;

/**
 * The part of the page an evidence crop shows: from the line's left edge, so its label is in view, to a little past
 * the value, with room above and below for the column headings.
 */
export function cropFrame(lineBox: BBox, valueBox: BBox, page: PageSize): Frame {
  let x0 = Math.max(0, lineBox[0] - PAD_LEFT);
  let x1 = Math.min(page.width, Math.max(valueBox[2], lineBox[0]) + PAD_RIGHT);
  if (x1 - x0 < MIN_WIDTH) x1 = Math.min(page.width, x0 + MIN_WIDTH);
  if (x1 - x0 < MIN_WIDTH) x0 = Math.max(0, x1 - MIN_WIDTH);
  const y0 = Math.max(0, Math.min(lineBox[1], valueBox[1]) - PAD_Y);
  const y1 = Math.min(page.height, Math.max(lineBox[3], valueBox[3]) + PAD_Y);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
