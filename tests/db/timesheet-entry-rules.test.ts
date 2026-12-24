import { beforeEach, describe, expect, it, vi } from "vitest";
import { unstable_rethrow } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { deleteObjects, uploadSignaturePng } from "@/lib/storage";
import { Role } from "@/generated/prisma";
import { generateCostBearerExportAction } from "@/features/kostentraeger-export/actions";
import {
  confirmWorkEventsAction,
  createEventAction,
  createIndirectEventByNameAction,
  createPoolWorkEventAction,
  deleteEventAction,
  rejectCorrectionAction,
} from "@/features/timesheet/actions";
import type { CreateEventInput } from "@/features/timesheet/schemas";
import { CONFIRMATION_OUTDATED } from "@/features/timesheet/entries-awaiting-confirmation";
import {
  createVertretungRequestAction,
  markRequestsCheckedAction,
} from "@/features/vertretung-requests/actions";
import { actAs, type TestUser } from "../session";
import { describeInEachTimeZone } from "../time-zone";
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
  databaseSnapshot,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
  signedEntry,
  shownEntries,
  yesFor,
} from "./helpers";
import { csvRows } from "../files";

// What a Schulbegleiter may book: work only for their own children (by
// assignment on that weekday, or by a Vertretung on that day), indirect
// service for any one child with a note (#423): by the child's id for a
// child they see that day, by the child's name for any other. Nothing in a
// month already handed over.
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
const NO_DELETE =
  "Eine Korrektur der Verwaltung können Sie nicht löschen. Bitte bestätigen oder ablehnen.";
const CANNOT_REJECT = "Die Korrektur kann nicht abgelehnt werden:";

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

    // Since 2026-12-24: direct work by a child's id doesn't count a
    // Vertretung whose typed-name match still waits for an admin's check.
    // The Schulbegleiter doesn't see such a Vertretung until then (decided
    // 2026-12-23). Every other Vertretung counts, as the tests above show.
    describe("for a child whose Vertretung was matched by its typed name", () => {
      beforeEach(async () => {
        actAs(sb);
        expect(
          ok(
            await createVertretungRequestAction({
              childNameText: "Ole Probe",
              date: MONDAY,
              startTime: "08:00",
              endTime: "10:00",
              signaturePngBase64: SIGNATURE,
            }),
          ),
        ).toEqual({ status: "QUEUED" });
        // The match plans nothing (the calendar rework): its request, matched
        // and waiting for the check, and its entry are what it wrote.
        expect(
          await prisma.pendingVertretungRequest.count({
            where: { matchedChildId: ole, awaitingAdminCheck: true },
          }),
        ).toBe(1);
        vi.mocked(uploadSignaturePng).mockClear();
      });

      const laterThatDay = () =>
        work({ childIds: [ole], startTime: "10:00", endTime: "12:00" });

      it("is refused while an admin has not checked the match, and changes nothing", async () => {
        const before = await databaseSnapshot();

        expect(await createEventAction(laterThatDay())).toEqual({
          ok: false,
          error: NOT_ASSIGNED,
        });
        expect(uploadSignaturePng).not.toHaveBeenCalled();
        expect(await databaseSnapshot()).toEqual(before);
      });

      // A match plans nothing (the calendar rework), so a Vertretung an
      // admin plans for the child that day is the admin's own, and counts
      // while the match waits, as the day view shows it.
      it("is saved while the match waits when an admin plans a Vertretung for the child that day", async () => {
        await createVertretung(ole, profileId, {
          date: MONDAY,
          startTime: "12:00",
          endTime: "14:00",
        });

        const result = ok(await createEventAction(laterThatDay()));

        expect(result.createdCount).toBe(1);
        expect(
          await prisma.event.count({
            where: { requestId: null, childId: ole, userId: sb.id },
          }),
        ).toBe(1);
      });

      it("is saved once an admin has checked the match", async () => {
        const request =
          await prisma.pendingVertretungRequest.findFirstOrThrow();
        actAs(await createUser(Role.ADMIN));
        ok(await markRequestsCheckedAction({ ids: [request.id] }));
        actAs(sb);

        const result = ok(await createEventAction(laterThatDay()));

        expect(result.createdCount).toBe(1);
        expect(
          await prisma.event.findMany({
            where: { requestId: null },
            select: {
              type: true,
              userId: true,
              childId: true,
              startTime: true,
              endTime: true,
              signatureKey: true,
            },
          }),
        ).toEqual([
          {
            type: "WORK",
            userId: sb.id,
            childId: ole,
            startTime: "10:00",
            endTime: "12:00",
            signatureKey: result.signatureKey,
          },
        ]);
      });
    });

    // A Vertretung for a child they see, confirmed with "Ja", is saved at
    // once, without a check (decided 2026-12-23 and 2026-12-24), and counts
    // like any other.
    it("counts a Vertretung their own save wrote at once for a child of theirs", async () => {
      actAs(sb);
      expect(
        ok(
          await createVertretungRequestAction({
            childNameText: "Ben Beispiel",
            date: WEDNESDAY,
            startTime: "08:00",
            endTime: "10:00",
            signaturePngBase64: SIGNATURE,
            ...yesFor(ben),
          }),
        ),
      ).toEqual({ status: "CREATED" });

      const result = ok(
        await createEventAction(
          work({ date: WEDNESDAY, startTime: "10:00", endTime: "12:00" }),
        ),
      );

      expect(result.createdCount).toBe(1);
    });

    /** A Vertretung by the child's name, as the entry form sends it. */
    const vertretungByName = (date: string) => ({
      childNameText: "Ole Probe",
      date,
      startTime: "08:00",
      endTime: "10:00",
      signaturePngBase64: SIGNATURE,
    });

    it.each([
      {
        whose: "another Schulbegleiter's Vertretung matched that day",
        match: async () => {
          actAs((await createSchoolAssistant()).user);
          return createVertretungRequestAction(vertretungByName(MONDAY));
        },
      },
      {
        whose: "their own Vertretung matched on another day",
        match: async () => {
          actAs(sb);
          return createVertretungRequestAction(vertretungByName(TUESDAY));
        },
      },
      {
        whose: "their own indirect service matched that day",
        match: async () => {
          actAs(sb);
          return createIndirectEventByNameAction({
            childNameText: "Ole Probe",
            date: MONDAY,
            startTime: "13:00",
            endTime: "14:00",
            note: NOTE,
            signaturePngBase64: SIGNATURE,
          });
        },
      },
    ])(
      "still counts an admin's Vertretung when $whose waits for the check",
      async ({ match }) => {
        expect(ok(await match())).toEqual({ status: "QUEUED" });
        await createVertretung(ole, profileId, { date: MONDAY });
        actAs(sb);

        const result = ok(
          await createEventAction(
            work({ childIds: [ole], startTime: "10:00", endTime: "12:00" }),
          ),
        );

        expect(result.createdCount).toBe(1);
        expect(
          await prisma.event.count({
            where: {
              userId: sb.id,
              childId: ole,
              date: dateOnly(MONDAY),
              type: "WORK",
              requestId: null,
            },
          }),
        ).toBe(1);
      },
    );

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
        what: "without a list of children",
        overrides: () => ({ childIds: undefined }),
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

    // Decided 2026-12-24: by the child's id, indirect service is saved only
    // for a child the Schulbegleiter sees that day: one they support with a
    // Zuweisung, or one with a Vertretung planned for them that day. Those
    // are the children whose typed name is saved at once too
    // (createIndirectEventByName). Any other child is recorded by name, and
    // an admin checks it (decided 2026-12-23, the test after this block).
    describe("by the child's id", () => {
      /** The one stored entry: the signed indirect service for the child. */
      async function expectSavedFor(
        childId: string,
        date: string,
        result: { createdCount: number; signatureKey: string },
      ) {
        expect(result.createdCount).toBe(1);
        const rows = await prisma.event.findMany();
        expect(rows).toEqual([
          expect.objectContaining({
            type: "INDIRECT",
            userId: sb.id,
            childId,
            date: dateOnly(date),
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
        ).toEqual([["ENTRY_CREATED", rows[0].id, childId, sb.id]]);
      }

      it("is saved for a child the Schulbegleiter supports with a Zuweisung", async () => {
        actAs(sb);

        const result = ok(await createEventAction(indirect()));

        await expectSavedFor(ben, MONDAY, result);
      });

      it("is saved for a child they cover by a Vertretung that day", async () => {
        await createVertretung(ole, profileId, { date: MONDAY });
        actAs(sb);

        const result = ok(
          await createEventAction(indirect({ childIds: [ole] })),
        );

        await expectSavedFor(ole, MONDAY, result);
      });

      // Ben's Zuweisung is on Mondays. Indirect service by his name is saved
      // at once on any day once the Schulbegleiter confirms him, so it is by
      // his id too.
      it("is saved for a child of theirs on a day without their Zuweisung, as by the child's name", async () => {
        actAs(sb);

        const result = ok(
          await createEventAction(indirect({ date: WEDNESDAY })),
        );
        await expectSavedFor(ben, WEDNESDAY, result);

        expect(
          ok(
            await createIndirectEventByNameAction({
              childNameText: "Ben Beispiel",
              date: WEDNESDAY,
              startTime: "15:00",
              endTime: "16:00",
              note: NOTE,
              signaturePngBase64: SIGNATURE,
              ...yesFor(ben),
            }),
          ),
        ).toEqual({ status: "CREATED" });
        expect(
          await prisma.event.count({
            where: { childId: ben, date: dateOnly(WEDNESDAY) },
          }),
        ).toBe(2);
        expect(await prisma.pendingVertretungRequest.count()).toBe(0);
      });

      it.each([
        { whose: "another Schulbegleiter's child", child: async () => ole },
        {
          whose: "a child no one is assigned to",
          child: async () => (await createChild()).id,
        },
        {
          whose: "a child id that is no child's",
          child: async () => "kein-kind",
        },
      ])(
        "is refused for $whose with the same message, and changes nothing",
        async ({ child }) => {
          const childId = await child();
          const before = await databaseSnapshot();
          actAs(sb);

          expect(
            await createEventAction(indirect({ childIds: [childId] })),
          ).toEqual({ ok: false, error: NOT_ASSIGNED });
          await expectNothingStored();
          expect(await databaseSnapshot()).toEqual(before);
        },
      );

      it("is refused for a child whose Vertretung is on another day, or planned for someone else", async () => {
        // The Schulbegleiter covers Ole on one Wednesday only.
        await createVertretung(ole, profileId, { date: WEDNESDAY });
        // A third Schulbegleiter covers a new child on that Wednesday.
        const third = await createSchoolAssistant();
        const mia = (await createChild()).id;
        await createVertretung(mia, third.profile.id, { date: WEDNESDAY });
        actAs(sb);

        for (const [date, childId] of [
          [MONDAY, ole],
          [NEXT_WEDNESDAY, ole],
          [WEDNESDAY, mia],
        ]) {
          expect(
            await createEventAction(indirect({ date, childIds: [childId] })),
          ).toEqual({ ok: false, error: NOT_ASSIGNED });
        }
        await expectNothingStored();
      });

      // A Vertretung typed by a name that matched one child doesn't show to
      // the Schulbegleiter until an admin has checked the match (decided
      // 2026-12-23), so indirect service by that child's name goes to the
      // admin too.
      it("is refused for a child whose Vertretung, matched by name, an admin has not checked yet", async () => {
        actAs(sb);
        expect(
          ok(
            await createVertretungRequestAction({
              childNameText: "Ole Probe",
              date: MONDAY,
              startTime: "08:00",
              endTime: "12:00",
              signaturePngBase64: SIGNATURE,
            }),
          ),
        ).toEqual({ status: "QUEUED" });
        // The match plans nothing (the calendar rework): its request, matched
        // and waiting for the check, and its entry are what it wrote.
        expect(
          await prisma.pendingVertretungRequest.count({
            where: { matchedChildId: ole, awaitingAdminCheck: true },
          }),
        ).toBe(1);
        const before = await databaseSnapshot();
        vi.mocked(uploadSignaturePng).mockClear();

        expect(await createEventAction(indirect({ childIds: [ole] }))).toEqual({
          ok: false,
          error: NOT_ASSIGNED,
        });
        expect(uploadSignaturePng).not.toHaveBeenCalled();
        expect(await databaseSnapshot()).toEqual(before);
      });

      // Admin and owner accounts have no children of their own. Any refusal
      // will do: what matters is that nothing is stored.
      it.each([Role.ADMIN, Role.OWNER])(
        "is refused for an %s, and stores nothing",
        async (role) => {
          actAs(await createUser(role));

          expect(await answerOf(createEventAction(indirect()))).toSatisfy(
            isRefusal,
          );
          await expectNothingStored();
        },
      );

      // The day is the date the form sent, whatever the device's time zone.
      describeInEachTimeZone("on the day of a Vertretung", () => {
        it("is saved on the Vertretung's day only, not the day before or after", async () => {
          await createVertretung(ole, profileId, { date: TUESDAY });
          actAs(sb);

          for (const date of [MONDAY, WEDNESDAY]) {
            expect(
              await createEventAction(indirect({ date, childIds: [ole] })),
            ).toEqual({ ok: false, error: NOT_ASSIGNED });
          }
          await expectNothingStored();

          const result = ok(
            await createEventAction(
              indirect({ date: TUESDAY, childIds: [ole] }),
            ),
          );
          await expectSavedFor(ole, TUESDAY, result);
        });
      });
    });

    // Decided (#423, item 1): the same when the child is given by name. The
    // name is not that of a child the Schulbegleiter sees, so they get the
    // answer any such name gets, and an admin checks the match (decided
    // 2026-12-23).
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
      ).toEqual({ status: "QUEUED" });

      const request = await prisma.pendingVertretungRequest.findFirstOrThrow();
      expect(request).toMatchObject({
        kind: "INDIRECT",
        status: "RESOLVED",
        matchedChildId: ole,
        awaitingAdminCheck: true,
      });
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
          signatureKey: request.signatureKey,
          requestId: request.id,
          deleted: false,
        }),
      ]);
      expect(request.signatureKey).toMatch(
        new RegExp(`^signatures/indirect-requests/${sb.id}/`),
      );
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
      ).toEqual([
        ["INDIRECT_REQUEST_CREATED", request.id, ole, sb.id],
        ["ENTRY_CREATED", rows[0].id, ole, sb.id],
      ]);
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
            entries: await shownEntries([correction.id]),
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

  describe("confirming or rejecting an admin's correction", () => {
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
          entries: [
            ...(await shownEntries([othersCorrection.id, alreadySigned.id])),
            { id: "no-such-entry", version: "2026-11-02T08:00:00.000Z" },
          ],
          signaturePngBase64: SIGNATURE,
        }),
      );
      actAs(await createUser(Role.ADMIN));
      const byAdmin = await answerOf(
        confirmWorkEventsAction({
          entries: await shownEntries([sbsCorrection.id]),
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

      // Refused since #491: a confirmation signs every listed entry or none.
      expect(bySchulbegleiter).toEqual({
        ok: false,
        error: CONFIRMATION_OUTDATED,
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

    // #414, point 3: no signature image is stored unless at least one entry
    // is signed with it. This checks only what stays in storage, so both
    // fixes #414 proposes pass: upload nothing, or delete the image again.
    it("leaves no signature image in storage when nothing is signed", async () => {
      await confirmNothingSignable();

      const uploaded = vi
        .mocked(uploadSignaturePng)
        .mock.calls.map(([key]) => key);
      const removed = vi
        .mocked(deleteObjects)
        .mock.calls.flatMap(([keys]) => keys);
      expect(uploaded.filter((key) => !removed.includes(key))).toEqual([]);
    });

    // Stricter than the test above: the image is not even uploaded for a
    // moment when the request can sign nothing.
    it("uploads no image when no listed entry awaits the caller's confirmation", async () => {
      await confirmNothingSignable();

      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });

    it("deletes the image again, and refuses, when the entry was withdrawn while it uploaded", async () => {
      const correction = await createEntry({ userId: sb.id, childId: ben });
      // An admin deletes the entry while the image uploads, so the signing
      // finds nothing left to sign.
      vi.mocked(uploadSignaturePng).mockImplementationOnce(async (key) => {
        await prisma.event.update({
          where: { id: correction.id },
          data: { deleted: true },
        });
        return key;
      });
      actAs(sb);

      expect(
        await confirmWorkEventsAction({
          entries: await shownEntries([correction.id]),
          signaturePngBase64: SIGNATURE,
        }),
      ).toEqual({ ok: false, error: CONFIRMATION_OUTDATED });

      const [[key]] = vi.mocked(uploadSignaturePng).mock.calls;
      expect(vi.mocked(deleteObjects).mock.calls).toEqual([[[key]]]);
      expect(
        await prisma.event.count({ where: { signatureKey: { not: null } } }),
      ).toBe(0);
    });

    // #414, point 1 (E8, decided 2026-12-19): the Schulbegleiter does not
    // delete an admin's unconfirmed correction but rejects it ("Ablehnen").
    // The correction is withdrawn and the original comes back live with its
    // signature, so the work stays on the bill. The admin is notified (#374,
    // #423).
    describe("rejecting", () => {
      /** What an admin's correction of a signed entry leaves behind. */
      async function correctedEntry() {
        const original = await signedEntry({
          userId: sb.id,
          childId: ben,
          deleted: true,
        });
        const correction = await createEntry({
          userId: sb.id,
          childId: ben,
          endTime: "13:00",
          replacesEventId: original.id,
        });
        return { original, correction };
      }

      it("brings the original back with its signature, and the export bills its hours", async () => {
        const { original, correction } = await correctedEntry();
        actAs(sb);

        ok(await rejectCorrectionAction(correction.id));

        expect(
          await prisma.event.findMany({ where: { deleted: false } }),
        ).toEqual([
          expect.objectContaining({
            id: original.id,
            startTime: "08:00",
            endTime: "12:00",
            signatureKey: original.signatureKey,
          }),
        ]);

        actAs(await createUser(Role.ADMIN));
        const { files, unsigned } = ok(
          await generateCostBearerExportAction({
            childId: ben,
            format: "csv",
            scope: "combined",
            from: { year: 2026, month: 11 },
            to: { year: 2026, month: 11 },
            fillWithIndirect: false,
            embedSignatures: false,
            exportWithoutUnsigned: false,
          }),
        );
        expect(unsigned).toEqual([]);
        expect(files).toHaveLength(1);
        const rows = csvRows(files[0]);
        // Tag, Datum, Uhrzeit, Std.
        expect(rows.find((row) => row[1] === "02.11.26")?.slice(2, 4)).toEqual([
          "08:00 - 12:00",
          "4,00",
        ]);
        expect(rows.find((row) => row[2] === "Gesamt:")?.[3]).toBe("4,00");
      });

      it("keeps one version live when the Schulbegleiter tries to delete the correction", async () => {
        const { original, correction } = await correctedEntry();
        actAs(sb);

        await answerOf(deleteEventAction(correction.id));

        // Refused (the correction still waits for confirmation), or taken as
        // a rejection (the original is back with its signature). Never
        // neither: the work must not drop out of the bill.
        const live = await prisma.event.findMany({ where: { deleted: false } });
        expect(live.map((r) => [r.id, r.signatureKey])).toBeOneOf([
          [[correction.id, null]],
          [[original.id, original.signatureKey]],
        ]);
      });

      it("refuses deleting the correction with a message, and changes nothing", async () => {
        const { correction } = await correctedEntry();
        const before = await databaseSnapshot();
        actAs(sb);

        expect(await deleteEventAction(correction.id)).toEqual({
          ok: false,
          error: NO_DELETE,
        });
        expect(await databaseSnapshot()).toEqual(before);
      });

      it("still lets the Schulbegleiter withdraw a correction they confirmed, like any own entry", async () => {
        const { correction } = await correctedEntry();
        await prisma.event.update({
          where: { id: correction.id },
          data: { signatureKey: `signatures/events/${sb.id}/confirm-1.png` },
        });
        actAs(sb);

        ok(await deleteEventAction(correction.id));

        expect(await prisma.event.count({ where: { deleted: false } })).toBe(0);
      });

      it("records who rejected it, as a withdrawn correction and a restored original", async () => {
        const { original, correction } = await correctedEntry();
        actAs(sb);

        ok(await rejectCorrectionAction(correction.id));

        expect(
          (await auditRecords()).map((r) => [
            r.action,
            r.objectId,
            r.actorUserId,
            r.details,
          ]),
        ).toEqual([
          [
            "ENTRY_DELETED",
            correction.id,
            sb.id,
            expect.objectContaining({
              mode: "soft",
              reason: "correction-rejected",
              originalEventId: original.id,
            }),
          ],
          [
            "ENTRY_RESTORED",
            original.id,
            sb.id,
            expect.objectContaining({
              signatureRemoved: false,
              reason: "correction-rejected",
              correctionEventId: correction.id,
            }),
          ],
        ]);
        // Nothing to sign, so no signature image.
        expect(uploadSignaturePng).not.toHaveBeenCalled();
      });

      // Like confirming (E7): otherwise a correction made after the hand-over
      // could never be undone by the Schulbegleiter.
      it("works in a month the Schulbegleiter already handed over", async () => {
        const { original, correction } = await correctedEntry();
        await createMonthlyReport(sb.id);
        actAs(sb);

        ok(await rejectCorrectionAction(correction.id));

        expect(
          await prisma.event.findMany({
            where: { deleted: false },
            select: { id: true, signatureKey: true },
          }),
        ).toEqual([{ id: original.id, signatureKey: original.signatureKey }]);
      });

      it("refuses another Schulbegleiter, an admin and anonymous callers, and changes nothing", async () => {
        const { correction } = await correctedEntry();
        const admin = await createUser(Role.ADMIN);
        const before = await databaseSnapshot();

        actAs(other);
        expect(await rejectCorrectionAction(correction.id)).toEqual({
          ok: false,
          error: "Eintrag nicht gefunden.",
        });
        actAs(admin);
        expect(await rejectCorrectionAction(correction.id)).toEqual({
          ok: false,
          error: "Eintrag nicht gefunden.",
        });
        actAs(null);
        await expect(rejectCorrectionAction(correction.id)).rejects.toThrow(
          "not signed in",
        );

        expect(await databaseSnapshot()).toEqual(before);
      });

      it.each([
        {
          // Signed is checked first: nothing signed is ever withdrawn.
          // Not a correction: never "the correction is already confirmed".
          what: "an own signed entry",
          entry: () => signedEntry({ userId: sb.id, childId: ben }),
          error: `${CANNOT_REJECT} Dieser Eintrag ist keine Korrektur. Bitte wenden Sie sich an die Verwaltung.`,
        },
        {
          what: "an entry an admin created",
          entry: () => createEntry({ userId: sb.id, childId: ben }),
          error: `${CANNOT_REJECT} Dieser Eintrag ist keine Korrektur. Bitte wenden Sie sich an die Verwaltung.`,
        },
        {
          what: "a correction already confirmed",
          entry: async () => {
            const { correction } = await correctedEntry();
            return prisma.event.update({
              where: { id: correction.id },
              data: {
                signatureKey: `signatures/events/${sb.id}/confirm-1.png`,
              },
            });
          },
          error: `${CANNOT_REJECT} Sie haben die Korrektur bereits bestätigt.`,
        },
        {
          what: "a correction already rejected",
          entry: async () => {
            const { correction } = await correctedEntry();
            actAs(sb);
            ok(await rejectCorrectionAction(correction.id));
            return correction;
          },
          error: `${CANNOT_REJECT} Die Korrektur wurde bereits zurückgenommen.`,
        },
      ])("refuses $what, and changes nothing", async ({ entry, error }) => {
        const { id } = await entry();
        const before = await databaseSnapshot();
        actAs(sb);

        expect(await rejectCorrectionAction(id)).toEqual({ ok: false, error });
        expect(await databaseSnapshot()).toEqual(before);
      });

      // Each reason speaks to the Schulbegleiter and ends with the next step
      // (#414): they cannot clear up the original entry themselves.
      it.each([
        {
          what: "an original that is not deleted",
          opts: { deleted: false },
          error: `${CANNOT_REJECT} Der ursprüngliche Eintrag ist nicht gelöscht. Bitte wenden Sie sich an die Verwaltung.`,
        },
        {
          what: "an original that is not signed",
          opts: { signed: false },
          error: `${CANNOT_REJECT} Der ursprüngliche Eintrag ist nicht unterschrieben. Bitte wenden Sie sich an die Verwaltung.`,
        },
        {
          what: "an original with another live version",
          opts: { another: true },
          error: `${CANNOT_REJECT} Von diesem Eintrag gilt noch eine andere Version. Bitte wenden Sie sich an die Verwaltung.`,
        },
      ])(
        "refuses a correction of $what, in words for the Schulbegleiter",
        async ({ opts, error }) => {
          const original = await createEntry({
            userId: sb.id,
            childId: ben,
            deleted: opts.deleted ?? true,
            signatureKey:
              opts.signed === false
                ? null
                : `signatures/events/${sb.id}/original.png`,
          });
          const correction = await createEntry({
            userId: sb.id,
            childId: ben,
            replacesEventId: original.id,
          });
          if (opts.another) {
            await createEntry({
              userId: sb.id,
              childId: ben,
              replacesEventId: original.id,
              startTime: "13:00",
              endTime: "14:00",
            });
          }
          const before = await databaseSnapshot();
          actAs(sb);

          expect(await rejectCorrectionAction(correction.id)).toEqual({
            ok: false,
            error,
          });
          expect(await databaseSnapshot()).toEqual(before);
        },
      );

      it("refuses a correction of an entry that belongs to no child, in words for the Schulbegleiter", async () => {
        const original = await createEntry({
          userId: sb.id,
          signatureKey: `signatures/events/${sb.id}/pool.png`,
          deleted: true,
        });
        const correction = await createEntry({
          userId: sb.id,
          replacesEventId: original.id,
        });
        actAs(sb);

        expect(await rejectCorrectionAction(correction.id)).toEqual({
          ok: false,
          error: `${CANNOT_REJECT} Die Korrektur gehört zu keinem Kind. Bitte wenden Sie sich an die Verwaltung.`,
        });
      });

      // The entry that comes back carries the signature of the one who
      // signed it. A correction that gave the entry to another
      // Schulbegleiter is for an admin to take back, not for them.
      it("refuses a correction that gave another Schulbegleiter's entry to the caller", async () => {
        const original = await signedEntry({
          userId: other.id,
          childId: ben,
          deleted: true,
        });
        const correction = await createEntry({
          userId: sb.id,
          childId: ben,
          replacesEventId: original.id,
        });
        const before = await databaseSnapshot();
        actAs(sb);

        expect(await rejectCorrectionAction(correction.id)).toEqual({
          ok: false,
          error: `${CANNOT_REJECT} Sie hat einen Eintrag einer anderen Person geändert. Bitte wenden Sie sich an die Verwaltung.`,
        });
        expect(await databaseSnapshot()).toEqual(before);
      });
    });
  });
});
