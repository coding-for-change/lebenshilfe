import { unstable_rethrow } from "next/navigation";
import { z, ZodError } from "zod";
import { UserError, type ActionResult } from "./action-result";
import { logger } from "./logger";

// Zod's built-in messages ("Invalid input", "Too small…") in German, for the
// validation errors that reach users through serverAction below.
z.config(z.locales.de());

/**
 * Shown when the database refuses a value longer than its column. Every input
 * schema keeps to its column (src/lib/text-limits.ts), so this only happens
 * where a limit is missing (#401).
 */
export const VALUE_TOO_LONG_ERROR = "Eine Eingabe ist zu lang.";

/**
 * Whether `error` is Prisma's "value too long for the column" (code P2000).
 * Read from the code, not with `instanceof`: in `next dev` the error can come
 * from another copy of the generated client (see children/services/absences.ts).
 */
function valueTooLongMeta(error: unknown): { meta: unknown } | null {
  if (typeof error !== "object" || error === null) return null;
  const { code, meta } = error as { code?: unknown; meta?: unknown };
  return code === "P2000" ? { meta } : null;
}

/**
 * Wraps a Server Action so it returns an ActionResult instead of throwing.
 *
 * - UserError → `{ ok: false, error }` with its message, for the user.
 * - ZodError → `{ ok: false, error }` with the first validation message.
 * - A value too long for its database column → `{ ok: false, error }` with
 *   a general message, logged with the column (never the value): a safety net
 *   for a limit missing from a schema.
 * - redirect()/notFound() (e.g. from requireAdmin) → rethrown, so Next.js
 *   still performs them.
 * - Anything else → rethrown unchanged. Next.js logs it and the client gets
 *   a generic error, which keeps database details and personal data out of
 *   the browser.
 *
 * Client code calls wrapped actions through runAction() (src/lib/run-action.ts).
 */
export function serverAction<Args extends unknown[], T>(
  action: (...args: Args) => Promise<T>,
): (...args: Args) => Promise<ActionResult<T>> {
  return async (...args: Args) => {
    try {
      return { ok: true, data: await action(...args) };
    } catch (error) {
      unstable_rethrow(error);
      if (error instanceof UserError) {
        return { ok: false, error: error.message };
      }
      if (error instanceof ZodError) {
        return {
          ok: false,
          error: error.issues[0]?.message ?? "Die Eingaben sind ungültig.",
        };
      }
      const tooLong = valueTooLongMeta(error);
      if (tooLong) {
        logger.error(
          tooLong,
          "[serverAction] a value was too long for its database column",
        );
        return { ok: false, error: VALUE_TOO_LONG_ERROR };
      }
      throw error;
    }
  };
}
