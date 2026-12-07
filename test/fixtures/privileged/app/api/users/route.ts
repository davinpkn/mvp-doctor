import { supabaseAdmin } from "@/lib/supabase/admin";

export async function GET() {
  const { data } = await supabaseAdmin.from("profiles").select("*");
  return Response.json(data);
}