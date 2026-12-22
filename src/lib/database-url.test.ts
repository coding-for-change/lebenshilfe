import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkServerIdentity, type PeerCertificate } from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectionSettings } from "@/lib/database-url";

// The connection settings of the driver adapter (Prisma 7), from DATABASE_URL.
// tests/db/reconnect.test.ts and tests/db/database-tls.test.ts check them
// against a real MySQL. prisma.config.ts checks the URL with the same
// function (tests/unit/prisma-config.test.ts).

/** The settings every connection gets, whatever the URL (see database-url.ts). */
const ALWAYS = {
  connectTimeout: 5_000,
  minimumIdle: 0,
  idleTimeout: 300,
  logParam: false,
};

const URL_WITHOUT_TLS = "mysql://app:secret@db/lebenshilfe";

/** The error that connectionSettings() throws for `url`. */
function errorOf(url: string): Error {
  try {
    connectionSettings(url);
  } catch (error) {
    return error as Error;
  }
  throw new Error("connectionSettings() accepted the URL.");
}

describe("connectionSettings", () => {
  it("reads host, port, user, password and database from the URL", () => {
    expect(
      connectionSettings("mysql://app:secret@db.internal:3307/lebenshilfe"),
    ).toEqual({
      host: "db.internal",
      port: 3307,
      user: "app",
      password: "secret",
      database: "lebenshilfe",
      allowPublicKeyRetrieval: true,
      ...ALWAYS,
    });
  });

  it("takes port 3306 when the URL names none", () => {
    expect(connectionSettings("mysql://app:secret@db/lebenshilfe").port).toBe(
      3306,
    );
  });

  // User name, password and database name are read as Prisma 6 read them, and
  // as the Prisma CLI (prisma migrate deploy) still does: the migrations and
  // the app must reach the same database with the same account.
  it("decodes percent-encoded user names and passwords", () => {
    expect(
      connectionSettings("mysql://a%40b:p%40ss%2Fw%3Ard@db/lebenshilfe"),
    ).toMatchObject({ user: "a@b", password: "p@ss/w:rd" });
    expect(
      connectionSettings("mysql://app:%C3%A9t%C3%A9@db/lebenshilfe").password,
    ).toBe("été");
  });

  it("keeps a % that does not start a %XX", () => {
    expect(
      connectionSettings("mysql://u%x:ab%zz@db/lebenshilfe"),
    ).toMatchObject({ user: "u%x", password: "ab%zz" });
    expect(connectionSettings("mysql://app:a%b%@db/lebenshilfe").password).toBe(
      "a%b%",
    );
    expect(
      connectionSettings("mysql://app:50%25%2B@db/lebenshilfe").password,
    ).toBe("50%+");
  });

  // Such a % is read as %25, so the %XX around it still decode, as with
  // Prisma 6 and the Prisma CLI. decodeURIComponent alone throws on the whole
  // text, which would then be taken as written.
  it("decodes the %XX next to a % that does not start one", () => {
    expect(
      connectionSettings("mysql://%C3%A9%zz:%C3%A9%zz@db/lebenshilfe"),
    ).toMatchObject({ user: "é%zz", password: "é%zz" });
  });

  it("takes a user name or password as written when its %XX are not UTF-8", () => {
    expect(
      connectionSettings("mysql://u%FF:a%FFb@db/lebenshilfe"),
    ).toMatchObject({ user: "u%FF", password: "a%FFb" });
  });

  it("takes the database name as written, without decoding it", () => {
    expect(connectionSettings("mysql://app:secret@db/my%2Ddb").database).toBe(
      "my%2Ddb",
    );
    expect(connectionSettings("mysql://app:secret@db/d%zz").database).toBe(
      "d%zz",
    );
  });

  it("takes an IPv6 address without its brackets", () => {
    expect(connectionSettings("mysql://app:secret@[::1]:3306/db").host).toBe(
      "::1",
    );
  });

  it("signs in without a password when the URL has none", () => {
    expect(
      connectionSettings("mysql://unused@127.0.0.1:1/unused_test"),
    ).toMatchObject({ user: "unused", password: "", port: 1 });
  });

  it("refuses another protocol", () => {
    expect(() =>
      connectionSettings("postgresql://app:secret@db/lebenshilfe"),
    ).toThrow("DATABASE_URL must start with mysql://, not postgresql://.");
  });

  it("refuses a URL without a database", () => {
    expect(() => connectionSettings("mysql://app:secret@db:3306/")).toThrow(
      "DATABASE_URL needs a host and a database",
    );
    expect(() => connectionSettings("mysql://app:secret@db:3306")).toThrow(
      "DATABASE_URL needs a host and a database",
    );
    expect(() => connectionSettings("mysql://app:secret@db/a/b")).toThrow(
      "DATABASE_URL needs a host and a database",
    );
  });

  it("refuses what is not a URL", () => {
    expect(() => connectionSettings("not a url")).toThrow(
      "DATABASE_URL is not a URL",
    );
  });

  describe("TLS, read from the URL's parameters as Prisma 6 read them", () => {
    let folder: string;
    let caFile: string;

    beforeAll(() => {
      folder = mkdtempSync(join(tmpdir(), "prisma-tls-test-"));
      caFile = join(folder, "ca.pem");
      writeFileSync(caFile, "-----BEGIN CERTIFICATE-----\nmade up\n");
    });

    afterAll(() => {
      rmSync(folder, { recursive: true, force: true });
    });

    it("connects without TLS when the URL has no parameter, as Prisma 6 did, and may fetch the server's public key", () => {
      const settings = connectionSettings(URL_WITHOUT_TLS);
      expect(settings.ssl).toBeUndefined();
      // A sign-in after a MySQL restart needs the key without TLS
      // (tests/db/reconnect.test.ts).
      expect(settings.allowPublicKeyRetrieval).toBe(true);
    });

    it("sslaccept=accept_invalid_certs: TLS without checking the server's certificate, as with Prisma 6", () => {
      expect(
        connectionSettings(`${URL_WITHOUT_TLS}?sslaccept=accept_invalid_certs`),
      ).toEqual({
        host: "db",
        port: 3306,
        user: "app",
        password: "secret",
        database: "lebenshilfe",
        ssl: { rejectUnauthorized: false },
        allowPublicKeyRetrieval: false,
        ...ALWAYS,
      });
    });

    it("sslaccept=strict: TLS, and the certificate must be valid for the host and signed by a CA that Node trusts", () => {
      expect(
        connectionSettings(`${URL_WITHOUT_TLS}?sslaccept=strict`),
      ).toMatchObject({
        ssl: { rejectUnauthorized: true },
        allowPublicKeyRetrieval: false,
      });
      expect(
        connectionSettings(`${URL_WITHOUT_TLS}?sslaccept=strict`).ssl,
      ).not.toHaveProperty("ca");
    });

    it("sslaccept=strict with sslcert: the certificate must be signed by the CA in that file", () => {
      for (const query of [
        `sslaccept=strict&sslcert=${encodeURIComponent(caFile)}`,
        `sslcert=${caFile}&sslaccept=strict`,
      ]) {
        expect(connectionSettings(`${URL_WITHOUT_TLS}?${query}`)).toMatchObject(
          {
            ssl: {
              rejectUnauthorized: true,
              ca: "-----BEGIN CERTIFICATE-----\nmade up\n",
            },
            allowPublicKeyRetrieval: false,
          },
        );
      }
    });

    it("with strict, checks the certificate against the host in the URL, not the name Node would check while TLS is set up", () => {
      const ssl = connectionSettings(
        "mysql://app:secret@db.internal/lebenshilfe?sslaccept=strict",
      ).ssl as { checkServerIdentity: typeof checkServerIdentity };
      const forHost = (altNames: string) =>
        ({
          subject: { CN: "database" },
          subjectaltname: altNames,
        }) as PeerCertificate;

      // Node passes "localhost" (the driver's socket does not name its host).
      expect(
        ssl.checkServerIdentity("localhost", forHost("DNS:db.internal")),
      ).toBeUndefined();
      expect(
        ssl.checkServerIdentity("localhost", forHost("DNS:localhost")),
      ).toBeInstanceOf(Error);
      expect(
        ssl.checkServerIdentity("db.internal", forHost("DNS:other.internal")),
      ).toBeInstanceOf(Error);

      const byAddress = connectionSettings(
        "mysql://app:secret@10.0.0.5/lebenshilfe?sslaccept=strict",
      ).ssl as { checkServerIdentity: typeof checkServerIdentity };
      expect(
        byAddress.checkServerIdentity(
          "localhost",
          forHost("IP Address:10.0.0.5"),
        ),
      ).toBeUndefined();
      expect(
        byAddress.checkServerIdentity(
          "localhost",
          forHost("IP Address:10.0.0.6, DNS:localhost"),
        ),
      ).toBeInstanceOf(Error);
    });

    it("never fetches the server's public key over TLS: the password goes through the encrypted connection", () => {
      for (const query of [
        "sslaccept=accept_invalid_certs",
        "sslaccept=strict",
        `sslaccept=strict&sslcert=${caFile}`,
      ]) {
        expect(
          connectionSettings(`${URL_WITHOUT_TLS}?${query}`)
            .allowPublicKeyRetrieval,
        ).toBe(false);
      }
    });

    it("refuses another sslaccept value, which Prisma 6 took as TLS without the check", () => {
      for (const value of ["", "Strict", "true", "verify_ca"]) {
        expect(() =>
          connectionSettings(`${URL_WITHOUT_TLS}?sslaccept=${value}`),
        ).toThrow(
          "DATABASE_URL: sslaccept must be strict or accept_invalid_certs.",
        );
      }
    });

    it("refuses sslcert without sslaccept=strict, where Prisma 6 ignored the file and checked nothing", () => {
      for (const query of [
        `sslcert=${caFile}`,
        `sslaccept=accept_invalid_certs&sslcert=${caFile}`,
      ]) {
        expect(() => connectionSettings(`${URL_WITHOUT_TLS}?${query}`)).toThrow(
          "DATABASE_URL: sslcert needs sslaccept=strict",
        );
      }
    });

    it("refuses a relative or empty sslcert path (Prisma 6 read a relative one relative to prisma/)", () => {
      for (const path of ["certs/ca.pem", "./ca.pem", ""]) {
        expect(() =>
          connectionSettings(
            `${URL_WITHOUT_TLS}?sslaccept=strict&sslcert=${path}`,
          ),
        ).toThrow("DATABASE_URL: sslcert must be an absolute path.");
      }
    });

    it("refuses an sslcert file it cannot read", () => {
      expect(() =>
        connectionSettings(
          `${URL_WITHOUT_TLS}?sslaccept=strict&sslcert=${join(folder, "missing.pem")}`,
        ),
      ).toThrow(
        "DATABASE_URL: the file that sslcert names cannot be read (ENOENT).",
      );
    });

    it("refuses a parameter given twice", () => {
      expect(() =>
        connectionSettings(
          `${URL_WITHOUT_TLS}?sslaccept=strict&sslaccept=accept_invalid_certs`,
        ),
      ).toThrow("DATABASE_URL names sslaccept more than once.");
    });
  });

  it("refuses the other parameters, which Prisma 6 read and the adapter would ignore", () => {
    expect(() =>
      connectionSettings(
        `${URL_WITHOUT_TLS}?connection_limit=5&sslaccept=strict&socket=/tmp/x&sslidentity=/x.p12&sslpassword=pw&ssl=true`,
      ),
    ).toThrow(
      "DATABASE_URL has query parameters that the app does not read: connection_limit, socket, sslidentity, sslpassword, ssl. It reads only sslaccept and sslcert (TLS); the other connection settings are in src/lib/database-url.ts.",
    );
  });

  // By default the driver adds a failed query's values to its error, and they
  // can be health data about children (tests/db/driver-errors.test.ts).
  it("keeps query values out of the driver's errors, with or without TLS", () => {
    for (const url of [
      URL_WITHOUT_TLS,
      `${URL_WITHOUT_TLS}?sslaccept=accept_invalid_certs`,
      `${URL_WITHOUT_TLS}?sslaccept=strict`,
    ]) {
      expect(connectionSettings(url).logParam).toBe(false);
    }
  });

  it("never repeats the password or the values of the URL in its errors", () => {
    for (const url of [
      "mysql://app:s3cr3t-pw@db/lebenshilfe?ssl=true",
      "mysql://app:s3cr3t-pw@db/lebenshilfe?sslaccept=s3cr3t-pw",
      "mysql://app:s3cr3t-pw@db/lebenshilfe?sslaccept=strict&sslcert=/s3cr3t-pw/ca.pem",
      "mysql://app:s3cr3t-pw@db/lebenshilfe?sslaccept=strict&sslcert=s3cr3t-pw",
      "mysql://app:s3cr3t-pw@db/lebenshilfe?sslcert=/s3cr3t-pw",
      "mysql://app:s3cr3t-pw@db/lebenshilfe?s3cr3t-pw=1",
      "mysql://app:s3cr3t-pw@db/lebenshilfe?S3cr3t%20pw=1",
      "postgresql://app:s3cr3t-pw@db/lebenshilfe",
      "mysql://app:s3cr3t-pw@db/",
      "mysql//app:s3cr3t-pw@db/lebenshilfe",
    ]) {
      expect(errorOf(url).message.toLowerCase()).not.toContain("s3cr3t");
    }
    // A password of digits with an unencoded "?" puts its end in the query.
    const message = errorOf("mysql://app:4711?0815@db/lebenshilfe").message;
    expect(message).not.toContain("0815");
  });
});
