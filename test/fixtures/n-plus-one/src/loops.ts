import { PrismaClient } from "@prisma/client";
import { createClient } from "@supabase/supabase-js";
import createKnex from "knex";
import { db } from "./client";
import { events, users } from "./schema";

const prisma = new PrismaClient();
const knex = createKnex({ client: "pg" });
const supabase = createClient("https://example.supabase.co", "anon-key");

export async function loadEachUser(ids: number[]) {
  for (const userId of ids) {
    await prisma.user.findUnique({ where: { id: userId } });
  }
}

export async function createEachPost(tx: PrismaClient, titles: string[]) {
  for (const title of titles) {
    await tx.post.create({ data: { title } });
  }
}

export async function recordEachIndex(count: number) {
  for (let index = 0; index < count; index += 1) {
    await supabase.from("events").insert({ index });
  }
}

export async function saveEachUser(ids: number[]) {
  let position = 0;
  while (position < ids.length) {
    await db.insert(users).values({ id: ids[position] });
    position += 1;
  }
}

export async function markEachUser(ids: number[]) {
  ids.forEach(async (id) => {
    await knex("users").where({ id }).update({ seen: true });
  });
}

export async function readEachUser(ids: number[]) {
  return Promise.all(
    ids.map(async (id) => {
      return knex.table("users").where({ id }).first();
    }),
  );
}

export function labelEach(ids: number[]) {
  const labels: string[] = [];
  for (const labelId of ids) {
    labels.push(`user-${labelId}`);
  }
  return labels;
}

export function copyEach(ids: number[]) {
  const copies: number[][] = [];
  for (const copyId of ids) {
    copies.push(Array.from({ length: copyId }));
  }
  return copies;
}

export function doubleEach(ids: number[]) {
  return ids.map((id) => id * 2);
}

export function asyncDoubleEach(ids: number[]) {
  return ids.map(async (id) => id * 2);
}
