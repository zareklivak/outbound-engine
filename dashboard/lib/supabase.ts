import { createClient } from "@supabase/supabase-js";

// Server-only client using Supabase's secret key (the sb_secret_... key from
// Settings -> API -- same one the Python pipeline uses as SUPABASE_SECRET_KEY,
// Supabase's current replacement for the legacy "service_role" JWT). Never
// import this from a "use client" component or expose it to the browser --
// it bypasses row-level security entirely, which is fine here because this
// is a single-user internal tool and all Supabase access is server-side
// (API routes / server components), never from client JS.
export function getSupabaseAdmin() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;

  if (!url || !key) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SECRET_KEY env vars");
  }

  return createClient(url, key, {
    auth: { persistSession: false },
  });
}
