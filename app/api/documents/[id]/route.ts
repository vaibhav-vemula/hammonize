import { supabase, STORAGE_BUCKET } from "@/lib/supabase";
import type { DocumentRow } from "@/lib/types";

export const runtime = "nodejs";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const db = supabase();

  const { data: doc, error } = await db
    .from("documents")
    .select("id, storage_path")
    .eq("id", id)
    .maybeSingle<Pick<DocumentRow, "id" | "storage_path">>();

  if (error) return Response.json({ error: error.message }, { status: 500 });
  if (!doc) return Response.json({ error: "Not found" }, { status: 404 });

  await db.storage.from(STORAGE_BUCKET()).remove([doc.storage_path]);

  const { error: delErr } = await db.from("documents").delete().eq("id", id);
  if (delErr) return Response.json({ error: delErr.message }, { status: 500 });

  return Response.json({ ok: true });
}
