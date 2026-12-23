import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, type Db } from "@/lib/prisma";
import { EventType, Role } from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import {
  updateScheduleAction,
  updateSickDayAsAdminAction,
  updateWorkEventAsAdminAction,
} from "@/features/children/actions";
import {
  deleteProfileById,
  lockProfileForDeletion,
} from "@/features/school-assistants/services";
import { actAs, type TestUser } from "../session";
import {
  createChild,
  createPool,
  createSchedule,
  createSchoolAssistant,
  createUser,
  createVertretung,
  describeDb,
  holdLocks,
  ok,
  resetDatabase,
  shownVersion,
  signedEntry,
  whileHeld,
} from "./helpers";

// #587: deleting a Schulbegleiter locks their profile, then their user row
// (lockProfileForDeletion), and then deletes their entries, Zuweisungen and
// Vertretungen with them (deleteProfileById). An admin's change that locks
// one of those rows first and reaches the profile or the user row only
// afterwards waits for the deletion in a circle with it: MySQL cancels one
// of the two (error 1213), and the admin reads the generic error, or the
// deletion fails. So these changes take the app's order too: the child or
// pool, then the person's profile and user row, and only then the rows they
// change (ARCHITECTURE.md).
//
// Generated test data only: every name is made up.

const MONDAY = "2026-11-02";
const NEXT_MONDAY = "2026-11-23";
/** Wednesday 18 November 2026, noon in Berlin. */
const WEDNESDAY_NOON = new Date("2026-11-18T11:00:00.000Z");
const GONE = { ok: false, error: "Eintrag nicht gefunden." };

/** The deletion of the Schulbegleiter, after its first locks. */
function deleteSchulbegleiter(profileId: string, admin: TestUser) {
  return (tx: Db) =>
    deleteProfileById(
      profileId,
      {
        allowAccountDeletion: true,
        audit: { actor: { userId: admin.id, role: null }, details: {} },
      },
      tx,
    );
}

/**
 * Whether the row `lock` asks for can be locked at once (FOR UPDATE NOWAIT),
 * on a connection of its own: false when another transaction holds it.
 */
async function lockableNow(lock: (tx: Db) => Promise<unknown>) {
  return prisma.$transaction(lock).then(
    () => true,
    (error: Error) => {
      if (/could not be acquired immediately/.test(error.message)) return false;
      throw error;
    },
  );
}

/** Whether the entry's row is free (lockableNow). */
const entryLockable = (id: string) =>
  lockableNow(
    (tx) =>
      tx.$queryRaw`SELECT id FROM event WHERE id = ${id} FOR UPDATE NOWAIT`,
  );

/** Whether the person's profile is free (lockableNow). */
const profileLockable = (id: string) =>
  lockableNow(
    (tx) =>
      tx.$queryRaw`SELECT id FROM school_assistant_profile WHERE id = ${id} FOR UPDATE NOWAIT`,
  );

/** Whether the person's user row is free (lockableNow). */
const userLockable = (id: string) =>
  lockableNow(
    (tx) =>
      tx.$queryRaw`SELECT id FROM \`user\` WHERE id = ${id} FOR UPDATE NOWAIT`,
  );

/**
 * An admin's change of an existing entry (runInEntryTransaction) in each of
 * the entry's places: for a child, in a pool, or neither (a sick day).
 */
const CHANGES: {
  what: string;
  place: "child" | "pool" | null;
  entry: (
    userId: string,
  ) => Promise<{ id: string; childId: string | null; poolId: string | null }>;
  change: (id: string, version: string) => Promise<ActionResult<unknown>>;
}[] = [
  {
    what: "an edit of an entry for a child",
    place: "child",
    entry: async (userId) =>
      signedEntry({
        userId,
        childId: (await createChild()).id,
        date: MONDAY,
      }),
    change: (id, version) =>
      updateWorkEventAsAdminAction(id, { version, endTime: "11:00" }),
  },
  {
    what: "an edit of pool work",
    place: "pool",
    entry: async (userId) =>
      signedEntry({
        userId,
        poolId: (await createPool()).id,
        date: MONDAY,
      }),
    change: (id, version) =>
      updateWorkEventAsAdminAction(id, { version, endTime: "11:00" }),
  },
  {
    what: "an edit of a sick day",
    place: null,
    entry: (userId) =>
      signedEntry({
        userId,
        type: EventType.SICK,
        date: MONDAY,
        startTime: null,
        endTime: null,
      }),
    change: (id, version) =>
      updateSickDayAsAdminAction(id, { version, date: "2026-11-03" }),
  },
];

/**
 * Starts `act`, lets the deletion of the Schulbegleiter `profileId` take its
 * first locks before it, waits until `act` waits for them, and then lets
 * the deletion go on and commit. Returns what `act` returned or threw, and
 * what the deletion threw.
 */
async function raceWithDeletion<T>(
  profileId: string,
  admin: TestUser,
  act: () => Promise<T>,
) {
  const deletion = await holdLocks((tx) =>
    lockProfileForDeletion(profileId, tx),
  );
  let finished = false;
  const acting = act().then(
    (result) => ({ result }),
    (error: unknown) => ({ error: String(error) }),
  );
  const settled = acting.then(() => (finished = true));
  let deletionError: string | null = null;
  try {
    expect(
      await deletion.waitedForBy(1, { done: () => finished, settled }),
    ).toBe(true);
    await deletion
      .run(deleteSchulbegleiter(profileId, admin))
      .catch((error: unknown) => (deletionError = String(error)));
  } finally {
    await deletion.release().catch((error: unknown) => {
      deletionError ??= String(error);
    });
  }
  return { outcome: await acting, deletionError };
}

describeDb(
  "an admin's change while that Schulbegleiter is deleted (#587)",
  () => {
    let admin: TestUser;

    beforeEach(async () => {
      await resetDatabase();
      admin = await createUser(Role.ADMIN);
    });

    afterEach(() => {
      vi.useRealTimers();
      actAs(null);
    });

    // The case of the issue: an edit of a signed entry replaces it with an
    // unsigned correction, whose foreign-key check reads the person's row.
    it("an edit of their signed entry: the deletion goes through, and the edit says the entry is gone", async () => {
      const { user: sb, profile } = await createSchoolAssistant();
      const child = await createChild();
      const entry = await signedEntry({
        userId: sb.id,
        childId: child.id,
        date: MONDAY,
      });
      const version = await shownVersion(entry.id);
      actAs(admin);

      const { outcome, deletionError } = await raceWithDeletion(
        profile.id,
        admin,
        () =>
          updateWorkEventAsAdminAction(entry.id, { version, endTime: "11:00" }),
      );

      expect(deletionError).toBe(null);
      expect(outcome).toEqual({ result: GONE });
      expect(await prisma.schoolAssistantProfile.count()).toBe(0);
      expect(await prisma.event.count()).toBe(0);
    });

    // Each change of an existing entry (runInEntryTransaction) takes the
    // entry's child or pool, then the person's profile, then their user row,
    // and only then the entry. Here the deletion's first lock, the profile,
    // is held: the change waits for it without holding the user row or the
    // entry, which the deletion takes next.
    describe("takes the person's profile before the user row and the entry", () => {
      it.each(CHANGES)("$what", async ({ entry: makeEntry, change }) => {
        const { user: sb, profile } = await createSchoolAssistant();
        const entry = await makeEntry(sb.id);
        const version = await shownVersion(entry.id);
        actAs(admin);
        let free: { user: boolean; entry: boolean } | undefined;

        const { outcome, result } = await whileHeld(
          (tx) =>
            tx.$queryRaw`SELECT id FROM school_assistant_profile WHERE id = ${profile.id} FOR UPDATE`,
          () => change(entry.id, version),
          {
            whileWaiting: async () => {
              free = {
                user: await userLockable(sb.id),
                entry: await entryLockable(entry.id),
              };
            },
          },
        );

        expect(outcome).toBe("waiting");
        expect(free).toEqual({ user: true, entry: true });
        ok(result);
      });
    });

    // The other half of the order: the entry's child, or for pool work its
    // pool, comes before the person. The Schulbegleiter's own writes take the
    // child or pool, then their profile and user row
    // (runInOwnEntryTransaction): a change that took the user row first and
    // then waited for the child would wait in a circle with an own write for
    // that child, and MySQL would cancel one of the two. Here the child's or
    // the pool's row is held: the change waits for it holding nothing of the
    // person's, and no entry.
    describe("takes the child or pool before the person", () => {
      it.each(CHANGES.filter(({ place }) => place !== null))(
        "$what",
        async ({ place, entry: makeEntry, change }) => {
          const { user: sb, profile } = await createSchoolAssistant();
          const entry = await makeEntry(sb.id);
          const version = await shownVersion(entry.id);
          actAs(admin);
          let free:
            | { profile: boolean; user: boolean; entry: boolean }
            | undefined;

          const { outcome, result } = await whileHeld(
            (tx) =>
              place === "child"
                ? tx.$queryRaw`SELECT id FROM child WHERE id = ${entry.childId} FOR UPDATE`
                : tx.$queryRaw`SELECT id FROM pool WHERE id = ${entry.poolId} FOR UPDATE`,
            () => change(entry.id, version),
            {
              whileWaiting: async () => {
                free = {
                  profile: await profileLockable(profile.id),
                  user: await userLockable(sb.id),
                  entry: await entryLockable(entry.id),
                };
              },
            },
          );

          expect(outcome).toBe("waiting");
          expect(free).toEqual({ profile: true, user: true, entry: true });
          ok(result);
        },
      );
    });

    // A Stundenplan change rewrites the child's upcoming Vertretungen on its
    // weekday (#432): it deletes their rows and writes them anew, whose
    // foreign-key check reads the substitute's profile. Deleting the
    // substitute deletes those rows too. So the change takes the substitutes'
    // profiles before it touches the rows, and leaves out a substitute who is
    // gone.
    it("a Stundenplan change while a substitute is deleted: both go through, and the substitute's Vertretung is gone", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(WEDNESDAY_NOON);
      const child = await createChild();
      const monday = await createSchedule(child.id);
      const { profile: substitute } = await createSchoolAssistant();
      const { profile: stays } = await createSchoolAssistant();
      await createVertretung(child.id, substitute.id, { date: NEXT_MONDAY });
      await createVertretung(child.id, stays.id, { date: NEXT_MONDAY });
      actAs(admin);

      const { outcome, deletionError } = await raceWithDeletion(
        substitute.id,
        admin,
        () => updateScheduleAction(monday.id, { startTime: "09:00" }),
      );

      expect(deletionError).toBe(null);
      expect(outcome).toEqual({
        result: { ok: true, data: expect.anything() },
      });
      expect(
        await prisma.childVertretung.findMany({
          select: { substituteProfileId: true, startTime: true, endTime: true },
        }),
      ).toEqual([
        { substituteProfileId: stays.id, startTime: "09:00", endTime: "12:00" },
      ]);
      expect(
        await prisma.schoolAssistantProfile.findUnique({
          where: { id: substitute.id },
        }),
      ).toBe(null);
    });
  },
);
