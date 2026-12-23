import "server-only";

import { logger } from "@/lib/logger";
import { pingDatabase } from "./services";

/** How long the database may take to answer before the check fails. */
export const DATABASE_CHECK_TIMEOUT_MS = 3_000;

const TIMED_OUT = Symbol("timed out");

export const HealthCheckFacade = {
  /**
   * Whether the database answers a trivial query within
   * DATABASE_CHECK_TIMEOUT_MS. Never throws and never waits longer, also when
   * the database hangs: Prisma's query has no way to be cancelled, so it is
   * raced against a timer, and a query that answers late is ignored.
   *
   * A failure is logged like every error (src/lib/safe-errors.ts): its name
   * and code, never its message, which for Prisma names the database host.
   */
  async isDatabaseReachable(): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), DATABASE_CHECK_TIMEOUT_MS);
    });
    try {
      // Promise.race handles a rejection of the query that comes after the
      // timeout, so it never becomes an unhandled rejection.
      const outcome = await Promise.race([pingDatabase(), timeout]);
      if (outcome === TIMED_OUT) {
        logger.error(
          { timeoutMs: DATABASE_CHECK_TIMEOUT_MS },
          "[health-check] the database did not answer in time",
        );
        return false;
      }
      return true;
    } catch (err) {
      logger.error({ err }, "[health-check] the database check failed");
      return false;
    } finally {
      clearTimeout(timer);
    }
  },
};
