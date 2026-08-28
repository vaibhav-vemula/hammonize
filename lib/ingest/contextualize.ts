import { generateText } from "ai";
import { env } from "@/lib/env";
import { countTokens } from "@/lib/ai/tokens";
import { mapWithConcurrency } from "@/lib/util/concurrency";
import type { DraftChunk } from "@/lib/types";

/** Roughly how much document to keep in the cached prompt prefix. */
const DOC_CACHE_TOKEN_CAP = 60_000;
const DOC_CACHE_CHAR_CAP = DOC_CACHE_TOKEN_CAP * 4;
const CONCURRENCY = 5;

const PROMPT = (chunk: string) =>
  `Here is a chunk we want to situate within the whole document:\n<chunk>\n${chunk}\n</chunk>\n\n` +
  `Give a short, succinct context (1-2 sentences) that situates this chunk within the overall ` +
  `document, to improve search retrieval of the chunk. Mention the relevant section, entity, ` +
  `time period, or topic. Answer with the context only — no preamble.`;

/**
 * Anthropic-style "contextual retrieval": for each chunk, produce a 1-2 sentence
 * standalone context. The full document sits in a cached prompt prefix so the
 * per-chunk marginal cost is small. Failures degrade to an empty context.
 *
 * Returns one string per input chunk, index-aligned.
 */
export async function contextualizeChunks(
  fullText: string,
  chunks: DraftChunk[],
): Promise<string[]> {
  if (!env.CONTEXT_RETRIEVAL || chunks.length === 0) {
    return chunks.map(() => "");
  }

  const docWindow =
    fullText.length > DOC_CACHE_CHAR_CAP
      ? fullText.slice(0, DOC_CACHE_CHAR_CAP)
      : fullText;

  const system = `<document>\n${docWindow}\n</document>`;
  const truncated = countTokens(fullText) > DOC_CACHE_TOKEN_CAP;

  return mapWithConcurrency(chunks, CONCURRENCY, async (chunk) => {
    try {
      const { text } = await generateText({
        model: env.CONTEXT_MODEL,
        temperature: 0,
        maxOutputTokens: 160,
        messages: [
          {
            role: "system",
            content: system,
            providerOptions: {
              anthropic: { cacheControl: { type: "ephemeral" } },
            },
          },
          {
            role: "user",
            content:
              (truncated
                ? "(The document above may be truncated.)\n\n"
                : "") + PROMPT(chunk.content),
          },
        ],
      });
      return text.trim().replace(/\s+/g, " ").slice(0, 600);
    } catch {
      return "";
    }
  });
}
