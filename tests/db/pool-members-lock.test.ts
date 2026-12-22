import { beforeEach, expect, it } from "vitest";
import type { Db } from "@/lib/prisma";
import { Role } from "@/generated/prisma/client";
import {
  setPoolAssistantsAction,
  setPoolChildrenAction,
} from "@/features/pools/actions";
import { actAs } from "../session";
import {
  createChild,
  createPool,
  createSchoolAssistant,
  createUser,
  describeDb,
  resetDatabase,
  whileHeld,
} from "./helpers";

// Setting a pool's children or Schulbegleiter checks that every id is a
// member and moves them in one transaction that locks the listed members
// first (#425). Here another connection deletes a listed member and commits
// only once the save waits for that member's row. A check outside the lock
// would still have seen the member, and the save would then have left them
// out without a word.

describeDb("pool members: the lock", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it.each([
    {
      member: "a child",
      create: async () => (await createChild()).id,
      remove: (tx: Db, id: string) => tx.child.delete({ where: { id } }),
      save: (poolId: string, id: string) =>
        setPoolChildrenAction({ poolId, childIds: [id] }),
      error:
        "Ein ausgewähltes Kind wurde nicht gefunden. Bitte die Ansicht neu laden.",
    },
    {
      member: "a Schulbegleiter",
      create: async () => (await createSchoolAssistant()).profile.id,
      remove: (tx: Db, id: string) =>
        tx.schoolAssistantProfile.delete({ where: { id } }),
      save: (poolId: string, id: string) =>
        setPoolAssistantsAction({ poolId, profileIds: [id] }),
      error:
        "Ein ausgewählter Schulbegleiter wurde nicht gefunden. Bitte die Ansicht neu laden.",
    },
  ])(
    "refuses $member deleted while the save waits for it",
    async ({ create, remove, save, error }) => {
      const pool = await createPool();
      const id = await create();
      actAs(await createUser(Role.ADMIN));

      // Another admin's deletion holds the member's row, and commits once
      // the save waits for it.
      const { outcome, result } = await whileHeld(
        (tx) => remove(tx, id),
        () => save(pool.id, id),
      );

      expect(outcome).toBe("waiting");
      expect(result).toEqual({ ok: false, error });
    },
  );
});
