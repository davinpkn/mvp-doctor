import { eq } from "drizzle-orm";
import { db } from "./client";
import { posts } from "./schema";

export function everyPost() {
  return db.select().from(posts);
}

export function projectedPosts() {
  return db.select({ id: posts.id }).from(posts);
}

export function publishedPosts() {
  return db.select().from(posts).where(eq(posts.published, true));
}

export function limitedPosts() {
  return db.select().from(posts).limit(20);
}
