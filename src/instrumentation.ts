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
 * On every Node.js server, in development too, it then starts the instance
 * settings (SettingsFacade.start(), read with setting() from
 * src/lib/settings.ts):
 * - If SETTINGS_SOURCE_URL, INSTANCE_ID and SETTINGS_SOURCE_KEY are set, it
 *   first fetches the settings from the settings source and writes them to
 *   the Setting table. If the source can't be reached, the start goes on with
 *   the table as it is.
 * - It then loads the settings from the Setting table into memory.
 * - With the settings source set, it then fetches them again every minute,
 *   writes them to the table and makes them active without a restart.
 *   Without these variables, settings changed in the table take effect only
 *   after a restart.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  if (process.env.NODE_ENV === "production") {
    guardConsole(console);
  }
  const { SettingsFacade } = await import("@/features/settings/facade");
  await SettingsFacade.start();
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
