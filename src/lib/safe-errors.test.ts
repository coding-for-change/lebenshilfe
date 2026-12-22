import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { errorText, serializeError, withSafeErrors } from "@/lib/safe-errors";

// The safe form of an error, as the server logger and the console guard write
// it. src/lib/logger.test.ts covers it in log lines.

const ADDRESS = "testperson@example.org";

describe("withSafeErrors", () => {
  it("finds an error twelve levels deep, and writes deeper objects as [Object]", () => {
    const nest = (depth: number): unknown =>
      depth === 0 ? new Error(ADDRESS) : { level: nest(depth - 1) };

    const found = withSafeErrors(nest(11));
    const tooDeep = withSafeErrors(nest(14));

    expect(inspect(found, { depth: null })).not.toContain("testperson");
    expect(inspect(found, { depth: null })).toContain("type: 'Error'");
    expect(inspect(tooDeep, { depth: null })).not.toContain("testperson");
    expect(inspect(tooDeep, { depth: null })).toContain("'[Object]'");
  });

  it("writes a repeated object twice and only a cycle as [Circular]", () => {
    const shared = { id: "a" };
    const cyclic: unknown[] = [shared, shared];
    cyclic.push(cyclic);

    expect(withSafeErrors(cyclic)).toEqual([
      { id: "a" },
      { id: "a" },
      "[Circular]",
    ]);
  });

  it("keeps values that are not plain objects or arrays as they are", () => {
    const at = new Date("2026-12-22T00:00:00.000Z");
    class Money {
      constructor(readonly cents: number) {}
    }
    const money = new Money(5);

    expect(withSafeErrors({ at, money, n: 1, s: "x", none: null })).toEqual({
      at,
      money,
      n: 1,
      s: "x",
      none: null,
    });
    expect((withSafeErrors({ money }) as { money: unknown }).money).toBe(money);
  });
});

describe("serializeError", () => {
  it("gives the same safe form back when it is given one", () => {
    const safe = serializeError(new Error(ADDRESS));
    expect(serializeError(safe)).toBe(safe);
  });
});

describe("errorText", () => {
  it("prints name, class, code and status numbers on one line, then the frames and causes", () => {
    class MailError extends Error {}
    const error = Object.assign(new MailError(`to ${ADDRESS}`), {
      code: "EENVELOPE",
      responseCode: 550,
      statusCode: 502,
      $metadata: { httpStatusCode: 503 },
      cause: Object.assign(new Error(ADDRESS), { code: "ESOCKET" }),
    });

    const text = errorText(error);

    expect(text).not.toContain("testperson");
    expect(text.split("\n")[0]).toBe(
      "Error (MailError) [EENVELOPE] SMTP 550 status 502 HTTP 503",
    );
    expect(text.split("\n").at(-1)).toBe("  caused by Error [ESOCKET]");
  });

  it("prints a thrown value that is not an object as its type", () => {
    expect(errorText(ADDRESS)).toBe("string");
  });
});
