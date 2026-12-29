import { afterEach, describe, expect, it } from "vitest";
import {
  applySettings,
  publicSettings,
  setting,
  parseSettings,
  replaceSettingsStore,
} from "./settings";
import { loadTestSettings, TEST_SETTING_ROWS } from "../../tests/settings";

/** The test settings with one value replaced. */
function withValue(key: string, value: string) {
  return TEST_SETTING_ROWS.map((row) =>
    row.key === key ? { key, value } : row,
  );
}

/** The test settings without one key. */
function without(key: string) {
  return TEST_SETTING_ROWS.filter((row) => row.key !== key);
}

// Every test starts from the test settings, even after one emptied the store.
afterEach(() => {
  loadTestSettings();
});

describe("applySettings", () => {
  it("takes over a valid text value", () => {
    applySettings(withValue("branding.name", "Lebenshilfe Beispiel"));

    expect(setting("branding.name")).toBe("Lebenshilfe Beispiel");
  });

  it("turns a number given as text into a number", () => {
    applySettings(withValue("karte.zoom.standard", "12"));

    expect(setting("karte.zoom.standard")).toBe(12);
  });

  it("uses the default when an optional value is missing", () => {
    applySettings(without("branding.dateikennung"));

    expect(setting("branding.dateikennung")).toBe("lebenshilfe");
  });

  it("throws an error when a required value is missing", () => {
    expect(() => applySettings(without("branding.vereinsname"))).toThrow(
      "Pflichteinstellung fehlt: branding.vereinsname",
    );
  });

  it("throws an error when a value does not pass its schema", () => {
    expect(() =>
      applySettings(withValue("support.email", "keine-mail")),
    ).toThrow("Ungültiger Wert für support.email");
  });

  it("keeps the previous values when loading fails", () => {
    applySettings(withValue("branding.name", "Lebenshilfe Vorher"));

    expect(() =>
      applySettings(withValue("support.email", "keine-mail")),
    ).toThrow();

    expect(setting("branding.name")).toBe("Lebenshilfe Vorher");
  });

  it("ignores keys that are not defined", () => {
    const rows = [...TEST_SETTING_ROWS, { key: "gibt.es.nicht", value: "x" }];

    expect(() => applySettings(rows)).not.toThrow();
  });
});

describe("parseSettings", () => {
  it("returns the converted values", () => {
    const parsed = parseSettings(withValue("karte.zoom.standard", "12"));

    expect(parsed.get("karte.zoom.standard")).toBe(12);
  });

  it("uses the default when an optional value is missing", () => {
    const parsed = parseSettings(without("branding.dateikennung"));

    expect(parsed.get("branding.dateikennung")).toBe("lebenshilfe");
  });

  it("does not change the active settings", () => {
    applySettings(withValue("branding.name", "Lebenshilfe Vorher"));

    parseSettings(withValue("branding.name", "Lebenshilfe Nachher"));

    expect(setting("branding.name")).toBe("Lebenshilfe Vorher");
  });

  it("throws an error when a required value is missing", () => {
    expect(() => parseSettings(without("branding.vereinsname"))).toThrow(
      "Pflichteinstellung fehlt: branding.vereinsname",
    );
  });

  it("throws an error when a value does not pass its schema", () => {
    expect(() =>
      parseSettings(withValue("support.email", "keine-mail")),
    ).toThrow("Ungültiger Wert für support.email");
  });

  it("leaves out keys that are not defined", () => {
    const rows = [...TEST_SETTING_ROWS, { key: "gibt.es.nicht", value: "x" }];

    expect(parseSettings(rows).has("gibt.es.nicht")).toBe(false);
  });
});

describe("replaceSettingsStore", () => {
  it("makes already parsed settings active", () => {
    const parsed = parseSettings(withValue("branding.name", "Lebenshilfe Neu"));

    replaceSettingsStore(parsed);

    expect(setting("branding.name")).toBe("Lebenshilfe Neu");
  });
});

describe("setting", () => {
  it("throws an error before the settings were loaded", () => {
    (
      globalThis as unknown as { settingsStore?: Map<string, unknown> }
    ).settingsStore = undefined;

    expect(() => setting("branding.name")).toThrow();
  });

  it("returns the value once the settings were loaded", () => {
    applySettings(TEST_SETTING_ROWS);

    expect(setting("branding.name")).toBe("TEST-Lebenshilfe-XYZ");
  });
});

describe("publicSettings", () => {
  it("contains the public settings with their values", () => {
    applySettings(TEST_SETTING_ROWS);

    const result = publicSettings();

    expect(result["branding.name"]).toBe("TEST-Lebenshilfe-XYZ");
    expect(result["support.email"]).toBe("test-support@example.org");
  });

  it("leaves out the settings that are not public", () => {
    applySettings(TEST_SETTING_ROWS);

    const keys = Object.keys(publicSettings());

    expect(keys).not.toContain("datenschutz.dsb");
    expect(keys).not.toContain("datenschutz.verantwortlicher.anschrift");
  });
});
