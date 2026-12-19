import { beforeEach, describe, expect, it, vi } from "vitest";
import { unstable_rethrow } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { uploadSignaturePng } from "@/lib/storage";
import { Role } from "@/generated/prisma";
import {
  confirmWorkEventsAction,
  createEventAction,
  createIndirectEventByNameAction,
  createPoolWorkEventAction,
  deleteEventAction,
} from "@/features/timesheet/actions";
import type { CreateEventInput } from "@/features/timesheet/schemas";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  asText,
  assign,
  auditRecords,
  createChild,
  createEntry,
  createMonthlyReport,
  createPool,
  createSchoolAssistant,
  createUser,
  createVertretung,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
  signedEntry,
} from "./helpers";

// What a Schulbegleiter may book: work only for their own children (by
// assignment on that weekday, or by a Vertretung on that day), indirect
// service for any one child with a note (#423), nothing in a month already
// handed over.
// These entries are the signed record billing is built on, so every refusal
// checks that no entry, no audit record and no signature image was stored.

const MONDAY = "2026-11-02";
const TUESDAY = "2026-11-03";
const WEDNESDAY = "2026-11-04";
const NEXT_WEDNESDAY = "2026-11-11";
const SATURDAY = "2026-11-07";
const SUNDAY = "2026-11-08";
const OCTOBER_MONDAY = "2026-10-05";
const NOTE = "Elterngespräch vorbereitet";

const NOT_ASSIGNED = "Ein Kind ist diesem Konto nicht zugewiesen.";
const LOCKED =
  "Der Monat wurde bereits an die Lehrkraft übergeben und ist gesperrt.";

/** redirect(), notFound() and the like: errors Next.js uses to stop a request. */
function isNextInterrupt(error: unknown) {
  try {
    unstable_rethrow(error);
    return false;
  } catch {
    return true;
  }
}

/**
 * Whether an action refused the request: an error answer ({ ok: false }), or
 * a stop by an auth guard. Guards stop a request by throwing: with redirect()
 * in the app, with a "test auth guard" error in tests (tests/setup.ts). Any
 * other error is not a refusal.
 */
function isRefusal(answer: unknown): boolean {
  if (typeof answer === "object" && answer !== null && "threw" in answer) {
    const error = answer.threw;
    return (
      isNextInterrupt(error) ||
      (error instanceof Error && error.message.startsWith("test auth guard:"))
    );
  }
  return (answer as { ok?: unknown } | null)?.ok === false;
}

describeDb("Schulbegleiter entries: who may book what, and when", () => {
  let sb: TestUser;
  let profileId: string;
  let other: TestUser;
  let otherProfileId: string;
  // Ben and Lea are the Schulbegleiter's on Mondays; Ole is the other
  // Schulbegleiter's on Mondays.
  let ben: string;
  let lea: string;
  let ole: string;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    ({
      user: sb,
      profile: { id: profileId },
    } = await createSchoolAssistant());
    ({
      user: other,
      profile: { id: otherProfileId },
    } = await createSchoolAssistant());
    ben = (await createChild({ firstName: "Ben", lastName: "Beispiel" })).id;
    lea = (await createChild({ firstName: "Lea", lastName: "Muster" })).id;
    ole = (await createChild({ firstName: "Ole", lastName: "Probe" })).id;
    await assign(ben, profileId, 0);
    await assign(lea, profileId, 0);
    await assign(ole, otherProfileId, 0);
  });

  function work(overrides: Partial<CreateEventInput> = {}): CreateEventInput {
    return {
      type: "WORK",
      date: MONDAY,
      childIds: [ben],
      startTime: "08:00",
      endTime: "12:00",
      signaturePngBase64: SIGNATURE,
      ...overrides,
    };
  }

  function indirect(
    overrides: Partial<CreateEventInput> = {},
  ): CreateEventInput {
    return {
      type: "INDIRECT",
      date: MONDAY,
      childIds: [ben],
      startTime: "13:00",
      endTime: "14:00",
      note: NOTE,
      signaturePngBase64: SIGNATURE,
      ...overrides,
    };
  }

  /** No entry, no audit record and no signature image. */
  async function expectNothingStored() {
    expect(await prisma.event.count()).toBe(0);
    expect(await auditRecords()).toEqual([]);
    expect(uploadSignaturePng).not.toHaveBeenCalled();
  }

  /** The action's answer, or what it threw. */
  async function answerOf<T>(request: Promise<T>) {
    try {
      return await request;
    } catch (error) {
      return { threw: error };
    }
  }

  it.each([
    { what: "work", input: () => work() },
    { what: "indirect service", input: () => indirect() },
  ])(
    "refuses $what from anonymous callers, and stores nothing",
    async ({ input }) => {
      actAs(null);

      await expect(createEventAction(input())).rejects.toThrow("not signed in");
      await expectNothingStored();
    },
  );

  describe("work for children (WORK)", () => {
    it("stores one row per child under one signature, each with its audit record", async () => {
      actAs(sb);

      const result = ok(
        await createEventAction(work({ childIds: [ben, lea], note: NOTE })),
      );

      expect(result.createdCount).toBe(2);
      const rows = await prisma.event.findMany();
      expect(rows.map((r) => r.childId).sort()).toEqual([ben, lea].sort());
      for (const row of rows) {
        expect(row).toMatchObject({
          type: "WORK",
          userId: sb.id,
          date: dateOnly(MONDAY),
          startTime: "08:00",
          endTime: "12:00",
          note: NOTE,
          signatureKey: result.signatureKey,
          deleted: false,
        });
      }
      expect(uploadSignaturePng).toHaveBeenCalledTimes(1);
      expect(uploadSignaturePng).toHaveBeenCalledWith(
        result.signatureKey,
        SIGNATURE,
      );
      const records = await auditRecords();
      expect(
        records.map((r) => [r.action, r.objectId, r.childId, r.actorUserId]),
      ).toEqual(
        expect.arrayContaining(
          rows.map((row) => ["ENTRY_CREATED", row.id, row.childId, sb.id]),
        ),
      );
      expect(records).toHaveLength(2);
      expect(asText(records)).not.toContain("Elterngespräch");
    });

    it.each([
      {
        whose: "a child no one is assigned to",
        child: async () => (await createChild()).id,
      },
      { whose: "another Schulbegleiter's child", child: async () => ole },
    ])("is refused for $whose, and stores nothing", async ({ child }) => {
      const childId = await child();
      actAs(sb);

      expect(await createEventAction(work({ childIds: [childId] }))).toEqual({
        ok: false,
        error: NOT_ASSIGNED,
      });
      await expectNothingStored();
    });

    it("is refused on a weekday the child is not assigned to the Schulbegleiter", async () => {
      actAs(sb);

      expect(await createEventAction(work({ date: TUESDAY }))).toEqual({
        ok: false,
        error: NOT_ASSIGNED,
      });
      await expectNothingStored();
    });

    it("is refused as a whole when one of the children is not the Schulbegleiter's", async () => {
      actAs(sb);

      expect(await createEventAction(work({ childIds: [ben, ole] }))).toEqual({
        ok: false,
        error: NOT_ASSIGNED,
      });
      // Not even Ben's row is stored.
      await expectNothingStored();
    });

    it("is allowed for a child covered by a Vertretung that day, next to an assigned child", async () => {
      await createVertretung(ole, profileId, { date: MONDAY });
      actAs(sb);

      const result = ok(
        await createEventAction(work({ childIds: [ben, ole] })),
      );

      expect(result.createdCount).toBe(2);
      const rows = await prisma.event.findMany();
      expect(rows.map((r) => [r.userId, r.childId]).sort()).toEqual(
        [
          [sb.id, ben],
          [sb.id, ole],
        ].sort(),
      );
      expect(
        (await auditRecords()).map((r) => [r.action, r.childId]).sort(),
      ).toEqual(
        [
          ["ENTRY_CREATED", ben],
          ["ENTRY_CREATED", ole],
        ].sort(),
      );
    });

    it("gives no access through a Vertretung on another day, or one planned for someone else", async () => {
      // The Schulbegleiter covers Ole on one Wednesday only.
      await createVertretung(ole, profileId, { date: WEDNESDAY });
      // A third Schulbegleiter covers a new child on that Wednesday.
      const third = await createSchoolAssistant();
      const mia = (await createChild()).id;
      await createVertretung(mia, third.profile.id, { date: WEDNESDAY });
      actAs(sb);

      expect(
        await createEventAction(
          work({ date: NEXT_WEDNESDAY, childIds: [ole] }),
        ),
      ).toEqual({ ok: false, error: NOT_ASSIGNED });
      expect(
        await createEventAction(work({ date: WEDNESDAY, childIds: [mia] })),
      ).toEqual({ ok: false, error: NOT_ASSIGNED });
      await expectNothingStored();
    });

    // Admin and owner accounts have no children assigned. The test accepts
    // any refusal, not one message: what matters is that nothing is
    // stored.
    it.each([Role.ADMIN, Role.OWNER])(
      "is refused for an %s, and stores nothing",
      async (role) => {
        actAs(await createUser(role));

        expect(await answerOf(createEventAction(work()))).toSatisfy(isRefusal);
        await expectNothingStored();
      },
    );

    describe("the form's checks", () => {
      beforeEach(async () => {
        // Ben is also the Schulbegleiter's at the weekend, so the assignment
        // check passes and only the form's checks decide.
        await assign(ben, profileId, 5);
        await assign(ben, profileId, 6);
      });

      it.each([
        {
          what: "without a child",
          overrides: { childIds: [] },
          error: "Mindestens ein Kind auswählen.",
        },
        {
          what: "on a Saturday",
          overrides: { date: SATURDAY },
          error: "Reguläre Arbeit ist nur an Werktagen möglich.",
        },
        {
          what: "on a Sunday",
          overrides: { date: SUNDAY },
          error: "Reguläre Arbeit ist nur an Werktagen möglich.",
        },
        {
          what: "without a start time",
          overrides: { startTime: undefined },
          error: "Startzeit fehlt.",
        },
        {
          what: "without an end time",
          overrides: { endTime: undefined },
          error: "Endzeit fehlt.",
        },
        {
          what: "ending when it starts",
          overrides: { startTime: "08:00", endTime: "08:00" },
          error: "Ende muss nach Start liegen.",
        },
        {
          what: "ending before it starts",
          overrides: { startTime: "12:00", endTime: "08:00" },
          error: "Ende muss nach Start liegen.",
        },
        {
          what: "with a time not written as HH:MM",
          overrides: { startTime: "8:00" },
          error: "Ungültige Zeit.",
        },
        // #399: a time must be a real clock time, 00:00 to 23:59.
        {
          what: "ending at 25:00",
          overrides: { endTime: "25:00" },
          error: "Ungültige Zeit.",
        },
        {
          what: "starting at 07:75",
          overrides: { startTime: "07:75" },
          error: "Ungültige Zeit.",
        },
        // #399: "24:00", the end of the day, ends an entry; nothing starts
        // there.
        {
          what: "starting at 24:00",
          overrides: { startTime: "24:00", endTime: "24:00" },
          error: "Ungültige Zeit.",
        },
        {
          what: "without a real signature",
          overrides: { signaturePngBase64: "abc" },
          error: "Unterschrift fehlt.",
        },
      ] satisfies {
        what: string;
        overrides: Partial<CreateEventInput>;
        error: string;
      }[])(
        "refuses work $what, and stores nothing",
        async ({ overrides, error }) => {
          actAs(sb);

          expect(await createEventAction(work(overrides))).toEqual({
            ok: false,
            error,
          });
          await expectNothingStored();
        },
      );

      // #399, decided 2026-12-19: "24:00" stays allowed as an end time.
      it("saves work ending at 24:00, the end of the day (#399)", async () => {
        actAs(sb);

        ok(
          await createEventAction(
            work({ startTime: "20:00", endTime: "24:00" }),
          ),
        );

        expect(
          await prisma.event.findMany({
            select: { startTime: true, endTime: true },
          }),
        ).toEqual([{ startTime: "20:00", endTime: "24:00" }]);
      });

      // The two tests below expect the exact message of the date check, so a
      // refusal for any other reason (an assignment check that reads the
      // weekday wrongly, say) cannot make them pass by accident. They were
      // the bugs NEW-1 and NEW-3 (#93), fixed by #362;
      // tests/db/impossible-dates.test.ts covers more dates.

      // NEW-1: the date check once wanted only digits, so 30 February was
      // stored as another day (2 March).
      it("refuses an impossible date such as 30 February, and stores nothing", async () => {
        actAs(sb);

        // 2026-02-30 rolls over to Monday 2 March, a day Ben is assigned.
        expect(await createEventAction(work({ date: "2026-02-30" }))).toEqual({
          ok: false,
          error: "Ungültiges Datum.",
        });
        await expectNothingStored();
      });

      // NEW-3: the assignment check runs before the form's checks, and once
      // read the date unchecked, so an empty date reached the database query
      // as an invalid date and the request failed with an unexpected error
      // (PrismaClientValidationError) instead of "Ungültiges Datum.".
      it("refuses an empty date with the form's message, and stores nothing", async () => {
        actAs(sb);

        expect(await createEventAction(work({ date: "" }))).toEqual({
          ok: false,
          error: "Ungültiges Datum.",
        });
        await expectNothingStored();
      });
    });
  });

  describe("indirect service (INDIRECT)", () => {
    it.each([
      {
        what: "without a note",
        overrides: () => ({ note: undefined }),
        error: "Notiz ist Pflicht (mind. 1 Zeichen).",
      },
      {
        what: "with a note of only spaces",
        overrides: () => ({ note: "   " }),
        error: "Notiz ist Pflicht (mind. 1 Zeichen).",
      },
      {
        what: "for two children",
        overrides: () => ({ childIds: [ben, lea] }),
        error: "Für eine indirekte Leistung genau ein Kind auswählen.",
      },
      {
        what: "without a child",
        overrides: () => ({ childIds: [] }),
        error: "Für eine indirekte Leistung genau ein Kind auswählen.",
      },
      {
        what: "without times",
        overrides: () => ({ startTime: undefined, endTime: undefined }),
        error: "Startzeit fehlt.",
      },
      {
        what: "ending before it starts",
        overrides: () => ({ startTime: "14:00", endTime: "13:00" }),
        error: "Ende muss nach Start liegen.",
      },
    ] satisfies {
      what: string;
      overrides: () => Partial<CreateEventInput>;
      error: string;
    }[])(
      "is refused $what, and stores nothing",
      async ({ overrides, error }) => {
        actAs(sb);

        expect(await createEventAction(indirect(overrides()))).toEqual({
          ok: false,
          error,
        });
        await expectNothingStored();
      },
    );

    // Decided (#423, item 1): indirect service may be recorded for any child,
    // not only for the Schulbegleiter's own. #423 lists such entries for the
    // admin to check.
    it("is accepted for another Schulbegleiter's child", async () => {
      actAs(sb);

      const result = ok(await createEventAction(indirect({ childIds: [ole] })));

      expect(result.createdCount).toBe(1);
      const rows = await prisma.event.findMany();
      expect(rows).toEqual([
        expect.objectContaining({
          type: "INDIRECT",
          userId: sb.id,
          childId: ole,
          date: dateOnly(MONDAY),
          startTime: "13:00",
          endTime: "14:00",
          note: NOTE,
          signatureKey: result.signatureKey,
          deleted: false,
        }),
      ]);
      expect(uploadSignaturePng).toHaveBeenCalledTimes(1);
      expect(uploadSignaturePng).toHaveBeenCalledWith(
        result.signatureKey,
        SIGNATURE,
      );
      expect(
        (await auditRecords()).map((r) => [
          r.action,
          r.objectId,
          r.childId,
          r.actorUserId,
        ]),
      ).toEqual([["ENTRY_CREATED", rows[0].id, ole, sb.id]]);
    });

    // Decided (#423, item 1): the same when the child is given by name.
    it("is accepted by name for another Schulbegleiter's child", async () => {
      actAs(sb);

      expect(
        ok(
          await createIndirectEventByNameAction({
            childNameText: "Ole Probe",
            date: MONDAY,
            startTime: "13:00",
            endTime: "14:00",
            note: NOTE,
            signaturePngBase64: SIGNATURE,
          }),
        ),
      ).toEqual({ status: "CREATED" });

      const rows = await prisma.event.findMany();
      expect(rows).toEqual([
        expect.objectContaining({
          type: "INDIRECT",
          userId: sb.id,
          childId: ole,
          date: dateOnly(MONDAY),
          startTime: "13:00",
          endTime: "14:00",
          note: NOTE,
          signatureKey: expect.stringMatching(`^signatures/events/${sb.id}/`),
          deleted: false,
        }),
      ]);
      expect(uploadSignaturePng).toHaveBeenCalledTimes(1);
      expect(uploadSignaturePng).toHaveBeenCalledWith(
        rows[0].signatureKey,
        SIGNATURE,
      );
      expect(
        (await auditRecords()).map((r) => [
          r.action,
          r.objectId,
          r.childId,
          r.actorUserId,
        ]),
      ).toEqual([["ENTRY_CREATED", rows[0].id, ole, sb.id]]);
    });
  });

  describe("pool work", () => {
    it.each([
      {
        what: "on a Saturday",
        overrides: { date: SATURDAY },
        error: "Reguläre Arbeit ist nur an Werktagen möglich.",
      },
      {
        what: "ending when it starts",
        overrides: { startTime: "08:00", endTime: "08:00" },
        error: "Ende muss nach Start liegen.",
      },
      {
        what: "ending before it starts",
        overrides: { startTime: "12:00", endTime: "08:00" },
        error: "Ende muss nach Start liegen.",
      },
    ])("is refused $what, and stores nothing", async ({ overrides, error }) => {
      await createPool({ profileIds: [profileId] });
      actAs(sb);

      expect(
        await createPoolWorkEventAction({
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
          ...overrides,
        }),
      ).toEqual({ ok: false, error });
      await expectNothingStored();
    });
  });

  describe("a month already handed over", () => {
    it.each([
      {
        what: "work",
        create: () => createEventAction(work()),
      },
      {
        what: "indirect service",
        create: () => createEventAction(indirect()),
      },
      {
        what: "pool work",
        create: () =>
          createPoolWorkEventAction({
            date: MONDAY,
            startTime: "08:00",
            endTime: "12:00",
            signaturePngBase64: SIGNATURE,
          }),
      },
    ])("refuses new $what, and stores nothing", async ({ create }) => {
      await createPool({ profileIds: [profileId] });
      await createMonthlyReport(sb.id);
      actAs(sb);

      expect(await create()).toEqual({ ok: false, error: LOCKED });
      await expectNothingStored();
    });

    it("locks only that month, and only for the Schulbegleiter who handed it over", async () => {
      // The other Schulbegleiter handed over November; this one October.
      await createMonthlyReport(other.id);
      await createMonthlyReport(sb.id, { month: 10 });
      actAs(sb);

      expect(await createEventAction(work({ date: OCTOBER_MONDAY }))).toEqual({
        ok: false,
        error: LOCKED,
      });
      await expectNothingStored();
      ok(await createEventAction(work()));

      const rows = await prisma.event.findMany();
      expect(rows.map((r) => r.date)).toEqual([dateOnly(MONDAY)]);
    });

    it.each([
      {
        what: "indirect service",
        entry: () =>
          signedEntry({
            userId: sb.id,
            type: "INDIRECT",
            childId: ben,
            note: NOTE,
          }),
      },
      {
        what: "pool work",
        entry: async () =>
          signedEntry({
            userId: sb.id,
            poolId: (await createPool({ profileIds: [profileId] })).id,
          }),
      },
    ])(
      "refuses withdrawing own $what, and changes nothing",
      async ({ entry }) => {
        const { id } = await entry();
        await createMonthlyReport(sb.id);
        actAs(sb);

        expect(await deleteEventAction(id)).toEqual({
          ok: false,
          error: LOCKED,
        });
        expect(
          (await prisma.event.findUniqueOrThrow({ where: { id } })).deleted,
        ).toBe(false);
        expect(await auditRecords()).toEqual([]);
      },
    );

    // Decided (E7, #414): the Schulbegleiter may confirm an admin's
    // correction in a handed-over month. So confirming does not check the
    // month lock, unlike creating and withdrawing.
    it("still lets the Schulbegleiter confirm an admin's correction", async () => {
      const correction = await createEntry({ userId: sb.id, childId: ben });
      await createMonthlyReport(sb.id);
      actAs(sb);

      expect(
        ok(
          await confirmWorkEventsAction({
            eventIds: [correction.id],
            signaturePngBase64: SIGNATURE,
          }),
        ),
      ).toEqual({ confirmedCount: 1 });

      const { signatureKey } = await prisma.event.findUniqueOrThrow({
        where: { id: correction.id },
      });
      expect(signatureKey).toMatch(`signatures/events/${sb.id}/confirm-`);
      expect(uploadSignaturePng).toHaveBeenCalledTimes(1);
      expect(uploadSignaturePng).toHaveBeenCalledWith(signatureKey, SIGNATURE);
      expect(
        (await auditRecords()).map((r) => [
          r.action,
          r.objectId,
          r.actorUserId,
        ]),
      ).toEqual([["ENTRY_SIGNED", correction.id, sb.id]]);
    });
  });

  describe("confirming an admin's correction", () => {
    /**
     * Two confirmations that can sign nothing: the Schulbegleiter's, for
     * someone else's correction, an entry already signed and one that does
     * not exist; then an admin's, for the Schulbegleiter's correction. Returns
     * the entries and both answers (or what a request threw).
     */
    async function confirmNothingSignable() {
      const othersCorrection = await createEntry({
        userId: other.id,
        childId: ole,
      });
      const alreadySigned = await signedEntry({ userId: sb.id, childId: ben });
      const sbsCorrection = await createEntry({ userId: sb.id, childId: ben });

      actAs(sb);
      const bySchulbegleiter = await answerOf(
        confirmWorkEventsAction({
          eventIds: [othersCorrection.id, alreadySigned.id, "no-such-entry"],
          signaturePngBase64: SIGNATURE,
        }),
      );
      actAs(await createUser(Role.ADMIN));
      const byAdmin = await answerOf(
        confirmWorkEventsAction({
          eventIds: [sbsCorrection.id],
          signaturePngBase64: SIGNATURE,
        }),
      );

      return {
        othersCorrection,
        alreadySigned,
        sbsCorrection,
        answers: [bySchulbegleiter, byAdmin],
      };
    }

    it("signs nothing that is not the caller's own unsigned correction", async () => {
      const {
        othersCorrection,
        alreadySigned,
        sbsCorrection,
        answers: [bySchulbegleiter, byAdmin],
      } = await confirmNothingSignable();

      // Today the Schulbegleiter's request succeeds with nothing signed. A fix
      // of #414 may refuse it instead; then change this answer, not the rows
      // below.
      expect(bySchulbegleiter).toEqual({
        ok: true,
        data: { confirmedCount: 0 },
      });
      // The admin has no correction of their own to confirm. Either answer
      // counts, "0 signed" or a refusal, as long as nothing is signed.
      expect(isRefusal(byAdmin) ? "refused" : byAdmin).toBeOneOf([
        "refused",
        { ok: true, data: { confirmedCount: 0 } },
      ]);
      const rows = await prisma.event.findMany();
      expect(
        Object.fromEntries(rows.map((r) => [r.id, r.signatureKey])),
      ).toEqual({
        [othersCorrection.id]: null,
        [alreadySigned.id]: alreadySigned.signatureKey,
        [sbsCorrection.id]: null,
      });
      expect(await auditRecords()).toEqual([]);
    });
  });
});
