import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { uploadSignaturePng } from "@/lib/storage";
import {
  confirmWorkEventsAction,
  createEventAction,
  createIndirectEventByNameAction,
  createPoolWorkEventAction,
  deleteEventAction,
  submitMonthlyReportAction,
} from "@/features/timesheet/actions";
import { softDeleteEventById } from "@/features/timesheet/services";
import { CONFIRMATION_OUTDATED } from "@/features/timesheet/entries-awaiting-confirmation";
import {
  cancelChildSickAction,
  updateWorkEventAsAdminAction,
} from "@/features/children/actions";
import { Role } from "@/generated/prisma";
import { actAs, type TestUser } from "../session";
import { NON_BERLIN_TIME_ZONES, runInTimeZone } from "../time-zone";
import {
  SIGNATURE,
  asText,
  assign,
  auditRecords,
  createChild,
  createEntry,
  createPool,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
  signedEntry,
  shownVersion,
  shownEntries,
  asShown,
  yesFor,
} from "./helpers";

// A Schulbegleiter's own entries (sick days, indirect service, pool work) and
// their audit records (issue #81). Notes can hold health details: the record
// says only whether there is one.

const MONDAY = "2026-11-02";
const MONDAY_DATE = new Date(`${MONDAY}T00:00:00.000Z`);
const SICK_NOTE = "Migräne, Attest folgt";
const NOTE = "Gespräch mit der Klassenlehrerin";

describeDb("timesheet entries", () => {
  let sb: TestUser;
  let profileId: string;
  let other: TestUser;
  let child: Awaited<ReturnType<typeof createChild>>;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    profileId = assistant.profile.id;
    other = (await createSchoolAssistant()).user;
    child = await createChild({ firstName: "Ben", lastName: "Beispiel" });
    await assign(child.id, profileId, 0);
  });

  async function joinPool(userProfileId: string) {
    return createPool({ name: "Pool Nord", profileIds: [userProfileId] });
  }

  async function lockNovember(userId: string) {
    await prisma.monthlyReport.create({
      data: {
        userId,
        year: 2026,
        month: 11,
        supervisorName: "Lehrkraft",
        supervisorSignatureKey: "signatures/monthly/locked.png",
      },
    });
  }

  describe("a sick day", () => {
    it("is stored without child or times and recorded without the note", async () => {
      actAs(sb);

      const result = ok(
        await createEventAction({
          type: "SICK",
          date: MONDAY,
          childIds: [],
          note: SICK_NOTE,
          signaturePngBase64: SIGNATURE,
        }),
      );

      const entry = await prisma.event.findFirstOrThrow();
      expect(entry).toMatchObject({
        type: "SICK",
        userId: sb.id,
        childId: null,
        startTime: null,
        endTime: null,
        note: SICK_NOTE,
        signatureKey: result.signatureKey,
      });
      expect(result.signatureKey).toMatch(
        new RegExp(`^signatures/events/${sb.id}/.+\\.png$`),
      );
      expect(uploadSignaturePng).toHaveBeenCalledWith(
        result.signatureKey,
        SIGNATURE,
      );
      const records = await auditRecords();
      expect(records).toEqual([
        expect.objectContaining({
          action: "ENTRY_CREATED",
          actorUserId: sb.id,
          actorRole: "SCHOOL_ASSISTANT",
          objectId: entry.id,
          childId: null,
          subjectUserId: sb.id,
          details: {
            entry: expect.objectContaining({
              type: "SICK",
              date: MONDAY,
              childId: null,
              hasNote: true,
              signed: true,
            }),
          },
        }),
      ]);
      expect(asText(records)).not.toMatch(/Migräne|Attest/);
    });

    it("is refused in a month already handed over", async () => {
      await lockNovember(sb.id);
      actAs(sb);

      expect(
        await createEventAction({
          type: "SICK",
          date: MONDAY,
          childIds: [],
          signaturePngBase64: SIGNATURE,
        }),
      ).toEqual({
        ok: false,
        error:
          "Der Monat wurde bereits an die Lehrkraft übergeben und ist gesperrt.",
      });
      expect(await prisma.event.count()).toBe(0);
      expect(await auditRecords()).toEqual([]);
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });

    it("is refused for anonymous callers", async () => {
      actAs(null);

      await expect(
        createEventAction({
          type: "SICK",
          date: MONDAY,
          childIds: [],
          signaturePngBase64: SIGNATURE,
        }),
      ).rejects.toThrow("not signed in");
      expect(await prisma.event.count()).toBe(0);
      expect(await auditRecords()).toEqual([]);
    });
  });

  describe("an indirect service", () => {
    it("is stored for the chosen child and recorded without the note", async () => {
      actAs(sb);

      ok(
        await createEventAction({
          type: "INDIRECT",
          date: MONDAY,
          childIds: [child.id],
          startTime: "13:00",
          endTime: "14:00",
          note: NOTE,
          signaturePngBase64: SIGNATURE,
        }),
      );

      const entry = await prisma.event.findFirstOrThrow();
      expect(entry).toMatchObject({
        type: "INDIRECT",
        userId: sb.id,
        childId: child.id,
        startTime: "13:00",
        endTime: "14:00",
        note: NOTE,
      });
      const [record] = await auditRecords();
      expect(record).toMatchObject({
        action: "ENTRY_CREATED",
        actorUserId: sb.id,
        objectId: entry.id,
        childId: child.id,
        details: {
          entry: { type: "INDIRECT", startTime: "13:00", hasNote: true },
        },
      });
      expect(asText(record)).not.toContain("Klassenlehrerin");
    });

    // The same message as for a child that isn't the Schulbegleiter's
    // (tests/db/timesheet-entry-rules.test.ts).
    it("is refused for a child that does not exist", async () => {
      actAs(sb);

      expect(
        await createEventAction({
          type: "INDIRECT",
          date: MONDAY,
          childIds: ["no-such-child"],
          startTime: "13:00",
          endTime: "14:00",
          note: NOTE,
          signaturePngBase64: SIGNATURE,
        }),
      ).toEqual({
        ok: false,
        error: "Ein Kind ist diesem Konto nicht zugewiesen.",
      });
      expect(await prisma.event.count()).toBe(0);
      expect(await auditRecords()).toEqual([]);
    });

    it("is created directly when the typed name is the own child's and the Schulbegleiter confirms it", async () => {
      actAs(sb);

      const result = ok(
        await createIndirectEventByNameAction({
          childNameText: "beispiel ben",
          date: MONDAY,
          startTime: "13:00",
          endTime: "14:00",
          note: NOTE,
          signaturePngBase64: SIGNATURE,
          ...yesFor(child.id),
        }),
      );

      expect(result).toEqual({ status: "CREATED" });
      expect(await prisma.pendingVertretungRequest.count()).toBe(0);
      const entry = await prisma.event.findFirstOrThrow();
      expect(entry).toMatchObject({
        type: "INDIRECT",
        userId: sb.id,
        childId: child.id,
        note: NOTE,
      });
      const records = await auditRecords();
      expect(records).toEqual([
        expect.objectContaining({
          action: "ENTRY_CREATED",
          actorUserId: sb.id,
          objectId: entry.id,
          childId: child.id,
        }),
      ]);
      expect(asText(records)).not.toMatch(/Klassenlehrerin|beispiel ben/i);
    });

    it("is refused by name for anonymous callers", async () => {
      actAs(null);

      await expect(
        createIndirectEventByNameAction({
          childNameText: "Ben Beispiel",
          date: MONDAY,
          startTime: "13:00",
          endTime: "14:00",
          note: NOTE,
          signaturePngBase64: SIGNATURE,
        }),
      ).rejects.toThrow("not signed in");
      expect(await prisma.event.count()).toBe(0);
      expect(await auditRecords()).toEqual([]);
    });
  });

  describe("pool work", () => {
    const poolWork = {
      date: MONDAY,
      startTime: "08:00",
      endTime: "11:30",
      note: NOTE,
      signaturePngBase64: SIGNATURE,
    };

    it("is stored against the Schulbegleiter's pool and recorded", async () => {
      const pool = await joinPool(profileId);
      actAs(sb);

      const result = ok(await createPoolWorkEventAction(poolWork));

      expect(result.createdCount).toBe(1);
      const entry = await prisma.event.findFirstOrThrow();
      expect(entry).toMatchObject({
        type: "WORK",
        userId: sb.id,
        poolId: pool.id,
        childId: null,
        startTime: "08:00",
        endTime: "11:30",
        signatureKey: result.signatureKey,
      });
      const records = await auditRecords();
      expect(records).toEqual([
        expect.objectContaining({
          action: "ENTRY_CREATED",
          actorUserId: sb.id,
          objectId: entry.id,
          childId: null,
          subjectUserId: sb.id,
          details: {
            entry: expect.objectContaining({
              type: "WORK",
              poolId: pool.id,
              childId: null,
              hasNote: true,
            }),
          },
        }),
      ]);
      expect(asText(records)).not.toMatch(/Klassenlehrerin|Pool Nord/);
    });

    it("is refused without a pool, in a handed-over month and for anonymous callers", async () => {
      actAs(sb);
      expect(await createPoolWorkEventAction(poolWork)).toEqual({
        ok: false,
        error: "Sie sind keinem Pool zugewiesen.",
      });

      await joinPool(profileId);
      await lockNovember(sb.id);
      expect(await createPoolWorkEventAction(poolWork)).toEqual({
        ok: false,
        error:
          "Der Monat wurde bereits an die Lehrkraft übergeben und ist gesperrt.",
      });

      actAs(null);
      await expect(createPoolWorkEventAction(poolWork)).rejects.toThrow(
        "not signed in",
      );

      expect(await prisma.event.count()).toBe(0);
      expect(await auditRecords()).toEqual([]);
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });
  });

  // Regular work, for a child or in a pool, only on a school day. The server
  // refuses a weekend itself, also when the action is called directly. A
  // calendar date is UTC midnight, which west of UTC is still the evening
  // before: the check must read the weekday in UTC, whatever time zone the
  // server is set to.
  describe.each(["UTC", "America/New_York"])(
    "regular work only from Monday to Friday, on a server set to %s",
    (timeZone) => {
      runInTimeZone(timeZone);

      const WEEKEND = [
        ["Saturday", "2026-11-07"],
        ["Sunday", "2026-11-08"],
      ];
      const REFUSED = {
        ok: false,
        error: "Reguläre Arbeit ist nur an Werktagen möglich.",
      };
      const childWork = (date: string) => ({
        type: "WORK" as const,
        date,
        childIds: [child.id],
        startTime: "08:00",
        endTime: "12:00",
        signaturePngBase64: SIGNATURE,
      });
      const poolWork = (date: string) => ({
        date,
        startTime: "08:00",
        endTime: "12:00",
        signaturePngBase64: SIGNATURE,
      });

      async function expectNothingStored() {
        expect(await prisma.event.count()).toBe(0);
        expect(await auditRecords()).toEqual([]);
        expect(uploadSignaturePng).not.toHaveBeenCalled();
      }

      beforeEach(async () => {
        // Assigned on Saturday and Sunday too (Mon=0 … Sun=6), so only the
        // weekend rule can refuse the child's work.
        await assign(child.id, profileId, 5);
        await assign(child.id, profileId, 6);
        actAs(sb);
      });

      it.each(WEEKEND)(
        "refuses work for a child on a %s and stores nothing",
        async (_, date) => {
          expect(await createEventAction(childWork(date))).toEqual(REFUSED);
          await expectNothingStored();
        },
      );

      it("stores work for a child on a Monday", async () => {
        ok(await createEventAction(childWork(MONDAY)));

        expect(await prisma.event.findFirstOrThrow()).toMatchObject({
          type: "WORK",
          childId: child.id,
          date: MONDAY_DATE,
        });
      });

      it.each(WEEKEND)(
        "refuses pool work on a %s and stores nothing",
        async (_, date) => {
          await joinPool(profileId);

          expect(await createPoolWorkEventAction(poolWork(date))).toEqual(
            REFUSED,
          );
          await expectNothingStored();
        },
      );

      it("stores pool work on a Monday", async () => {
        const pool = await joinPool(profileId);

        ok(await createPoolWorkEventAction(poolWork(MONDAY)));

        expect(await prisma.event.findFirstOrThrow()).toMatchObject({
          type: "WORK",
          poolId: pool.id,
          childId: null,
          date: MONDAY_DATE,
        });
      });
    },
  );

  describe("confirming entries and handing over a month", () => {
    // #491: one signature covers every listed entry, so it is given only
    // when every one of them is the Schulbegleiter's own unsigned entry.
    it("signs only the Schulbegleiter's own unsigned entries, and nothing when another is listed", async () => {
      const mine = await createEntry({ userId: sb.id, childId: child.id });
      const alreadySigned = await createEntry({
        userId: sb.id,
        childId: child.id,
        signatureKey: "signatures/events/earlier.png",
      });
      const othersEntry = await createEntry({
        userId: other.id,
        childId: child.id,
      });
      actAs(sb);

      for (const notToConfirm of [alreadySigned, othersEntry]) {
        expect(
          await confirmWorkEventsAction({
            entries: await shownEntries([mine.id, notToConfirm.id]),
            signaturePngBase64: SIGNATURE,
          }),
        ).toEqual({ ok: false, error: CONFIRMATION_OUTDATED });
      }
      expect(await auditRecords()).toEqual([]);

      const result = ok(
        await confirmWorkEventsAction({
          entries: await shownEntries([mine.id]),
          signaturePngBase64: SIGNATURE,
        }),
      );

      expect(result).toEqual({ confirmedCount: 1 });
      const rows = await prisma.event.findMany();
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
      expect(byId[mine.id].signatureKey).toMatch(
        new RegExp(`^signatures/events/${sb.id}/confirm-.+\\.png$`),
      );
      expect(byId[alreadySigned.id].signatureKey).toBe(
        "signatures/events/earlier.png",
      );
      expect(byId[othersEntry.id].signatureKey).toBeNull();
      expect(
        (await auditRecords()).map((r) => [
          r.action,
          r.objectId,
          r.actorUserId,
        ]),
      ).toEqual([["ENTRY_SIGNED", mine.id, sb.id]]);
      // The refused confirmations uploaded no image.
      expect(uploadSignaturePng).toHaveBeenCalledTimes(1);
    });

    it("refuses anonymous callers", async () => {
      const entry = await createEntry({ userId: sb.id, childId: child.id });
      actAs(null);

      await expect(
        confirmWorkEventsAction({
          entries: await shownEntries([entry.id]),
          signaturePngBase64: SIGNATURE,
        }),
      ).rejects.toThrow("not signed in");
      await expect(
        submitMonthlyReportAction(
          await asShown(sb.id, {
            year: 2026,
            month: 11,
            supervisorName: "Lehrkraft",
            signaturePngBase64: SIGNATURE,
          }),
        ),
      ).rejects.toThrow("not signed in");

      expect(
        (await prisma.event.findUniqueOrThrow({ where: { id: entry.id } }))
          .signatureKey,
      ).toBeNull();
      expect(await prisma.monthlyReport.count()).toBe(0);
      expect(await auditRecords()).toEqual([]);
    });

    // November and December are winter time in Berlin (UTC+1), June summer
    // time (UTC+2). The Schulbegleiter may hand over a month from midnight on
    // the 1st in Berlin, not only from midnight UTC.
    it.each([
      ["23:30 on 30 November in Berlin", "2026-11-30T22:30:00.000Z", 11, false],
      ["00:30 on 1 December in Berlin", "2026-11-30T23:30:00.000Z", 11, true],
      [
        "23:30 on 30 June in Berlin (summer time)",
        "2026-06-30T21:30:00.000Z",
        6,
        false,
      ],
      [
        "00:30 on 1 July in Berlin (summer time)",
        "2026-06-30T22:30:00.000Z",
        6,
        true,
      ],
      [
        "00:30 on New Year's Day in Berlin",
        "2026-12-31T23:30:00.000Z",
        12,
        true,
      ],
    ] as const)(
      "counts the month as ended by the Berlin clock: %s",
      async (_, now, month, allowed) => {
        vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
        try {
          actAs(sb);
          const result = await submitMonthlyReportAction(
            await asShown(sb.id, {
              year: 2026,
              month,
              supervisorName: "Lehrkraft",
              signaturePngBase64: SIGNATURE,
            }),
          );
          if (allowed) {
            ok(result);
            expect(await prisma.monthlyReport.count()).toBe(1);
          } else {
            expect(result).toEqual({
              ok: false,
              error:
                "Der Monat ist noch nicht abgeschlossen und kann erst nach Monatsende übergeben werden.",
            });
            expect(await prisma.monthlyReport.count()).toBe(0);
          }
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it("hands over a month only once, and only after it ended", async () => {
      vi.useFakeTimers({
        toFake: ["Date"],
        now: new Date("2026-11-30T12:00:00.000Z"),
      });
      try {
        actAs(sb);
        const november = {
          year: 2026,
          month: 11,
          supervisorName: "Lehrkraft",
          signaturePngBase64: SIGNATURE,
        };
        // The last day of November.
        expect(
          await submitMonthlyReportAction(await asShown(sb.id, november)),
        ).toEqual({
          ok: false,
          error:
            "Der Monat ist noch nicht abgeschlossen und kann erst nach Monatsende übergeben werden.",
        });

        vi.setSystemTime(new Date("2026-12-01T12:00:00.000Z"));
        ok(await submitMonthlyReportAction(await asShown(sb.id, november)));
        expect(
          await submitMonthlyReportAction(await asShown(sb.id, november)),
        ).toEqual({
          ok: false,
          error: "Monat bereits freigegeben.",
        });
      } finally {
        vi.useRealTimers();
      }

      expect(await prisma.monthlyReport.count()).toBe(1);
      expect((await auditRecords()).map((r) => r.action)).toEqual([
        "MONTHLY_REPORT_SUBMITTED",
      ]);
    });
  });

  // The teacher signs the month's total, and an admin's correction is billed
  // only once the Schulbegleiter confirmed it. So the hand-over waits until
  // every entry of the month that awaits their confirmation is confirmed
  // (#466), and a refusal changes nothing.
  describe("handing over a month with open corrections (#466)", () => {
    const november = {
      year: 2026,
      month: 11,
      supervisorName: "Lehrkraft",
      signaturePngBase64: SIGNATURE,
    };
    let admin: TestUser;

    beforeEach(async () => {
      admin = await createUser(Role.ADMIN);
    });

    /** The admin corrects a signed entry of `userId`: the correction is open. */
    async function openCorrection(userId: string, date = MONDAY) {
      const entry = await signedEntry({ userId, childId: child.id, date });
      actAs(admin);
      ok(
        await updateWorkEventAsAdminAction(entry.id, {
          version: await shownVersion(entry.id),
          endTime: "11:00",
        }),
      );
      return prisma.event.findFirstOrThrow({
        where: { replacesEventId: entry.id },
      });
    }

    it("refuses the hand-over with one open correction, and changes nothing", async () => {
      await openCorrection(sb.id);
      actAs(sb);
      const before = await databaseSnapshot();

      expect(
        await submitMonthlyReportAction(await asShown(sb.id, november)),
      ).toEqual({
        ok: false,
        error:
          "Es gibt noch 1 offene Korrektur in diesem Monat. Bitte prüfen Sie sie zuerst.",
      });

      expect(await databaseSnapshot()).toEqual(before);
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });

    it("counts every entry that awaits the Schulbegleiter's confirmation, also one an admin added", async () => {
      await openCorrection(sb.id);
      await createEntry({
        userId: sb.id,
        childId: child.id,
        date: "2026-11-30",
      });
      actAs(sb);

      expect(
        await submitMonthlyReportAction(await asShown(sb.id, november)),
      ).toEqual({
        ok: false,
        error:
          "Es gibt noch 2 offene Korrekturen in diesem Monat. Bitte prüfen Sie sie zuerst.",
      });
      expect(await prisma.monthlyReport.count()).toBe(0);
    });

    it("hands the month over once the Schulbegleiter confirmed the correction", async () => {
      const correction = await openCorrection(sb.id);
      actAs(sb);
      ok(
        await confirmWorkEventsAction({
          entries: await shownEntries([correction.id]),
          signaturePngBase64: SIGNATURE,
        }),
      );

      ok(await submitMonthlyReportAction(await asShown(sb.id, november)));

      expect(
        await prisma.monthlyReport.findMany({
          select: { userId: true, year: true, month: true },
        }),
      ).toEqual([{ userId: sb.id, year: 2026, month: 11 }]);
    });

    it("is not held up by an open correction in another month, or of another Schulbegleiter", async () => {
      await openCorrection(sb.id, "2026-10-26");
      await openCorrection(sb.id, "2026-12-07");
      await openCorrection(other.id);
      actAs(sb);

      ok(await submitMonthlyReportAction(await asShown(sb.id, november)));

      expect(await prisma.monthlyReport.count()).toBe(1);
    });

    // The month's first and last day count, the days just outside it don't,
    // whatever time zone the server runs in. An entry an admin added stands
    // for any entry awaiting confirmation here.
    describe.each(["Europe/Berlin", ...NON_BERLIN_TIME_ZONES])(
      "at the month's edges (server time zone %s)",
      (zone) => {
        runInTimeZone(zone);

        async function openEntries(...dates: string[]) {
          for (const date of dates) {
            await createEntry({ userId: sb.id, childId: child.id, date });
          }
        }

        it("counts open entries on 1 and on 30 November", async () => {
          await openEntries("2026-11-01", "2026-11-30");
          actAs(sb);

          expect(
            await submitMonthlyReportAction(await asShown(sb.id, november)),
          ).toEqual({
            ok: false,
            error:
              "Es gibt noch 2 offene Korrekturen in diesem Monat. Bitte prüfen Sie sie zuerst.",
          });
          expect(await prisma.monthlyReport.count()).toBe(0);
        });

        it("is not held up by open entries on 31 October and on 1 December", async () => {
          await openEntries("2026-10-31", "2026-12-01");
          actAs(sb);

          ok(await submitMonthlyReportAction(await asShown(sb.id, november)));

          expect(await prisma.monthlyReport.count()).toBe(1);
        });
      },
    );
  });

  describe("withdrawing an own entry", () => {
    it("refuses someone else's entry, an already withdrawn one and a handed-over month", async () => {
      const othersEntry = await createEntry({
        userId: other.id,
        childId: child.id,
        signatureKey: "signatures/events/other.png",
      });
      const withdrawn = await createEntry({
        userId: sb.id,
        childId: child.id,
        deleted: true,
      });
      const locked = await createEntry({ userId: sb.id, childId: child.id });
      await lockNovember(sb.id);
      actAs(sb);

      for (const id of [othersEntry.id, withdrawn.id, "no-such-entry"]) {
        expect(await deleteEventAction(id)).toEqual({
          ok: false,
          error: "Eintrag nicht gefunden.",
        });
      }
      expect(await deleteEventAction(locked.id)).toEqual({
        ok: false,
        error:
          "Der Monat wurde bereits an die Lehrkraft übergeben und ist gesperrt.",
      });
      actAs(null);
      await expect(deleteEventAction(locked.id)).rejects.toThrow(
        "not signed in",
      );

      const rows = await prisma.event.findMany({ orderBy: { id: "asc" } });
      expect(Object.fromEntries(rows.map((r) => [r.id, r.deleted]))).toEqual({
        [othersEntry.id]: false,
        [withdrawn.id]: true,
        [locked.id]: false,
      });
      expect(await auditRecords()).toEqual([]);
    });

    it("withdraws an entry only once: a second, late request finds it gone", async () => {
      const entry = await createEntry({
        userId: sb.id,
        childId: child.id,
        date: MONDAY_DATE,
      });
      const actor = { userId: sb.id, role: "SCHOOL_ASSISTANT" };

      await softDeleteEventById(entry.id, actor, entry.signatureKey);
      // The second one finds the entry already withdrawn.
      await expect(
        softDeleteEventById(entry.id, actor, entry.signatureKey),
      ).rejects.toThrow("Eintrag nicht gefunden.");

      expect((await auditRecords()).map((r) => r.action)).toEqual([
        "ENTRY_DELETED",
      ]);
    });
  });

  // A child's Krankmeldung can be taken back up to and including the day of
  // the absence, so one filed ahead (on Monday for Wednesday) can be taken
  // back when plans change. A report filed afterwards for a day already past
  // can still be taken back on the day it was made. Both days count by the
  // Berlin clock, whatever time zone the server is set to: Berlin is UTC+1 in
  // November and December, UTC+2 in June and July. New York is UTC-5 then.
  describe.each(["UTC", "America/New_York"])(
    "withdrawing a child's sick report, on a server set to %s",
    (timeZone) => {
      runInTimeZone(timeZone);

      const REFUSED = {
        ok: false,
        error:
          "Rücknahme ist nur bis zum Tag der Abwesenheit oder am Tag der Meldung möglich.",
      };

      // Monday 30 November 2026, 10:00 in Berlin.
      const MONDAY_MORNING = "2026-11-30T09:00:00.000Z";
      // Monday 29 June 2026, 10:00 in Berlin (summer time).
      const SUMMER_MONDAY_MORNING = "2026-06-29T08:00:00.000Z";

      it.each([
        // [what, day of the absence, reported at (UTC), withdrawn at (UTC), allowed]
        [
          "filed on Monday for Wednesday, withdrawn on Tuesday",
          "2026-12-02",
          MONDAY_MORNING,
          "2026-12-01T09:00:00.000Z",
          true,
        ],
        [
          "filed on Monday for Wednesday, withdrawn on Wednesday morning",
          "2026-12-02",
          MONDAY_MORNING,
          "2026-12-02T07:00:00.000Z",
          true,
        ],
        [
          "filed on Monday for Wednesday, withdrawn at 23:30 on Wednesday in Berlin",
          "2026-12-02",
          MONDAY_MORNING,
          "2026-12-02T22:30:00.000Z",
          true,
        ],
        [
          "filed on Monday for Wednesday, withdrawn at 23:30 UTC on Wednesday, already Thursday in Berlin",
          "2026-12-02",
          MONDAY_MORNING,
          "2026-12-02T23:30:00.000Z",
          false,
        ],
        [
          "filed on Monday for Wednesday, withdrawn at 04:00 on Thursday in Berlin, still Wednesday in New York",
          "2026-12-02",
          MONDAY_MORNING,
          "2026-12-03T03:00:00.000Z",
          false,
        ],
        [
          "filed on Monday for Wednesday, withdrawn on Thursday afternoon",
          "2026-12-02",
          MONDAY_MORNING,
          "2026-12-03T13:00:00.000Z",
          false,
        ],
        [
          "filed on a Monday in summer time for Wednesday, withdrawn at 23:30 on Wednesday in Berlin",
          "2026-07-01",
          SUMMER_MONDAY_MORNING,
          "2026-07-01T21:30:00.000Z",
          true,
        ],
        [
          "filed on a Monday in summer time for Wednesday, withdrawn at 00:30 on Thursday in Berlin",
          "2026-07-01",
          SUMMER_MONDAY_MORNING,
          "2026-07-01T22:30:00.000Z",
          false,
        ],
        [
          "filed and withdrawn on the day of the absence",
          "2026-12-01",
          "2026-12-01T07:00:00.000Z",
          "2026-12-01T15:00:00.000Z",
          true,
        ],
        // Filed afterwards, for a day already past: on the day of the report.
        [
          "filed on Thursday for Wednesday, withdrawn the same Thursday",
          "2026-12-02",
          "2026-12-03T08:00:00.000Z",
          "2026-12-03T15:00:00.000Z",
          true,
        ],
        [
          "filed at 00:30 on Thursday in Berlin (23:30 UTC on Wednesday) for Wednesday, withdrawn on Thursday",
          "2026-12-02",
          "2026-12-02T23:30:00.000Z",
          "2026-12-03T09:00:00.000Z",
          true,
        ],
        [
          "filed at 23:30 on Thursday in Berlin for Wednesday, withdrawn at 00:30 on Friday",
          "2026-12-02",
          "2026-12-03T22:30:00.000Z",
          "2026-12-03T23:30:00.000Z",
          false,
        ],
        [
          "filed on Thursday for Wednesday, withdrawn on Friday",
          "2026-12-02",
          "2026-12-03T08:00:00.000Z",
          "2026-12-04T09:00:00.000Z",
          false,
        ],
      ] as const)(
        "%s",
        async (_, absenceDay, reportedAt, withdrawnAt, allowed) => {
          const absence = await prisma.childAbsence.create({
            data: {
              childId: child.id,
              date: new Date(`${absenceDay}T00:00:00.000Z`),
              createdByUserId: sb.id,
              createdAt: new Date(reportedAt),
            },
          });
          vi.useFakeTimers({ toFake: ["Date"], now: new Date(withdrawnAt) });
          try {
            actAs(sb);
            const result = await cancelChildSickAction(absence.id);

            if (allowed) {
              ok(result);
              expect(await prisma.childAbsence.count()).toBe(0);
            } else {
              expect(result).toEqual(REFUSED);
              expect(await prisma.childAbsence.count()).toBe(1);
            }
          } finally {
            vi.useRealTimers();
          }
        },
      );
    },
  );
});
