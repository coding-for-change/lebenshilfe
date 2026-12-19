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
import { cancelChildSickAction } from "@/features/children/actions";
import { actAs, type TestUser } from "../session";
import { runInTimeZone } from "../time-zone";
import {
  SIGNATURE,
  asText,
  assign,
  auditRecords,
  createChild,
  createEntry,
  createSchoolAssistant,
  describeDb,
  ok,
  resetDatabase,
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
    const school = await prisma.school.create({ data: { name: "Schule" } });
    const kostentraeger = await prisma.kostentraeger.create({
      data: { name: "Kostenträger" },
    });
    const pool = await prisma.pool.create({
      data: {
        name: "Pool Nord",
        schoolId: school.id,
        kostentraegerId: kostentraeger.id,
      },
    });
    await prisma.schoolAssistantProfile.update({
      where: { id: userProfileId },
      data: { poolId: pool.id },
    });
    return pool;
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
      ).toEqual({ ok: false, error: "Kind nicht gefunden." });
      expect(await prisma.event.count()).toBe(0);
      expect(await auditRecords()).toEqual([]);
    });

    it("is created directly when the typed name matches a child exactly", async () => {
      actAs(sb);

      const result = ok(
        await createIndirectEventByNameAction({
          childNameText: "beispiel ben",
          date: MONDAY,
          startTime: "13:00",
          endTime: "14:00",
          note: NOTE,
          signaturePngBase64: SIGNATURE,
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
        error: "Du bist keinem Pool zugewiesen.",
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
    it("signs only the Schulbegleiter's own unsigned entries", async () => {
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

      const result = ok(
        await confirmWorkEventsAction({
          eventIds: [mine.id, alreadySigned.id, othersEntry.id],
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
    });

    it("refuses anonymous callers", async () => {
      const entry = await createEntry({ userId: sb.id, childId: child.id });
      actAs(null);

      await expect(
        confirmWorkEventsAction({
          eventIds: [entry.id],
          signaturePngBase64: SIGNATURE,
        }),
      ).rejects.toThrow("not signed in");
      await expect(
        submitMonthlyReportAction({
          year: 2026,
          month: 11,
          supervisorName: "Lehrkraft",
          signaturePngBase64: SIGNATURE,
        }),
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
          const result = await submitMonthlyReportAction({
            year: 2026,
            month,
            supervisorName: "Lehrkraft",
            signaturePngBase64: SIGNATURE,
          });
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
        expect(await submitMonthlyReportAction(november)).toEqual({
          ok: false,
          error:
            "Der Monat ist noch nicht abgeschlossen und kann erst nach Monatsende übergeben werden.",
        });

        vi.setSystemTime(new Date("2026-12-01T12:00:00.000Z"));
        ok(await submitMonthlyReportAction(november));
        expect(await submitMonthlyReportAction(november)).toEqual({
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

      await softDeleteEventById(entry.id, actor);
      // The second one finds the entry already withdrawn.
      await expect(softDeleteEventById(entry.id, actor)).rejects.toThrow(
        "Eintrag nicht gefunden.",
      );

      expect((await auditRecords()).map((r) => r.action)).toEqual([
        "ENTRY_DELETED",
      ]);
    });
  });

  describe("withdrawing a child's sick report", () => {
    const REFUSED = {
      ok: false,
      error: "Rücknahme ist nur am Tag der Meldung möglich.",
    };

    // The time recording offers "Zurücknehmen" on the day of the report, by
    // the Berlin clock. Berlin is UTC+1 in November and December, UTC+2 in
    // June and July.
    it.each([
      // [what, reported at (UTC), withdrawn at (UTC), allowed]
      [
        "reported at 00:30 in Berlin, withdrawn the same morning",
        "2026-11-30T23:30:00.000Z",
        "2026-12-01T09:00:00.000Z",
        true,
      ],
      [
        "reported at 23:30 in Berlin, withdrawn at 00:30 the next day",
        "2026-11-30T22:30:00.000Z",
        "2026-11-30T23:30:00.000Z",
        false,
      ],
      [
        "reported at 01:30 in Berlin in summer time, withdrawn the same day",
        "2026-06-30T23:30:00.000Z",
        "2026-07-01T10:00:00.000Z",
        true,
      ],
      [
        "reported at 23:30 in Berlin in summer time, withdrawn at 01:30 the next day",
        "2026-06-30T21:30:00.000Z",
        "2026-06-30T23:30:00.000Z",
        false,
      ],
      [
        "reported and withdrawn the same afternoon",
        "2026-12-01T13:00:00.000Z",
        "2026-12-01T15:00:00.000Z",
        true,
      ],
      [
        "reported one afternoon, withdrawn the next",
        "2026-11-30T13:00:00.000Z",
        "2026-12-01T13:00:00.000Z",
        false,
      ],
    ] as const)("%s", async (_, reportedAt, withdrawnAt, allowed) => {
      const absence = await prisma.childAbsence.create({
        data: {
          childId: child.id,
          date: new Date("2026-12-01T00:00:00.000Z"),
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
    });
  });
});
