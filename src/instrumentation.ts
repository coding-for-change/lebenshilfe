import { guardConsole } from "@/lib/console-guard";
import { logger } from "@/lib/logger";

/**
 * Runs once when a server starts. On the production Node.js server it
 * guards the console (src/lib/console-guard.ts): Next.js prints every
 * unhandled request error with console.error after onRequestError below, and
 * better-call every unexpected error inside /api/auth, both with the error's
 * message and fields. The guard prints the error's name, code and frames
 * instead, like the server logger.
 *
 * Not in development, where the terminal keeps the full error for debugging
 * (seed data only), and not on the edge runtime.
 *
 * On every Node.js server, in development too, it then loads the instance
 * settings from the Setting table into memory (SettingsFacade.load(), read
 * with setting() from src/lib/settings.ts). A missing required setting or an
 * invalid value throws here with the key in the message, and the server does
 * not start.
 *
 * Then it starts polling the settings source (SettingsFacade.startPolling()),
 * if SETTINGS_SOURCE_URL, INSTANCE_ID and SETTINGS_SOURCE_KEY are set: the
 * settings are fetched right away and every minute, written to the Setting
 * table and made active without a restart. Without these variables, settings
 * changed in the table take effect only after a restart.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  if (process.env.NODE_ENV === "production") {
    guardConsole(console);
  }
  const { SettingsFacade } = await import("@/features/settings/facade");
  await SettingsFacade.load();
  SettingsFacade.startPolling();
}

export async function onRequestError(
  err: Error,
  request: unknown,
  context: unknown,
) {
  const rawUrl = (request as { url?: string })?.url;
  logger.error(
    {
      err,
      request: {
        method: (request as { method?: string })?.method,
        // path only — the query string may carry reset/invite tokens or ids
        path: rawUrl ? rawUrl.split("?")[0] : undefined,
      },
      context,
    },
    "Global Request Error",
  );
}
