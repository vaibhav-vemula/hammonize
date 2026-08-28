# Harmonize

Drop in any mix of documents — PDF, Word, Excel, PowerPoint, text, HTML, email —
and ask questions in natural language. Answers are generated **strictly from the
uploaded files**, with citations back to the source document and page.

No login. One shared workspace. Built to be hosted.

---

## How it works

```
Upload (multi-file, any format)
  └─ store raw file + content hash (dedupe, idempotent re-ingest)
      └─ parse → normalized text (+ page model for PDFs)
          └─ structure-aware + semantic chunking
              └─ contextual retrieval: 1–2 sentence standalone context per chunk
                  └─ embed (Gemini) → pgvector + Postgres full-text index

Ask a question
  └─ hybrid retrieval: dense (embeddings) + lexical (FTS), fused with RRF in SQL
      └─ optional cross-encoder rerank (Cohere)
          └─ Claude answers from the retrieved excerpts only, with [n] citations
              └─ empty/weak retrieval → "I couldn't find this in the uploaded documents."
```

Every query's retrieval trace (chunk ids, scores, confidence) is written to
`query_logs` for debugging and evals.

### Stack

| Concern | Choice |
| --- | --- |
| App | Next.js 16 (App Router), deploy on Vercel |
| DB + vectors | Supabase Postgres + `pgvector` (HNSW) |
| Raw file storage | Supabase Storage (private bucket) |
| Models | Vercel AI Gateway — Claude (answers), Claude Haiku (chunk context), Gemini (embeddings) |
| Rerank (optional) | Cohere `rerank-v3.5` |

---

## Setup

### 1. Supabase

1. Create a project at [supabase.com](https://supabase.com).
2. **SQL Editor → New query →** paste all of
   [`supabase/migrations/0001_init.sql`](supabase/migrations/0001_init.sql) and run it.
   This creates the tables, the `pgvector` / full-text indexes, the
   `hybrid_search` function, and the private `documents` storage bucket.
3. **Settings → API** — copy the **Project URL** and the **service_role** key.

> Uses the `service_role` key server-side only. All tables have RLS enabled with
> no policies, so the Data API (anon/authenticated) cannot read or write them.

### 2. AI Gateway

Create a key at **Vercel → AI Gateway → API Keys**. On a Vercel deployment you
can rely on OIDC instead and leave `AI_GATEWAY_API_KEY` unset.

### 3. Environment

```bash
cp .env.example .env.local
```

Fill in `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `AI_GATEWAY_API_KEY`.
Generate a random `INGEST_SECRET` and `CRON_SECRET`. The rest have sane defaults
— see the comments in `.env.example`.

### 4. Run

```bash
npm install
npm run dev
```

Open <http://localhost:3000>. Upload a few documents, wait for them to reach
**Ready**, then ask.

Locally, if `INGEST_SECRET` is blank, ingestion runs inline in the upload
request. With it set, uploads dispatch to `/api/ingest` so each document is
processed in its own request with its own time budget.

---

## Deploy to Vercel

1. Push this repo to GitHub and **Import** it in Vercel.
2. Add every variable from `.env.local` to the project's **Environment Variables**.
   Set `APP_URL` to the deployment URL (e.g. `https://harmonize.vercel.app`).
3. Deploy.

`vercel.json` registers a cron that hits `/api/documents/reap` every 10 minutes
to requeue any document stuck in `processing` or a `pending` whose trigger was
lost. It authenticates with `CRON_SECRET`, which Vercel injects automatically.

Function `maxDuration` is 300s for ingestion routes and 60s for chat.

---

## Tuning (env vars)

| Var | Default | Effect |
| --- | --- | --- |
| `CONTEXT_RETRIEVAL` | `true` | Per-chunk standalone context before embedding. Big recall win; one Haiku call per chunk at ingest. |
| `SEMANTIC_CHUNKING` | `true` | Split long sections at meaning boundaries. Sentence-level embedding calls at ingest. |
| `RETRIEVAL_CANDIDATES` | `30` | Rows pulled from `hybrid_search` before rerank/top-k. |
| `RETRIEVAL_TOP_K` | `8` | Excerpts handed to the answering model. |
| `RERANK_ENABLED` + `COHERE_API_KEY` | off | Cross-encoder rerank of candidates. |
| `EMBEDDING_MODEL` / `EMBEDDING_DIMENSIONS` | `google/gemini-embedding-001` / `1536` | Changing dimensions requires editing the `vector(1536)` column and index in the migration. |

Set `CONTEXT_RETRIEVAL=false` and `SEMANTIC_CHUNKING=false` for the fastest,
cheapest ingestion; leave them on for the best answers.

---

## Evals

Measure retrieval and answer quality before trusting a corpus.

```bash
cp eval/golden.example.jsonl eval/golden.jsonl   # then edit for your documents
npm run eval                  # retrieval hit@k + keyword recall
npm run eval -- --judge       # also run an LLM groundedness judge
```

Each golden line: `{ "question", "expected_doc"?, "keywords"? }`.
`eval/golden.jsonl` is gitignored.

---

## API

| Route | Method | Purpose |
| --- | --- | --- |
| `/api/documents` | `GET` | List documents + ingestion status |
| `/api/documents` | `POST` | Upload files (`multipart/form-data`, field `files`) |
| `/api/documents/:id` | `DELETE` | Remove a document + its chunks + raw file |
| `/api/documents/:id/retry` | `POST` | Re-ingest a failed document |
| `/api/documents/reap` | `GET` | Cron: requeue stuck documents (secret-guarded) |
| `/api/ingest` | `POST` | Internal worker, one document (secret-guarded) |
| `/api/chat` | `POST` | `{ messages }` → streamed grounded answer + `data-sources` part |

---

## What is deliberately not here

- **Auth / multi-tenancy** — single shared workspace by design.
- **OCR** — scanned / image-only PDFs are rejected. Add an OCR implementation of
  the `DocumentParser` interface in `lib/ingest/parse.ts` to support them.
- **A full queue** — `after()` + the reaper cron cover retries and stuck jobs.
  Swap `triggerIngestion` for a real queue (Supabase Queues, QStash) if ingest
  volume outgrows this.
