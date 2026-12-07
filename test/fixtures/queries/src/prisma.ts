import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

export function publishedPosts() {
  return prisma.post.findMany({ where: { published: true } });
}

export function everyPost() {
  return prisma.post.findMany();
}

export function pagedPosts() {
  return prisma.post.findMany({ where: { published: true }, take: 20 });
}

export function onePost() {
  return prisma.post.findUnique({ where: { id: 1 } });
}
