import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Role } from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import { actAs, type TestUser } from "../../session";
import { createUser, databaseSnapshot, ok } from "../helpers";

// Shared by the children admin tests (L7): tests/db/children-master-data,
// children-planning and children-history.

/** The roles that may use the children admin actions. */
export const ADMIN_ROLES = [Role.ADMIN, Role.OWNER] as const;

/**
 * One admin action of the role matrix. `fixture` builds the data the action
 * works on; `call` runs the action on it; `outcome` checks what an allowed
 * caller's call changed (it gets the action's data).
 */
export type AdminActionCase<F> = {
  name: string;
  call: (f: F) => Promise<ActionResult<unknown>>;
  outcome: (f: F, data: unknown) => Promise<void>;
};

/**
 * The mandatory cases for admin-only actions (TEST-MAP section 1): admin and
 * Hauptadmin succeed, with the outcome checked; the child's own
 * Schulbegleiter (`schoolAssistant(f)`) and an anonymous caller are refused,
 * and the database is exactly as before.
 *
 * Admins share all children by design, so there is no "someone else's child"
 * for an admin; that case belongs to the Schulbegleiter's actions.
 */
export function describeAdminOnly<F>(
  fixture: () => Promise<F>,
  schoolAssistant: (f: F) => TestUser,
  cases: AdminActionCase<F>[],
) {
  describe.each(cases)("$name", ({ call, outcome }) => {
    it.each(ADMIN_ROLES)("succeeds for %s", async (role) => {
      const f = await fixture();
      actAs(await createUser(role));

      const data = ok(await call(f));

      await outcome(f, data);
    });

    it.each([
      ["the child's own Schulbegleiter", "not an admin"],
      ["an anonymous caller", "not signed in"],
    ])("refuses %s and changes nothing", async (caller, why) => {
      const f = await fixture();
      actAs(caller === "an anonymous caller" ? null : schoolAssistant(f));
      const before = await databaseSnapshot();

      await expect(call(f)).rejects.toThrow(why);

      expect(await databaseSnapshot()).toEqual(before);
    });
  });
}

/**
 * Time zones that tell a UTC weekday or month from a local one, from both
 * sides. CI runs in UTC, where they agree, so code that read the local day
 * would pass there by chance:
 * - America/New_York (UTC-5 in November): UTC midnight is still the evening
 *   before, so the local day is one day early;
 * - Pacific/Kiritimati (UTC+14): the end of a UTC day is already the next
 *   afternoon, so the local day is one day late.
 */
export const TIME_ZONES = [
  "UTC",
  "America/New_York",
  "Pacific/Kiritimati",
] as const;

/**
 * Runs each test of the surrounding `describe` with the process set to
 * `timeZone` (Node.js applies a change of `process.env.TZ` right away), and
 * restores the previous setting afterwards.
 */
export function runInTimeZone(timeZone: string) {
  let previous: string | undefined;

  beforeEach(() => {
    previous = process.env.TZ;
    process.env.TZ = timeZone;
    // Fail rather than test in the wrong time zone if the change did not apply.
    const applied = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (
      applied !== timeZone &&
      !(timeZone === "UTC" && applied === "Etc/UTC")
    ) {
      throw new Error(`Time zone ${timeZone} not applied, got ${applied}.`);
    }
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
}
