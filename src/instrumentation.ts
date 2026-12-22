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
 */
export function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NODE_ENV === "production"
  ) {
    guardConsole(console);
  }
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
