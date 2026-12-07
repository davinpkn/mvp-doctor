import { supabaseAdmin } from "@/lib/supabase/admin";
import { getUser } from "@/lib/auth";

export async function POST() {
  await getUser();
  const { data } = await supabaseAdmin.from("orders").insert({}).select();
  return Response.json(data);
}