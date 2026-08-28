export type DocumentStatus = "pending" | "processing" | "ready" | "failed";

export interface DocumentListItem {
  id: string;
  filename: string;
  mime_type: string | null;
  byte_size: number;
  status: DocumentStatus;
  error: string | null;
  page_count: number | null;
  chunk_count: number;
  created_at: string;
  updated_at: string;
}

export interface UploadReport {
  created: { id: string; filename: string }[];
  skipped: { filename: string; reason: string }[];
  errors: { filename: string; error: string }[];
}
