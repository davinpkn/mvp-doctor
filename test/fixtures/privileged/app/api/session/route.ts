import { getServerSession } from "next-auth";
import { supabaseAdmin } from "@/lib/supabase/admin";

export async function GET() {
  const session = await getServerSession();
  if (!session) return new Response("Unauthorized", { status: 401 });
  const { data } = await supabaseAdmin.from("profiles").select("id");
  return Response.json(data);
}