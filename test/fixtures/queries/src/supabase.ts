import { createClient } from "@supabase/supabase-js";

const supabase = createClient("https://example.supabase.co", "anon-key");

export async function listEveryPost() {
  const { data } = await supabase.from("posts").select("*");
  return data;
}

export async function listProjectedPosts() {
  const { data } = await supabase.from("posts").select("id, email");
  return data;
}

export async function listBarePosts() {
  const { data } = await supabase.from("posts").select();
  return data;
}

export async function listLimitedPosts() {
  const { data } = await supabase.from("posts").select("*").limit(20);
  return data;
}

export async function listRangedPosts() {
  const { data } = await supabase.from("posts").select("*").range(0, 20);
  return data;
}

export async function getSinglePost() {
  const { data } = await supabase.from("posts").select("*").eq("id", 1).single();
  return data;
}

export async function getMaybePost() {
  const { data } = await supabase.from("posts").select("*").order("id").maybeSingle();
  return data;
}

export async function insertPost() {
  const { error } = await supabase.from("posts").insert({ title: "hello" });
  return error;
}

export async function deletePost() {
  const { error } = await supabase.from("posts").delete().eq("id", 1);
  return error;
}
