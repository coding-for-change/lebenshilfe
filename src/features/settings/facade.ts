import "server-only";
import { applySettings } from "@/lib/settings";
import { listSettings, replaceSettings } from "./services";
import { startSettingsPoller } from "./poller";
import { readSettingsSourceConfig } from "@/lib/settings-source";
import { logger } from "@/lib/logger";

/**
 * Rules for the instance-specific settings.
 *
 * load() reads all rows from the Setting table and hands them to
 * applySettings(), which validates them against settingDefinitions and fills
 * the in-memory store that setting() reads from. Called once at server start
 * in src/instrumentation.ts.
 */
export const SettingsFacade = {
  async load() {
    const rows = await listSettings();
    applySettings(rows);
  },

  startPolling() {
    const config = readSettingsSourceConfig();
    if (config === null) {
      logger.info("Settings source not configured, polling disabled");
      return;
    }
    startSettingsPoller(config, (rows) => SettingsFacade.saveSettings(rows));
  },

  saveSettings(rows: { key: string; value: string }[]) {
    return replaceSettings(rows);
  },
};
