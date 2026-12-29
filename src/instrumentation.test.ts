import { format } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// On the production server, Next.js prints an unhandled request error itself
// ("⨯" and the error, next-server.js logError), and better-call one inside
// /api/auth ("# SERVER_ERROR: " and the error, router.mjs), both with
// console.error and past the server logger. register() guards the console
// when the server starts (src/lib/console-guard.ts): the error is printed
// with its name, code and frames, never its message or the fields that name
// the person.

const ADDRESS = "testperson@example.org";
const MESSAGE_WITHHELD = "[message withheld]";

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

// What reaches the terminal: Node formats the arguments like util.format.
function printed(spy: { mock: { calls: unknown[][] } }): string {
  return spy.mock.calls.map((args) => format(...args)).join("\n");
}

// register() also loads the instance settings from the database and starts
// polling the settings source; these tests have neither, and both are checked
// in "the settings at start" below.
const { loadSettings, startPolling } = vi.hoisted(() => ({
  loadSettings: vi.fn(async () => undefined),
  startPolling: vi.fn(),
}));
vi.mock("@/features/settings/facade", () => ({
  SettingsFacade: { load: loadSettings, startPolling },
}));

type Method = "error" | "warn" | "log" | "info" | "debug";
const METHODS: Method[] = ["error", "warn", "log", "info", "debug"];

describe("the console on the production server", () => {
  const original = {} as Record<Method, Console[Method]>;
  let spies: Record<Method, ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    for (const method of METHODS) original[method] = console[method];
    spies = {} as Record<Method, ReturnType<typeof vi.fn>>;
    for (const method of METHODS) {
      spies[method] = vi.fn();
      console[method] = spies[method] as unknown as Console[Method];
    }
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("NODE_ENV", "production");
  });
  afterEach(() => {
    for (const method of METHODS) {
      console[method] = original[method];
      delete (console as unknown as Record<symbol, unknown>)[
        Symbol.for("lebenshilfe.console-guard")
      ];
    }
    vi.unstubAllEnvs();
  });

  // Like Next.js: it calls register() once, when it is exported.
  async function startServer() {
    const instrumentation = (await import("@/instrumentation")) as {
      register?: () => unknown;
    };
    if (typeof instrumentation.register === "function") {
      await instrumentation.register();
    }
  }

  it("prints an unhandled error the way Next.js and better-call do without the address", async () => {
    await startServer();

    // next-server.js logError: Log.error(err), prefixedLog's "⨯" first.
    console.error(" ⨯", refusal());
    // better-call router.mjs: console.error(`# SERVER_ERROR: `, error)
    console.error("# SERVER_ERROR: ", refusal());
    // A digest error Next prints for a Server Component, with its message.
    const digest = Object.assign(new Error(`no user ${ADDRESS}`), {
      digest: "4185951212",
    });
    console.error(`Error: no user ${ADDRESS}`, digest);

    const output = printed(spies.error);
    expect(output).not.toContain("testperson");
    expect(output).not.toContain("example.org");
    expect(spies.error.mock.calls[0][0]).toBe(" ⨯");
    expect(spies.error.mock.calls[0][1]).toMatch(
      /^Error \[EENVELOPE\] SMTP 550\n\s+at /,
    );
    expect(spies.error.mock.calls[1][0]).toBe("# SERVER_ERROR: ");
    expect(spies.error.mock.calls[2][0]).toBe(`Error: ${MESSAGE_WITHHELD}`);
    // The digest the error page shows the user stays, to find this line.
    expect(spies.error.mock.calls[2][1]).toMatch(
      /^Error digest 4185951212\n\s+at /,
    );
  });

  it("guards warn, log, info and debug too", async () => {
    await startServer();

    console.warn("failed", refusal());
    console.log({ err: refusal() });
    console.info([refusal()]);
    console.debug(refusal());

    for (const method of ["warn", "log", "info", "debug"] as const) {
      expect(spies[method]).toHaveBeenCalledOnce();
      expect(printed(spies[method])).not.toContain("testperson");
    }
    expect(spies.log.mock.calls[0][0]).toMatchObject({
      err: { type: "Error", code: "EENVELOPE", responseCode: 550 },
    });
  });

  it("leaves the console alone in development and on the edge runtime", async () => {
    vi.stubEnv("NODE_ENV", "development");
    await startServer();
    console.error(" ⨯", refusal());
    expect(printed(spies.error)).toContain(ADDRESS);

    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await startServer();
    console.error(" ⨯", refusal());
    expect(spies.error.mock.calls[1][1]).toBeInstanceOf(Error);
  });
});

describe("the settings at start", () => {
  afterEach(() => {
    loadSettings.mockClear();
    startPolling.mockClear();
    vi.unstubAllEnvs();
  });

  async function register() {
    const { register } = await import("@/instrumentation");
    await register();
  }

  it("loads them on every Node.js server, in development too", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("NODE_ENV", "development");
    await register();
    expect(loadSettings).toHaveBeenCalledOnce();
  });

  it("starts polling the settings source after loading them", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    await register();
    expect(startPolling).toHaveBeenCalledOnce();
    expect(loadSettings.mock.invocationCallOrder[0]).toBeLessThan(
      startPolling.mock.invocationCallOrder[0],
    );
  });

  it("does not load them on the edge runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await register();
    expect(loadSettings).not.toHaveBeenCalled();
    expect(startPolling).not.toHaveBeenCalled();
  });

  it("lets a failed load stop the start, without polling", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    loadSettings.mockRejectedValueOnce(
      new Error("Pflichteinstellung fehlt: branding.name"),
    );
    await expect(register()).rejects.toThrow("branding.name");
    expect(startPolling).not.toHaveBeenCalled();
  });
});
