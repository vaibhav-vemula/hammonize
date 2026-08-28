"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { DocumentPanel } from "@/app/components/DocumentPanel";
import { ChatPanel } from "@/app/components/ChatPanel";
import type { DocumentListItem, UploadReport } from "@/app/components/types";

export function Workspace() {
  const [documents, setDocuments] = useState<DocumentListItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const documentsRef = useRef<DocumentListItem[]>([]);
  useEffect(() => {
    documentsRef.current = documents;
  }, [documents]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/documents", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as { documents: DocumentListItem[] };
      setDocuments(json.documents);
    } catch {
      /* transient — next poll retries */
    } finally {
      setLoaded(true);
    }
  }, []);

  // Adaptive polling: fast while work is in flight, slow when idle.
  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      await refresh();
      if (cancelled) return;
      const active = documentsRef.current.some(
        (d) => d.status === "pending" || d.status === "processing",
      );
      timer.current = setTimeout(tick, active ? 2500 : 15000);
    };
    tick();
    return () => {
      cancelled = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [refresh]);

  const handleUpload = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) return;
      setUploading(true);
      setNotice(null);
      try {
        const form = new FormData();
        for (const file of list) form.append("files", file);
        const res = await fetch("/api/documents", { method: "POST", body: form });
        const report = (await res.json()) as UploadReport & { error?: string };
        if (report.error) {
          setNotice(report.error);
        } else {
          const bits: string[] = [];
          if (report.created?.length) bits.push(`${report.created.length} queued`);
          if (report.skipped?.length)
            bits.push(`${report.skipped.length} skipped (duplicate)`);
          if (report.errors?.length)
            bits.push(
              `${report.errors.length} rejected: ${report.errors
                .map((e) => `${e.filename} — ${e.error}`)
                .join("; ")}`,
            );
          setNotice(bits.join(" · ") || "Nothing to do");
        }
        await refresh();
      } catch (err) {
        setNotice(err instanceof Error ? err.message : "Upload failed");
      } finally {
        setUploading(false);
      }
    },
    [refresh],
  );

  const handleDelete = useCallback(
    async (id: string) => {
      setDocuments((docs) => docs.filter((d) => d.id !== id));
      await fetch(`/api/documents/${id}`, { method: "DELETE" });
      await refresh();
    },
    [refresh],
  );

  const handleRetry = useCallback(
    async (id: string) => {
      setDocuments((docs) =>
        docs.map((d) => (d.id === id ? { ...d, status: "pending", error: null } : d)),
      );
      await fetch(`/api/documents/${id}/retry`, { method: "POST" });
      await refresh();
    },
    [refresh],
  );

  const readyCount = documents.filter((d) => d.status === "ready").length;

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-baseline gap-3 border-b border-border bg-surface px-5 py-3">
        <span className="text-[15px] font-semibold tracking-tight">Harmonize</span>
        <span className="text-xs text-muted">
          Retrieval-augmented Q&amp;A over your documents
        </span>
      </header>

      <div className="flex min-h-0 flex-1">
        <DocumentPanel
          documents={documents}
          loaded={loaded}
          uploading={uploading}
          notice={notice}
          onUpload={handleUpload}
          onDelete={handleDelete}
          onRetry={handleRetry}
          onDismissNotice={() => setNotice(null)}
        />
        <ChatPanel readyCount={readyCount} totalCount={documents.length} />
      </div>
    </div>
  );
}
