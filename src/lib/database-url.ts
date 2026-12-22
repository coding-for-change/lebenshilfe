// DATABASE_URL: what the app reads from it, and how its database connections
// behave. Used by src/lib/prisma.ts (the app's client) and by prisma.config.ts
// (the Prisma CLI), so the CLI refuses a URL that the app would refuse: the
// Docker image starts with `prisma migrate deploy && node server.js`, and a
// URL the app cannot use stops the start before the server runs.
//
// So no `import "server-only"` here, which throws outside Next.js. The Docker
// image copies this file alone, next to prisma.config.ts: import only Node's
// own modules (and types).

import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { checkServerIdentity, type ConnectionOptions } from "node:tls";
import type { PrismaMariaDb } from "@prisma/adapter-mariadb";

/** The settings of the driver adapter's connection pool (mariadb). */
export type ConnectionSettings = Exclude<
  ConstructorParameters<typeof PrismaMariaDb>[0],
  string | { getConnection: unknown }
>;

/**
 * How the app's connections behave, the same as with Prisma 6 (before the
 * driver adapter):
 *
 * - connectTimeout: 5 s to open a connection (the driver's default is 1 s;
 *   Prisma 6 waited 5 s).
 * - minimumIdle and idleTimeout: connections are opened when needed and
 *   closed after 300 s without use. The driver's default keeps 10
 *   connections open all the time, and with that idleTimeout never applies.
 * - The pool holds at most 10 connections (connectionLimit, the driver's
 *   default) and waits up to 10 s for a free one (acquireTimeout).
 *
 * TLS comes from DATABASE_URL (tlsSettings() below).
 */
const POOL_SETTINGS = {
  connectTimeout: 5_000,
  minimumIdle: 0,
  idleTimeout: 300,
} satisfies ConnectionSettings;

/**
 * Query values stay out of the driver's errors. By default (logParam true,
 * though the driver's types say false) the driver adds a failed query's
 * values to its error, after the SQL text: to the message and to the `sql`
 * field. The values can be health data about children, and errors end up in
 * logs. With logParam false the error names the SQL text alone.
 */
const ERROR_SETTINGS = {
  logParam: false,
} satisfies ConnectionSettings;

/** The query parameters of DATABASE_URL that the app reads. */
const TLS_PARAMETERS = ["sslaccept", "sslcert"];

/**
 * Whether and how the connections use TLS, from DATABASE_URL's query
 * parameters, which mean what they meant to Prisma 6 (checked against Prisma
 * 6.19 and a MySQL 8.4-compatible server; docs-internal/DECISIONS.md, "Prisma
 * 7"):
 *
 * - No parameter: no TLS, as with Prisma 6, which did not use TLS even when
 *   the server offered it.
 * - sslaccept=accept_invalid_certs: TLS, without checking the server's
 *   certificate. The connection is encrypted, but the app does not check
 *   which server it reached.
 * - sslaccept=strict: TLS, and the server's certificate must be valid for the
 *   host in the URL and signed by a CA that Node trusts.
 * - sslaccept=strict&sslcert=/absolute/path/ca.pem: the same, but signed by
 *   the CA in that file, which is then the only one trusted.
 *
 * Which form a deployment uses is the infrastructure's decision.
 *
 * With strict, checkServerIdentity checks the certificate against the host in
 * the URL while TLS is set up, as Prisma 6 did. The driver hands Node a
 * socket that does not say which host it reached, so without it Node would
 * check the certificate against "localhost" and refuse a correct certificate
 * for the database's host name.
 *
 * Refused, where Prisma 6 went on without a word: any other value of
 * sslaccept (Prisma 6 used TLS without the check), sslcert without
 * sslaccept=strict (Prisma 6 checked nothing then, the file was ignored), a
 * relative sslcert path (Prisma 6 read it relative to prisma/), a parameter
 * given twice.
 *
 * allowPublicKeyRetrieval, only without TLS: MySQL 8 signs users in with
 * caching_sha2_password. Its fast sign-in only works while the server has the
 * password in its cache; after a restart (or FLUSH PRIVILEGES) the cache is
 * empty, and the driver must send the password itself. Over TLS it sends it
 * through the encrypted connection. Without TLS it encrypts it with the
 * server's RSA public key, and without this option the driver refuses ("RSA
 * public key is not available client side"): after a database restart the
 * app never got a connection again until something else signed in with the
 * same user. With it, the driver asks the server for the key, as Prisma 6
 * did; whoever can pose as the server on the network could hand over a key
 * of their own and read the password. Over TLS the key is never needed, so
 * the driver may not ask for it there.
 */
function tlsSettings(
  parameters: URLSearchParams,
  host: string,
): Pick<ConnectionSettings, "ssl" | "allowPublicKeyRetrieval"> {
  const sslaccept = parameters.get("sslaccept");
  const sslcert = parameters.get("sslcert");
  if (sslaccept === null && sslcert === null) {
    return { allowPublicKeyRetrieval: true };
  }
  if (
    sslaccept !== null &&
    sslaccept !== "strict" &&
    sslaccept !== "accept_invalid_certs"
  ) {
    throw new Error(
      "DATABASE_URL: sslaccept must be strict or accept_invalid_certs.",
    );
  }
  if (sslcert !== null && sslaccept !== "strict") {
    throw new Error(
      "DATABASE_URL: sslcert needs sslaccept=strict. The file is the CA that signed the database's certificate, and only sslaccept=strict checks the certificate.",
    );
  }
  if (sslaccept === "accept_invalid_certs") {
    return {
      ssl: { rejectUnauthorized: false },
      allowPublicKeyRetrieval: false,
    };
  }
  // The driver passes all of `ssl` to tls.connect() and calls its
  // checkServerIdentity itself, though its type leaves that out.
  const ssl: ConnectionOptions = {
    rejectUnauthorized: true,
    checkServerIdentity: (_name, certificate) =>
      checkServerIdentity(host, certificate),
  };
  if (sslcert !== null) {
    ssl.ca = readCa(sslcert);
  }
  return { ssl, allowPublicKeyRetrieval: false };
}

/** The CA certificate at `path`, the value of sslcert. */
function readCa(path: string): string {
  if (!isAbsolute(path)) {
    throw new Error("DATABASE_URL: sslcert must be an absolute path.");
  }
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown error";
    throw new Error(
      `DATABASE_URL: the file that sslcert names cannot be read (${code}).`,
    );
  }
}

/**
 * A query parameter's name as an error may show it: a plain name, never other
 * text of the URL. (In a URL whose password holds an unencoded "?", the rest
 * of the password ends up in the query.)
 */
function shownName(name: string): string {
  return /^[a-z_]{1,40}$/.test(name) ? name : "(a name that is not plain)";
}

/**
 * A user name or password from the URL, decoded as Prisma 6 did and as the
 * Prisma CLI (prisma migrate deploy) still does; both were tried against
 * MySQL. Each %XX stands for its byte, a % without two hex digits after it is
 * a plain %, and text whose bytes are not UTF-8 is taken as written.
 * decodeURIComponent alone throws on the last two ("URI malformed"), which
 * would have stopped every request.
 */
function decodeUserInfo(text: string): string {
  try {
    return decodeURIComponent(text.replace(/%(?![0-9A-Fa-f]{2})/g, "%25"));
  } catch {
    return text;
  }
}

/**
 * The connection settings for the database at `url`, a
 * mysql://user:password@host:port/database URL (DATABASE_URL), with the TLS
 * parameters of tlsSettings(). Throws on anything else, without repeating the
 * URL (it holds the password): Prisma 6 read more parameters there
 * (connection_limit, socket, sslidentity, ...), which the driver adapter
 * would ignore without a word.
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
  // The database name as written, not decoded: the Prisma CLI reads it so, as
  // Prisma 6 did, and the migrations and the app must reach the same database.
  const database = parsed.pathname.replace(/^\//, "");
  if (!parsed.hostname || !database || database.includes("/")) {
    throw new Error(
      "DATABASE_URL needs a host and a database: mysql://user:password@host:port/database.",
    );
  }
  const names = [...parsed.searchParams.keys()];
  const unknown = [...new Set(names)].filter(
    (name) => !TLS_PARAMETERS.includes(name),
  );
  if (unknown.length > 0) {
    throw new Error(
      `DATABASE_URL has query parameters that the app does not read: ${unknown.map(shownName).join(", ")}. It reads only ${TLS_PARAMETERS.join(" and ")} (TLS); the other connection settings are in src/lib/database-url.ts.`,
    );
  }
  const twice = TLS_PARAMETERS.find(
    (name) => parsed.searchParams.getAll(name).length > 1,
  );
  if (twice) {
    throw new Error(`DATABASE_URL names ${twice} more than once.`);
  }
  // An IPv6 address is written in brackets in a URL, not for the driver.
  const host = parsed.hostname.replace(/^\[(.*)\]$/, "$1");
  return {
    host,
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeUserInfo(parsed.username),
    password: decodeUserInfo(parsed.password),
    database,
    ...tlsSettings(parsed.searchParams, host),
    ...POOL_SETTINGS,
    ...ERROR_SETTINGS,
  };
}
