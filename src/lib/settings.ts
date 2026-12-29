import "server-only";

import { z } from "zod";

import {
  settingDefinitions,
  type PublicSettings,
  type SettingDefinition,
  type SettingKey,
  type SettingValue,
} from "./settings-definitions";

// One store per process, shared across module copies and dev reloads.
// TypeScript doesn't know our custom field, so we declare it here.
const globalForSettings = globalThis as unknown as {
  settingsStore?: Map<string, unknown>;
};

/**
 * Validates the rows from the Setting table and loads them into the store.
 *
 * Goes through every key in settingDefinitions:
 * - value present: checked and converted with the key's schema
 * - value missing: the default for optional keys, an error for required ones
 * - invalid value: an error naming the key
 *
 * The new values are collected first and replace the store in one step, so
 * a failed load keeps the previous values.
 */
export function parseSettings(
  rows: { key: string; value: string }[],
): Map<string, unknown> {
  const map = new Map<string, string>(rows.map((r) => [r.key, r.value]));
  const next = new Map<string, unknown>();

  for (const [key, definition] of Object.entries(settingDefinitions) as [
    SettingKey,
    SettingDefinition,
  ][]) {
    const rawValue = map.get(key);

    if (rawValue === undefined) {
      if (definition.required) {
        throw new Error(`Pflichteinstellung fehlt: ${key}`);
      }
      next.set(key, definition.default);
    } else {
      const result = definition.schema.safeParse(rawValue);
      if (!result.success) {
        throw new Error(
          `Ungültiger Wert für ${key}: "${rawValue}"\n${z.prettifyError(result.error)}`,
        );
      }
      next.set(key, result.data);
    }
  }
  return next;
}

export function applySettings(rows: { key: string; value: string }[]) {
  replaceSettingsStore(parseSettings(rows));
}

export function replaceSettingsStore(map: Map<string, unknown>) {
  globalForSettings.settingsStore = map;
}

/** Returns the value of one setting. Throws if the settings were not loaded yet. */
export function setting<K extends SettingKey>(key: K): SettingValue<K> {
  const store = globalForSettings.settingsStore;
  if (!store) {
    throw new Error(
      `Einstellungen noch nicht geladen (gelesen: ${key}). ` +
        `SettingsFacade.load() muss vorher aufgerufen werden.`,
    );
  }
  return store.get(key) as SettingValue<K>;
}

/** Returns all settings marked as public, for the ConfigProvider. */
export function publicSettings(): PublicSettings {
  const store = globalForSettings.settingsStore;
  if (!store) {
    throw new Error("Einstellungen noch nicht geladen.");
  }
  return Object.fromEntries(
    Object.entries(settingDefinitions)
      .filter(([, definition]) => definition.public)
      .map(([key]) => [key, store.get(key)]),
  ) as PublicSettings;
}
