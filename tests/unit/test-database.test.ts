import { describe, expect, it } from "vitest";
import { isTestDatabaseName, testDatabaseUrl } from "../test-database";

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

  it("skips the database tests locally without TEST_DATABASE_URL", () => {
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
