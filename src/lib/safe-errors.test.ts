import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import {
  SafeMessageError,
  TOO_MANY_OBJECTS,
  errorText,
  safeMessageOf,
  serializeError,
  withSafeErrors,
  withSafeErrorsAsJson,
} from "@/lib/safe-errors";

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

  it("keeps a cycle without an error as it is, and writes a cycle in a copy as [Circular]", () => {
    const shared = { id: "a" };
    const cyclic: unknown[] = [shared, shared];
    cyclic.push(cyclic);

    // util.inspect and JSON mark the cycle themselves.
    expect(withSafeErrors(cyclic)).toBe(cyclic);
    expect(withSafeErrorsAsJson(cyclic)).toBe(cyclic);

    cyclic.push(new Error(ADDRESS));
    expect(withSafeErrors(cyclic)).toEqual([
      { id: "a" },
      { id: "a" },
      "[Circular]",
      expect.objectContaining({ type: "Error" }),
    ]);
  });

  it("never lets a copy lead back to the original through a cycle", () => {
    // `inner` holds no error, only a way back to `outer`, which does.
    const outer: Record<string, unknown> = {
      e: new Error(ADDRESS),
      inner: {},
    };
    (outer.inner as Record<string, unknown>).back = outer;

    const safe = withSafeErrors(outer);
    const safeJson = withSafeErrorsAsJson(outer);

    expect(inspect(safe, { depth: null })).not.toContain("testperson");
    expect(safe).toEqual({
      e: expect.objectContaining({ type: "Error" }),
      inner: { back: "[Circular]" },
    });
    expect(safeJson).toEqual(safe);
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

describe("withSafeErrors in a Map, a Set and a class instance", () => {
  class Holder {
    constructor(readonly inner: unknown) {}
  }

  it("copies what holds an error, as one of its kind or as a plain object", () => {
    const safe = withSafeErrors({
      byKey: new Map<unknown, unknown>([
        ["value", new Error(ADDRESS)],
        [new Error(ADDRESS), "key"],
      ]),
      all: new Set([new Error(ADDRESS)]),
      holder: new Holder([new Error(ADDRESS)]),
    }) as { byKey: unknown; all: unknown; holder: unknown };

    expect(inspect(safe, { depth: null })).not.toContain("testperson");
    expect(safe.byKey).toBeInstanceOf(Map);
    expect(safe.all).toBeInstanceOf(Set);
    expect({ ...(safe.holder as object) }).toEqual({
      inner: [expect.objectContaining({ type: "Error" })],
    });
  });

  it("shows a copied class instance with its class's name", () => {
    const safe = withSafeErrors(new Holder(new Error(ADDRESS)));

    expect(Object.prototype.toString.call(safe)).toBe("[object Holder]");
    expect(inspect(safe)).toMatch(/^Object \[Holder\] \{/);
    expect(JSON.stringify(safe)).toMatch(/^\{"inner":\{"type":"Error"/);
  });

  it("keeps what holds no error as it is, also binary data and dates", () => {
    const plain = { a: { b: [1, "x"] } };
    const map = new Map([["k", { v: 1 }]]);
    const holder = new Holder({ ok: true });
    const bytes = new Uint8Array(100_000);
    const at = new Date(0);

    expect(withSafeErrors(plain)).toBe(plain);
    expect(withSafeErrors(map)).toBe(map);
    expect(withSafeErrors(holder)).toBe(holder);
    expect(withSafeErrors({ bytes, at, holder })).toEqual({
      bytes,
      at,
      holder,
    });
  });

  it("finds an error under a symbol key, and in the fields set on an array, a Map, a Set or a function", () => {
    const note = Symbol("note");
    const list = Object.assign([1], { extra: new Error(ADDRESS) });
    const map = Object.assign(new Map([["k", 1]]), {
      extra: new Error(ADDRESS),
    });
    const set = Object.assign(new Set([1]), { extra: new Error(ADDRESS) });
    const task = Object.assign(function task() {}, {
      extra: new Error(ADDRESS),
    });

    const safe = withSafeErrors({
      [note]: new Error(ADDRESS),
      list,
      map,
      set,
      task,
    }) as {
      [note]: unknown;
      list: unknown[];
      map: Map<unknown, unknown>;
      set: Set<unknown>;
      task: unknown;
    };

    expect(inspect(safe, { depth: null })).not.toContain("testperson");
    expect(safe[note]).toMatchObject({ type: "Error" });
    expect([...safe.list]).toEqual([1]);
    expect([...safe.map]).toEqual([["k", 1]]);
    expect([...safe.set]).toEqual([1]);
    for (const copy of [safe.list, safe.map, safe.set, safe.task]) {
      expect(copy).toMatchObject({ extra: { type: "Error" } });
    }
  });

  it("keeps a field named __proto__ a field of the copy", () => {
    const parsed = JSON.parse(
      `{ "__proto__": { "polluted": true }, "e": { "x": 1 } }`,
    ) as Record<string, unknown>;
    parsed.e = new Error(ADDRESS);

    const safe = withSafeErrors(parsed) as Record<string, unknown>;

    expect(Object.getPrototypeOf(safe)).toBe(Object.prototype);
    expect(Object.keys(safe)).toEqual(["__proto__", "e"]);
  });

  it("writes an object that refuses to be read as an error with nothing in it, and stops after 2,000 objects", () => {
    const hostile = new Proxy(
      {},
      {
        getPrototypeOf() {
          throw new Error(ADDRESS);
        },
      },
    );
    const many = Array.from({ length: 2_500 }, () => ({
      e: new Error(ADDRESS),
    }));

    expect(withSafeErrors([hostile])).toEqual([
      { type: "unknown", code: null },
    ]);
    const safeMany = withSafeErrors(many) as unknown[];
    expect(inspect(safeMany, { maxArrayLength: null })).not.toContain(
      "testperson",
    );
    expect(safeMany.at(-1)).toBe(TOO_MANY_OBJECTS);
    expect(TOO_MANY_OBJECTS).toBe("[too many objects]");
  });
});

describe("SafeMessageError", () => {
  it("is the one error whose message is written", () => {
    const missing = new SafeMessageError("S3_BUCKET is not set.");

    expect(serializeError(missing)).toMatchObject({
      type: "Error",
      class: "SafeMessageError",
      message: "S3_BUCKET is not set.",
    });
    expect(errorText(missing).split("\n")[0]).toBe(
      "Error (SafeMessageError): S3_BUCKET is not set.",
    );
    expect(safeMessageOf(new Error("S3_BUCKET is not set."))).toBeUndefined();
  });

  it("takes only a text written out, never one built from a value", () => {
    const key: string = ADDRESS;
    // @ts-expect-error a template string with a value is refused
    void new SafeMessageError(`Key ${key} is missing.`);
    // @ts-expect-error a variable is refused
    void new SafeMessageError(key);
    // @ts-expect-error so is plain `string`
    void new SafeMessageError<string>("x");
    // @ts-expect-error and a text put together from a value
    void new SafeMessageError("Key " + key);
    expect(new SafeMessageError("Fixed.").message).toBe("Fixed.");
  });

  it("withholds a fixed text longer than 300 characters", () => {
    const long = new SafeMessageError(
      "This text is far too long for a log line. This text is far too long for a log line. This text is far too long for a log line. This text is far too long for a log line. This text is far too long for a log line. This text is far too long for a log line. This text is far too long for a log line. This text is far too long for a log line.",
    );

    expect(serializeError(long)).not.toHaveProperty("message");
  });
});

describe("serializeError", () => {
  it("keeps a digest that is a number or an identifier, nothing else", () => {
    const withDigest = (digest: unknown) =>
      serializeError(Object.assign(new Error(ADDRESS), { digest }));

    expect(withDigest("2866506665").digest).toBe("2866506665");
    expect(withDigest("DYNAMIC_SERVER_USAGE").digest).toBe(
      "DYNAMIC_SERVER_USAGE",
    );
    expect(
      withDigest(`NEXT_REDIRECT;replace;/${ADDRESS};307;`),
    ).not.toHaveProperty("digest");
    // Without an address: refused for the ";" and "/" alone.
    expect(
      withDigest("NEXT_REDIRECT;replace;/kinder/abc;307;"),
    ).not.toHaveProperty("digest");
    expect(withDigest("kinder/abc")).not.toHaveProperty("digest");
    expect(withDigest("a;b")).not.toHaveProperty("digest");
    expect(withDigest("x".repeat(41))).not.toHaveProperty("digest");
    expect(withDigest(2866506665)).not.toHaveProperty("digest");
    expect(
      errorText(Object.assign(new Error(ADDRESS), { digest: "42" })).split(
        "\n",
      )[0],
    ).toBe("Error digest 42");
  });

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
