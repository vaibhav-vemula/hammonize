import { after } from "next/server";
import { env } from "@/lib/env";
import { runIngestion } from "@/lib/ingest/pipeline";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Internal ingestion worker. One document per call, dispatched by
 * `triggerIngestion`. Returns 202 immediately and processes in `after()` so the
 * caller isn't blocked. Guarded by a shared secret.
 */
export async function POST(request: Request) {
  const secret = env.INGEST_SECRET;
  if (!secret || request.headers.get("x-ingest-secret") !== secret) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { documentId?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const documentId = body.documentId;
  if (!documentId) {
    return Response.json({ error: "documentId is required" }, { status: 400 });
  }

  after(async () => {
    try {
      await runIngestion(documentId);
    } catch (err) {
      console.error(`[ingest] ${documentId} failed:`, err);
    }
  });

  return Response.json({ accepted: true }, { status: 202 });
}
