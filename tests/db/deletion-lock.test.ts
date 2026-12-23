import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { lockProfileForDeletion } from "@/features/school-assistants/services";
import {
  createChild,
  createSchoolAssistant,
  describeDb,
  resetDatabase,
  whileHeld,
} from "./helpers";

// Deleting a Schulbegleiter locks their profile and account rows first
// (lockProfileForDeletion, SELECT … FOR UPDATE), so nothing can be added for
// them while the deletion reads its counts: the audit record holds exactly
// what was deleted. Here a second connection tries to add data while the
// lock is held. Without the lock it would go through at once.

describeDb("Schulbegleiter deletion: the lock", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("makes a new entry for the Schulbegleiter wait (account row)", async () => {
    const { user, profile } = await createSchoolAssistant();
    const child = await createChild();

    const { outcome } = await whileHeld(
      (tx) => lockProfileForDeletion(profile.id, tx),
      () =>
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

    const { outcome } = await whileHeld(
      (tx) => lockProfileForDeletion(profile.id, tx),
      () =>
        prisma.assignmentPlan.create({
          data: {
            childId: child.id,
            profileId: profile.id,
            weekday: 0,
            validFrom: new Date("2000-01-01T00:00:00.000Z"),
            blocks: { create: { startTime: "08:00", endTime: "12:00" } },
          },
        }),
    );

    expect(outcome).toBe("waiting");
    expect(
      await prisma.assignmentPlanBlock.count({
        where: { plan: { profileId: profile.id } },
      }),
    ).toBe(1);
  });

  it("lets writes for other Schulbegleiter through", async () => {
    const { profile } = await createSchoolAssistant();
    const other = await createSchoolAssistant();
    const child = await createChild();

    const { outcome } = await whileHeld(
      (tx) => lockProfileForDeletion(profile.id, tx),
      () =>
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
