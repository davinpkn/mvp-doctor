import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

export async function loadEachUser(ids: number[]) {
  for (const userId of ids) {
    await prisma.user.findUnique({ where: { id: userId } });
  }
}
