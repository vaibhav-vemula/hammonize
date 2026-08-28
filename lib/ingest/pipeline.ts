import { supabase, STORAGE_BUCKET } from "@/lib/supabase";
import { batch } from "@/lib/util/concurrency";
import { parseDocument } from "@/lib/ingest/parse";
import { buildChunks } from "@/lib/ingest/chunk";
import { contextualizeChunks } from "@/lib/ingest/contextualize";
import { embedDocuments } from "@/lib/ai/embeddings";
import type { DocumentRow } from "@/lib/types";

function now(): string {
  return new Date().toISOString();
}

async function markFailed(documentId: string, message: string): Promise<void> {
  await supabase()
    .from("documents")
    .update({ status: "failed", error: message.slice(0, 2000), updated_at: now() })
    .eq("id", documentId);
}

/**
 * Full ingestion for a single document:
 *   download -> parse -> chunk -> contextualize -> embed -> replace chunk rows.
 *
 * Idempotent: existing chunks for the document are deleted before insert, so a
 * retry is safe. On failure the document row is marked `failed` with the error
 * message and the error is rethrown for the caller's logs.
 */
export async function runIngestion(documentId: string): Promise<void> {
  const db = supabase();

  const { data: doc, error: fetchErr } = await db
    .from("documents")
    .select("*")
    .eq("id", documentId)
    .single<DocumentRow>();

  if (fetchErr || !doc) {
    throw new Error(`Document ${documentId} not found: ${fetchErr?.message ?? "no row"}`);
  }

  try {
    await db
      .from("documents")
      .update({ status: "processing", error: null, updated_at: now() })
      .eq("id", documentId);

    const { data: blob, error: dlErr } = await db.storage
      .from(STORAGE_BUCKET())
      .download(doc.storage_path);
    if (dlErr || !blob) {
      throw new Error(`Storage download failed: ${dlErr?.message ?? "empty object"}`);
    }
    const buffer = Buffer.from(await blob.arrayBuffer());

    const parsed = await parseDocument(buffer, doc.filename);
    const drafts = await buildChunks(parsed);
    if (drafts.length === 0) {
      throw new Error("Parsing produced no chunks.");
    }

    const contexts = await contextualizeChunks(parsed.text, drafts);
    const embedInputs = drafts.map((d, i) =>
      contexts[i] ? `${contexts[i]}\n\n${d.content}` : d.content,
    );
    const embeddings = await embedDocuments(embedInputs);

    await db.from("chunks").delete().eq("document_id", documentId);

    const rows = drafts.map((d, i) => ({
      document_id: documentId,
      chunk_index: d.chunkIndex,
      content: d.content,
      context: contexts[i] || null,
      embedding: JSON.stringify(embeddings[i]),
      token_count: d.tokenCount,
      page: d.page,
      section: d.section,
    }));

    for (const group of batch(rows, 200)) {
      const { error: insErr } = await db.from("chunks").insert(group);
      if (insErr) throw new Error(`Chunk insert failed: ${insErr.message}`);
    }

    await db
      .from("documents")
      .update({
        status: "ready",
        error: null,
        chunk_count: rows.length,
        page_count: parsed.pages?.length ?? null,
        updated_at: now(),
      })
      .eq("id", documentId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await markFailed(documentId, message).catch(() => {});
    throw err;
  }
}
