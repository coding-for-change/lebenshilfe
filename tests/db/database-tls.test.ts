import { randomBytes } from "node:crypto";
import { createConnection } from "mariadb";
import { afterAll, beforeAll, expect, it } from "vitest";
import { connectionSettings } from "@/lib/database-url";
import { createPrismaClient, prisma } from "@/lib/prisma";
import { describeDb } from "./helpers";

// TLS between the app and MySQL, as DATABASE_URL asks for it
// (connectionSettings() in src/lib/database-url.ts).
//
// With Prisma 6, ?sslaccept=accept_invalid_certs meant TLS without checking
// the server's certificate, ?sslaccept=strict TLS with the check, and no
// parameter no TLS; Prisma 7 keeps that (docs-internal/DECISIONS.md, "Prisma
// 7"). The test MySQL (the mysql:8.0 image, locally and in CI) creates a
// self-signed certificate when it starts, so it speaks TLS, and no CA that
// Node trusts signed its certificate. A certificate that the check accepts
// (sslaccept=strict with sslcert) needs a server with a certificate of our
// own; that, and the check of the host name, were tried by hand against
// a MySQL 8.4-compatible server, and src/lib/database-url.test.ts checks the
// settings.
//
// The tests sign in as users of their own, so they can make a user that the
// server lets in only over TLS (REQUIRE SSL), as a server with
// require_secure_transport=ON does for every user. They need a database user
// that may create users and run FLUSH PRIVILEGES (CREATE USER and RELOAD), as
// root may.
//
// Where a connection must be refused, the tests open one connection with the
// driver itself and the app's settings: the app's pool would only report
// "failed to retrieve a connection from pool", after trying for 20 s.

const WORKER = process.env.VITEST_POOL_ID ?? "1";
/** A user who may sign in without TLS too. */
const USER = `tls_w${WORKER}_test`;
/** A user whom the server lets in only over TLS. */
const TLS_ONLY_USER = `tls_only_w${WORKER}_test`;
const PASSWORD = randomBytes(16).toString("hex");

/** The worker's database URL (tests/setup.ts), signed in as `user`. */
function urlOf(user: string, query = ""): string {
  const url = new URL(process.env.DATABASE_URL!);
  url.username = user;
  url.password = PASSWORD;
  url.search = query;
  return url.toString();
}

type Client = ReturnType<typeof createPrismaClient>;

/** The session's TLS status, as the server sees it. */
async function tlsOf(client: Client) {
  const rows = await client.$queryRawUnsafe<
    { Variable_name: string; Value: string }[]
  >("SHOW SESSION STATUS WHERE Variable_name IN ('Ssl_cipher', 'Ssl_version')");
  const status = Object.fromEntries(
    rows.map((row) => [row.Variable_name, row.Value]),
  );
  return { cipher: status.Ssl_cipher, version: status.Ssl_version };
}

/** The user that the client at hand is signed in as. */
async function signedInAs(client: Client) {
  const [{ user }] = await client.$queryRawUnsafe<{ user: string }[]>(
    "SELECT CURRENT_USER() AS user",
  );
  return user;
}

/** Runs `work` with a client for `url`, then disconnects it. */
async function withClient<T>(
  url: string,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const client = createPrismaClient(url);
  try {
    return await work(client);
  } finally {
    await client.$disconnect();
  }
}

/** Opens one connection with the app's settings for `url`, then closes it. */
async function connectOnce(url: string): Promise<void> {
  const connection = await createConnection(connectionSettings(url));
  await connection.end();
}

describeDb("TLS between the app and the database", () => {
  beforeAll(async () => {
    const [{ name }] = await prisma.$queryRawUnsafe<{ name: string }[]>(
      "SELECT DATABASE() AS name",
    );
    for (const [user, require] of [
      [USER, ""],
      [TLS_ONLY_USER, " REQUIRE SSL"],
    ]) {
      await prisma.$executeRawUnsafe(`DROP USER IF EXISTS '${user}'@'%'`);
      await prisma.$executeRawUnsafe(
        `CREATE USER '${user}'@'%' IDENTIFIED WITH caching_sha2_password BY '${PASSWORD}'${require}`,
      );
      await prisma.$executeRawUnsafe(
        `GRANT SELECT ON \`${name}\`.* TO '${user}'@'%'`,
      );
    }
  });

  afterAll(async () => {
    for (const user of [USER, TLS_ONLY_USER]) {
      await prisma.$executeRawUnsafe(`DROP USER IF EXISTS '${user}'@'%'`);
    }
  });

  it("encrypts the connection with sslaccept=accept_invalid_certs, as Prisma 6 did", async () => {
    const tls = await withClient(
      urlOf(USER, "?sslaccept=accept_invalid_certs"),
      tlsOf,
    );
    expect(tls.cipher).not.toBe("");
    expect(tls.version).toMatch(/^TLSv1\.[23]$/);
  });

  it("does not encrypt the connection when the URL has no TLS parameter, as with Prisma 6", async () => {
    expect(await withClient(urlOf(USER), tlsOf)).toEqual({
      cipher: "",
      version: "",
    });
  });

  it("signs in over TLS where the server refuses connections without it", async () => {
    expect(
      await withClient(
        urlOf(TLS_ONLY_USER, "?sslaccept=accept_invalid_certs"),
        signedInAs,
      ),
    ).toBe(`${TLS_ONLY_USER}@%`);
    // The same user without TLS: the server refuses.
    await expect(connectOnce(urlOf(TLS_ONLY_USER))).rejects.toThrow(
      /Access denied/,
    );
  });

  it("signs in over TLS again after the server forgot the password, without the server's public key", async () => {
    const url = urlOf(TLS_ONLY_USER, "?sslaccept=accept_invalid_certs");
    expect(connectionSettings(url).allowPublicKeyRetrieval).toBe(false);
    await withClient(url, async (app) => {
      expect(await signedInAs(app)).toBe(`${TLS_ONLY_USER}@%`);

      // What a restart does: the server forgets every cached password, and
      // every connection ends (tests/db/reconnect.test.ts).
      await prisma.$executeRawUnsafe("FLUSH PRIVILEGES");
      await app.$disconnect();

      // The new connection signs in with the password, sent through TLS.
      expect(await signedInAs(app)).toBe(`${TLS_ONLY_USER}@%`);
    });
  });

  it("refuses the server's certificate with sslaccept=strict when no CA that Node trusts signed it", async () => {
    await expect(connectOnce(urlOf(USER, "?sslaccept=strict"))).rejects.toThrow(
      /self-signed certificate/,
    );
  });
});
