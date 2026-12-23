import { Console } from "node:console";
import { Writable } from "node:stream";
import { inspect } from "node:util";
import { describe, expect, it, vi } from "vitest";
import {
  MESSAGE_WITHHELD,
  guardConsole,
  safeConsoleArgs,
} from "@/lib/console-guard";
import { SafeMessageError, serializeError } from "@/lib/safe-errors";

// The console guard prints an error with its name, code and frames, never its
// message or the fields that name the person. src/instrumentation.test.ts
// covers when the server turns it on.

const ADDRESS = "testperson@example.org";

// nodemailer's refusal of a recipient: the address is in the message and in
// its own fields.
function refusal() {
  return Object.assign(
    new Error(`Can't send mail - all recipients were rejected: <${ADDRESS}>`),
    {
      code: "EENVELOPE",
      response: `550 5.1.1 <${ADDRESS}>: Recipient address rejected`,
      responseCode: 550,
      rejected: [ADDRESS],
    },
  );
}

type Method = "error" | "warn" | "log" | "info" | "debug";
const METHODS: Method[] = ["error", "warn", "log", "info", "debug"];

// A console of its own, whose methods only record what they were given.
function fakeConsole() {
  const fake = {} as Console;
  const spies = {} as Record<Method, ReturnType<typeof vi.fn>>;
  for (const method of METHODS) {
    spies[method] = vi.fn();
    fake[method] = spies[method] as unknown as Console[Method];
  }
  return { fake, spies };
}

describe("guardConsole", () => {
  it("wraps once, also when it is called twice, and keeps text without an error as it is", () => {
    const { fake, spies } = fakeConsole();
    guardConsole(fake);
    const wrapped = fake.error;
    guardConsole(fake);

    expect(fake.error).toBe(wrapped);
    fake.warn("Listening on port %d", 3000);
    expect(spies.warn).toHaveBeenCalledWith("Listening on port %d", 3000);
  });

  it("passes an error on as its text, and keeps the console as this", () => {
    const { fake, spies } = fakeConsole();
    guardConsole(fake);

    fake.error("failed: %s", refusal());

    expect(spies.error).toHaveBeenCalledWith(
      "failed: %s",
      expect.stringMatching(/^Error \[EENVELOPE\] SMTP 550\n\s+at /),
    );
    expect(spies.error.mock.contexts[0]).toBe(fake);
    expect(inspect(spies.error.mock.calls)).not.toContain("testperson");
  });

  it("wraps console.assert and keeps it silent when its condition holds", () => {
    const { fake } = fakeConsole();
    const assert = vi.fn();
    fake.assert = assert as unknown as Console["assert"];
    guardConsole(fake);

    fake.assert(true, refusal());
    fake.assert(false, "failed", refusal());

    expect(assert.mock.calls).toEqual([
      [true],
      [
        false,
        "failed",
        expect.stringMatching(/^Error \[EENVELOPE\] SMTP 550\n/),
      ],
    ]);
  });
});

describe("a guarded Node.js console", () => {
  // A real console writing into a buffer: every method formats as Node does
  // on the server, also those that format their arguments themselves.
  // Unguarded, it shows what Node itself prints, in this Node version's
  // format.
  function nodeConsole(guarded = true) {
    let output = "";
    const sink = new Writable({
      write(chunk, _encoding, done) {
        output += String(chunk);
        done();
      },
    });
    const node = new Console({ stdout: sink, stderr: sink });
    if (guarded) guardConsole(node);
    return { node, output: () => output };
  }

  class Holder {
    constructor(readonly inner: unknown) {}
  }

  it("prints no address through any method, also from a Map, a Set or a class instance", () => {
    const { node, output } = nodeConsole();

    node.error(refusal());
    node.log({ m: new Map([["k", refusal()]]) });
    node.log(new Set([refusal()]));
    node.info(new Holder(refusal()));
    node.debug([new Holder({ deeper: new Map([[refusal(), "key"]]) })]);
    node.trace(refusal());
    node.dir(refusal());
    node.dir({ inner: new Holder(refusal()) }, { depth: 5 });
    node.dirxml(refusal());
    node.table([{ e: refusal() }]);
    node.table(refusal());
    node.assert(false, refusal());
    node.group(refusal());
    node.groupEnd();
    node.time("t");
    node.timeLog("t", refusal());

    expect(output()).not.toContain("testperson");
    expect(output()).not.toContain("example.org");
    expect(output()).toContain("EENVELOPE");
    expect(output()).toContain("Assertion failed");
    expect(output()).toContain("Trace: Error [EENVELOPE]");
  });

  it("prints a symbol key, a field set on a Map, and a value printed with %j with the error in its safe form", () => {
    const note = Symbol("note");
    const errors = [refusal(), refusal(), refusal()];
    // %j prints what toJSON returns, which util.inspect never shows.
    const writesItself = { toJSON: () => ({ inner: errors[2] }) };
    const print = (node: Console, [inKey, inMap]: unknown[], json: unknown) => {
      node.log({ [note]: inKey });
      node.log(Object.assign(new Map([["k", 1]]), { extra: inMap }));
      node.log("entry %j and %o", { e: json }, { e: writesItself });
      node.assert(false, "%j", [json]);
    };
    const guarded = nodeConsole();
    // What Node prints without the guard when each error is already in its
    // safe form.
    const expected = nodeConsole(false);
    const safe = errors.map((error) => serializeError(error));

    print(guarded.node, errors, writesItself);
    print(expected.node, safe, { inner: safe[2] });

    expect(guarded.output()).not.toContain("testperson");
    expect(guarded.output()).toContain("EENVELOPE");
    expect(guarded.output()).toBe(expected.output());
  });

  it("keeps console.assert silent when its condition holds", () => {
    const { node, output } = nodeConsole();

    node.assert(true, refusal());
    node.assert(1 === 1);

    expect(output()).toBe("");
  });

  it("prints the fixed text of a SafeMessageError, also where text repeats it", () => {
    const { node, output } = nodeConsole();
    const missing = new SafeMessageError("S3_BUCKET is not set.");

    node.error("Error: S3_BUCKET is not set.", missing);

    expect(output()).toMatch(
      /^Error: S3_BUCKET is not set\. Error \(SafeMessageError\): S3_BUCKET is not set\.\n\s+at /,
    );
  });
});

describe("safeConsoleArgs", () => {
  it("withholds the messages of the error and its causes wherever text repeats them", () => {
    const cause = new Error(`lookup of ${ADDRESS} failed`);
    const error = new Error(`sign-in for ${ADDRESS}`, { cause });

    const args = safeConsoleArgs([
      `Error: sign-in for ${ADDRESS}`,
      `caused by lookup of ${ADDRESS} failed`,
      error,
    ]);

    expect(args[0]).toBe(`Error: ${MESSAGE_WITHHELD}`);
    expect(args[1]).toBe(`caused by ${MESSAGE_WITHHELD}`);
    expect(args[2]).toMatch(/^Error\n(\s+at .*\n)+ {2}caused by Error$/);
  });

  it("keeps a short message in text, and text without an error, as it is", () => {
    expect(safeConsoleArgs(["a b c", new Error("b")])[0]).toBe("a b c");
    expect(safeConsoleArgs([`hello ${ADDRESS}`])).toEqual([`hello ${ADDRESS}`]);
  });

  it("prints an error from another realm or a thrown object with a stack as an error", () => {
    const foreign = {
      name: "TypeError",
      message: ADDRESS,
      stack: `TypeError: ${ADDRESS}\n    at run (file.js:1:2)`,
    };

    const [text] = safeConsoleArgs([foreign]);

    expect(text).toBe("TypeError\n    at run (file.js:1:2)");
  });

  it("never throws, also for an error whose fields cannot be read", () => {
    const unreadable = new Proxy(new Error(ADDRESS), {
      get() {
        throw new Error("no access");
      },
    });

    const args = safeConsoleArgs(["failed", unreadable]);

    expect(inspect(args)).not.toContain("testperson");
    expect(args[1]).toBe("unreadable");
  });
});
