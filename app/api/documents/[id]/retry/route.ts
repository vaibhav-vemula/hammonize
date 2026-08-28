import { after } from "next/server";
import { supabase } from "@/lib/supabase";
import { triggerIngestion } from "@/lib/ingest/trigger";
import type { DocumentRow } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const db = supabase();

  const { data: doc, error } = await db
    .from("documents")
    .select("id, status")
    .eq("id", id)
    .maybeSingle<Pick<DocumentRow, "id" | "status">>();

  if (error) return Response.json({ error: error.message }, { status: 500 });
  if (!doc) return Response.json({ error: "Not found" }, { status: 404 });

  await db
    .from("documents")
    .update({ status: "pending", error: null, updated_at: new Date().toISOString() })
    .eq("id", id);

  after(() => triggerIngestion([id]));
  return Response.json({ ok: true });
}
