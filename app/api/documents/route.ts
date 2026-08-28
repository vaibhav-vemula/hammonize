import { after } from "next/server";
import { supabase, STORAGE_BUCKET } from "@/lib/supabase";
import { env } from "@/lib/env";
import { sha256 } from "@/lib/ingest/hash";
import { getExtension, SUPPORTED_EXTENSIONS } from "@/lib/ingest/parse";
import { triggerIngestion } from "@/lib/ingest/trigger";
import type { DocumentRow } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300;

const MAX_FILES_PER_REQUEST = 20;

function sanitizeFilename(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 200) || "file";
}

export async function GET() {
  const { data, error } = await supabase()
    .from("documents")
    .select(
      "id, filename, mime_type, byte_size, status, error, page_count, chunk_count, created_at, updated_at",
    )
    .order("created_at", { ascending: false });

  if (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
  return Response.json({ documents: data ?? [] });
}

export async function POST(request: Request) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return Response.json({ error: "Expected multipart/form-data" }, { status: 400 });
  }

  const files = form.getAll("files").filter((f): f is File => f instanceof File);
  if (files.length === 0) {
    return Response.json({ error: "No files provided (field name: 'files')" }, { status: 400 });
  }
  if (files.length > MAX_FILES_PER_REQUEST) {
    return Response.json(
      { error: `Too many files in one request (max ${MAX_FILES_PER_REQUEST})` },
      { status: 400 },
    );
  }

  const db = supabase();
  const maxBytes = env.MAX_UPLOAD_MB * 1024 * 1024;
  const created: { id: string; filename: string }[] = [];
  const skipped: { filename: string; reason: string }[] = [];
  const errors: { filename: string; error: string }[] = [];

  for (const file of files) {
    try {
      const ext = getExtension(file.name);
      if (!SUPPORTED_EXTENSIONS.includes(ext)) {
        errors.push({
          filename: file.name,
          error: `Unsupported type ".${ext || "?"}". Supported: ${SUPPORTED_EXTENSIONS.join(", ")}`,
        });
        continue;
      }
      if (file.size > maxBytes) {
        errors.push({
          filename: file.name,
          error: `File is ${(file.size / 1024 / 1024).toFixed(1)} MB (max ${env.MAX_UPLOAD_MB} MB)`,
        });
        continue;
      }

      const buffer = Buffer.from(await file.arrayBuffer());
      const hash = sha256(buffer);

      const { data: existing } = await db
        .from("documents")
        .select("id, filename")
        .eq("content_hash", hash)
        .maybeSingle<Pick<DocumentRow, "id" | "filename">>();
      if (existing) {
        skipped.push({ filename: file.name, reason: `Identical content already ingested as "${existing.filename}"` });
        continue;
      }

      const storagePath = `${hash}/${sanitizeFilename(file.name)}`;
      const { error: uploadErr } = await db.storage
        .from(STORAGE_BUCKET())
        .upload(storagePath, buffer, {
          contentType: file.type || "application/octet-stream",
          upsert: true,
        });
      if (uploadErr) {
        errors.push({ filename: file.name, error: `Upload failed: ${uploadErr.message}` });
        continue;
      }

      const { data: inserted, error: insertErr } = await db
        .from("documents")
        .insert({
          filename: file.name,
          mime_type: file.type || null,
          byte_size: file.size,
          content_hash: hash,
          storage_path: storagePath,
          status: "pending",
        })
        .select("id, filename")
        .single<Pick<DocumentRow, "id" | "filename">>();
      if (insertErr || !inserted) {
        errors.push({ filename: file.name, error: `DB insert failed: ${insertErr?.message ?? "unknown"}` });
        continue;
      }

      created.push({ id: inserted.id, filename: inserted.filename });
    } catch (err) {
      errors.push({
        filename: file.name,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (created.length > 0) {
    after(() => triggerIngestion(created.map((c) => c.id)));
  }

  return Response.json(
    { created, skipped, errors },
    { status: created.length > 0 ? 202 : 400 },
  );
}
