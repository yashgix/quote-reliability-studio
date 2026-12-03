import { lineNumber } from "../lib/format";
import { ChevronLeft, ChevronRight, Maximize2, Minus, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { pageImageUrl, type BBox, type Document, type Evidence } from "../api";
import { boxStyle, cropFrame, type PageSize } from "../lib/geometry";
import { useLines } from "../lib/queries";
import { trapTab, useRestoreFocus } from "../lib/focus";
import { useEscape } from "../lib/useEscape";
import { PageImage } from "./PageImage";
import styles from "./EvidenceView.module.css";

interface Props {
  evidence: Evidence;
  document: Document;
}

type Mode = "focus" | "page";

/** The cited line on its page: a zoomed focus on the line, the whole page, or a full-screen viewer. */
export function EvidenceView({ evidence, document }: Props) {
  const lines = useLines(document.id, evidence.page, !evidence.bbox || !evidence.line_bbox);
  const lineBox =
    evidence.line_bbox ?? lines.data?.find((line) => line.id === evidence.line_id)?.bbox;
  const box = evidence.bbox ?? lineBox;
  const size = document.pages[evidence.page - 1];
  const canFocus = !!(box && lineBox && size);
  const [mode, setMode] = useState<Mode>("focus");
  const [open, setOpen] = useState(false);
  const shown = canFocus ? mode : "page";

  return (
    <div className={styles.view}>
      <div className={styles.toolbar}>
        <div className={styles.modes} role="group" aria-label="Evidence view">
          {(["focus", "page"] as const).map((item) => (
            <button
              key={item}
              type="button"
              className={styles.mode}
              aria-pressed={shown === item}
              disabled={item === "focus" && !canFocus}
              onClick={() => setMode(item)}
            >
              {item === "focus" ? "Line" : "Page"}
            </button>
          ))}
        </div>
        <span className={`meta num ${styles.where}`}>
          Page {evidence.page} of {document.page_count}, line {lineNumber(evidence.line_id)}
        </span>
        <button type="button" className="btn quiet" onClick={() => setOpen(true)}>
          <Maximize2 size={14} aria-hidden />
          Open page {evidence.page}
        </button>
      </div>
      <div className={styles.well}>
        {shown === "focus" && box && lineBox && size ? (
          <EvidenceCrop
            document={document}
            page={evidence.page}
            box={box}
            lineBox={lineBox}
            size={size}
          />
        ) : (
          <ScrolledPage document={document} page={evidence.page} box={box} band={lineBox} />
        )}
      </div>
      {open && (
        <DocumentDialog
          document={document}
          page={evidence.page}
          box={box}
          band={lineBox}
          lineId={evidence.line_id}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

/** Just the cited line, zoomed, for evidence lists; it finds the line's box when the evidence has none. */
export function EvidenceSnippet({ evidence, document }: Props) {
  const lines = useLines(document.id, evidence.page, !evidence.line_bbox);
  const lineBox =
    evidence.line_bbox ?? lines.data?.find((line) => line.id === evidence.line_id)?.bbox;
  const box = evidence.bbox ?? lineBox;
  const size = document.pages[evidence.page - 1];
  if (!box || !lineBox || !size) return <div className={styles.snippetEmpty} />;
  return (
    <EvidenceCrop
      document={document}
      page={evidence.page}
      box={box}
      lineBox={lineBox}
      size={size}
    />
  );
}

interface CropProps {
  document: Document;
  page: number;
  box: BBox;
  lineBox: BBox;
  size: PageSize;
}

function EvidenceCrop({ document, page, box, lineBox, size }: CropProps) {
  const frame = cropFrame(lineBox, box, size);
  const mark = useRef<HTMLDivElement>(null);
  // On a phone the crop is wider than its well; start with the cited amount in view.
  useEffect(() => {
    const well = mark.current?.parentElement?.parentElement;
    if (!mark.current || !well || well.scrollWidth <= well.clientWidth) return;
    well.scrollLeft = mark.current.offsetLeft - well.clientWidth / 2;
  }, [box]);
  return (
    <div
      className={styles.crop}
      style={{ aspectRatio: `${frame.width} / ${frame.height}` }}
      role="img"
      aria-label={`Zoomed view of the evidence on page ${page}`}
    >
      <img
        className={styles.cropImage}
        src={pageImageUrl(document.id, page)}
        alt=""
        style={boxStyle([0, 0, size.width, size.height], frame)}
      />
      <div className={styles.band} style={boxStyle(lineBox, frame)} />
      <div ref={mark} className={styles.box} style={boxStyle(box, frame)} />
    </div>
  );
}

interface PageProps {
  document: Document;
  page: number;
  box?: BBox;
  band?: BBox;
}

/** The whole page in a scroll area that opens on the highlighted line. */
function ScrolledPage({ document, page, box, band }: PageProps) {
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = scroller.current?.querySelector<HTMLElement>("[data-evidence-box]");
    const area = scroller.current;
    if (!target || !area) return;
    area.scrollTop = target.offsetTop - area.clientHeight / 3;
  }, [page, box]);
  return (
    <div ref={scroller} className={styles.pageScroll}>
      <PageImage document={document} page={page} box={box} band={band} />
    </div>
  );
}

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const FIT = ZOOMS.indexOf(1);

interface DialogProps {
  document: Document;
  page: number;
  box?: BBox;
  band?: BBox;
  /** The cited line, named in the header with a way back to it. */
  lineId?: string;
  onClose: () => void;
}

/** A full-screen page viewer; the highlight shows only on the cited page. */
export function DocumentDialog({ document, page: cited, box, band, lineId, onClose }: DialogProps) {
  const [zoom, setZoom] = useState(FIT);
  const [page, setPage] = useState(cited);
  const [jumps, setJumps] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useEscape(onClose, true);
  useRestoreFocus();
  // An effect, not autoFocus: it runs after the restore hook, so a remount (React's dev double run) keeps focus here.
  useEffect(() => close.current?.focus(), []);
  // Zooming or turning back to the cited page keeps the cited line in the middle of the view.
  useEffect(() => {
    const target = scroller.current?.querySelector<HTMLElement>("[data-evidence-box]");
    target?.scrollIntoView?.({ block: "center", inline: "center" });
  }, [zoom, page, jumps]);
  const zoomBy = (step: number) =>
    setZoom((z) => Math.min(ZOOMS.length - 1, Math.max(0, z + step)));
  const turn = (to: number) => setPage(Math.min(document.page_count, Math.max(1, to)));
  const onKey = (key: string) => {
    if (key === "+" || key === "=") zoomBy(1);
    if (key === "-") zoomBy(-1);
    if (key === "ArrowRight") turn(page + 1);
    if (key === "ArrowLeft") turn(page - 1);
  };
  const highlighted = page === cited;
  return createPortal(
    <div className={styles.overlay} onClick={onClose}>
      <div
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={`Page ${page} of ${document.filename}`}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          trapTab(event);
          onKey(event.key);
        }}
      >
        <header className={styles.dialogHeader}>
          <span className={styles.dialogTitle}>
            <span className={styles.dialogFile}>{document.filename}</span>
            {document.carrier && <span className="meta">{document.carrier}</span>}
          </span>
          {box && lineId && (
            <button
              type="button"
              className="btn quiet"
              onClick={() => {
                setPage(cited);
                setJumps(jumps + 1);
              }}
            >
              Go to line {lineNumber(lineId)}
            </button>
          )}
          <span className={styles.controls}>
            <span className={styles.group}>
              <button
                type="button"
                className="btn quiet icon"
                aria-label="Previous page"
                disabled={page <= 1}
                onClick={() => turn(page - 1)}
              >
                <ChevronLeft size={16} aria-hidden />
              </button>
              <span className="num meta">
                Page {page} of {document.page_count}
              </span>
              <button
                type="button"
                className="btn quiet icon"
                aria-label="Next page"
                disabled={page >= document.page_count}
                onClick={() => turn(page + 1)}
              >
                <ChevronRight size={16} aria-hidden />
              </button>
            </span>
            <span className={styles.group}>
              <button
                type="button"
                className="btn quiet icon"
                aria-label="Zoom out"
                disabled={zoom === 0}
                onClick={() => zoomBy(-1)}
              >
                <Minus size={14} aria-hidden />
              </button>
              <span className={`num meta ${styles.zoomValue}`}>{(ZOOMS[zoom] ?? 1) * 100}%</span>
              <button
                type="button"
                className="btn quiet icon"
                aria-label="Zoom in"
                disabled={zoom === ZOOMS.length - 1}
                onClick={() => zoomBy(1)}
              >
                <Plus size={14} aria-hidden />
              </button>
            </span>
            <button
              type="button"
              className="btn quiet icon"
              ref={close}
              onClick={onClose}
              aria-label="Close page"
            >
              <X size={16} aria-hidden />
            </button>
          </span>
        </header>
        <div ref={scroller} className={styles.dialogScroll}>
          <div className={styles.dialogPage} style={{ width: `${(ZOOMS[zoom] ?? 1) * 100}%` }}>
            <PageImage
              document={document}
              page={page}
              box={highlighted ? box : undefined}
              band={highlighted ? band : undefined}
            />
          </div>
        </div>
      </div>
    </div>,
    window.document.body,
  );
}
