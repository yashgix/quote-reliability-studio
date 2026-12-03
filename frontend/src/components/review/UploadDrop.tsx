import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CloudUpload, Plus } from "lucide-react";
import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { api, type Document } from "../../api";
import { keys } from "../../lib/queries";
import { ErrorNotice, ProgressLine } from "../Feedback";
import styles from "./UploadDrop.module.css";

const isPdf = (file: File) =>
  file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");

const megabytes = (files: File[]) =>
  `${(files.reduce((sum, file) => sum + file.size, 0) / 1_048_576).toFixed(1)} MB`;

const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

/** Uploads dropped or chosen PDFs to an account and keeps what happened for the status line. */
export function useUpload(accountId: number) {
  const queryClient = useQueryClient();
  const [rejected, setRejected] = useState<string[]>([]);
  const mutation = useMutation({
    mutationFn: (files: File[]) => api.uploadDocuments(accountId, files),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.account(accountId) });
      void queryClient.invalidateQueries({ queryKey: keys.accounts });
    },
  });
  const add = (files: File[]) => {
    setRejected(files.filter((file) => !isPdf(file)).map((file) => file.name));
    const pdfs = files.filter(isPdf);
    if (pdfs.length) mutation.mutate(pdfs);
  };
  return { add, rejected, mutation };
}

export type Upload = ReturnType<typeof useUpload>;

function FileInput({ upload }: { upload: Upload }) {
  return (
    <input
      type="file"
      accept="application/pdf,.pdf"
      multiple
      className="sr-only"
      disabled={upload.mutation.isPending}
      onChange={(event) => {
        upload.add([...(event.target.files ?? [])]);
        event.target.value = "";
      }}
    />
  );
}

/** The first-run drop area of an empty account. */
export function UploadDrop({ upload }: { upload: Upload }) {
  return (
    <label className={styles.drop}>
      <span className={styles.dropIcon}>
        <CloudUpload size={22} aria-hidden />
      </span>
      <span className={styles.dropTitle}>Drop the client&apos;s quote PDFs here</span>
      <span className="meta">
        or click to choose files. Digital PDFs, up to 20 MB and 40 pages each.
      </span>
      <FileInput upload={upload} />
    </label>
  );
}

/** A small tile at the end of the document strip. */
export function UploadTile({ upload }: { upload: Upload }) {
  return (
    <label className={styles.tile}>
      <Plus size={16} aria-hidden />
      <span>{upload.mutation.isPending ? "Uploading…" : "Add PDFs"}</span>
      <FileInput upload={upload} />
    </label>
  );
}

/** Accepts files dropped anywhere over its children and says so while they are dragged over. */
export function DropZone({
  upload,
  label,
  children,
}: {
  upload: Upload;
  label: string;
  children: ReactNode;
}) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const leave = () => {
    depth.current = 0;
    setDragging(false);
  };
  return (
    <div
      className={styles.zone}
      onDragEnter={(event) => {
        if (!hasFiles(event)) return;
        depth.current += 1;
        setDragging(true);
      }}
      onDragOver={(event) => hasFiles(event) && event.preventDefault()}
      onDragLeave={() => {
        depth.current -= 1;
        if (depth.current <= 0) leave();
      }}
      onDrop={(event) => {
        event.preventDefault();
        leave();
        upload.add([...event.dataTransfer.files]);
      }}
    >
      {children}
      {dragging && (
        <div className={styles.overlay} aria-hidden>
          <CloudUpload size={28} />
          <span>{label}</span>
        </div>
      )}
    </div>
  );
}

function summary(documents: Document[], sent: File[]): string {
  const added = `${sent.length} ${sent.length === 1 ? "file" : "files"} added.`;
  const names = new Set(sent.map((file) => file.name));
  const problems = documents.filter((document) => document.problem && names.has(document.filename));
  return [added, ...problems.map((document) => `${document.filename}: ${document.problem}`)].join(
    " ",
  );
}

/** Progress while files upload and are parsed, then what was added and any file that could not be read. */
export function UploadStatus({ upload }: { upload: Upload }) {
  const { mutation, rejected } = upload;
  if (!mutation.isPending && !mutation.isError && !mutation.data && rejected.length === 0) {
    return null;
  }
  return (
    <div className={styles.status}>
      {mutation.isPending && mutation.variables && (
        <ProgressLine
          label={`Uploading and reading ${mutation.variables.length} ${mutation.variables.length === 1 ? "file" : "files"} (${megabytes(mutation.variables)})`}
        />
      )}
      {rejected.length > 0 && (
        <p className={styles.message}>
          Only PDF files can be added. Skipped: {rejected.join(", ")}.
        </p>
      )}
      {mutation.isError && <ErrorNotice error={mutation.error} title="Upload failed" />}
      {mutation.data && (
        <p className={styles.message}>{summary(mutation.data, mutation.variables)}</p>
      )}
    </div>
  );
}
