import { supabase } from "@/lib/supabase";
import { env } from "@/lib/env";
import { embedQuery } from "@/lib/ai/embeddings";
import { rerankChunks, rerankEnabled } from "@/lib/ai/rerank";
import type { RetrievedChunk } from "@/lib/types";

export interface RetrievalResult {
  chunks: RetrievedChunk[];
  /** True when nothing relevant was found — the answer layer should decline. */
  lowConfidence: boolean;
  candidateCount: number;
}

interface HybridRow {
  id: string;
  document_id: string;
  filename: string;
  chunk_index: number;
  content: string;
  context: string | null;
  page: number | null;
  section: string | null;
  score: number;
}

/**
 * Hybrid retrieval: dense (Gemini embeddings) + lexical (Postgres FTS) fused
 * with Reciprocal Rank Fusion in SQL, then an optional cross-encoder rerank.
 */
export async function retrieve(query: string): Promise<RetrievalResult> {
  const q = query.trim().slice(0, 4000);
  if (!q) return { chunks: [], lowConfidence: true, candidateCount: 0 };

  const embedding = await embedQuery(q);

  const { data, error } = await supabase().rpc("hybrid_search", {
    query_text: q,
    query_embedding: JSON.stringify(embedding),
    match_count: env.RETRIEVAL_CANDIDATES,
    rrf_k: 50,
  });
  if (error) throw new Error(`hybrid_search RPC failed: ${error.message}`);

  const candidates: RetrievedChunk[] = ((data ?? []) as HybridRow[]).map((row) => ({
    id: row.id,
    documentId: row.document_id,
    filename: row.filename,
    chunkIndex: row.chunk_index,
    content: row.content,
    context: row.context,
    page: row.page,
    section: row.section,
    score: row.score,
  }));

  if (candidates.length === 0) {
    return { chunks: [], lowConfidence: true, candidateCount: 0 };
  }

  const topK = env.RETRIEVAL_TOP_K;
  const ranked = await rerankChunks(q, candidates, topK);

  const lowConfidence =
    ranked.length === 0 ||
    (rerankEnabled() && (ranked[0].rerankScore ?? 0) < 0.15);

  return {
    chunks: ranked.slice(0, topK),
    lowConfidence,
    candidateCount: candidates.length,
  };
}
