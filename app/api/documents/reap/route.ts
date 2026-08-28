import { after } from "next/server";
import { supabase } from "@/lib/supabase";
import { env } from "@/lib/env";
import { triggerIngestion } from "@/lib/ingest/trigger";
import type { DocumentRow } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300;

const STUCK_PROCESSING_MIN = 15;
const STALE_PENDING_MIN = 3;

function authorized(request: Request): boolean {
  if (env.CRON_SECRET) {
    if (request.headers.get("authorization") === `Bearer ${env.CRON_SECRET}`) return true;
  }
  if (env.INGEST_SECRET) {
    if (request.headers.get("x-ingest-secret") === env.INGEST_SECRET) return true;
  }
  // No secrets configured at all -> allow (local dev only).
  return !env.CRON_SECRET && !env.INGEST_SECRET;
}

/**
 * Requeue documents that never finished: stuck in `processing` past a timeout,
 * or `pending` long enough that their original trigger was almost certainly
 * lost. Intended to be called on a schedule (see vercel.json).
 */
async function reap() {
  const db = supabase();
  const stuckBefore = new Date(Date.now() - STUCK_PROCESSING_MIN * 60_000).toISOString();
  const pendingBefore = new Date(Date.now() - STALE_PENDING_MIN * 60_000).toISOString();

  const { data, error } = await db
    .from("documents")
    .select("id, status, updated_at")
    .or(
      `and(status.eq.processing,updated_at.lt.${stuckBefore}),and(status.eq.pending,updated_at.lt.${pendingBefore})`,
    )
    .limit(50)
    .returns<Pick<DocumentRow, "id" | "status" | "updated_at">[]>();

  if (error) throw new Error(error.message);
  const ids = (data ?? []).map((d) => d.id);
  if (ids.length === 0) return { requeued: 0 };

  await db
    .from("documents")
    .update({ status: "pending", error: null, updated_at: new Date().toISOString() })
    .in("id", ids);

  after(() => triggerIngestion(ids));
  return { requeued: ids.length, ids };
}

export async function GET(request: Request) {
  if (!authorized(request)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return Response.json(await reap());
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

export const POST = GET;
