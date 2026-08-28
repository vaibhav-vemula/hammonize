import { rerank } from "ai";
import { createCohere } from "@ai-sdk/cohere";
import { env } from "@/lib/env";
import type { RetrievedChunk } from "@/lib/types";

export function rerankEnabled(): boolean {
  return env.RERANK_ENABLED && Boolean(env.COHERE_API_KEY);
}

/**
 * Cross-encoder rerank of hybrid-search candidates. Returns the top `topN`
 * chunks with `rerankScore` attached. No-op passthrough when disabled.
 */
export async function rerankChunks(
  query: string,
  chunks: RetrievedChunk[],
  topN: number,
): Promise<RetrievedChunk[]> {
  if (!rerankEnabled() || chunks.length === 0) {
    return chunks.slice(0, topN);
  }

  const cohere = createCohere({ apiKey: env.COHERE_API_KEY });
  const documents = chunks.map((c) =>
    [c.context, c.content].filter(Boolean).join("\n").slice(0, 4000),
  );

  const { ranking } = await rerank({
    model: cohere.reranking(env.RERANK_MODEL),
    query,
    documents,
    topN,
  });

  return ranking.map((r) => ({
    ...chunks[r.originalIndex],
    rerankScore: r.score,
  }));
}
