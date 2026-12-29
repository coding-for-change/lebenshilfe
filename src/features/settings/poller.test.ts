import { format } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SafeMessageError, serializeError } from "@/lib/safe-errors";
import { setting } from "@/lib/settings";
import type { SettingsSourceConfig } from "@/lib/settings-source";
import { loadTestSettings, TEST_SETTING_ROWS } from "../../../tests/settings";
import { pollSettings, startSettingsPoller } from "./poller";

// No database and no network: the poller gets a save function to spy on,
// fetch is replaced and the logger is a spy. tests/setup.ts loads the test
// settings before every test file.
const { warn, info } = vi.hoisted(() => ({ warn: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { warn, info } }));

const save = vi.fn<(rows: { key: string; value: string }[]) => Promise<void>>();

const KEY = "k".repeat(16) + "made-up-test-key-1234567890";
const CONFIG: SettingsSourceConfig = {
  url: "http://settings.example.test",
  instanceId: "example",
  key: KEY,
};

const OLD_NAME = "TEST-Lebenshilfe-XYZ";
const NEW_NAME = "Lebenshilfe Neu";

/** The test settings as the source sends them, one value replaced. */
function sourceValues(overrides: Record<string, unknown> = {}) {
  return {
    ...Object.fromEntries(TEST_SETTING_ROWS.map((r) => [r.key, r.value])),
    ...overrides,
  };
}

const fetchMock = vi.fn<typeof fetch>();

function answer(body: string, status = 200) {
  fetchMock.mockResolvedValue(
    new Response(body, {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

/** Everything the warn calls carry: the line, and the error's message and stack. */
function logged(): string {
  return warn.mock.calls
    .map((args) => {
      const err = (args[0] as { err?: unknown })?.err;
      const extra =
        err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : "";
      return `${format(...args)}\n${extra}`;
    })
    .join("\n");
}

/** The error the single warn call logged. */
function loggedError(): Error {
  expect(warn).toHaveBeenCalledOnce();
  const [fields, message] = warn.mock.calls[0];
  expect(message).toBe("Settings poll failed, keeping the current settings");
  return (fields as { err: Error }).err;
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  // No log line may ever carry the key.
  expect(logged()).not.toContain(KEY);
  expect(format(...info.mock.calls.flat())).not.toContain(KEY);
  vi.unstubAllGlobals();
  // Every test starts from the test settings: branding.name is OLD_NAME.
  loadTestSettings();
  fetchMock.mockReset();
  save.mockReset();
  warn.mockReset();
  info.mockReset();
});

describe("pollSettings", () => {
  it("writes the rows and makes the new values active on 200", async () => {
    answer(JSON.stringify(sourceValues({ "branding.name": NEW_NAME })));

    await pollSettings(CONFIG, save);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://settings.example.test/instances/example/settings");
    expect(init?.headers).toEqual({ Authorization: `Bearer ${KEY}` });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.redirect).toBe("error");

    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0][0]).toContainEqual({
      key: "branding.name",
      value: NEW_NAME,
    });
    expect(setting("branding.name")).toBe(NEW_NAME);
    expect(warn).not.toHaveBeenCalled();
  });

  it("stores numbers and booleans as text, the way the table holds them", async () => {
    answer(
      JSON.stringify(
        sourceValues({ "karte.zoom.standard": 12, "feature.beispiel": false }),
      ),
    );

    await pollSettings(CONFIG, save);

    const rows = save.mock.calls[0][0];
    expect(rows).toContainEqual({ key: "karte.zoom.standard", value: "12" });
    expect(rows).toContainEqual({ key: "feature.beispiel", value: "false" });
    expect(setting("karte.zoom.standard")).toBe(12);
    expect(setting("feature.beispiel")).toBe(false);
  });

  describe("keeps the current settings and logs why", () => {
    const REJECTED_KEY =
      "Settings source rejected the key: it is wrong, belongs to another instance, or the instance does not exist";
    const NOT_AN_OBJECT = "Settings source did not answer with an object";
    const WRONG_TYPE =
      "Settings source sent a value that is not text, a number or true/false";
    const FAILED_VALIDATION = "Settings from the source failed validation";
    const UNEXPECTED_STATUS =
      "Settings source answered with an unexpected status";

    // The poller's own errors: fixed texts, written to the log.
    const fixedCases: {
      name: string;
      arrange: () => void;
      reason: string;
      statusCode?: number;
    }[] = [
      { name: "401", arrange: () => answer("", 401), reason: REJECTED_KEY },
      {
        name: "500",
        arrange: () => answer("", 500),
        reason: "Settings source had an internal error",
      },
      {
        name: "404",
        arrange: () => answer("", 404),
        reason:
          "Settings source does not know this path; check SETTINGS_SOURCE_URL",
      },
      {
        name: "another status (503)",
        arrange: () => answer("", 503),
        reason: UNEXPECTED_STATUS,
        statusCode: 503,
      },
      {
        name: "a redirect status (302)",
        arrange: () => answer("", 302),
        reason: UNEXPECTED_STATUS,
        statusCode: 302,
      },
      {
        name: "no JSON",
        arrange: () => answer("<html>nope</html>"),
        reason: "Settings source did not answer with JSON",
      },
      {
        name: "an array",
        arrange: () => answer(JSON.stringify([sourceValues()])),
        reason: NOT_AN_OBJECT,
      },
      {
        name: "null",
        arrange: () => answer("null"),
        reason: NOT_AN_OBJECT,
      },
      {
        name: "a value of the wrong type (an object)",
        arrange: () =>
          answer(
            JSON.stringify(sourceValues({ "branding.name": { de: NEW_NAME } })),
          ),
        reason: WRONG_TYPE,
      },
      {
        name: "a value of the wrong type (null)",
        arrange: () =>
          answer(JSON.stringify(sourceValues({ "branding.name": null }))),
        reason: WRONG_TYPE,
      },
      {
        name: "a value its schema refuses",
        arrange: () =>
          answer(
            JSON.stringify(
              sourceValues({
                "branding.name": NEW_NAME,
                "support.email": "keine-mail",
              }),
            ),
          ),
        reason: FAILED_VALIDATION,
      },
      {
        name: "a required value missing",
        arrange: () => answer(JSON.stringify({ "branding.name": NEW_NAME })),
        reason: FAILED_VALIDATION,
      },
    ];

    it.each(fixedCases)(
      "on $name, with a fixed text",
      async ({ arrange, reason, statusCode }) => {
        arrange();

        await pollSettings(CONFIG, save);

        expect(save).not.toHaveBeenCalled();
        expect(setting("branding.name")).toBe(OLD_NAME);
        const error = loggedError();
        expect(error).toBeInstanceOf(SafeMessageError);
        expect(error.message).toBe(reason);
        expect((error as { statusCode?: number }).statusCode).toBe(statusCode);
      },
    );

    it("names neither the key nor the value of a refused setting", async () => {
      answer(JSON.stringify(sourceValues({ "support.email": "keine-mail" })));

      await pollSettings(CONFIG, save);

      const error = loggedError();
      const text = `${error.message}\n${JSON.stringify(serializeError(error))}`;
      expect(text).toContain(FAILED_VALIDATION);
      expect(text).not.toContain("support.email");
      expect(text).not.toContain("keine-mail");
    });

    it("puts the text of a 401 into the log line, as the server logger writes it", async () => {
      answer("", 401);

      await pollSettings(CONFIG, save);

      // serializeError is what the server logger writes for `err`
      // (src/lib/logger.ts): a SafeMessageError's text, no other message.
      expect(serializeError(loggedError())).toMatchObject({
        type: "Error",
        message: REJECTED_KEY,
      });
      expect(serializeError(new Error(REJECTED_KEY))).not.toHaveProperty(
        "message",
      );
    });

    it("puts the status of an unexpected answer into the log line", async () => {
      answer("", 503);

      await pollSettings(CONFIG, save);

      expect(serializeError(loggedError())).toMatchObject({
        message: UNEXPECTED_STATUS,
        statusCode: 503,
      });
    });

    // Errors that are not the poller's own stay as they are.
    it.each([
      {
        name: "a timeout",
        error: new DOMException(
          "The operation was aborted due to timeout",
          "TimeoutError",
        ),
      },
      {
        name: "a network error",
        error: new TypeError("fetch failed", {
          cause: Object.assign(new Error("connect ECONNREFUSED"), {
            code: "ECONNREFUSED",
          }),
        }),
      },
    ])("on $name, with the error itself", async ({ error }) => {
      fetchMock.mockRejectedValue(error);

      await pollSettings(CONFIG, save);

      expect(save).not.toHaveBeenCalled();
      expect(setting("branding.name")).toBe(OLD_NAME);
      expect(loggedError()).toBe(error);
    });

    it("when writing to the database fails", async () => {
      answer(JSON.stringify(sourceValues({ "branding.name": NEW_NAME })));
      save.mockRejectedValueOnce(new Error("database unreachable"));

      await pollSettings(CONFIG, save);

      expect(save).toHaveBeenCalledOnce();
      expect(setting("branding.name")).toBe(OLD_NAME);
      const error = loggedError();
      expect(error.message).toBe("database unreachable");
      expect(error).not.toBeInstanceOf(SafeMessageError);
    });
  });
});

describe("startSettingsPoller", () => {
  const flag = globalThis as unknown as { settingsPollerStarted?: boolean };

  beforeEach(() => {
    delete flag.settingsPollerStarted;
    vi.useFakeTimers();
    // A Response body can be read once: give every call its own.
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify(sourceValues())),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    delete flag.settingsPollerStarted;
  });

  it("polls first after a minute, then every minute", async () => {
    startSettingsPoller(CONFIG, save);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(59_999);
    expect(fetchMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps polling after a failed poll", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));

    startSettingsPoller(CONFIG, save);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(warn).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledOnce();
  });

  it("starts no second poller when called again", async () => {
    startSettingsPoller(CONFIG, save);
    startSettingsPoller(CONFIG, save);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
