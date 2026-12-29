import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsFacade } from "./facade";

// No database and no poller: the services, the poller and the logger are
// spies. readSettingsSourceConfig() is the real one, fed by the environment.
const { listSettings, replaceSettings, startSettingsPoller, info } = vi.hoisted(
  () => ({
    listSettings: vi.fn(),
    replaceSettings: vi.fn(async () => {}),
    startSettingsPoller: vi.fn(),
    info: vi.fn(),
  }),
);
vi.mock("./services", () => ({ listSettings, replaceSettings }));
vi.mock("./poller", () => ({ startSettingsPoller }));
vi.mock("@/lib/logger", () => ({ logger: { info, warn: vi.fn() } }));

const KEY = "made-up-test-key-".padEnd(48, "x");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  startSettingsPoller.mockReset();
  replaceSettings.mockClear();
  info.mockReset();
});

describe("SettingsFacade.startPolling", () => {
  it("starts no poller and says so when the settings source is not set", () => {
    vi.stubEnv("SETTINGS_SOURCE_URL", "");
    vi.stubEnv("INSTANCE_ID", "");
    vi.stubEnv("SETTINGS_SOURCE_KEY", "");

    SettingsFacade.startPolling();

    expect(startSettingsPoller).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(
      "Settings source not configured, polling disabled",
    );
  });

  it("starts the poller with the source and a save that goes through saveSettings", async () => {
    vi.stubEnv("SETTINGS_SOURCE_URL", "http://settings.example.test");
    vi.stubEnv("INSTANCE_ID", "example");
    vi.stubEnv("SETTINGS_SOURCE_KEY", KEY);
    const saveSettings = vi.spyOn(SettingsFacade, "saveSettings");

    SettingsFacade.startPolling();

    expect(startSettingsPoller).toHaveBeenCalledOnce();
    const [config, save] = startSettingsPoller.mock.calls[0] as [
      unknown,
      (rows: { key: string; value: string }[]) => Promise<void>,
    ];
    expect(config).toEqual({
      url: "http://settings.example.test",
      instanceId: "example",
      key: KEY,
    });
    expect(info).not.toHaveBeenCalled();

    const rows = [{ key: "branding.name", value: "Lebenshilfe Neu" }];
    await save(rows);

    expect(saveSettings).toHaveBeenCalledWith(rows);
    expect(replaceSettings).toHaveBeenCalledWith(rows);
  });
});
