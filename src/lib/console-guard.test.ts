import { inspect } from "node:util";
import { describe, expect, it, vi } from "vitest";
import {
  MESSAGE_WITHHELD,
  guardConsole,
  safeConsoleArgs,
} from "@/lib/console-guard";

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
