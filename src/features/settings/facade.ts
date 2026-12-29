import "server-only";
import { applySettings } from "@/lib/settings";
import { listSettings, replaceSettings } from "./services";
import { pollSettings, startSettingsPoller } from "./poller";
import { readSettingsSourceConfig } from "@/lib/settings-source";
import { logger } from "@/lib/logger";

/**
 * Rules for the instance-specific settings.
 *
 * start() runs once at server start (src/instrumentation.ts). With a settings
 * source configured (src/lib/settings-source.ts), it first fetches the
 * settings once and saves them, so that a new instance with an empty Setting
 * table can start. A failed fetch is logged and the start goes on. Then it
 * always loads the settings from the table (load()), and only after that
 * starts the poller, which fetches again every minute. Without a settings
 * source it only loads. +
 *
 * load() reads all rows from the Setting table and hands them to
 * applySettings(), which validates them against settingDefinitions and fills
 * the in-memory store that setting() reads from.
 *
 * saveSettings() replaces the rows of the Setting table; the poller calls it
 * with the rows of a valid answer.
 */
export const SettingsFacade = {
  async load() {
    const rows = await listSettings();
    applySettings(rows);
  },

  async start() {
    const config = readSettingsSourceConfig();
    const save = (rows: { key: string; value: string }[]) =>
      SettingsFacade.saveSettings(rows);

    if (config === null) {
      logger.info("Settings source not configured, polling disabled");
    } else {
      // The first fetch, before the first load: fills an empty table.
      await pollSettings(config, save);
    }

    await SettingsFacade.load();

    if (config !== null) {
      startSettingsPoller(config, save);
    }
  },

  saveSettings(rows: { key: string; value: string }[]) {
    return replaceSettings(rows);
  },
};
