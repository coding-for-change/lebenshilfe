import "server-only";
import { logger } from "@/lib/logger";
import { SafeMessageError } from "@/lib/safe-errors";
import { parseSettings, replaceSettingsStore } from "@/lib/settings";
import type { SettingsSourceConfig } from "@/lib/settings-source";

/**
 * Fetches the settings once from the settings source, checks them, writes them to the
 * database and then makes them active. Any error is logged and the current settings stay.
 *
 * Its own errors are SafeMessageErrors with fixed texts, so the log line says why a poll
 * failed (the server logger withholds every other error's message). No text names a key
 * or a value; an unexpected status goes into the error's statusCode.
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
        // A redirect is refused, never followed with the key in its header.
        redirect: "error",
      },
    );

    if (res.status === 401) {
      throw new SafeMessageError(
        "Settings source rejected the key: it is wrong, belongs to another instance, or the instance does not exist",
      );
    } else if (res.status === 500) {
      throw new SafeMessageError("Settings source had an internal error");
    } else if (res.status === 404) {
      throw new SafeMessageError(
        "Settings source does not know this path; check SETTINGS_SOURCE_URL",
      );
    } else if (!res.ok) {
      throw Object.assign(
        new SafeMessageError(
          "Settings source answered with an unexpected status",
        ),
        { statusCode: res.status },
      );
    }

    let data: unknown;
    try {
      data = await res.json();
    } catch {
      throw new SafeMessageError("Settings source did not answer with JSON");
    }
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      throw new SafeMessageError(
        "Settings source did not answer with an object",
      );
    }

    const rows = Object.entries(data).map(([key, value]) => {
      const type = typeof value;
      if (type !== "string" && type !== "number" && type !== "boolean") {
        throw new SafeMessageError(
          "Settings source sent a value that is not text, a number or true/false",
        );
      }
      return { key, value: String(value) };
    });

    let map: Map<string, unknown>;
    try {
      map = parseSettings(rows);
    } catch {
      // Its message quotes the raw value: never logged.
      throw new SafeMessageError("Settings from the source failed validation");
    }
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
 * Starts polling once per server process: the first poll a minute from now, then every
 * minute. The next poll is planned only after the previous one has finished, so two
 * polls never overlap.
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
  setTimeout(tick, 60_000).unref();
}
