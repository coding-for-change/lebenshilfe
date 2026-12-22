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
 * Where a value was too long, when `error` is Prisma's "value too long for
 * the column" (code P2000): the model and the column, as Prisma 7 names them
 * (tests/db/prisma-errors.test.ts), and nothing else of the error. Read from
 * the code, not with `instanceof`: in `next dev` the error can come from
 * another copy of the generated client (see children/services/absences.ts).
 */
function valueTooLong(
  error: unknown,
): { modelName: string | null; column: string | null } | null {
  if (typeof error !== "object" || error === null) return null;
  const { code, meta } = error as {
    code?: unknown;
    meta?: {
      modelName?: unknown;
      driverAdapterError?: { cause?: { column?: unknown } };
    };
  };
  if (code !== "P2000") return null;
  return {
    modelName: textOrNull(meta?.modelName),
    column: textOrNull(meta?.driverAdapterError?.cause?.column),
  };
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Wraps a Server Action so it returns an ActionResult instead of throwing.
 *
 * - UserError → `{ ok: false, error }` with its message, for the user.
 * - ZodError → `{ ok: false, error }` with the first validation message.
 * - A value too long for its database column → `{ ok: false, error }` with
 *   a general message, logged with the model and the column (never the
 *   value): a safety net for a limit missing from a schema.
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
      const tooLong = valueTooLong(error);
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
