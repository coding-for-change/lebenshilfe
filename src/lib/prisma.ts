import "server-only";

import { PrismaClient, type Prisma } from "@/generated/prisma";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma = globalForPrisma.prisma ?? new PrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

/** A transaction client, or the client itself where no transaction is open. */
export type Db = Prisma.TransactionClient;

/**
 * Runs `fn` in the caller's transaction when one is given, otherwise in a new
 * one. Lets a service write its change and its audit record together, whether
 * it is called on its own or as one step of a larger transaction.
 */
export function withTransaction<T>(
  db: Db | undefined,
  fn: (tx: Db) => Promise<T>,
): Promise<T> {
  return db ? fn(db) : prisma.$transaction(fn);
}
