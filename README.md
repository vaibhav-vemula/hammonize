# Harmonize

Drop in any mix of documents — PDF, Word, Excel, PowerPoint, text, HTML, email —
and ask questions in natural language. Answers are generated **strictly from the
uploaded files**, with citations back to the source document and page.

No login. One shared workspace. Built to be hosted.

---

## How it works

### Ingestion — one background job per uploaded file

```text
upload ─▶ content hash + dedupe ─▶ store raw file (Supabase Storage)
                                          │
                                          ▼
              parse to plain text   PDF · DOCX · XLSX · PPTX · HTML · EML · TXT
                                          │
                                          ▼
        structure-aware split  ─▶  semantic split of long sections  ─▶  overlap
                                          │
                                          ▼
        prepend a 1–2 sentence "context" to each chunk   (Gemini Flash-Lite)
                                          │
                                          ▼
              embed each chunk    (gemini-embedding-001, 1536-d, L2-normalized)
                                          │
                                          ▼
   write rows to Postgres:  chunk text + context + vector + tsvector
                            pgvector HNSW index  +  GIN full-text index
                            document status ─▶ ready | failed
```

### Query — `POST /api/chat`

```text
question
  ├─ embed the question ─────────────────┐
  │                                      ▼
  │                     vector search (cosine / HNSW)  top ~N
  │                                      │
  ├─ keyword search (Postgres full-text) top ~N        │
  │                                      │             │
  │                                      ▼             ▼
  │              Reciprocal Rank Fusion — merge the two rankings
  │                                      │
  │                        [optional] cross-encoder rerank (Cohere)
  │                                      ▼
  │                     top-K excerpts  (K = RETRIEVAL_TOP_K)
  ▼                                      │
build prompt: "answer ONLY from these excerpts, cite [n],
               otherwise say you couldn't find it"
                                         │
                                         ▼
              Gemini 2.5 Flash  ─▶  streamed answer + [n] citations
                                         │
        0 excerpts ─▶ canned "not in the uploaded documents" (model not called)
                                         │
                                         ▼
                     retrieval trace saved to query_logs
```

Raw files live in Supabase Storage; each document ingests independently with
per-file failure isolation; every query's retrieval trace (chunk ids, scores,
confidence) is logged to `query_logs`.

### Stack

| Concern | Choice |
| --- | --- |
| App | Next.js 16 (App Router), deploy on Vercel |
| DB + vectors | Supabase Postgres + `pgvector` (HNSW) |
| Raw file storage | Supabase Storage (private bucket) |
| Models | Google Generative AI — Gemini 2.5 Flash (answers), Flash-Lite (chunk context), `gemini-embedding-001` (embeddings) |
| Rerank (optional) | Cohere `rerank-v3.5` |

---

## Theory of operation

Harmonize is a **retrieval-augmented generation (RAG)** system. The language
model is never trained or fine-tuned on your data. Instead, at question time the
app finds the most relevant passages from your documents and puts them in the
model's prompt, with an instruction to answer *only* from those passages. The
quality of an answer is therefore mostly a **retrieval** problem, not a model
problem.

**Embeddings and vector search.** An embedding model maps a piece of text to a
point in a high-dimensional space (here, 1536 numbers) such that texts with
similar meaning land near each other. To find passages related to a question we
embed the question and return the chunks whose vectors are closest by cosine
similarity. This matches paraphrase and synonymy that keyword search misses
("late fee" ≈ "interest on overdue amounts"). The `pgvector` **HNSW** index
makes that nearest-neighbour search fast without scanning every row.

**Why also keyword search.** Vectors are bad at exact tokens — invoice numbers,
IDs like `NW-00123`, rare proper nouns, code. Postgres full-text search (a
`tsvector` column with a GIN index) nails those but misses paraphrase. Running
both and combining them ("hybrid retrieval") is strictly more robust than
either alone.

**Reciprocal Rank Fusion (RRF).** The two searches return different, un-comparable
scores. RRF ignores the scores and uses only rank position: each result gets
`1 / (k + rank)` from each list, summed. A chunk that ranks well in *either*
list floats up; one that ranks well in *both* wins. It needs no score
calibration and no tuning weights.

**Chunking.** Documents are split before embedding because (a) the model's
context is finite and (b) retrieval granularity matters — a whole document is
too coarse to match precisely, a single sentence loses its context. The
splitter first respects structure (headings, pages, tables), then, for long
sections, cuts at **semantic** boundaries: it embeds successive sentences and
breaks where their similarity drops (a topic shift). Adjacent chunks share a
small overlap so a fact split across a boundary is still recoverable.

**Contextual retrieval.** A chunk read in isolation is often ambiguous — "The
cap is the fees paid in the prior 12 months" doesn't say *which* contract. Before
embedding, a cheap model call prepends one or two sentences naming the document,
section, party, and time period. Both the vector and the keyword index then
carry that context, so the chunk is findable by a question that never quotes it
verbatim. (This is Anthropic's "contextual retrieval" technique.)

**Grounded generation.** The final prompt hands the model the top-K excerpts and
a strict instruction: use only these, cite each claim with its excerpt number,
and if the answer isn't present, say so. Temperature is 0 for determinism. If
retrieval returns nothing, the model is not called at all — the app returns a
fixed "not in the uploaded documents" string. Citations exist so every claim is
checkable against a specific source passage.

**Known failure modes.** Retrieval can miss a passage that *is* in a document
(chunk boundary, weak embedding, K too small) and the app will wrongly say it
can't find it. The model can over-cite, or reason slightly beyond the excerpts
(e.g. dividing an annual figure the excerpt didn't state). A parser can silently
drop content (complex PDF tables, scanned pages). These are why the validation
steps below matter.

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

### 2. Google AI Studio

Create a free API key at **<https://aistudio.google.com/apikey>**. One key covers
answering, per-chunk contextualization, and embeddings.

### 3. Environment

```bash
cp .env.example .env.local
```

Fill in `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`.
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

1. Push this repo to GitHub and **Import** it in Vercel (or `vercel deploy --prod`).
2. Add every variable from `.env.local` to the project's **Environment Variables**.
   `APP_URL` is optional — Vercel's `VERCEL_URL` is used automatically for the
   ingest worker's self-call.
3. Deploy.

`vercel.json` registers a cron that hits `/api/documents/reap` to requeue any
document stuck in `processing`, or a `pending` whose trigger was lost. It
authenticates with `CRON_SECRET`, which Vercel injects automatically. The
schedule is daily (`0 3 * * *`) to stay within the Hobby plan limit; on Pro,
tighten it (e.g. `*/10 * * * *`). You can also trigger it by hand:
`curl -H "x-ingest-secret: $INGEST_SECRET" https://<app>/api/documents/reap`.

Function `maxDuration` is 300s for ingestion routes and 60s for chat.

---

## Tuning (env vars)

| Var | Default | Effect |
| --- | --- | --- |
| `CONTEXT_RETRIEVAL` | `true` | Per-chunk standalone context before embedding. Big recall win; one Gemini Flash-Lite call per chunk at ingest. |
| `SEMANTIC_CHUNKING` | `true` | Split long sections at meaning boundaries. Sentence-level embedding calls at ingest. |
| `RETRIEVAL_CANDIDATES` | `30` | Rows pulled from `hybrid_search` before rerank/top-k. |
| `RETRIEVAL_TOP_K` | `6` | Excerpts handed to the answering model. |
| `RERANK_ENABLED` + `COHERE_API_KEY` | off | Cross-encoder rerank of candidates. |
| `EMBEDDING_MODEL` / `EMBEDDING_DIMENSIONS` | `gemini-embedding-001` / `1536` | Changing dimensions requires editing the `vector(1536)` column and index in the migration. |

Set `CONTEXT_RETRIEVAL=false` and `SEMANTIC_CHUNKING=false` for the fastest,
cheapest ingestion; leave them on for the best answers.

---

## Validating the output

Because the model is instructed to answer only from retrieved passages, you can
check any answer against its sources. Do not take an uncited sentence on trust.

### Check a single answer by hand

1. **Every claim should carry a `[n]`.** An uncited claim is unverified —
   treat it as a possible hallucination.
2. **Open the source.** Expand **▸ sources** under the answer, find excerpt `n`,
   and confirm the exact fact is in that passage (not merely "nearby topic").
3. **Probe the boundaries.** Ask something you *know* is in the corpus — it
   should answer and cite. Ask something you *know* is absent — it should reply
   "I couldn't find this in the uploaded documents." Both behaviours failing is
   a bigger problem than a single wrong answer.

### Read the retrieval trace

Every query writes a row to `query_logs` (Supabase → Table Editor):

| column | what it tells you |
| --- | --- |
| `candidate_count` | how many chunks `hybrid_search` returned. `0` → retrieval failed, not the model. |
| `chunk_ids` / `scores` | exactly which passages were sent to the model, and their fused rank scores. |
| `low_confidence` | set when reranking is on and the top score is weak. |

If the right answer exists in a document but wasn't returned, the problem is
retrieval: raise `RETRIEVAL_CANDIDATES` / `RETRIEVAL_TOP_K`, enable rerank, or
revisit chunking. If it was returned but the model ignored or misread it, the
problem is generation.

### Run the eval harness

Score a whole question set instead of spot-checking. Re-run it whenever you
change chunking, models, the prompt, or add a corpus.

```bash
cp eval/golden.example.jsonl eval/golden.jsonl   # then edit for your documents
npm run eval                  # retrieval hit@k + keyword recall
npm run eval -- --judge       # + an LLM judge that scores whether every
                              #   claim in the answer is supported by its context
```

Each golden line: `{ "question", "expected_doc"?, "keywords"? }`.
`eval/golden.jsonl` is gitignored.

- **retrieval hit@k** — was `expected_doc` among the retrieved chunks? Aim ≥ 0.9.
- **keyword recall** — do the answers contain the `keywords` you expect? 
- **groundedness** (`--judge`) — fraction of claims supported by the context. Aim ≥ 0.9.

A healthy system: high hit@k, high groundedness, and clean refusals on
out-of-corpus questions.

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
- **OCR** — scanned / image-only PDFs are rejected.
- **A full queue** — `after()` + the reaper cron cover retries and stuck jobs.

---

## Future improvements

**Ingestion & parsing**
- **OCR path** — add a `DocumentParser` (in `lib/ingest/parse.ts`) backed by
  Textract / Google Document AI / Gemini vision so scanned pages work.
- **Table-aware extraction** — parse XLSX and PDF tables into structured rows
  instead of flattened text, so numeric and lookup questions are exact.
- **Real ingestion queue** — replace `triggerIngestion` with Supabase Queues or
  QStash for concurrency control, backoff, and dead-letter handling at volume.
- **Re-ingest on change** — the content hash already enables it; wire up
  versioning and soft-delete.

**Retrieval**
- **Rerank by default** — enable the cross-encoder pass once a budget exists, or
  ship a local reranker to avoid the extra API.
- **Query understanding** — decompose multi-part questions, multi-hop retrieval,
  and HyDE (embed a hypothetical answer, not the raw question).
- **Entity resolution** — resolve cross-document identifiers (e.g. `NW-00123` ↔
  `1230098`) as a first-class step rather than leaving it to the model.
- **Larger embeddings** — 3072-d vectors with an IVFFlat/HNSW size trade-off.

**Answering & trust**
- **Verification pass** — a second model call that checks each sentence against
  its citation and flags or removes unsupported claims.
- **Citation UX** — click a `[n]` to open and highlight the exact source span.
- **Feedback loop** — thumbs up/down per answer → hard-negative mining → tune
  chunking / `top-k`; store alongside `query_logs`.

**Operations**
- **Multi-tenancy + auth** — per-workspace RLS, audit log.
- **Observability** — latency / token / cost per pipeline stage; a retrieval-
  quality dashboard built on `query_logs`.
- **CI eval gate** — expand the golden set with adversarial and conflicting
  cases; fail the build if hit@k or groundedness regresses.
