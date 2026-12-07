import { createClient } from "@supabase/supabase-js";

const supabase = createClient("https://example.supabase.co", "anon-key");

export async function listSeedRows() {
  const { data } = await supabase.from("seed_rows").select("*");
  return data;
}
