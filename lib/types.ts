import type { UIMessage } from "ai";

export type DocumentStatus = "pending" | "processing" | "ready" | "failed";

export interface DocumentRow {
  id: string;
  filename: string;
  mime_type: string | null;
  byte_size: number;
  content_hash: string;
  storage_path: string;
  status: DocumentStatus;
  error: string | null;
  page_count: number | null;
  chunk_count: number;
  created_at: string;
  updated_at: string;
}

/** A chunk after structure-aware + semantic splitting, before embedding. */
export interface DraftChunk {
  chunkIndex: number;
  content: string;
  page: number | null;
  section: string | null;
  tokenCount: number;
}

/** A chunk row as returned by the hybrid_search RPC. */
export interface RetrievedChunk {
  id: string;
  documentId: string;
  filename: string;
  chunkIndex: number;
  content: string;
  context: string | null;
  page: number | null;
  section: string | null;
  score: number;
  rerankScore?: number;
}

export interface Citation {
  n: number;
  documentId: string;
  filename: string;
  page: number | null;
  section: string | null;
  snippet: string;
}

/** Custom data parts streamed to the chat client alongside the answer. */
export type ChatUIMessage = UIMessage<
  never,
  {
    sources: { citations: Citation[]; lowConfidence: boolean };
  }
>;
