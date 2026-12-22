import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createPrismaClient, prisma } from "@/lib/prisma";
import { describeDb } from "./helpers";

// The app gets a connection again after MySQL restarted.
//
// MySQL 8 signs users in with caching_sha2_password. Its quick sign-in only
// works while the server has the password in its cache, and a restart empties
// that cache (so does FLUSH PRIVILEGES). Then a connection without TLS has to
// encrypt the password with the server's RSA public key. Prisma 7's driver
// refuses that unless allowed to fetch the key (allowPublicKeyRetrieval in
// src/lib/database-url.ts): after a database restart the app never got a connection
// again ("RSA public key is not available client side"), until something
// else happened to sign in as the same user. In these tests that bug shows as
// a timeout: the pool keeps trying until its acquireTimeout (10 s), longer
// than a test may take.
//
// The tests sign in as a user of their own, through createPrismaClient(),
// which gives the app's connection settings. No other connection of the run
// signs in as that user, so nothing else fills the server's cache for it.
// They need a database user that may create users and run FLUSH PRIVILEGES
// (CREATE USER and RELOAD), as root may.
//
// The connections end on the client's side ($disconnect), not with KILL on
// the server's: after a KILL the next query could still get a connection
// whose end the pool has not noticed yet, and fail, depending on timing. The
// pool replacing connections the server ended is the driver's job, and was
// checked by hand with real restarts (docs-internal/DECISIONS.md, "Prisma 7").

/** A user of this worker's own, so parallel test files never share it. */
const USER = `reconnect_w${process.env.VITEST_POOL_ID ?? "1"}_test`;
const PASSWORD = randomBytes(16).toString("hex");

/** The worker's database URL (tests/setup.ts), signed in as USER. */
function urlOfUser(): string {
  const url = new URL(process.env.DATABASE_URL!);
  url.username = USER;
  url.password = PASSWORD;
  return url.toString();
}

/** The user that the client at hand is signed in as. */
async function signedInAs(client: ReturnType<typeof createPrismaClient>) {
  const [{ user }] = await client.$queryRawUnsafe<{ user: string }[]>(
    "SELECT CURRENT_USER() AS user",
  );
  return user;
}

describeDb("the database connection after a MySQL restart", () => {
  beforeAll(async () => {
    const [{ name }] = await prisma.$queryRawUnsafe<{ name: string }[]>(
      "SELECT DATABASE() AS name",
    );
    await prisma.$executeRawUnsafe(`DROP USER IF EXISTS '${USER}'@'%'`);
    await prisma.$executeRawUnsafe(
      `CREATE USER '${USER}'@'%' IDENTIFIED WITH caching_sha2_password BY '${PASSWORD}'`,
    );
    await prisma.$executeRawUnsafe(
      `GRANT SELECT ON \`${name}\`.* TO '${USER}'@'%'`,
    );
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DROP USER IF EXISTS '${USER}'@'%'`);
  });

  it("signs in while the server has no password in its cache, as right after a restart", async () => {
    const app = createPrismaClient(urlOfUser());
    try {
      expect(await signedInAs(app)).toBe(`${USER}@%`);
    } finally {
      await app.$disconnect();
    }
  });

  it("signs in again after the server forgot the password and the connections ended", async () => {
    const app = createPrismaClient(urlOfUser());
    try {
      expect(await signedInAs(app)).toBe(`${USER}@%`);

      // What a restart does: the server forgets every cached password, and
      // every connection ends.
      await prisma.$executeRawUnsafe("FLUSH PRIVILEGES");
      await app.$disconnect();

      // The next query opens a new connection, which has to sign in again.
      expect(await signedInAs(app)).toBe(`${USER}@%`);
    } finally {
      await app.$disconnect();
    }
  });
});
