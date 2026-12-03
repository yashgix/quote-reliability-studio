import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState, type FormEvent } from "react";
import { api, type DecisionRequest, type Document, type Line, type Value } from "../../api";
import { isStaleConflict, staleness } from "../../lib/extraction";
import { lastAmount, readableDetail } from "../../lib/format";
import { keys, useAccount, useLines } from "../../lib/queries";
import { ErrorNotice } from "../Feedback";
import { PageImage } from "../PageImage";
import { StaleValue } from "../StaleValue";
import styles from "./EvidencePanel.module.css";

interface Props {
  value: Value;
  document: Document;
  accountId: number;
  onDone: () => void;
}

export function CorrectionForm({ value, document, accountId, onDone }: Props) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(value.evidence?.page ?? 1);
  const [line, setLine] = useState<Line>();
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const lines = useLines(document.id, page, true);
  const account = useAccount(accountId);
  const closed = staleness(value, account.data);
  const save = useMutation({
    mutationFn: (body: DecisionRequest) => api.decide(value.id, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.values(accountId) });
      onDone();
    },
    onError: (error) => {
      if (!isStaleConflict(error)) return;
      void queryClient.invalidateQueries({ queryKey: keys.values(accountId) });
      void queryClient.invalidateQueries({ queryKey: keys.account(accountId) });
    },
  });

  const turnPage = (next: number) => {
    setPage(next);
    setLine(undefined);
  };
  const pick = (picked: Line) => {
    setLine(picked);
    if (!text) setText(lastAmount(picked.text) ?? "");
  };
  const unclear = document.identity?.kind === "ambiguous";
  const why = !line
    ? "Pick the line on the page that holds the right value."
    : !text.trim()
      ? "Enter the value as it is printed."
      : unclear && !note.trim()
        ? "It is unclear whether this document is the current version of the quote. Say why you correct it in the note."
        : undefined;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!line || !text.trim()) return;
    save.mutate({
      action: "corrected",
      value_text: text.trim(),
      page,
      line_id: line.id,
      note: note.trim() || undefined,
    });
  };

  return (
    <form className={styles.section} onSubmit={submit}>
      <div className={styles.pager}>
        <h3>Pick the line that holds the right value</h3>
        <span className={styles.pagerButtons}>
          <button
            type="button"
            className="btn quiet icon"
            aria-label="Previous page"
            disabled={page <= 1}
            onClick={() => turnPage(page - 1)}
          >
            <ChevronLeft size={16} aria-hidden />
          </button>
          <span className="num muted">
            Page {page} of {document.page_count}
          </span>
          <button
            type="button"
            className="btn quiet icon"
            aria-label="Next page"
            disabled={page >= document.page_count}
            onClick={() => turnPage(page + 1)}
          >
            <ChevronRight size={16} aria-hidden />
          </button>
        </span>
      </div>
      <div className={styles.pickWell}>
        <PageImage
          document={document}
          page={page}
          lines={lines.data}
          pickedLineId={line?.id}
          onPick={pick}
        />
      </div>
      {lines.isError && <ErrorNotice error={lines.error} title="Lines could not be loaded" />}
      <p className={line ? undefined : "muted"}>
        {line
          ? readableDetail(`Line ${line.id}: ${line.text}`)
          : "No line picked yet. Hover the page to see lines."}
      </p>
      <label className={styles.field}>
        <span className="label">Correct value, as printed</span>
        <input
          className="input num"
          value={text}
          placeholder="$12,500.00"
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <input
        className="input"
        placeholder={unclear ? "Note (required)" : "Note (optional)"}
        aria-label="Note"
        aria-required={unclear}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
      {save.isError && <ErrorNotice error={save.error} title="Correction not saved" />}
      <div className={styles.actions}>
        <button
          type="submit"
          className="btn primary"
          disabled={!!why || !!closed || save.isPending}
        >
          Save correction
        </button>
        <button type="button" className="btn" onClick={onDone}>
          Cancel
        </button>
      </div>
      {closed ? (
        <StaleValue value={value} accountId={accountId} stale={closed} />
      ) : (
        why && <p className="why">{why}</p>
      )}
    </form>
  );
}
