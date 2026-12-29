import { format } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
    const cases: {
      name: string;
      arrange: () => void;
      reason: string | RegExp;
    }[] = [
      {
        name: "401",
        arrange: () => answer("", 401),
        reason: "Settings source rejected the key",
      },
      {
        name: "500",
        arrange: () => answer("", 500),
        reason: "Settings source had an internal error",
      },
      {
        name: "404",
        arrange: () => answer("", 404),
        reason: "Settings source does not know this path",
      },
      {
        name: "another status (503)",
        arrange: () => answer("", 503),
        reason: "unexpected status 503",
      },
      {
        name: "a redirect status (302)",
        arrange: () => answer("", 302),
        reason: "unexpected status 302",
      },
      {
        name: "a timeout",
        arrange: () =>
          fetchMock.mockRejectedValue(
            new DOMException(
              "The operation was aborted due to timeout",
              "TimeoutError",
            ),
          ),
        reason: "aborted due to timeout",
      },
      {
        name: "a network error",
        arrange: () =>
          fetchMock.mockRejectedValue(
            new TypeError("fetch failed", {
              cause: Object.assign(new Error("connect ECONNREFUSED"), {
                code: "ECONNREFUSED",
              }),
            }),
          ),
        reason: "fetch failed",
      },
      {
        name: "no JSON",
        arrange: () => answer("<html>nope</html>"),
        reason: "Settings source did not answer with JSON",
      },
      {
        name: "an array",
        arrange: () => answer(JSON.stringify([sourceValues()])),
        reason: "Settings source did not answer with an object",
      },
      {
        name: "null",
        arrange: () => answer("null"),
        reason: "Settings source did not answer with an object",
      },
      {
        name: "a value of the wrong type (an object)",
        arrange: () =>
          answer(
            JSON.stringify(sourceValues({ "branding.name": { de: NEW_NAME } })),
          ),
        reason: "Settings source sent a object for branding.name",
      },
      {
        name: "a value of the wrong type (null)",
        arrange: () =>
          answer(JSON.stringify(sourceValues({ "branding.name": null }))),
        reason: "Settings source sent a object for branding.name",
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
        reason: "Ungültiger Wert für support.email",
      },
      {
        name: "a required value missing",
        arrange: () => answer(JSON.stringify({ "branding.name": NEW_NAME })),
        reason: "Pflichteinstellung fehlt",
      },
    ];

    it.each(cases)("on $name", async ({ arrange, reason }) => {
      arrange();

      await pollSettings(CONFIG, save);

      expect(save).not.toHaveBeenCalled();
      expect(setting("branding.name")).toBe(OLD_NAME);
      expect(loggedError().message).toMatch(reason);
    });

    it("when writing to the database fails", async () => {
      answer(JSON.stringify(sourceValues({ "branding.name": NEW_NAME })));
      save.mockRejectedValueOnce(new Error("database unreachable"));

      await pollSettings(CONFIG, save);

      expect(save).toHaveBeenCalledOnce();
      expect(setting("branding.name")).toBe(OLD_NAME);
      expect(loggedError().message).toBe("database unreachable");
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

  it("polls right away, then again after a minute", async () => {
    startSettingsPoller(CONFIG, save);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(59_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("keeps polling after a failed poll", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));

    startSettingsPoller(CONFIG, save);
    await vi.advanceTimersByTimeAsync(0);
    expect(warn).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledOnce();
  });

  it("starts no second poller when called again", async () => {
    startSettingsPoller(CONFIG, save);
    startSettingsPoller(CONFIG, save);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
