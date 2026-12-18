import { beforeEach, describe, expect, it, vi } from "vitest";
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
// service for one child with a note, nothing in a month already handed over.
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

    it.each([Role.ADMIN, Role.OWNER])(
      "is refused for an %s, who has no children assigned, and stores nothing",
      async (role) => {
        actAs(await createUser(role));

        expect(await createEventAction(work())).toEqual({
          ok: false,
          error: NOT_ASSIGNED,
        });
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

      // Known bug B5: the time check wants only two digits on each side, so impossible times such as "25:00" and "07:75" are stored. Remove .fails when fixed.
      it.fails.each([
        { what: "ending at 25:00", overrides: { endTime: "25:00" } },
        { what: "starting at 07:75", overrides: { startTime: "07:75" } },
      ])("refuses work $what, and stores nothing", async ({ overrides }) => {
        actAs(sb);

        const result = await createEventAction(work(overrides));

        expect(result.ok).toBe(false);
        await expectNothingStored();
      });

      // Known bug NEW-1: the date check wants only digits, so an impossible date such as 30 February is stored as another day (2 March). Remove .fails when fixed.
      it.fails(
        "refuses an impossible date such as 30 February, and stores nothing",
        async () => {
          actAs(sb);

          // 2026-02-30 rolls over to Monday 2 March, a day Ben is assigned.
          const result = await createEventAction(work({ date: "2026-02-30" }));

          expect(result.ok).toBe(false);
          await expectNothingStored();
        },
      );

      // Known bug NEW-3: the assignment check runs before the form's checks, so work with an empty or malformed date fails with a database error instead of "Ungültiges Datum.". Remove .fails when fixed.
      it.fails(
        "refuses an empty date with the form's message, and stores nothing",
        async () => {
          actAs(sb);

          const result = await createEventAction(work({ date: "" }));

          expect(result.ok).toBe(false);
          await expectNothingStored();
        },
      );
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

    // Known bug E5: indirect service is accepted for any existing child, also one the Schulbegleiter is not assigned to. Remove .fails when fixed.
    it.fails(
      "is refused for another Schulbegleiter's child, and stores nothing",
      async () => {
        actAs(sb);

        const result = await createEventAction(indirect({ childIds: [ole] }));

        expect(result.ok).toBe(false);
        await expectNothingStored();
      },
    );

    // Known bug E5: typing the exact name of another Schulbegleiter's child books indirect service for that child. Remove .fails when fixed.
    it.fails(
      "is not booked by name for another Schulbegleiter's child",
      async () => {
        actAs(sb);

        await createIndirectEventByNameAction({
          childNameText: "Ole Probe",
          date: MONDAY,
          startTime: "13:00",
          endTime: "14:00",
          note: NOTE,
          signaturePngBase64: SIGNATURE,
        });

        // Refused or queued for an admin, but no entry for Ole.
        expect(await prisma.event.count()).toBe(0);
        expect(await auditRecords({ action: "ENTRY_CREATED" })).toEqual([]);
      },
    );

    // Known bug NEW-2: createEventAction checks only that someone is signed in, so an admin account can record signed indirect service for any child, and the Kostenträger export bills every signed entry of a child, whoever wrote it. Remove .fails when fixed.
    it.fails.each([Role.ADMIN, Role.OWNER])(
      "is refused for an %s, and stores nothing",
      async (role) => {
        actAs(await createUser(role));

        const result = await createEventAction(indirect());

        expect(result.ok).toBe(false);
        await expectNothingStored();
      },
    );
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

    // Known bug E7: confirming does not check the month lock, so the Schulbegleiter can still sign an admin's correction in a month the teacher already signed off. Remove .fails when fixed.
    it.fails(
      "refuses confirming an admin's correction, and stores nothing",
      async () => {
        const correction = await createEntry({ userId: sb.id, childId: ben });
        await createMonthlyReport(sb.id);
        actAs(sb);

        const result = await confirmWorkEventsAction({
          eventIds: [correction.id],
          signaturePngBase64: SIGNATURE,
        });

        expect(result.ok).toBe(false);
        expect(
          (
            await prisma.event.findUniqueOrThrow({
              where: { id: correction.id },
            })
          ).signatureKey,
        ).toBeNull();
        expect(await auditRecords()).toEqual([]);
        expect(uploadSignaturePng).not.toHaveBeenCalled();
      },
    );
  });

  describe("confirming and withdrawing an admin's correction", () => {
    // Known bug E7: confirming uploads the signature image before it knows whether any entry can be signed, so a request that signs nothing leaves an unused image in storage. Remove .fails when fixed.
    it.fails(
      "stores no signature image when nothing can be signed",
      async () => {
        const othersCorrection = await createEntry({
          userId: other.id,
          childId: ole,
        });
        const alreadySigned = await signedEntry({
          userId: sb.id,
          childId: ben,
        });
        const sbsCorrection = await createEntry({
          userId: sb.id,
          childId: ben,
        });

        // Someone else's entry, an already signed one, and one that does not
        // exist; then an admin trying to sign the Schulbegleiter's correction.
        actAs(sb);
        expect(
          ok(
            await confirmWorkEventsAction({
              eventIds: [
                othersCorrection.id,
                alreadySigned.id,
                "no-such-entry",
              ],
              signaturePngBase64: SIGNATURE,
            }),
          ),
        ).toEqual({ confirmedCount: 0 });
        actAs(await createUser(Role.ADMIN));
        expect(
          ok(
            await confirmWorkEventsAction({
              eventIds: [sbsCorrection.id],
              signaturePngBase64: SIGNATURE,
            }),
          ),
        ).toEqual({ confirmedCount: 0 });

        const rows = await prisma.event.findMany();
        expect(
          Object.fromEntries(rows.map((r) => [r.id, r.signatureKey])),
        ).toEqual({
          [othersCorrection.id]: null,
          [alreadySigned.id]: alreadySigned.signatureKey,
          [sbsCorrection.id]: null,
        });
        expect(await auditRecords()).toEqual([]);
        expect(uploadSignaturePng).not.toHaveBeenCalled();
      },
    );

    // Known bug E8 (needs a product decision): withdrawing an admin's unsigned correction deletes it while the corrected original stays deleted, so the work drops out of the record and the export. Remove .fails when fixed.
    it.fails(
      "keeps the work on record when the Schulbegleiter withdraws an admin's correction",
      async () => {
        // What an admin's correction of a signed entry leaves behind.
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
        actAs(sb);

        await deleteEventAction(correction.id);

        // Refused, or the original restored: either way one live entry.
        expect(await prisma.event.count({ where: { deleted: false } })).toBe(1);
      },
    );
  });
});
