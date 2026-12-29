import "server-only";
import { z } from "zod";

/** Where and as which instance the poller fetches its settings. */
export type SettingsSourceConfig = {
  url: string;
  instanceId: string;
  key: string;
};

const MIN_KEY_LENGTH = 32;

const INSTANCE_ID_PATTERN = /^[a-z0-9-]+$/;

/**
 * Reads the settings source from the environment, once at startup (register()).
 * Returns null when none of the three variables is set: polling is off. Throws when only
 * some are set or one is malformed.
 */
export function readSettingsSourceConfig(): SettingsSourceConfig | null {
  const url = process.env.SETTINGS_SOURCE_URL?.trim() || undefined;
  const instanceId = process.env.INSTANCE_ID?.trim() || undefined;
  const key = process.env.SETTINGS_SOURCE_KEY?.trim() || undefined;

  const missing = [
    url === undefined && "SETTINGS_SOURCE_URL",
    instanceId === undefined && "INSTANCE_ID",
    key === undefined && "SETTINGS_SOURCE_KEY",
  ].filter((name) => name !== false);

  if (missing.length === 3) return null;
  if (url === undefined || instanceId === undefined || key === undefined) {
    throw new Error(`Settings source: missing ${missing.join(", ")}`);
  }

  if (!z.url({ protocol: /^https?$/ }).safeParse(url).success) {
    throw new Error(
      "Settings source: SETTINGS_SOURCE_URL is not an http(s) URL",
    );
  }
  if (!INSTANCE_ID_PATTERN.test(instanceId)) {
    throw new Error(
      "Settings source: INSTANCE_ID may only contain lowercase letters, digits and hyphens",
    );
  }
  if (key.length < MIN_KEY_LENGTH) {
    throw new Error(
      `Settings source: SETTINGS_SOURCE_KEY must be at least ${MIN_KEY_LENGTH} characters`,
    );
  }

  return { url, instanceId, key };
}
