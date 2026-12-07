import { createClient } from "@supabase/supabase-js";

// Service-role client: bypasses row level security, so it only belongs behind an auth guard.
export const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
  process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",
);