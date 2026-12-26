import "server-only";
import { applySettings } from "@/lib/settings";
import { listSettings } from "./services";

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
};
