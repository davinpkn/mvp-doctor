import { createClient } from "@supabase/supabase-js";

const supabase = createClient("https://example.supabase.co", "anon-key");

export async function listRows() {
  const { data } = await supabase.from("rows").select("*");
  return data;
}
