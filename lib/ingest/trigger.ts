import { env, baseUrl } from "@/lib/env";
import { runIngestion } from "@/lib/ingest/pipeline";

/**
 * Kick off ingestion for freshly-uploaded documents.
 *
 * When INGEST_SECRET is set, each document is dispatched to the /api/ingest
 * worker so it runs in its own function invocation (own time budget, failure
 * isolation). Otherwise (local dev / single box) it runs inline.
 */
export async function triggerIngestion(documentIds: string[]): Promise<void> {
  if (documentIds.length === 0) return;

  if (env.INGEST_SECRET) {
    const url = `${baseUrl()}/api/ingest`;
    await Promise.allSettled(
      documentIds.map((documentId) =>
        fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-ingest-secret": env.INGEST_SECRET as string,
          },
          body: JSON.stringify({ documentId }),
        }),
      ),
    );
    return;
  }

  for (const id of documentIds) {
    try {
      await runIngestion(id);
    } catch (err) {
      console.error(`[ingest] ${id} failed:`, err);
    }
  }
}
