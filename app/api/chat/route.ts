import { after } from "next/server";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  streamText,
  toUIMessageStream,
} from "ai";
import { google } from "@ai-sdk/google";
import { env } from "@/lib/env";
import { supabase } from "@/lib/supabase";
import { retrieve } from "@/lib/retrieval/search";
import { buildContext, buildSystemPrompt, NOT_FOUND_MESSAGE } from "@/lib/chat/prompt";
import type { ChatUIMessage, RetrievedChunk } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_HISTORY = 10;

function extractText(message: ChatUIMessage | undefined): string {
  if (!message) return "";
  return (message.parts ?? [])
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join(" ")
    .trim();
}

async function logQuery(args: {
  query: string;
  chunks: RetrievedChunk[];
  candidateCount: number;
  lowConfidence: boolean;
}) {
  try {
    await supabase()
      .from("query_logs")
      .insert({
        query: args.query.slice(0, 4000),
        answer_model: env.ANSWER_MODEL,
        chunk_ids: args.chunks.map((c) => c.id),
        scores: args.chunks.map((c) => c.rerankScore ?? c.score),
        candidate_count: args.candidateCount,
        low_confidence: args.lowConfidence,
      });
  } catch (err) {
    console.error("[chat] query log failed:", err);
  }
}

export async function POST(request: Request) {
  let payload: { messages?: ChatUIMessage[] };
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const messages = (payload.messages ?? []).slice(-MAX_HISTORY);
  const question = extractText([...messages].reverse().find((m) => m.role === "user"));
  if (!question) {
    return Response.json({ error: "No question provided" }, { status: 400 });
  }

  let retrieval;
  try {
    retrieval = await retrieve(question);
  } catch (err) {
    console.error("[chat] retrieval failed:", err);
    return Response.json(
      { error: "Retrieval failed. Check Supabase and AI Gateway configuration." },
      { status: 502 },
    );
  }
  const { chunks, lowConfidence, candidateCount } = retrieval;
  const { block, citations } = buildContext(chunks);

  after(() => logQuery({ query: question, chunks, candidateCount, lowConfidence }));

  const stream = createUIMessageStream<ChatUIMessage>({
    onError: (error) => {
      console.error("[chat] stream error:", error);
      return "The answer stream failed. Please try again.";
    },
    execute: async ({ writer }) => {
      writer.write({ type: "data-sources", data: { citations, lowConfidence } });

      if (chunks.length === 0) {
        const id = "no-context";
        writer.write({ type: "text-start", id });
        writer.write({ type: "text-delta", id, delta: NOT_FOUND_MESSAGE });
        writer.write({ type: "text-end", id });
        return;
      }

      const result = streamText({
        model: google(env.ANSWER_MODEL),
        temperature: 0,
        system: buildSystemPrompt(block),
        messages: await convertToModelMessages(messages),
      });

      writer.merge(toUIMessageStream({ stream: result.stream }));
    },
  });

  return createUIMessageStreamResponse({ stream });
}
