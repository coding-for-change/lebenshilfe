import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { lockProfileForDeletion } from "@/features/school-assistants/services";
import {
  createChild,
  createSchoolAssistant,
  describeDb,
  resetDatabase,
} from "./helpers";

// Deleting a Schulbegleiter locks their profile and account rows first
// (lockProfileForDeletion, SELECT … FOR UPDATE), so nothing can be added for
// them while the deletion reads its counts: the audit record holds exactly
// what was deleted. Here a second connection tries to add data while the
// lock is held. Without the lock it would go through at once.

/** How long a write may take before it counts as waiting for the lock. */
const WAIT_MS = 1000;

describeDb("Schulbegleiter deletion: the lock", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  /**
   * Holds the deletion lock in one transaction, runs `write` on another
   * connection, and tells whether the write waited for the lock. Releases the
   * lock afterwards and returns the write's result.
   */
  async function writeWhileLocked<T>(
    profileId: string,
    write: () => Promise<T>,
  ) {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const deletion = prisma.$transaction(
      async (tx) => {
        await lockProfileForDeletion(profileId, tx);
        locked();
        await released;
      },
      { timeout: 30_000 },
    );
    await lockTaken;

    const writing = write();
    const outcome = await Promise.race([
      writing.then(() => "done" as const),
      new Promise<"waiting">((resolve) =>
        setTimeout(() => resolve("waiting"), WAIT_MS),
      ),
    ]);
    release();
    await deletion;
    return { outcome, result: await writing };
  }

  it("makes a new entry for the Schulbegleiter wait (account row)", async () => {
    const { user, profile } = await createSchoolAssistant();
    const child = await createChild();

    const { outcome } = await writeWhileLocked(profile.id, () =>
      prisma.event.create({
        data: {
          userId: user.id,
          childId: child.id,
          type: "WORK",
          date: new Date("2026-11-02T00:00:00.000Z"),
          startTime: "08:00",
          endTime: "12:00",
        },
      }),
    );

    expect(outcome).toBe("waiting");
    // Once the lock is released, the entry is written.
    expect(await prisma.event.count({ where: { userId: user.id } })).toBe(1);
  });

  it("makes a new assignment for the Schulbegleiter wait (profile row)", async () => {
    const { profile } = await createSchoolAssistant();
    const child = await createChild();

    const { outcome } = await writeWhileLocked(profile.id, () =>
      prisma.assignmentPlan.create({
        data: {
          childId: child.id,
          profileId: profile.id,
          validFrom: new Date("2000-01-01T00:00:00.000Z"),
          blocks: {
            create: { childId: child.id, profileId: profile.id, weekday: 0 },
          },
        },
      }),
    );

    expect(outcome).toBe("waiting");
    expect(
      await prisma.childAssignment.count({ where: { profileId: profile.id } }),
    ).toBe(1);
  });

  it("lets writes for other Schulbegleiter through", async () => {
    const { profile } = await createSchoolAssistant();
    const other = await createSchoolAssistant();
    const child = await createChild();

    const { outcome } = await writeWhileLocked(profile.id, () =>
      prisma.event.create({
        data: {
          userId: other.user.id,
          childId: child.id,
          type: "WORK",
          date: new Date("2026-11-02T00:00:00.000Z"),
          startTime: "08:00",
          endTime: "12:00",
        },
      }),
    );

    expect(outcome).toBe("done");
  });
});
