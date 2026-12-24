import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { deleteObjects, uploadSignaturePng } from "@/lib/storage";
import {
  PendingRequestKind,
  PendingVertretungStatus,
  Role,
  type Prisma,
} from "@/generated/prisma";
import {
  confirmWorkEventsAction,
  createEventAction,
  createIndirectEventByNameAction,
} from "@/features/timesheet/actions";
import type { CreateEventInput } from "@/features/timesheet/schemas";
import {
  createVertretungRequestAction,
  resolveIndirectRequestAction,
  resolveVertretungRequestAction,
} from "@/features/vertretung-requests/actions";
import {
  createWorkEventAsAdminAction,
  restoreWorkEventAsAdminAction,
  updateWorkEventAsAdminAction,
} from "@/features/children/actions";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  assign,
  createChild,
  createSchoolAssistant,
  createUser,
  describeDb,
  holdLocks,
  ok,
  resetDatabase,
  signedEntry,
  shownVersion,
  shownEntries,
  whileHeld,
  yesFor,
} from "./helpers";

// One Schulbegleiter, one child, one time (#412, decided 2026-12-19): a
// second entry of the same Schulbegleiter for the same child at an
// overlapping time is refused, on every way an entry is made or brought
// back, with the existing entry's time in the message. Two Schulbegleiter
// with one child at the same time stay allowed (#423 flags them), and so does
// one Schulbegleiter with two children. The check runs under the child's
// lock, like every other write of a child's entries.
// Generated test data only: every name is made up.

const MONDAY = "2026-11-02";
const MONDAY_DATE = new Date(`${MONDAY}T00:00:00.000Z`);
const CHILD_NAME = "Mia Beispielkind";
const NOTE = "Elterngespräch vorbereitet";
/** The decided message, to the Schulbegleiter. */
const TAKEN =
  "Für diese Zeit haben Sie bei diesem Kind bereits einen Eintrag (08:00–12:00).";
/** The same, to an admin, who is not the Schulbegleiter. */
const takenForAdmin = (span: string) =>
  `Für diese Zeit hat die Schulbegleitung bei diesem Kind bereits einen Eintrag (${span}).`;

describeDb("one Schulbegleiter, one child, one time (#412)", () => {
  let admin: TestUser;
  let sb: TestUser;
  let sbProfileId: string;
  let other: TestUser;
  let otherProfileId: string;
  let mia: string;
  let lea: string;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    sbProfileId = assistant.profile.id;
    const second = await createSchoolAssistant();
    other = second.user;
    otherProfileId = second.profile.id;
    mia = (await createChild({ firstName: "Mia", lastName: "Beispielkind" }))
      .id;
    lea = (await createChild({ firstName: "Lea", lastName: "Muster" })).id;
    // Mondays: the Schulbegleiter has Mia and Lea; the other one has Mia too.
    await assign(mia, assistant.profile.id, 0);
    await assign(lea, assistant.profile.id, 0);
    await assign(mia, second.profile.id, 0);
  });

  function work(overrides: Partial<CreateEventInput> = {}): CreateEventInput {
    return {
      type: "WORK",
      date: MONDAY,
      childIds: [mia],
      startTime: "08:00",
      endTime: "12:00",
      signaturePngBase64: SIGNATURE,
      ...overrides,
    };
  }

  /** The live entries, as who, for which child, when. */
  async function liveEntries() {
    const rows = await prisma.event.findMany({
      where: { deleted: false },
      orderBy: [{ startTime: "asc" }, { createdAt: "asc" }],
    });
    return rows.map((e) => [
      e.userId === sb.id ? "sb" : e.userId === other.id ? "other" : e.userId,
      e.childId === mia ? "mia" : e.childId === lea ? "lea" : e.childId,
      e.type,
      `${e.startTime}–${e.endTime}`,
    ]);
  }

  describe("the Schulbegleiter's form", () => {
    it.each([
      { what: "the same time again", overrides: {} },
      {
        what: "a time inside it",
        overrides: { startTime: "09:00", endTime: "10:00" },
      },
      {
        what: "a time reaching into it",
        overrides: { startTime: "11:30", endTime: "13:00" },
      },
      {
        what: "a time around it",
        overrides: { startTime: "07:00", endTime: "13:00" },
      },
      {
        what: "indirect service during it",
        overrides: {
          type: "INDIRECT" as const,
          startTime: "10:00",
          endTime: "11:00",
          note: NOTE,
        },
      },
    ])(
      "refuses $what, names the entry that has the time, and stores nothing",
      async ({ overrides }) => {
        actAs(sb);
        ok(await createEventAction(work()));
        vi.mocked(uploadSignaturePng).mockClear();

        expect(await createEventAction(work(overrides))).toEqual({
          ok: false,
          error: TAKEN,
        });

        expect(await liveEntries()).toEqual([
          ["sb", "mia", "WORK", "08:00–12:00"],
        ]);
        // Refused before the signature is stored.
        expect(uploadSignaturePng).not.toHaveBeenCalled();
      },
    );

    // The form always sends times now; an entry without times (older data)
    // counts as the whole day.
    it("refuses an entry on a day that already has the Schulbegleiter's entry without times for the child", async () => {
      await signedEntry({
        userId: sb.id,
        childId: mia,
        date: MONDAY,
        startTime: null,
        endTime: null,
      });
      actAs(sb);

      expect(await createEventAction(work())).toEqual({
        ok: false,
        error:
          "Für diese Zeit haben Sie bei diesem Kind bereits einen Eintrag (ganztägig).",
      });

      expect(await liveEntries()).toEqual([["sb", "mia", "WORK", "null–null"]]);
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });

    it("saves a time that only touches it, the same time for another child, and another Schulbegleiter at the same time", async () => {
      actAs(sb);
      ok(await createEventAction(work()));
      ok(
        await createEventAction(work({ startTime: "12:00", endTime: "13:00" })),
      );
      // One Schulbegleiter with two children at once: once for each child.
      ok(await createEventAction(work({ childIds: [lea] })));
      // Two Schulbegleiter with one child at once stay allowed (#423).
      actAs(other);
      ok(await createEventAction(work()));

      expect(await liveEntries()).toEqual([
        ["sb", "mia", "WORK", "08:00–12:00"],
        ["sb", "lea", "WORK", "08:00–12:00"],
        ["other", "mia", "WORK", "08:00–12:00"],
        ["sb", "mia", "WORK", "12:00–13:00"],
      ]);
    });

    it("refuses work for two children when one of them already has the time, and stores neither", async () => {
      actAs(sb);
      ok(await createEventAction(work()));

      expect(
        await createEventAction(
          work({ childIds: [lea, mia], startTime: "10:00", endTime: "11:00" }),
        ),
      ).toEqual({ ok: false, error: TAKEN });

      expect(await liveEntries()).toEqual([
        ["sb", "mia", "WORK", "08:00–12:00"],
      ]);
    });

    it("refuses indirect service entered by the child's name at a covered time", async () => {
      actAs(sb);
      ok(await createEventAction(work()));

      expect(
        await createIndirectEventByNameAction({
          childNameText: CHILD_NAME,
          date: MONDAY,
          startTime: "09:00",
          endTime: "09:30",
          note: NOTE,
          signaturePngBase64: SIGNATURE,
          ...yesFor(mia),
        }),
      ).toEqual({ ok: false, error: TAKEN });

      expect(await liveEntries()).toHaveLength(1);
    });
  });

  describe("a Vertretung", () => {
    it("refuses a Vertretung over the Schulbegleiter's own entry for the child, and writes nothing", async () => {
      actAs(sb);
      ok(await createEventAction(work()));
      vi.mocked(uploadSignaturePng).mockClear();

      expect(
        await createVertretungRequestAction({
          childNameText: CHILD_NAME,
          date: MONDAY,
          startTime: "11:00",
          endTime: "13:00",
          signaturePngBase64: SIGNATURE,
          ...yesFor(mia),
        }),
      ).toEqual({ ok: false, error: TAKEN });

      expect(await prisma.pendingVertretungRequest.count()).toBe(0);
      expect(await prisma.childVertretung.count()).toBe(0);
      expect(await liveEntries()).toHaveLength(1);
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });

    it("refuses it also when an admin already planned the Vertretung", async () => {
      const profile = await prisma.schoolAssistantProfile.findUniqueOrThrow({
        where: { userId: sb.id },
      });
      await prisma.childVertretung.create({
        data: {
          childId: lea,
          substituteProfileId: profile.id,
          date: MONDAY_DATE,
          startTime: "08:00",
          endTime: "12:00",
        },
      });
      await signedEntry({ userId: sb.id, childId: lea });
      actAs(sb);

      expect(
        await createVertretungRequestAction({
          childNameText: "Lea Muster",
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
          ...yesFor(lea),
        }),
      ).toEqual({ ok: false, error: TAKEN });

      expect(await liveEntries()).toHaveLength(1);
    });
  });

  describe("an admin", () => {
    it("refuses an entry, a correction or a restore over the Schulbegleiter's entry, and changes nothing", async () => {
      await signedEntry({ userId: sb.id, childId: mia });
      const afternoon = await signedEntry({
        userId: sb.id,
        childId: mia,
        startTime: "13:00",
        endTime: "15:00",
      });
      const withdrawn = await signedEntry({
        userId: sb.id,
        childId: mia,
        startTime: "09:00",
        endTime: "10:00",
        deleted: true,
      });
      actAs(admin);
      const before = await prisma.event.findMany({ orderBy: { id: "asc" } });

      expect(
        await createWorkEventAsAdminAction({
          childId: mia,
          profileId: sbProfileId,
          date: MONDAY,
          startTime: "11:00",
          endTime: "12:30",
        }),
      ).toEqual({ ok: false, error: takenForAdmin("08:00–12:00") });
      expect(
        await updateWorkEventAsAdminAction(afternoon.id, {
          version: await shownVersion(afternoon.id),
          startTime: "11:00",
        }),
      ).toEqual({ ok: false, error: takenForAdmin("08:00–12:00") });
      expect(await restoreWorkEventAsAdminAction(withdrawn.id)).toEqual({
        ok: false,
        error: takenForAdmin("08:00–12:00"),
      });

      expect(await prisma.event.findMany({ orderBy: { id: "asc" } })).toEqual(
        before,
      );
    });

    it("corrects an entry over its own time, and books another Schulbegleiter at the same time", async () => {
      const entry = await signedEntry({ userId: sb.id, childId: mia });
      actAs(admin);

      // The correction replaces the entry, so it doesn't collide with it.
      ok(
        await updateWorkEventAsAdminAction(entry.id, {
          version: await shownVersion(entry.id),
          endTime: "13:00",
        }),
      );
      ok(
        await createWorkEventAsAdminAction({
          childId: mia,
          profileId: otherProfileId,
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
        }),
      );

      expect(await liveEntries()).toEqual([
        ["sb", "mia", "WORK", "08:00–13:00"],
        ["other", "mia", "WORK", "08:00–12:00"],
      ]);
    });

    // Decided for #396 (option A): a restore withdraws every other version
    // of the entry, a confirmed correction included. So those versions never
    // stand next to it, and the restore isn't refused because of them; only
    // another entry of the Schulbegleiter for the child is. Withdrawing them
    // is #396's part (not here), so only the answer is checked.
    it("restores an entry over its own other versions, a confirmed correction and a later one included", async () => {
      const original = await signedEntry({ userId: sb.id, childId: mia });
      actAs(admin);
      ok(
        await updateWorkEventAsAdminAction(original.id, {
          version: await shownVersion(original.id),
          endTime: "13:00",
        }),
      );
      const first = await prisma.event.findFirstOrThrow({
        where: { replacesEventId: original.id },
      });
      actAs(sb);
      ok(
        await confirmWorkEventsAction({
          entries: await shownEntries([first.id]),
          signaturePngBase64: SIGNATURE,
        }),
      );
      actAs(admin);
      ok(
        await updateWorkEventAsAdminAction(first.id, {
          version: await shownVersion(first.id),
          endTime: "14:00",
        }),
      );

      // The original is deleted; its confirmed correction (08:00–13:00) is
      // deleted too, and the correction of that (08:00–14:00) is live.
      expect(await restoreWorkEventAsAdminAction(original.id)).toEqual({
        ok: true,
        data: { success: true },
      });
    });

    // An edit never gives the entry to another Schulbegleiter (decided
    // 2026-12-21), so their covered time never comes into it: the edit is
    // refused for the person before any overlap is looked at.
    it("refuses a correction that would give the entry to another Schulbegleiter, also onto their covered time", async () => {
      const entry = await signedEntry({ userId: sb.id, childId: mia });
      await signedEntry({
        userId: other.id,
        childId: mia,
        startTime: "10:00",
        endTime: "11:00",
      });
      actAs(admin);

      expect(
        await updateWorkEventAsAdminAction(entry.id, {
          version: await shownVersion(entry.id),
          userId: other.id,
        }),
      ).toEqual({
        ok: false,
        error:
          "Die Schulbegleitung eines Eintrags kann nicht geändert werden. Bitte den Eintrag löschen und für die richtige Person neu anlegen.",
      });
    });

    it.each([
      {
        kind: PendingRequestKind.VERTRETUNG,
        resolve: resolveVertretungRequestAction,
      },
      {
        kind: PendingRequestKind.INDIRECT,
        resolve: resolveIndirectRequestAction,
      },
    ])(
      "refuses to assign a request ($kind) to the child at a covered time, and leaves it open",
      async ({ kind, resolve }) => {
        await signedEntry({
          userId: sb.id,
          childId: mia,
          startTime: "10:00",
          endTime: "11:00",
        });
        const request = await prisma.pendingVertretungRequest.create({
          data: {
            kind,
            substituteUserId: sb.id,
            childNameText: "M. Beispielkind",
            date: MONDAY_DATE,
            startTime: "08:00",
            endTime: "12:00",
            note: kind === PendingRequestKind.INDIRECT ? NOTE : null,
            signatureKey: `signatures/requests/${sb.id}/stored.png`,
          },
        });
        actAs(admin);

        expect(await resolve(request.id, { childId: mia })).toEqual({
          ok: false,
          error: takenForAdmin("10:00–11:00"),
        });

        expect(
          await prisma.pendingVertretungRequest.findUniqueOrThrow({
            where: { id: request.id },
          }),
        ).toMatchObject({
          status: PendingVertretungStatus.PENDING,
          resolvedChildId: null,
        });
        expect(await prisma.childVertretung.count()).toBe(0);
        expect(await liveEntries()).toHaveLength(1);
      },
    );
  });
  // Every way in checks again after it has locked the child, in the
  // transaction that writes (#412). A test per way: while another write holds
  // the child's lock and saves the time, the save waits, then sees that entry
  // and is refused. Without the lock it would check before that entry is
  // committed; without the second check it would save over it.
  describe("under the child's lock", () => {
    /** Holds Mia's lock and saves Sam's 08:00–12:00 in it. */
    async function lockMiaAndSaveTheMorning(tx: Prisma.TransactionClient) {
      await tx.$queryRaw`SELECT id FROM child WHERE id = ${mia} FOR UPDATE`;
      await tx.event.create({
        data: {
          userId: sb.id,
          childId: mia,
          type: "WORK",
          date: MONDAY_DATE,
          startTime: "08:00",
          endTime: "12:00",
          signatureKey: `signatures/events/${sb.id}/held.png`,
        },
      });
    }

    /**
     * Every signature image that was uploaded either signs a stored row, or
     * was deleted again: none is kept that signs nothing (#472's rule).
     */
    async function expectNoUnusedSignatureImage() {
      const uploaded = vi
        .mocked(uploadSignaturePng)
        .mock.calls.map(([key]) => key);
      const deleted = vi
        .mocked(deleteObjects)
        .mock.calls.flatMap(([keys]) => keys);
      const [events, requests] = await Promise.all([
        prisma.event.findMany({ select: { signatureKey: true } }),
        prisma.pendingVertretungRequest.findMany({
          select: { signatureKey: true },
        }),
      ]);
      const signing = new Set(
        [...events, ...requests].map((row) => row.signatureKey),
      );
      for (const key of uploaded) {
        expect(signing.has(key) !== deleted.includes(key)).toBe(true);
      }
    }

    const vertretung = {
      childNameText: CHILD_NAME,
      date: MONDAY,
      startTime: "09:00",
      endTime: "10:00",
      signaturePngBase64: SIGNATURE,
    };

    /** A Vertretung for Mia an admin already planned for Sam that Monday. */
    async function plannedVertretung() {
      const profile = await prisma.schoolAssistantProfile.findUniqueOrThrow({
        where: { userId: sb.id },
      });
      await prisma.childVertretung.create({
        data: {
          childId: mia,
          substituteProfileId: profile.id,
          date: MONDAY_DATE,
          startTime: "08:00",
          endTime: "12:00",
        },
      });
    }

    /** An open request of Sam for Monday 09:00–10:00. */
    async function openRequest(kind: PendingRequestKind) {
      return prisma.pendingVertretungRequest.create({
        data: {
          kind,
          substituteUserId: sb.id,
          childNameText: "M. Beispielkind",
          date: MONDAY_DATE,
          startTime: "09:00",
          endTime: "10:00",
          note: kind === PendingRequestKind.INDIRECT ? NOTE : null,
          signatureKey: `signatures/requests/${sb.id}/stored.png`,
        },
      });
    }

    it.each<{
      way: string;
      as: () => TestUser;
      before?: () => Promise<void>;
      act: () => Promise<unknown>;
      error: string;
    }>([
      {
        way: "the Schulbegleiter's work entry",
        as: () => sb,
        act: () =>
          createEventAction(work({ startTime: "09:00", endTime: "10:00" })),
        error: TAKEN,
      },
      {
        way: "the Schulbegleiter's indirect entry",
        as: () => sb,
        act: () =>
          createEventAction(
            work({
              type: "INDIRECT",
              startTime: "09:00",
              endTime: "10:00",
              note: NOTE,
            }),
          ),
        error: TAKEN,
      },
      {
        way: "a Vertretung with a matched name",
        as: () => sb,
        act: () =>
          createVertretungRequestAction({ ...vertretung, ...yesFor(mia) }),
        error: TAKEN,
      },
      {
        way: "a Vertretung an admin already planned",
        as: () => sb,
        before: plannedVertretung,
        act: () =>
          createVertretungRequestAction({ ...vertretung, ...yesFor(mia) }),
        error: TAKEN,
      },
      {
        way: "the admin's new entry",
        as: () => admin,
        act: () =>
          createWorkEventAsAdminAction({
            childId: mia,
            profileId: sbProfileId,
            date: MONDAY,
            startTime: "09:00",
            endTime: "10:00",
          }),
        error: takenForAdmin("08:00–12:00"),
      },
      {
        way: "the admin's decision on a Vertretung request",
        as: () => admin,
        act: async () =>
          resolveVertretungRequestAction(
            (await openRequest(PendingRequestKind.VERTRETUNG)).id,
            { childId: mia },
          ),
        error: takenForAdmin("08:00–12:00"),
      },
      {
        way: "the admin's decision on an indirect-service request",
        as: () => admin,
        act: async () =>
          resolveIndirectRequestAction(
            (await openRequest(PendingRequestKind.INDIRECT)).id,
            { childId: mia },
          ),
        error: takenForAdmin("08:00–12:00"),
      },
    ])(
      "$way waits for the lock, then sees the entry saved meanwhile and is refused",
      async ({ as, before, act, error }) => {
        await before?.();
        actAs(as());

        const { outcome, result } = await whileHeld(
          lockMiaAndSaveTheMorning,
          act,
        );

        expect(outcome).toBe("waiting");
        expect(result).toEqual({ ok: false, error });
        expect(await liveEntries()).toEqual([
          ["sb", "mia", "WORK", "08:00–12:00"],
        ]);
        expect(
          await prisma.pendingVertretungRequest.count({
            where: { status: { not: PendingVertretungStatus.PENDING } },
          }),
        ).toBe(0);
        // The refused save had uploaded its signature (the check before the
        // upload couldn't see the uncommitted entry); it is deleted again.
        await expectNoUnusedSignatureImage();
      },
    );

    it.each([
      { way: "work", entry: () => work() },
      {
        way: "indirect service",
        entry: () => work({ type: "INDIRECT", note: NOTE }),
      },
    ])(
      "saves only one of two identical $way entries sent at the same moment, and keeps no image of the other",
      async ({ entry }) => {
        actAs(sb);

        const answers = await Promise.all([
          createEventAction(entry()),
          createEventAction(entry()),
        ]);

        expect(answers.filter((answer) => answer.ok)).toHaveLength(1);
        expect(answers.filter((answer) => !answer.ok)).toEqual([
          { ok: false, error: TAKEN },
        ]);
        expect(await liveEntries()).toHaveLength(1);
        await expectNoUnusedSignatureImage();
      },
    );

    it("saves only one of two identical Vertretungen sent at the same moment, and keeps no image of the other", async () => {
      actAs(sb);
      const vertretungFromEight = {
        ...vertretung,
        startTime: "08:00",
        endTime: "12:00",
        ...yesFor(mia),
      };

      const answers = await Promise.all([
        createVertretungRequestAction(vertretungFromEight),
        createVertretungRequestAction(vertretungFromEight),
      ]);

      expect(answers.filter((answer) => answer.ok)).toHaveLength(1);
      expect(answers.filter((answer) => !answer.ok)).toEqual([
        { ok: false, error: TAKEN },
      ]);
      expect(await liveEntries()).toHaveLength(1);
      expect(await prisma.pendingVertretungRequest.count()).toBe(1);
      await expectNoUnusedSignatureImage();
    });

    // Two saves that each lock two children must lock them in the same
    // order, or each can hold one child and wait for the other (a deadlock:
    // the database then cancels one of them). Here the first save waits for
    // the first child while the second, sent in the other order, could take
    // the second child first.
    it("saves two entries for the same two children, sent at once in opposite order, without a deadlock", async () => {
      const [first, second] = [mia, lea].sort();
      actAs(sb);

      const held = await holdLocks(
        (tx) =>
          tx.$queryRaw`SELECT id FROM child WHERE id = ${first} FOR UPDATE`,
      );
      let one, other;
      try {
        one = createEventAction(
          work({
            childIds: [first, second],
            startTime: "08:00",
            endTime: "09:00",
          }),
        );
        await held.waitedForBy(1);
        other = createEventAction(
          work({
            childIds: [second, first],
            startTime: "10:00",
            endTime: "11:00",
          }),
        );
        // Both wait for the first child now; in the other order the second
        // save would hold the second child while it waits.
        await held.waitedForBy(2);
      } finally {
        await held.release();
      }

      expect(await Promise.all([one, other])).toEqual([
        { ok: true, data: expect.anything() },
        { ok: true, data: expect.anything() },
      ]);
      expect(await liveEntries()).toHaveLength(4);
    });
  });
});
