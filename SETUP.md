# Harmonize — Setup Guide

End-to-end steps to run Harmonize locally and deploy it. For architecture and
tuning, see [`README.md`](README.md).

---

## 0. Prerequisites

- Node.js 20+ (`node --version`)
- A [Supabase](https://supabase.com) account (free tier is fine)
- A [Google AI Studio](https://aistudio.google.com/apikey) API key (free)
- A [Vercel](https://vercel.com) account (only needed to host the app)

---

## 1. Supabase — database & storage

### 1a. Create the project

1. [supabase.com/dashboard](https://supabase.com/dashboard) → **New project**.
2. Pick a name, a strong DB password, and a region close to your users.
3. Wait ~2 min for it to provision.

### 1b. Run the migration

1. Left sidebar → **SQL Editor** → **New query**.
2. Open `supabase/migrations/0001_init.sql` from this repo, copy the **entire file**, paste it in.
3. Click **Run**.

This creates the `documents`, `chunks`, and `query_logs` tables; the `pgvector`
(HNSW) and full-text indexes; the `hybrid_search` function; the private
`documents` storage bucket; and RLS locked so only the service role can touch
the data.

You should see `Success. No rows returned`. A `NOTICE` line about
`hybrid_search` is fine.

### 1c. Grab the credentials

Left sidebar → **Project Settings** → **API**:

- **Project URL** → this is `SUPABASE_URL`
- **Project API keys → `service_role`** (click *Reveal*) → this is `SUPABASE_SERVICE_ROLE_KEY`

> ⚠️ The `service_role` key bypasses all row-level security. It is used
> **server-side only** in this app — never expose it to a browser.

### 1d. Confirm the bucket

Left sidebar → **Storage**. You should see a private **`documents`** bucket. If
it is missing, re-run the last statement of the migration.

---

## 2. Google AI Studio — model access

1. Go to **<https://aistudio.google.com/apikey>** and sign in with a Google account.
2. **Create API key** → copy it → this is `GOOGLE_GENERATIVE_AI_API_KEY`.

This one key covers Gemini for answering, per-chunk contextualization, and
embeddings. The free tier's quota is enough for development and light use; see
[ai.google.dev/pricing](https://ai.google.dev/gemini-api/docs/pricing) for limits.

---

## 3. Local environment

```bash
cp .env.example .env.local
```

Edit `.env.local` and fill in the required values:

```bash
SUPABASE_URL=https://YOUR-PROJECT-ref.supabase.co
SUPABASE_SERVICE_ROLE_KEY=eyJ...            # the service_role key from step 1c
GOOGLE_GENERATIVE_AI_API_KEY=AIza...        # from step 2

# generate each of these with:  openssl rand -hex 32
INGEST_SECRET=<random-hex>
CRON_SECRET=<random-hex>
```

Generate the two secrets:

```bash
openssl rand -hex 32   # run twice — one value for INGEST_SECRET, one for CRON_SECRET
```

Everything else (models, chunking, retrieval knobs) has working defaults — leave
them unless you want to tune. See the comments in `.env.example`.

---

## 4. Run it locally

```bash
npm install
npm run dev
```

Open <http://localhost:3000>.

1. Drag a few files onto the left panel (PDF, Word, Excel, PowerPoint, txt, HTML, email).
2. Watch each document go **Queued → Processing → Ready**.
   - First ingest is slower — it embeds every chunk and generates per-chunk context.
   - If one shows **Failed**, the reason is shown inline; click **Retry**.
3. Ask a question on the right. The answer streams with `[1]` `[2]` citations;
   expand **sources** under it to see which document / page each came from.
4. Ask something not covered by the docs → it replies
   *"I couldn't find this in the uploaded documents."*

> Locally, if `INGEST_SECRET` is blank, ingestion runs inline in the upload
> request. With it set, uploads dispatch to `/api/ingest` so each document is
> processed in its own request with its own time budget.

---

## 5. Deploy to Vercel

### 5a. Push to GitHub

```bash
git add -A
git commit -m "Initial Harmonize build"
git branch -M main
git remote add origin git@github.com:YOUR-ORG/harmonize.git
git push -u origin main
```

### 5b. Import in Vercel

1. Vercel dashboard → **Add New → Project** → import the repo.
2. Framework preset auto-detects **Next.js**. Do not change the build settings.
3. **Environment Variables** — add every var from your `.env.local`, **plus**:

   ```bash
   APP_URL=https://<your-project>.vercel.app
   ```

   Set `APP_URL` to the real production URL — it is how the upload route calls
   the ingestion worker back. You can update it after the first deploy once you
   know the URL.
4. **Deploy.**

### 5c. Cron

`vercel.json` already registers a job that hits `/api/documents/reap` every 10
minutes to requeue any document stuck mid-ingest. It authenticates with
`CRON_SECRET`, which Vercel injects automatically — just make sure `CRON_SECRET`
is set in the project's environment variables.

### 5d. Verify the deployment

- Open the production URL, upload a document, confirm it reaches **Ready**.
- Ask a question, confirm you get a cited answer.
- In Supabase → **Table Editor → `query_logs`**, confirm a row is written per
  question (the retrieval trace).

---

## 6. Optional — enable reranking

Sharper retrieval on large or ambiguous corpora. Needs a
[Cohere](https://dashboard.cohere.com/api-keys) API key.

Add to env (local and Vercel), then redeploy:

```bash
RERANK_ENABLED=true
COHERE_API_KEY=...
```

The pipeline picks it up automatically.

---

## 7. Evaluate before trusting a corpus

```bash
cp eval/golden.example.jsonl eval/golden.jsonl
# edit eval/golden.jsonl: one {"question","expected_doc","keywords"} per line for YOUR documents
npm run eval              # retrieval hit@k + keyword recall
npm run eval -- --judge   # + LLM groundedness score
```

`eval/golden.jsonl` is gitignored.

---

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| Upload → document stuck on **Queued** forever | `APP_URL` wrong, or `INGEST_SECRET` mismatch between the app and the worker. Locally, leave `INGEST_SECRET` blank to run ingestion inline. |
| **Failed: "No extractable text found"** | Scanned / image-only PDF. OCR is not enabled — see "What is deliberately not here" in `README.md`. |
| Chat returns `502 Retrieval failed` | `SUPABASE_*` or `GOOGLE_GENERATIVE_AI_API_KEY` wrong, or the migration did not run. |
| `429` / quota errors during ingestion | Google AI Studio free-tier rate limit. Wait a minute, or lower `contextualize.ts` concurrency, or set `CONTEXT_RETRIEVAL=false`. |
| `hybrid_search` errors about the `vector` type | The `vector` extension did not land in the `extensions` schema. Re-run the migration's first two lines. |
| Answers ignore an obviously relevant doc | Confirm it is **Ready** (only `ready` docs are searched). Try `RERANK_ENABLED=true`, or raise `RETRIEVAL_CANDIDATES`. |
| Ingestion very slow / rate-limited | Set `CONTEXT_RETRIEVAL=false` and/or `SEMANTIC_CHUNKING=false` for faster, cheaper ingestion at some cost to answer quality. |
