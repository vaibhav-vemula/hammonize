"use client";

import { useRef, useState } from "react";
import type { DocumentListItem } from "@/app/components/types";

const ACCEPT =
  ".pdf,.docx,.xlsx,.xls,.pptx,.txt,.md,.markdown,.csv,.tsv,.log,.json,.html,.htm,.eml";

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function StatusDot({ status }: { status: DocumentListItem["status"] }) {
  const map = {
    pending: { color: "var(--muted)", label: "Queued", spin: true },
    processing: { color: "var(--accent)", label: "Processing", spin: true },
    ready: { color: "var(--ok)", label: "Ready", spin: false },
    failed: { color: "var(--err)", label: "Failed", spin: false },
  }[status];
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px]" style={{ color: map.color }}>
      <span
        className={`h-2 w-2 rounded-full ${map.spin ? "animate-pulse" : ""}`}
        style={{ backgroundColor: map.color }}
      />
      {map.label}
    </span>
  );
}

interface Props {
  documents: DocumentListItem[];
  loaded: boolean;
  uploading: boolean;
  notice: string | null;
  onUpload: (files: FileList | File[]) => void;
  onDelete: (id: string) => void;
  onRetry: (id: string) => void;
  onDismissNotice: () => void;
}

export function DocumentPanel({
  documents,
  loaded,
  uploading,
  notice,
  onUpload,
  onDelete,
  onRetry,
  onDismissNotice,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  return (
    <aside className="flex w-[360px] shrink-0 flex-col border-r border-border bg-surface">
      <div className="p-4">
        <div
          role="button"
          tabIndex={0}
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (e.dataTransfer.files.length) onUpload(e.dataTransfer.files);
          }}
          className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed px-4 py-7 text-center transition-colors ${
            dragging ? "border-accent bg-surface-2" : "border-border hover:bg-surface-2"
          }`}
        >
          <span className="text-sm font-medium">
            {uploading ? "Uploading…" : "Drop files or click to upload"}
          </span>
          <span className="text-[11px] text-muted">
            PDF, Word, Excel, PowerPoint, text, HTML, email
          </span>
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={ACCEPT}
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) onUpload(e.target.files);
              e.target.value = "";
            }}
          />
        </div>

        {notice && (
          <div className="mt-3 flex items-start justify-between gap-2 rounded-md bg-surface-2 px-3 py-2 text-[11px] text-muted">
            <span>{notice}</span>
            <button onClick={onDismissNotice} className="shrink-0 text-muted hover:text-foreground">
              ✕
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between px-4 pb-2">
        <span className="text-[11px] font-medium uppercase tracking-wide text-muted">
          Documents
        </span>
        <span className="text-[11px] text-muted">{documents.length}</span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {!loaded ? (
          <p className="px-2 py-6 text-center text-xs text-muted">Loading…</p>
        ) : documents.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-muted">
            No documents yet. Upload a few to get started.
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {documents.map((doc) => (
              <li
                key={doc.id}
                className="group rounded-md px-2 py-2 hover:bg-surface-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="truncate text-[13px] font-medium" title={doc.filename}>
                    {doc.filename}
                  </span>
                  <button
                    onClick={() => onDelete(doc.id)}
                    className="shrink-0 text-[11px] text-muted opacity-0 transition-opacity hover:text-err group-hover:opacity-100"
                    aria-label={`Delete ${doc.filename}`}
                  >
                    Delete
                  </button>
                </div>
                <div className="mt-1 flex items-center gap-2 text-[11px] text-muted">
                  <StatusDot status={doc.status} />
                  <span>·</span>
                  <span>{formatBytes(doc.byte_size)}</span>
                  {doc.status === "ready" && (
                    <>
                      <span>·</span>
                      <span>
                        {doc.chunk_count} chunk{doc.chunk_count === 1 ? "" : "s"}
                        {doc.page_count ? ` · ${doc.page_count}p` : ""}
                      </span>
                    </>
                  )}
                </div>
                {doc.status === "failed" && (
                  <div className="mt-1.5 flex items-start justify-between gap-2">
                    <span className="text-[11px] text-err">{doc.error ?? "Ingestion failed"}</span>
                    <button
                      onClick={() => onRetry(doc.id)}
                      className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[11px] hover:bg-surface"
                    >
                      Retry
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}
