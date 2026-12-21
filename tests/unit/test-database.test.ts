import { describe, expect, it } from "vitest";
import {
  NO_TEST_DATABASE,
  isTestDatabaseName,
  requireTestDatabaseUrl,
  testDatabaseUrl,
  workerDatabaseUrl,
} from "../test-database";

const url = (name: string) => `mysql://root:secret@127.0.0.1:3306/${name}`;

describe("isTestDatabaseName", () => {
  it.each(["lebenshilfe_test", "test_lebenshilfe", "LEBENSHILFE_TEST"])(
    "accepts %s",
    (name) => {
      expect(isTestDatabaseName(name)).toBe(true);
    },
  );

  it.each([
    "lebenshilfe",
    "lebenshilfe_dev",
    "lebenshilfe_latest",
    "attestation",
    "test",
    "testing",
    "lebenshilfe_test_copy",
    "",
  ])("refuses %j", (name) => {
    expect(isTestDatabaseName(name)).toBe(false);
  });
});

describe("testDatabaseUrl", () => {
  it("returns a test database's URL, in CI too", () => {
    const testUrl = `${url("lebenshilfe_test")}?connection_limit=5`;
    expect(testDatabaseUrl({ TEST_DATABASE_URL: testUrl })).toBe(testUrl);
    expect(testDatabaseUrl({ TEST_DATABASE_URL: testUrl, CI: "true" })).toBe(
      testUrl,
    );
  });

  // The database tests' global setup then starts a throwaway MySQL.
  it("returns nothing locally without TEST_DATABASE_URL", () => {
    expect(testDatabaseUrl({})).toBeUndefined();
    expect(testDatabaseUrl({ TEST_DATABASE_URL: "" })).toBeUndefined();
  });

  it("fails in CI when TEST_DATABASE_URL is missing or empty", () => {
    expect(() => testDatabaseUrl({ CI: "true" })).toThrow(
      /TEST_DATABASE_URL is not set, but CI is/,
    );
    expect(() => testDatabaseUrl({ CI: "1", TEST_DATABASE_URL: "" })).toThrow(
      /TEST_DATABASE_URL is not set, but CI is/,
    );
  });

  it.each(["lebenshilfe", "lebenshilfe_latest", "lebenshilfe_dev"])(
    "refuses the database %s",
    (name) => {
      expect(() => testDatabaseUrl({ TEST_DATABASE_URL: url(name) })).toThrow(
        `must point at a test database (its name must end in "_test" or start with "test_"), got "${name}"`,
      );
    },
  );
});

describe("workerDatabaseUrl", () => {
  it.each([
    ["lebenshilfe_test", 1, "lebenshilfe_w1_test"],
    ["lebenshilfe_test", 12, "lebenshilfe_w12_test"],
    ["LEBENSHILFE_TEST", 3, "LEBENSHILFE_w3_TEST"],
    ["test_lebenshilfe", 2, "test_lebenshilfe_w2"],
    ["test_lebenshilfe_test", 4, "test_lebenshilfe_w4_test"],
  ])(
    "gives worker %s/%i the database %s, a test database too",
    (name, id, worker) => {
      expect(workerDatabaseUrl(url(name), id)).toBe(url(worker));
      expect(isTestDatabaseName(worker)).toBe(true);
    },
  );

  it("keeps the server, the user and the options", () => {
    expect(
      workerDatabaseUrl(
        "mysql://tester:p%40ss@db.example.test:3307/app_test?connection_limit=5",
        2,
      ),
    ).toBe(
      "mysql://tester:p%40ss@db.example.test:3307/app_w2_test?connection_limit=5",
    );
  });
});

describe("requireTestDatabaseUrl", () => {
  it("returns a test database's URL", () => {
    const testUrl = url("lebenshilfe_test");
    expect(requireTestDatabaseUrl({ TEST_DATABASE_URL: testUrl })).toBe(
      testUrl,
    );
  });

  it("fails without one instead of skipping, and says what to do", () => {
    expect(() => requireTestDatabaseUrl({})).toThrow(NO_TEST_DATABASE);
    expect(() => requireTestDatabaseUrl({ TEST_DATABASE_URL: "" })).toThrow(
      NO_TEST_DATABASE,
    );
    expect(NO_TEST_DATABASE).toMatch(/Start Docker.*set TEST_DATABASE_URL/);
  });

  it("refuses a database without a test name", () => {
    expect(() =>
      requireTestDatabaseUrl({ TEST_DATABASE_URL: url("lebenshilfe") }),
    ).toThrow("must point at a test database");
  });
});
