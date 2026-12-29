import { afterEach, describe, expect, it, vi } from "vitest";
import { readSettingsSourceConfig } from "./settings-source";

const VALID_KEY = "a".repeat(64);

function setEnv(url?: string, instanceId?: string, key?: string) {
  vi.stubEnv("SETTINGS_SOURCE_URL", url ?? "");
  vi.stubEnv("INSTANCE_ID", instanceId ?? "");
  vi.stubEnv("SETTINGS_SOURCE_KEY", key ?? "");
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("readSettingsSourceConfig", () => {
  it("returns null when none of the variables is set", () => {
    setEnv();

    expect(readSettingsSourceConfig()).toBeNull();
  });

  it("treats blank values as not set", () => {
    setEnv("  ", "  ", "  ");

    expect(readSettingsSourceConfig()).toBeNull();
  });

  it("returns the config when all variables are valid", () => {
    setEnv(" http://localhost:8787 ", "test", VALID_KEY);

    expect(readSettingsSourceConfig()).toEqual({
      url: "http://localhost:8787",
      instanceId: "test",
      key: VALID_KEY,
    });
  });

  it("names the missing variables when only some are set", () => {
    setEnv("http://localhost:8787");

    expect(() => readSettingsSourceConfig()).toThrow(
      "Settings source: missing INSTANCE_ID, SETTINGS_SOURCE_KEY",
    );
  });

  it("rejects a URL without http or https", () => {
    setEnv("localhost:8787", "test", VALID_KEY);

    expect(() => readSettingsSourceConfig()).toThrow("SETTINGS_SOURCE_URL");
  });

  it("rejects an instance id with other characters", () => {
    setEnv("http://localhost:8787", "Test Instanz", VALID_KEY);

    expect(() => readSettingsSourceConfig()).toThrow("INSTANCE_ID");
  });

  it("rejects a short key without putting it into the message", () => {
    const shortKey = "geheim-und-zu-kurz";
    setEnv("http://localhost:8787", "test", shortKey);

    expect(() => readSettingsSourceConfig()).toThrow("SETTINGS_SOURCE_KEY");
    expect(() => readSettingsSourceConfig()).not.toThrow(shortKey);
  });
});
