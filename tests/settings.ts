import testValues from "../scripts/seed-test.json";
import { applySettings } from "@/lib/settings";

// The instance settings for tests: the made-up values of
// scripts/seed-test.json, as rows of the Setting table (every value as text,
// the way scripts/seed.ts stores it).
export const TEST_SETTING_ROWS = Object.entries(testValues).map(
  ([key, value]) => ({ key, value: String(value) }),
);

/**
 * Loads the test settings into the in-memory store that setting() and
 * publicSettings() read (src/lib/settings.ts). tests/setup.ts calls it before
 * every test file, as the server does at start (src/instrumentation.ts).
 */
export function loadTestSettings() {
  applySettings(TEST_SETTING_ROWS);
}
