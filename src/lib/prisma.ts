import "server-only";

import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient, type Prisma } from "@/generated/prisma/client";

/** The settings of the driver adapter's connection pool (mariadb). */
export type ConnectionSettings = Exclude<
  ConstructorParameters<typeof PrismaMariaDb>[0],
  string | { getConnection: unknown }
>;

/**
 * How the app's connections behave, the same as with Prisma 6 (before the
 * driver adapter):
 *
 * - allowPublicKeyRetrieval: MySQL 8 signs users in with
 *   caching_sha2_password. Its fast sign-in only works while the server has
 *   the password in its cache; after a restart (or FLUSH PRIVILEGES) the
 *   cache is empty, and without TLS the driver has to encrypt the password
 *   with the server's RSA public key. Without this option the driver refuses
 *   ("RSA public key is not available client side"), so after a database
 *   restart the app never got a connection again until something else signed
 *   in with the same user. With it, the driver asks the server for the key,
 *   as Prisma 6 did. Taking the key from the server trusts the network
 *   between the app and the database, as before; TLS with a checked
 *   certificate would not need that (see docs-internal/DECISIONS.md,
 *   "Prisma 7").
 * - connectTimeout: 5 s to open a connection (the driver's default is 1 s;
 *   Prisma 6 waited 5 s).
 * - minimumIdle and idleTimeout: connections are opened when needed and
 *   closed after 300 s without use. The driver's default keeps 10
 *   connections open all the time, and with that idleTimeout never applies.
 * - The pool holds at most 10 connections (connectionLimit, the driver's
 *   default) and waits up to 10 s for a free one (acquireTimeout).
 */
const POOL_SETTINGS = {
  allowPublicKeyRetrieval: true,
  connectTimeout: 5_000,
  minimumIdle: 0,
  idleTimeout: 300,
} satisfies ConnectionSettings;

/**
 * The connection settings for the database at `url`, a
 * mysql://user:password@host:port/database URL (DATABASE_URL). Throws on
 * anything else, without repeating the URL (it holds the password). Query
 * parameters are refused: Prisma 6 read its own there (connection_limit,
 * sslaccept, socket, ...), which the driver adapter would ignore without a
 * word.
 */
export function connectionSettings(url: string): ConnectionSettings {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(
      "DATABASE_URL is not a URL: expected mysql://user:password@host:port/database.",
    );
  }
  if (parsed.protocol !== "mysql:") {
    throw new Error(
      `DATABASE_URL must start with mysql://, not ${parsed.protocol}//.`,
    );
  }
  const parameters = [...new Set(parsed.searchParams.keys())];
  if (parameters.length > 0) {
    throw new Error(
      `DATABASE_URL must not have query parameters, found: ${parameters.join(", ")}. Prisma 7 no longer reads them; the connection settings are in src/lib/prisma.ts.`,
    );
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!parsed.hostname || !database || database.includes("/")) {
    throw new Error(
      "DATABASE_URL needs a host and a database: mysql://user:password@host:port/database.",
    );
  }
  return {
    // An IPv6 address is written in brackets in a URL, not for the driver.
    host: parsed.hostname.replace(/^\[(.*)\]$/, "$1"),
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database,
    ...POOL_SETTINGS,
  };
}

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
