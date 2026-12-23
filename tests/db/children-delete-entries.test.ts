import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { EventType, PendingVertretungStatus, Role } from "@/generated/prisma";
import { deleteChildAction } from "@/features/children/actions";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { ChildrenFacade } from "@/features/children/facade";
import {
  CHILD_DELETION_CONFIRMATION_MISMATCH,
  CHILD_DELETION_CONFIRMATION_PHRASE,
  type ChildDeletionSummary,
} from "@/features/children/schemas";
import { lockChildForDeletion } from "@/features/children/services";
import { lockChildren } from "@/lib/entry-overlap";
import { CostBearerExportFacade } from "@/features/kostentraeger-export/facade";
import { POOL_DELETION_CONFIRMATION_PHRASE } from "@/features/pools/schemas";
import { actAs, type TestUser } from "../session";
import {
  assign,
  createAbsence,
  createChild,
  createEntry,
  createSchedule,
  createSchoolAssistant,
  createUser,
  createVertretung,
  databaseSnapshot,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
  signedEntry,
  whileHeld,
} from "./helpers";

// #422: deleting a child must not make its signed hours unbillable. Whatever
// is decided (refuse the delete, require a typed confirmation, or archive the
// child), a plain delete request without a confirmation keeps the child's
// signed entries linked to the child, so they can still be billed.

describeDb("children: deleting a child with signed hours (#422)", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
  });

  afterEach(() => {
    actAs(null);
  });

  it("keeps the child's signed work and indirect entries linked to the child", async () => {
    const { user, profile } = await createSchoolAssistant();
    const child = await createChild();
    await assign(child.id, profile.id, 0);
    const work = await signedEntry({ userId: user.id, childId: child.id });
    const indirect = await signedEntry({
      userId: user.id,
      childId: child.id,
      type: EventType.INDIRECT,
      date: "2026-11-03",
    });
    actAs(admin);

    await deleteChildAction(child.id).catch(() => undefined);

    const entries = await prisma.event.findMany({
      where: { id: { in: [work.id, indirect.id] } },
      orderBy: { date: "asc" },
    });
    expect(entries.map((e) => [e.id, e.childId, e.deleted])).toEqual([
      [work.id, child.id, false],
      [indirect.id, child.id, false],
    ]);
  });
});

// Decided 2026-12-21 (#422): deleting a child shows what goes with it and
// what stays without it, with the hours per month that no export bills any
// more, and asks for a typed sentence whenever anything besides the child
// itself is stored. What the delete does to the data stays as it was:
// Zuweisungen, Stundenplan, sick days and Vertretungen go; entries and
// requests stay, without the child (erasing them is #74). The dialog:
// src/features/children/components/delete-child-dialog.test.tsx.

/** A Vertretung or indirect-service request of `userId`. */
function createRequest(
  userId: string,
  data: {
    matchedChildId?: string;
    resolvedChildId?: string;
    status?: PendingVertretungStatus;
  },
) {
  return prisma.pendingVertretungRequest.create({
    data: {
      substituteUserId: userId,
      childNameText: "Mia",
      date: dateOnly("2026-11-02"),
      startTime: "08:00",
      endTime: "12:00",
      signatureKey: `signatures/vertretung-requests/${userId}/1.png`,
      ...data,
    },
  });
}

describeDb("children: what deleting a child deletes and unlinks (#422)", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
  });

  afterEach(() => {
    actAs(null);
  });

  /**
   * A child with the quarter hours on, and everything an admin can attach to
   * it, in October and November 2026: entries of two Schulbegleiter (signed,
   * unsigned, deleted, overlapping), Zuweisungen, Stundenplan, sick days, a
   * Vertretung, and two requests. Next to it, a second child with data of
   * its own, which no count and no delete may touch.
   */
  async function childWithEverything() {
    const a = await createSchoolAssistant();
    const b = await createSchoolAssistant();
    const child = await createChild({
      vorviertelstunde: true,
      nachviertelstunde: true,
    });
    const childId = child.id;
    const entries = [
      // 5 October: two blocks that only touch; with the quarter hours
      // 07:45–10:00 and 10:00–12:15, 4,5 h.
      await signedEntry({
        userId: a.user.id,
        childId,
        date: "2026-10-05",
        startTime: "08:00",
        endTime: "10:00",
      }),
      await signedEntry({
        userId: a.user.id,
        childId,
        date: "2026-10-05",
        startTime: "10:00",
        endTime: "12:00",
      }),
      // 6 October: 1 h indirect, no quarter hours.
      await signedEntry({
        userId: a.user.id,
        childId,
        type: EventType.INDIRECT,
        date: "2026-10-06",
        startTime: "13:00",
        endTime: "14:00",
      }),
      // 7 October: 1,5 h not signed yet.
      await createEntry({
        userId: a.user.id,
        childId,
        date: "2026-10-07",
        startTime: "08:00",
        endTime: "09:30",
      }),
      // 2 November: the same form sent twice (billed once) and another
      // Schulbegleiter until 13:00. The Vorviertelstunde goes to 08:00, the
      // Nachviertelstunde to 13:00: 07:45–12:00 and 11:00–13:15, 6,5 h.
      await signedEntry({ userId: a.user.id, childId, date: "2026-11-02" }),
      await signedEntry({ userId: a.user.id, childId, date: "2026-11-02" }),
      await signedEntry({
        userId: b.user.id,
        childId,
        date: "2026-11-02",
        startTime: "11:00",
        endTime: "13:00",
      }),
      // 3 November: 20 min indirect.
      await signedEntry({
        userId: a.user.id,
        childId,
        type: EventType.INDIRECT,
        date: "2026-11-03",
        startTime: "08:00",
        endTime: "08:20",
      }),
      // 4 November: deleted, so billed by no export either way.
      await signedEntry({
        userId: a.user.id,
        childId,
        date: "2026-11-04",
        deleted: true,
      }),
      // 4 November: a sick day as an entry with the child, which the app
      // never makes (a sick entry has no child). It loses the child too, but
      // no export bills it.
      await signedEntry({
        userId: a.user.id,
        childId,
        type: EventType.SICK,
        date: "2026-11-04",
        startTime: null,
        endTime: null,
      }),
      // 5 November: 45 min indirect, not signed yet.
      await createEntry({
        userId: a.user.id,
        childId,
        type: EventType.INDIRECT,
        date: "2026-11-05",
        startTime: "10:00",
        endTime: "10:45",
      }),
    ];
    await assign(childId, a.profile.id, 0);
    await assign(childId, b.profile.id, 1);
    await createSchedule(childId, { weekday: 0 });
    await createSchedule(childId, { weekday: 1 });
    await createSchedule(childId, { weekday: 2 });
    await createAbsence(childId, { date: "2026-11-09" });
    await createAbsence(childId, { date: "2026-11-10" });
    // Two Vertretungen that share a day.
    await createVertretung(childId, b.profile.id, {
      date: "2026-11-16",
      replacedProfileId: a.profile.id,
    });
    await createVertretung(childId, b.profile.id, {
      replacedProfileId: a.profile.id,
      date: "2026-11-16",
      startTime: "13:00",
      endTime: "14:00",
    });
    const matched = await createRequest(b.user.id, { matchedChildId: childId });
    const resolved = await createRequest(b.user.id, {
      resolvedChildId: childId,
      status: PendingVertretungStatus.RESOLVED,
    });

    const sibling = await createChild();
    await signedEntry({ userId: a.user.id, childId: sibling.id });
    await assign(sibling.id, a.profile.id, 2);
    await createSchedule(sibling.id);
    await createAbsence(sibling.id);
    await createVertretung(sibling.id, b.profile.id);
    await createRequest(a.user.id, { matchedChildId: sibling.id });

    return { child, sibling, entries, requests: { matched, resolved } };
  }

  const EVERYTHING: ChildDeletionSummary = {
    months: [
      {
        month: "2026-10-01",
        signedMinutes: 270 + 60,
        unsignedMinutes: 90,
      },
      {
        month: "2026-11-01",
        signedMinutes: 255 + 135 + 20,
        unsignedMinutes: 45,
      },
    ],
    entries: { total: 11, deleted: 1 },
    assignments: 2,
    scheduleEntries: 3,
    sickDays: 2,
    vertretungen: 2,
    requests: { total: 2, open: 1 },
    requiresTypedConfirmation: true,
  };

  describe("the summary", () => {
    it("lists the hours per month and counts what goes with the child, and nothing of another child", async () => {
      const { child } = await childWithEverything();

      expect(await ChildrenFacade.getDeletionSummary(child.id)).toEqual(
        EVERYTHING,
      );
    });

    it("names the same signed hours per month as the child's Einsatznachweis bills", async () => {
      const { child } = await childWithEverything();

      const summary = await ChildrenFacade.getDeletionSummary(child.id);
      const { documents } = await CostBearerExportFacade.build({
        childId: child.id,
        format: "csv",
        scope: "combined",
        from: { year: 2026, month: 10 },
        to: { year: 2026, month: 11 },
        fillWithIndirect: false,
        embedSignatures: false,
        exportWithoutUnsigned: true,
      });

      const billed = documents[0].months.map((m) => m.totalHours * 60);
      expect(billed).toHaveLength(2);
      summary!.months.forEach((month, index) => {
        expect(month.signedMinutes).toBeCloseTo(billed[index], 6);
      });
    });

    it("counts what is planned for single days only", async () => {
      const child = await createChild();
      const { profile } = await createSchoolAssistant();
      const date = new Date("2026-11-02T00:00:00.000Z");
      await prisma.assignmentDay.create({
        data: {
          childId: child.id,
          profileId: profile.id,
          date,
          blocks: { create: { startTime: null, endTime: null } },
        },
      });
      await prisma.scheduleDay.create({ data: { childId: child.id, date } });

      expect(await ChildrenFacade.getDeletionSummary(child.id)).toMatchObject({
        assignments: 1,
        scheduleEntries: 1,
        requiresTypedConfirmation: true,
      });
      expect(
        await SchoolAssistantsFacade.getDeletionSummary(profile.id),
      ).toMatchObject({ assignedChildren: 1 });
    });

    it("finds nothing but the child for a child without data", async () => {
      const child = await createChild();

      expect(await ChildrenFacade.getDeletionSummary(child.id)).toEqual({
        months: [],
        entries: { total: 0, deleted: 0 },
        assignments: 0,
        scheduleEntries: 0,
        sickDays: 0,
        vertretungen: 0,
        requests: { total: 0, open: 0 },
        requiresTypedConfirmation: false,
      });
    });

    it("finds no summary for a child that does not exist", async () => {
      expect(await ChildrenFacade.getDeletionSummary("no-such-child")).toBe(
        null,
      );
    });
  });

  describe("the typed sentence", () => {
    it.each([
      ["no sentence", undefined],
      ["a part of the sentence", "Ich bestätige, dass das Kind gelöscht wird"],
      ["the sentence for deleting a pool", POOL_DELETION_CONFIRMATION_PHRASE],
    ])(
      "refuses the delete with %s and changes nothing",
      async (_what, confirmation) => {
        const { child } = await childWithEverything();
        actAs(admin);
        const before = await databaseSnapshot();

        expect(await deleteChildAction(child.id, { confirmation })).toEqual({
          ok: false,
          error: CHILD_DELETION_CONFIRMATION_MISMATCH,
        });

        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    // Each of these alone is something stored about the child.
    it.each([
      [
        "an unsigned entry",
        (childId: string, userId: string) => createEntry({ userId, childId }),
      ],
      [
        "a deleted entry",
        (childId: string, userId: string) =>
          signedEntry({ userId, childId, deleted: true }),
      ],
      [
        "a Zuweisung",
        async (childId: string) =>
          assign(childId, (await createSchoolAssistant()).profile.id),
      ],
      ["a Stundenplan entry", (childId: string) => createSchedule(childId)],
      ["a sick day", (childId: string) => createAbsence(childId)],
      [
        "a Vertretung",
        async (childId: string) =>
          createVertretung(childId, (await createSchoolAssistant()).profile.id),
      ],
      [
        "a request matched to the child",
        (childId: string, userId: string) =>
          createRequest(userId, { matchedChildId: childId }),
      ],
      [
        "a request assigned to the child",
        (childId: string, userId: string) =>
          createRequest(userId, {
            resolvedChildId: childId,
            status: PendingVertretungStatus.RESOLVED,
          }),
      ],
    ])("asks for it when the child has only %s", async (_what, attach) => {
      const { user } = await createSchoolAssistant();
      const child = await createChild();
      await attach(child.id, user.id);
      actAs(admin);

      expect(
        (await ChildrenFacade.getDeletionSummary(child.id))
          ?.requiresTypedConfirmation,
      ).toBe(true);
      expect(await deleteChildAction(child.id)).toEqual({
        ok: false,
        error: CHILD_DELETION_CONFIRMATION_MISMATCH,
      });
      expect(await prisma.child.count({ where: { id: child.id } })).toBe(1);

      ok(
        await deleteChildAction(child.id, {
          confirmation: CHILD_DELETION_CONFIRMATION_PHRASE,
        }),
      );
      expect(await prisma.child.count({ where: { id: child.id } })).toBe(0);
    });

    it.each([
      ["as shown", CHILD_DELETION_CONFIRMATION_PHRASE],
      [
        "without umlauts, commas and capitals",
        "ich bestaetige dass das kind geloescht wird und seine stunden danach nicht mehr abgerechnet werden koennen",
      ],
    ])(
      "deletes the child with the sentence typed %s, and leaves the data as before #422: its plan goes, its entries and requests stay without it",
      async (_how, confirmation) => {
        const { child, sibling, entries, requests } =
          await childWithEverything();
        const siblingBefore = await siblingRows(sibling.id);
        actAs(admin);

        ok(await deleteChildAction(child.id, { confirmation }));

        const where = { childId: child.id };
        expect(await prisma.child.count({ where: { id: child.id } })).toBe(0);
        expect(
          await prisma.assignmentPlanBlock.count({ where: { plan: where } }),
        ).toBe(0);
        expect(
          await prisma.schedulePlanBlock.count({ where: { plan: where } }),
        ).toBe(0);
        expect(await prisma.childAbsence.count({ where })).toBe(0);
        expect(await prisma.vertretung.count({ where })).toBe(0);
        // Every entry stays as it was, signature and deleted flag included,
        // only without the child, so no export reaches it any more.
        expect(
          await prisma.event.findMany({
            where: { id: { in: entries.map((e) => e.id) } },
            orderBy: { id: "asc" },
          }),
        ).toEqual(
          [...entries]
            .sort((x, y) => (x.id < y.id ? -1 : 1))
            .map((e) => ({ ...e, childId: null, updatedAt: expect.any(Date) })),
        );
        // The requests stay. The assigned one loses the child; the matched one
        // keeps the id of the deleted child, which has no foreign key.
        expect(
          await prisma.pendingVertretungRequest.findMany({
            where: { id: { in: [requests.matched.id, requests.resolved.id] } },
            orderBy: { id: "asc" },
          }),
        ).toEqual(
          [
            requests.matched,
            { ...requests.resolved, resolvedChildId: null },
          ].sort((x, y) => (x.id < y.id ? -1 : 1)),
        );
        // The other child keeps everything.
        expect(await siblingRows(sibling.id)).toEqual(siblingBefore);
      },
    );

    /** Everything stored about `childId`, to check that it stays. */
    async function siblingRows(childId: string) {
      const where = { childId };
      return {
        child: await prisma.child.findUnique({ where: { id: childId } }),
        events: await prisma.event.findMany({ where }),
        assignments: await prisma.assignmentPlanBlock.findMany({
          where: { plan: where },
        }),
        schedules: await prisma.schedulePlanBlock.findMany({
          where: { plan: where },
        }),
        absences: await prisma.childAbsence.findMany({ where }),
        vertretungen: await prisma.vertretung.findMany({ where }),
        requests: await prisma.pendingVertretungRequest.findMany({
          where: { matchedChildId: childId },
        }),
      };
    }

    it("deletes a child with nothing stored about it with the simple confirmation", async () => {
      const child = await createChild();
      actAs(admin);

      ok(await deleteChildAction(child.id));

      expect(await prisma.child.count({ where: { id: child.id } })).toBe(0);
    });

    it("refuses to delete a child that does not exist", async () => {
      actAs(admin);

      expect(
        await deleteChildAction("no-such-child", {
          confirmation: CHILD_DELETION_CONFIRMATION_PHRASE,
        }),
      ).toEqual({ ok: false, error: "Kind nicht gefunden." });
    });
  });
});

// Deleting a child locks the child row and its entries first
// (lockChildForDeletion, SELECT … FOR UPDATE), so nothing can be added or
// signed for the child while the deletion counts what it checks the typed
// sentence against. Here a second connection tries to write while the lock
// is held. Without the lock it would go through at once.
describeDb("child deletion: the lock (#422)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterEach(() => {
    actAs(null);
  });

  // The delete itself takes the lock before it counts: a child with nothing
  // stored, whose first entry a Schulbegleiter is saving (and signing) at
  // this moment, holding the child's lock as every new entry does. A delete
  // that counted first, or without the lock, would see no entry, ask for no
  // sentence, and take the child off the new signed entry once it is saved.
  it("refuses a delete without the sentence when an entry for the child is saved while it waits", async () => {
    const child = await createChild();
    const { user } = await createSchoolAssistant();
    actAs(await createUser(Role.ADMIN));

    const { outcome, result } = await whileHeld(
      async (tx) => {
        await lockChildren(tx, [child.id]);
        await tx.event.create({
          data: {
            userId: user.id,
            childId: child.id,
            type: EventType.WORK,
            date: dateOnly("2026-11-02"),
            startTime: "08:00",
            endTime: "12:00",
            signatureKey: `signatures/events/${user.id}/1.png`,
          },
        });
      },
      () => deleteChildAction(child.id),
    );

    expect(outcome).toBe("waiting");
    expect(result).toEqual({
      ok: false,
      error: CHILD_DELETION_CONFIRMATION_MISMATCH,
    });
    expect(await prisma.child.count({ where: { id: child.id } })).toBe(1);
    expect(
      await prisma.event.count({
        where: { childId: child.id, deleted: false },
      }),
    ).toBe(1);
  });

  it("makes signing one of the child's entries wait (entry rows)", async () => {
    const child = await createChild();
    const { user } = await createSchoolAssistant();
    const unsigned = await createEntry({ userId: user.id, childId: child.id });
    const signatureKey = `signatures/events/${user.id}/confirm-1.png`;

    const { outcome } = await whileHeld(
      (tx) => lockChildForDeletion(child.id, tx),
      () =>
        prisma.event.update({
          where: { id: unsigned.id },
          data: { signatureKey },
        }),
    );

    expect(outcome).toBe("waiting");
    expect(
      await prisma.event.findUniqueOrThrow({ where: { id: unsigned.id } }),
    ).toMatchObject({ signatureKey });
  });

  it("makes a new sick day for the child wait (child row)", async () => {
    const child = await createChild();

    const { outcome } = await whileHeld(
      (tx) => lockChildForDeletion(child.id, tx),
      () => createAbsence(child.id),
    );

    expect(outcome).toBe("waiting");
    expect(
      await prisma.childAbsence.count({ where: { childId: child.id } }),
    ).toBe(1);
  });

  it("lets a new sick day for another child through", async () => {
    const child = await createChild();
    const other = await createChild();

    const { outcome } = await whileHeld(
      (tx) => lockChildForDeletion(child.id, tx),
      () => createAbsence(other.id),
    );

    expect(outcome).toBe("done");
  });
});
