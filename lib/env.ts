import { z } from "zod";

/**
 * Server-side environment configuration.
 *
 * Parsed lazily on first access so that `next build` (which imports modules for
 * type-checking but never runs route handlers) does not fail when secrets are
 * absent. Every consumer runs inside a Node.js route handler or a script.
 */
const schema = z.object({
  SUPABASE_URL: z.url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  SUPABASE_STORAGE_BUCKET: z.string().min(1).default("documents"),

  // Google AI Studio API key — https://aistudio.google.com/apikey
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().min(1),

  ANSWER_MODEL: z.string().min(1).default("gemini-2.5-flash"),
  CONTEXT_MODEL: z.string().min(1).default("gemini-2.5-flash-lite"),
  EMBEDDING_MODEL: z.string().min(1).default("gemini-embedding-001"),
  EMBEDDING_DIMENSIONS: z.coerce.number().int().positive().default(1536),

  CONTEXT_RETRIEVAL: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  SEMANTIC_CHUNKING: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  RETRIEVAL_CANDIDATES: z.coerce.number().int().positive().default(30),
  RETRIEVAL_TOP_K: z.coerce.number().int().positive().default(8),

  RERANK_ENABLED: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  COHERE_API_KEY: z.string().min(1).optional(),
  RERANK_MODEL: z.string().min(1).default("rerank-v3.5"),

  INGEST_SECRET: z.string().min(1).optional(),
  CRON_SECRET: z.string().min(1).optional(),
  APP_URL: z.url().optional(),

  MAX_UPLOAD_MB: z.coerce.number().int().positive().default(25),

  VERCEL_URL: z.string().optional(),
});

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;

function parse(): Env {
  // Treat present-but-empty vars (common in .env files and Vercel's UI) as unset,
  // so `.optional()` / `.default()` apply instead of failing `.min(1)` / `.url()`.
  const cleaned = Object.fromEntries(
    Object.entries(process.env).filter(([, v]) => v !== undefined && v !== ""),
  );
  const result = schema.safeParse(cleaned);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new Error(
      `Invalid environment configuration:\n${issues}\n\nSee .env.example for the full list.`,
    );
  }
  const env = result.data;

  // The vector column dimension is fixed in the SQL migration. Guard against a
  // silent mismatch that would only surface as a Postgres insert error.
  if (env.EMBEDDING_DIMENSIONS !== 1536) {
    throw new Error(
      `EMBEDDING_DIMENSIONS is ${env.EMBEDDING_DIMENSIONS} but the migration defines vector(1536). ` +
        `Update supabase/migrations/0001_init.sql (the column type and the HNSW index) to match, then re-run it.`,
    );
  }
  return env;
}

export const env: Env = new Proxy({} as Env, {
  get(_target, prop: string) {
    cached ??= parse();
    return cached[prop as keyof Env];
  },
});

/** Resolve the public base URL used to call internal endpoints (the ingest worker). */
export function baseUrl(): string {
  if (env.APP_URL) return env.APP_URL.replace(/\/$/, "");
  if (env.VERCEL_URL) return `https://${env.VERCEL_URL}`;
  return "http://localhost:3000";
}
