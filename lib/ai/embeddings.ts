import { embed, embedMany } from "ai";
import { google } from "@ai-sdk/google";
import { env } from "@/lib/env";
import { batch } from "@/lib/util/concurrency";

type TaskType = "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT";

function embeddingModel() {
  return google.textEmbeddingModel(env.EMBEDDING_MODEL);
}

function providerOptions(task: TaskType) {
  return {
    google: {
      outputDimensionality: env.EMBEDDING_DIMENSIONS,
      taskType: task,
    },
  };
}

/** L2-normalize so a plain dot product equals cosine similarity. */
function normalize(vec: number[]): number[] {
  let sum = 0;
  for (const x of vec) sum += x * x;
  const norm = Math.sqrt(sum) || 1;
  return vec.map((x) => x / norm);
}

export function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

export async function embedQuery(text: string): Promise<number[]> {
  const { embedding } = await embed({
    model: embeddingModel(),
    value: text.slice(0, 8000),
    providerOptions: providerOptions("RETRIEVAL_QUERY"),
  });
  return normalize(embedding);
}

/**
 * Embed many document-side texts. Batched to stay within provider per-call
 * limits; batches run with limited parallelism.
 */
export async function embedDocuments(texts: string[]): Promise<number[][]> {
  const clean = texts.map((t) => (t.trim() ? t.slice(0, 8000) : " "));
  const out: number[][] = [];
  for (const group of batch(clean, 64)) {
    const { embeddings } = await embedMany({
      model: embeddingModel(),
      values: group,
      maxParallelCalls: 2,
      providerOptions: providerOptions("RETRIEVAL_DOCUMENT"),
    });
    for (const e of embeddings) out.push(normalize(e));
  }
  return out;
}
