-- Harmonize — initial schema
-- Run in the Supabase SQL editor, or via `supabase db push` / psql.
--
-- Embedding dimension is fixed at 1536 here and must match EMBEDDING_DIMENSIONS.
-- To use a different size, change vector(1536) in the chunks table AND the
-- hybrid_search signature below, then re-run.

create schema if not exists extensions;
create extension if not exists vector with schema extensions;

-- ---------------------------------------------------------------------------
-- documents
-- ---------------------------------------------------------------------------
create table if not exists public.documents (
  id            uuid primary key default gen_random_uuid(),
  filename      text not null,
  mime_type     text,
  byte_size     bigint not null default 0,
  content_hash  text not null unique,
  storage_path  text not null,
  status        text not null default 'pending'
                  check (status in ('pending', 'processing', 'ready', 'failed')),
  error         text,
  page_count    integer,
  chunk_count   integer not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists documents_status_idx  on public.documents (status);
create index if not exists documents_created_idx on public.documents (created_at desc);

-- ---------------------------------------------------------------------------
-- chunks
-- ---------------------------------------------------------------------------
create table if not exists public.chunks (
  id           uuid primary key default gen_random_uuid(),
  document_id  uuid not null references public.documents (id) on delete cascade,
  chunk_index  integer not null,
  content      text not null,
  context      text,
  embedding    extensions.vector(1536) not null,
  token_count  integer not null default 0,
  page         integer,
  section      text,
  tsv          tsvector generated always as (
                 to_tsvector('english', coalesce(context, '') || ' ' || coalesce(content, ''))
               ) stored,
  created_at   timestamptz not null default now(),
  unique (document_id, chunk_index)
);

create index if not exists chunks_document_id_idx on public.chunks (document_id);
create index if not exists chunks_tsv_idx         on public.chunks using gin (tsv);
create index if not exists chunks_embedding_idx   on public.chunks
  using hnsw (embedding extensions.vector_cosine_ops);

-- ---------------------------------------------------------------------------
-- query_logs — retrieval trace for debugging / evals
-- ---------------------------------------------------------------------------
create table if not exists public.query_logs (
  id             uuid primary key default gen_random_uuid(),
  query          text not null,
  answer_model   text,
  chunk_ids      uuid[] not null default '{}',
  scores         double precision[] not null default '{}',
  candidate_count integer not null default 0,
  low_confidence bool not null default false,
  created_at     timestamptz not null default now()
);

create index if not exists query_logs_created_idx on public.query_logs (created_at desc);

-- ---------------------------------------------------------------------------
-- hybrid_search — dense + lexical, fused with Reciprocal Rank Fusion
-- ---------------------------------------------------------------------------
create or replace function public.hybrid_search(
  query_text       text,
  query_embedding  extensions.vector(1536),
  match_count      integer default 30,
  rrf_k            integer default 50
)
returns table (
  id           uuid,
  document_id  uuid,
  filename     text,
  chunk_index  integer,
  content      text,
  context      text,
  page         integer,
  section      text,
  score        double precision
)
language sql
stable
-- `extensions` holds the `vector` type and its operators on Supabase.
set search_path = public, extensions, pg_temp
as $$
  with fts as (
    select c.id,
           row_number() over (
             order by ts_rank_cd(c.tsv, websearch_to_tsquery('english', query_text)) desc
           ) as rank
    from public.chunks c
    join public.documents d on d.id = c.document_id and d.status = 'ready'
    where length(coalesce(query_text, '')) > 0
      and c.tsv @@ websearch_to_tsquery('english', query_text)
    limit least(greatest(match_count, 1) * 3, 150)
  ),
  vec as (
    select c.id,
           row_number() over (order by c.embedding <=> query_embedding) as rank
    from public.chunks c
    join public.documents d on d.id = c.document_id and d.status = 'ready'
    order by c.embedding <=> query_embedding
    limit least(greatest(match_count, 1) * 3, 150)
  ),
  fused as (
    select coalesce(f.id, v.id) as id,
           coalesce(1.0 / (rrf_k + f.rank), 0.0)
             + coalesce(1.0 / (rrf_k + v.rank), 0.0) as score
    from fts f
    full outer join vec v on f.id = v.id
  )
  select c.id, c.document_id, d.filename, c.chunk_index, c.content, c.context,
         c.page, c.section, fused.score
  from fused
  join public.chunks c    on c.id = fused.id
  join public.documents d on d.id = c.document_id
  order by fused.score desc
  limit greatest(match_count, 1);
$$;

-- ---------------------------------------------------------------------------
-- Access control
-- All server access uses the service_role key, which bypasses RLS. Enable RLS
-- with no policies so anon / authenticated (Data API) cannot read or write.
-- ---------------------------------------------------------------------------
alter table public.documents  enable row level security;
alter table public.chunks     enable row level security;
alter table public.query_logs enable row level security;

revoke all on public.documents  from anon, authenticated;
revoke all on public.chunks     from anon, authenticated;
revoke all on public.query_logs from anon, authenticated;

-- hybrid_search is SECURITY INVOKER, so a call from anon / authenticated runs
-- under their (policy-less) RLS and returns zero rows. Revoke EXECUTE too, as
-- defense in depth. Wrapped so a type-schema mismatch on pre-existing projects
-- cannot fail the migration.
do $$
begin
  execute (
    select format('revoke execute on function public.%I(%s) from anon, authenticated',
                   p.proname, pg_get_function_identity_arguments(p.oid))
    from pg_proc p
    where p.proname = 'hybrid_search' and p.pronamespace = 'public'::regnamespace
  );
exception when others then
  raise notice 'skipped revoke on hybrid_search: %', sqlerrm;
end $$;

-- ---------------------------------------------------------------------------
-- Storage bucket for raw uploaded files (private)
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('documents', 'documents', false)
on conflict (id) do nothing;
