import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setting } from "@/lib/settings";
import { loadTestSettings, TEST_SETTING_ROWS } from "../../../tests/settings";
import { SettingsFacade } from "./facade";

// No database and no network: the services and the logger are spies, fetch is
// replaced. pollSettings is the real one, wrapped in a spy; the poller's
// timer (startSettingsPoller) is a spy. readSettingsSourceConfig() is the
// real one, fed by the environment.
const { listSettings, replaceSettings, startSettingsPoller, info, warn } =
  vi.hoisted(() => ({
    listSettings: vi.fn(),
    replaceSettings: vi.fn(async () => {}),
    startSettingsPoller: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }));
vi.mock("./services", () => ({ listSettings, replaceSettings }));
vi.mock("./poller", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./poller")>();
  return { pollSettings: vi.fn(actual.pollSettings), startSettingsPoller };
});
vi.mock("@/lib/logger", () => ({ logger: { info, warn } }));

const { pollSettings } = vi.mocked(await import("./poller"));

const KEY = "made-up-test-key-".padEnd(48, "x");
const CONFIG = {
  url: "http://settings.example.test",
  instanceId: "example",
  key: KEY,
};
const fetchMock = vi.fn<typeof fetch>();

/** The settings source as configured for an instance. */
function configureSource() {
  vi.stubEnv("SETTINGS_SOURCE_URL", CONFIG.url);
  vi.stubEnv("INSTANCE_ID", CONFIG.instanceId);
  vi.stubEnv("SETTINGS_SOURCE_KEY", KEY);
}

/** The source answers with the test settings, branding.name replaced. */
function sourceAnswers(name: string) {
  const values = Object.fromEntries(
    TEST_SETTING_ROWS.map((r) => [r.key, r.value]),
  );
  fetchMock.mockImplementation(
    async () =>
      new Response(JSON.stringify({ ...values, "branding.name": name })),
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("SETTINGS_SOURCE_URL", "");
  vi.stubEnv("INSTANCE_ID", "");
  vi.stubEnv("SETTINGS_SOURCE_KEY", "");
  listSettings.mockResolvedValue(TEST_SETTING_ROWS);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchMock.mockReset();
  listSettings.mockReset();
  pollSettings.mockClear();
  startSettingsPoller.mockReset();
  replaceSettings.mockClear();
  info.mockReset();
  warn.mockReset();
  loadTestSettings();
});

describe("SettingsFacade.start", () => {
  it("only loads the settings when no settings source is set, and says so", async () => {
    await SettingsFacade.start();

    expect(info).toHaveBeenCalledWith(
      "Settings source not configured, polling disabled",
    );
    expect(pollSettings).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(listSettings).toHaveBeenCalledOnce();
    expect(startSettingsPoller).not.toHaveBeenCalled();
  });

  it("fetches once, then loads, then starts the poller, with a save through saveSettings", async () => {
    configureSource();
    sourceAnswers("Lebenshilfe Neu");
    const saveSettings = vi.spyOn(SettingsFacade, "saveSettings");

    await SettingsFacade.start();

    expect(pollSettings).toHaveBeenCalledOnce();
    expect(listSettings).toHaveBeenCalledOnce();
    expect(startSettingsPoller).toHaveBeenCalledOnce();
    expect(pollSettings.mock.invocationCallOrder[0]).toBeLessThan(
      listSettings.mock.invocationCallOrder[0],
    );
    expect(listSettings.mock.invocationCallOrder[0]).toBeLessThan(
      startSettingsPoller.mock.invocationCallOrder[0],
    );

    const [pollConfig, pollSave] = pollSettings.mock.calls[0];
    const [pollerConfig, pollerSave] = startSettingsPoller.mock.calls[0] as [
      unknown,
      unknown,
    ];
    expect(pollConfig).toEqual(CONFIG);
    expect(pollerConfig).toEqual(CONFIG);
    expect(pollerSave).toBe(pollSave);

    // The first fetch went through saveSettings into the table.
    expect(saveSettings).toHaveBeenCalledOnce();
    expect(replaceSettings).toHaveBeenCalledOnce();
    expect(info).not.toHaveBeenCalled();
  });

  it("loads the settings from the table after the first fetch", async () => {
    configureSource();
    sourceAnswers("Aus der Quelle");
    listSettings.mockResolvedValue(
      TEST_SETTING_ROWS.map((row) =>
        row.key === "branding.name"
          ? { ...row, value: "Aus der Tabelle" }
          : row,
      ),
    );

    await SettingsFacade.start();

    expect(setting("branding.name")).toBe("Aus der Tabelle");
  });

  it("still loads and starts the poller when the first fetch fails", async () => {
    configureSource();
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));

    await SettingsFacade.start();

    expect(warn).toHaveBeenCalledOnce();
    expect(replaceSettings).not.toHaveBeenCalled();
    expect(listSettings).toHaveBeenCalledOnce();
    expect(startSettingsPoller).toHaveBeenCalledOnce();
  });

  it("throws, without a poller, when the first fetch fails and the table is empty", async () => {
    configureSource();
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    listSettings.mockResolvedValue([]);

    await expect(SettingsFacade.start()).rejects.toThrow(
      "Pflichteinstellung fehlt",
    );
    expect(startSettingsPoller).not.toHaveBeenCalled();
  });

  it("throws, without fetching or loading, when the settings source is set only in part", async () => {
    vi.stubEnv("SETTINGS_SOURCE_URL", CONFIG.url);

    await expect(SettingsFacade.start()).rejects.toThrow(
      "Settings source: missing INSTANCE_ID, SETTINGS_SOURCE_KEY",
    );
    expect(pollSettings).not.toHaveBeenCalled();
    expect(listSettings).not.toHaveBeenCalled();
    expect(startSettingsPoller).not.toHaveBeenCalled();
  });
});
