import "server-only";

import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";
import { connectionSettings } from "./database-url";

/**
 * Stands in for the adapter when DATABASE_URL is not set: `next build`
 * loads this module without a database. The first query fails, as with
 * Prisma 6; nothing connects anywhere.
 */
class WithoutDatabaseUrl extends PrismaMariaDb {
  constructor() {
    super({});
  }

  connect(): ReturnType<PrismaMariaDb["connect"]> {
    return Promise.reject(new Error("DATABASE_URL is not set."));
  }
}

/**
 * A Prisma client for the database at `url` with the app's connection
 * settings. Connects on its first query. The app uses `prisma` below; the
 * tests use this for their own databases.
 */
export function createPrismaClient(url: string | undefined): PrismaClient {
  const adapter = url
    ? new PrismaMariaDb(connectionSettings(url))
    : new WithoutDatabaseUrl();
  return new PrismaClient({ adapter });
}

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

export const prisma =
  globalForPrisma.prisma ?? createPrismaClient(process.env.DATABASE_URL);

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
