import { generateText } from "ai";
import { google } from "@ai-sdk/google";
import { env } from "@/lib/env";
import { retrieve } from "@/lib/retrieval/search";
import { buildContext, buildSystemPrompt, NOT_FOUND_MESSAGE } from "@/lib/chat/prompt";
import type { Citation } from "@/lib/types";

export interface Answer {
  text: string;
  citations: Citation[];
  lowConfidence: boolean;
  chunkIds: string[];
  filenames: string[];
  contextBlock: string;
}

/**
 * Non-streaming RAG answer. Used by the eval harness; the chat route streams the
 * same construction. Short-circuits with the canned message when retrieval is
 * empty so the model is never asked to answer without context.
 */
export async function answerQuestion(question: string): Promise<Answer> {
  const { chunks, lowConfidence } = await retrieve(question);

  if (chunks.length === 0) {
    return {
      text: NOT_FOUND_MESSAGE,
      citations: [],
      lowConfidence: true,
      chunkIds: [],
      filenames: [],
      contextBlock: "",
    };
  }

  const { block, citations } = buildContext(chunks);
  const { text } = await generateText({
    model: google(env.ANSWER_MODEL),
    temperature: 0,
    system: buildSystemPrompt(block),
    prompt: question,
  });

  return {
    text: text.trim(),
    citations,
    lowConfidence,
    chunkIds: chunks.map((c) => c.id),
    filenames: [...new Set(chunks.map((c) => c.filename))],
    contextBlock: block,
  };
}
