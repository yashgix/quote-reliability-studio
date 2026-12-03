import { useState } from "react";
import { pageImageUrl, type BBox, type Document, type Line } from "../api";
import { boxStyle } from "../lib/geometry";
import styles from "./PageImage.module.css";

interface Props {
  document: Document;
  page: number;
  /** The amount itself. */
  box?: BBox;
  /** The whole cited line, drawn as a soft band under the box. */
  band?: BBox;
  lines?: Line[];
  pickedLineId?: string;
  onPick?: (line: Line) => void;
}

export function PageImage({ document, page, box, band, lines, pickedLineId, onPick }: Props) {
  const size = document.pages[page - 1];
  const src = pageImageUrl(document.id, page);
  const [failedSrc, setFailedSrc] = useState<string>();

  if (!size) return <p className="muted">Page {page} is not in this document.</p>;
  if (failedSrc === src) {
    return (
      <p className="muted">The image of page {page} could not be loaded. Reload to try again.</p>
    );
  }
  return (
    <div className={styles.page} style={{ aspectRatio: `${size.width} / ${size.height}` }}>
      <img
        className={styles.image}
        src={src}
        alt={`Page ${page} of ${document.filename}`}
        onError={() => setFailedSrc(src)}
      />
      {band && <div className={styles.band} style={boxStyle(band, size)} aria-hidden />}
      {box && (
        <div className={styles.box} data-evidence-box style={boxStyle(box, size)} aria-hidden />
      )}
      {lines?.map((line) => (
        <button
          key={line.id}
          type="button"
          className={`${styles.line} ${line.id === pickedLineId ? styles.picked : ""}`}
          style={boxStyle(line.bbox, size)}
          aria-label={`Line ${line.id}: ${line.text}`}
          aria-pressed={line.id === pickedLineId}
          onClick={() => onPick?.(line)}
        />
      ))}
    </div>
  );
}
