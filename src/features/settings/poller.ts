import "server-only";
import { logger } from "@/lib/logger";
import { parseSettings, replaceSettingsStore } from "@/lib/settings";
import type { SettingsSourceConfig } from "@/lib/settings-source";
/**
 * Fetches the settings once from the settings source, checks them, writes them to the
 * database and then makes them active. Any error is logged and the current settings stay.
 */
export async function pollSettings(
  config: SettingsSourceConfig,
  save: (rows: { key: string; value: string }[]) => Promise<void>,
) {
  try {
    const res = await fetch(
      `${config.url}/instances/${config.instanceId}/settings`,
      {
        headers: { Authorization: `Bearer ${config.key}` },
        signal: AbortSignal.timeout(10_000),
      },
    );

    if (res.status === 401) {
      throw new Error(
        "Settings source rejected the key: it is wrong, belongs to another instance, " +
          "or the instance does not exist",
      );
    } else if (res.status === 500) {
      throw new Error("Settings source had an internal error");
    } else if (res.status === 404) {
      throw new Error(
        "Settings source does not know this path; check SETTINGS_SOURCE_URL",
      );
    } else if (!res.ok) {
      throw new Error(
        `Settings source answered with unexpected status ${res.status}`,
      );
    }

    let data: unknown;
    try {
      data = await res.json();
    } catch {
      throw new Error("Settings source did not answer with JSON");
    }
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      throw new Error("Settings source did not answer with an object");
    }

    const rows = Object.entries(data).map(([key, value]) => {
      const type = typeof value;
      if (type !== "string" && type !== "number" && type !== "boolean") {
        throw new Error(`Settings source sent a ${type} for ${key}`);
      }
      return { key, value: String(value) };
    });

    const map = parseSettings(rows);
    await save(rows);
    replaceSettingsStore(map);
  } catch (error) {
    logger.warn(
      { err: error },
      "Settings poll failed, keeping the current settings",
    );
  }
}

/**
 * Starts polling once per server process: right away, then every minute.
 * The next poll is planned only after the previous one has finished, so two polls never overlap.
 */
export function startSettingsPoller(
  config: SettingsSourceConfig,
  save: (rows: { key: string; value: string }[]) => Promise<void>,
) {
  const globalForPoller = globalThis as unknown as {
    settingsPollerStarted?: boolean;
  };

  if (globalForPoller.settingsPollerStarted) {
    return;
  }
  globalForPoller.settingsPollerStarted = true;

  const tick = async () => {
    await pollSettings(config, save);
    setTimeout(tick, 60_000).unref();
  };
  void tick();
}
