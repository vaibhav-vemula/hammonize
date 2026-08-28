import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";

let client: SupabaseClient | null = null;

/**
 * Service-role Supabase client. Server-only — it bypasses RLS, so it must never
 * be imported into a client component. All tables have RLS enabled with no
 * anon/authenticated policies; this key is the only intended access path.
 */
export function supabase(): SupabaseClient {
  client ??= createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return client;
}

export const STORAGE_BUCKET = () => env.SUPABASE_STORAGE_BUCKET;
