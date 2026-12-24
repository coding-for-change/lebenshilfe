import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { uploadSignaturePng } from "@/lib/storage";
import { PendingRequestKind, Role } from "@/generated/prisma";
import {
  createEventAction,
  createIndirectEventByNameAction,
  createPoolWorkEventAction,
} from "@/features/timesheet/actions";
import { createVertretungRequestAction } from "@/features/vertretung-requests/actions";
import {
  createWorkEventAsAdminAction,
  reportChildSickAction,
  saveAbsenceAction,
} from "@/features/children/actions";
import type { ActionResult } from "@/lib/action-result";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  assign,
  auditRecords,
  createChild,
  createSchoolAssistant,
  createUser,
  describeDb,
  ok,
  resetDatabase,
  yesFor,
} from "./helpers";

// Entries for a future day (issue #391). Work is recorded once it has
// happened: a Schulbegleiter's Direkt, Indirekt, Vertretung and pool entries
// for a future day are refused. Sick reports, own and a child's, may be
// announced ahead, and an admin may enter any day. "Today" is the date in
// Berlin.

const REFUSED = {
  ok: false,
  error:
    "Für einen Tag in der Zukunft können Sie nur Krankmeldungen eintragen.",
};

// Tuesday 1 December 2026, 10:00 in Berlin (UTC+1).
const NOW = "2026-12-01T09:00:00.000Z";
const YESTERDAY = "2026-11-30";
const TODAY = "2026-12-01";
const TOMORROW = "2026-12-02";
const NOTE = "Gespräch mit der Klassenlehrerin";

const iso = (d: Date) => d.toISOString().slice(0, 10);

type WorkKind = {
  kind: string;
  /** Who enters it. */
  actor: () => TestUser;
  /** Enters it for a day, through the real Server Action. */
  save: (date: string) => Promise<ActionResult<unknown>>;
  /** The days it is stored for. */
  stored: () => Promise<string[]>;
};

describeDb("entries for a future day", () => {
  let sb: TestUser;
  let sbProfileId: string;
  let poolSb: TestUser;
  let admin: TestUser;
  let child: Awaited<ReturnType<typeof createChild>>;
  let otherChild: Awaited<ReturnType<typeof createChild>>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(NOW) });
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);

    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    sbProfileId = assistant.profile.id;
    child = await createChild({ firstName: "Ben", lastName: "Beispiel" });
    // Assigned Monday to Friday.
    for (const weekday of [0, 1, 2, 3, 4]) {
      await assign(child.id, assistant.profile.id, weekday);
    }
    // A child the Schulbegleiter only covers as a Vertretung.
    otherChild = await createChild({
      firstName: "Lina",
      lastName: "Beispielkind",
    });

    const poolAssistant = await createSchoolAssistant();
    poolSb = poolAssistant.user;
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
      where: { id: poolAssistant.profile.id },
      data: { poolId: pool.id },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Every way a Schulbegleiter enters work, through the real Server Actions. */
  const work: WorkKind[] = [
    {
      kind: "a Direkt entry",
      actor: () => sb,
      save: (date: string) =>
        createEventAction({
          type: "WORK",
          date,
          childIds: [child.id],
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
      stored: async () =>
        (
          await prisma.event.findMany({
            where: { type: "WORK", userId: sb.id, childId: child.id },
          })
        ).map((e) => iso(e.date)),
    },
    {
      kind: "an Indirekt entry",
      actor: () => sb,
      save: (date: string) =>
        createEventAction({
          type: "INDIRECT",
          date,
          childIds: [child.id],
          startTime: "13:00",
          endTime: "14:00",
          note: NOTE,
          signaturePngBase64: SIGNATURE,
        }),
      stored: async () =>
        (await prisma.event.findMany({ where: { type: "INDIRECT" } })).map(
          (e) => iso(e.date),
        ),
    },
    {
      kind: "an Indirekt entry by a known child's name",
      actor: () => sb,
      save: (date: string) =>
        createIndirectEventByNameAction({
          childNameText: "Ben Beispiel",
          date,
          startTime: "13:00",
          endTime: "14:00",
          note: NOTE,
          signaturePngBase64: SIGNATURE,
          ...yesFor(child.id),
        }),
      stored: async () =>
        (await prisma.event.findMany({ where: { type: "INDIRECT" } })).map(
          (e) => iso(e.date),
        ),
    },
    {
      kind: "an Indirekt entry by an unknown name (admin queue)",
      actor: () => sb,
      save: (date: string) =>
        createIndirectEventByNameAction({
          childNameText: "Niemand Bekannt",
          date,
          startTime: "13:00",
          endTime: "14:00",
          note: NOTE,
          signaturePngBase64: SIGNATURE,
        }),
      stored: async () =>
        (
          await prisma.pendingVertretungRequest.findMany({
            where: { kind: PendingRequestKind.INDIRECT },
          })
        ).map((r) => iso(r.date)),
    },
    {
      kind: "a Vertretung for a known child",
      actor: () => sb,
      save: (date: string) =>
        createVertretungRequestAction({
          childNameText: "Lina Beispielkind",
          date,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
      stored: async () =>
        (
          await prisma.event.findMany({
            where: { type: "WORK", childId: otherChild.id },
          })
        ).map((e) => iso(e.date)),
    },
    {
      kind: "a Vertretung by an unknown name (admin queue)",
      actor: () => sb,
      save: (date: string) =>
        createVertretungRequestAction({
          childNameText: "Niemand Bekannt",
          date,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
      stored: async () =>
        (
          await prisma.pendingVertretungRequest.findMany({
            where: { kind: PendingRequestKind.VERTRETUNG },
          })
        ).map((r) => iso(r.date)),
    },
    {
      kind: "pool work",
      actor: () => poolSb,
      save: (date: string) =>
        createPoolWorkEventAction({
          date,
          startTime: "08:00",
          endTime: "11:30",
          signaturePngBase64: SIGNATURE,
        }),
      stored: async () =>
        (
          await prisma.event.findMany({
            where: { userId: poolSb.id, poolId: { not: null } },
          })
        ).map((e) => iso(e.date)),
    },
  ];

  describe.each(work)("$kind", ({ actor, save, stored }) => {
    it("is refused for tomorrow, and nothing is stored", async () => {
      actAs(actor());

      expect(await save(TOMORROW)).toEqual(REFUSED);

      expect(await prisma.event.count()).toBe(0);
      expect(await prisma.pendingVertretungRequest.count()).toBe(0);
      expect(await prisma.childVertretung.count()).toBe(0);
      expect(await auditRecords()).toEqual([]);
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });

    it("is stored for today and for yesterday", async () => {
      actAs(actor());

      ok(await save(TODAY));
      ok(await save(YESTERDAY));

      expect((await stored()).sort()).toEqual([YESTERDAY, TODAY]);
    });
  });

  describe("a sick report", () => {
    it("of the Schulbegleiter is stored for a future day", async () => {
      actAs(sb);

      for (const date of [TOMORROW, "2027-01-15"]) {
        ok(
          await createEventAction({
            type: "SICK",
            date,
            childIds: [],
            signaturePngBase64: SIGNATURE,
          }),
        );
      }

      const entries = await prisma.event.findMany({
        orderBy: { date: "asc" },
      });
      expect(entries.map((e) => [e.type, e.userId, iso(e.date)])).toEqual([
        ["SICK", sb.id, TOMORROW],
        ["SICK", sb.id, "2027-01-15"],
      ]);
    });

    it("for a child is stored for a future day", async () => {
      actAs(sb);

      ok(await reportChildSickAction({ childId: child.id, date: TOMORROW }));

      const absence = await prisma.childAbsence.findFirstOrThrow();
      expect(absence).toMatchObject({
        childId: child.id,
        createdByUserId: sb.id,
      });
      expect(iso(absence.date)).toBe(TOMORROW);
    });
  });

  describe("an admin", () => {
    it("may enter work and a child's sick day for a future day", async () => {
      actAs(admin);

      ok(
        await createWorkEventAsAdminAction({
          childId: child.id,
          profileId: sbProfileId,
          date: TOMORROW,
          startTime: "08:00",
          endTime: "12:00",
        }),
      );
      ok(await saveAbsenceAction({ childId: otherChild.id, date: TOMORROW }));

      const entry = await prisma.event.findFirstOrThrow();
      expect(entry).toMatchObject({
        type: "WORK",
        userId: sb.id,
        childId: child.id,
        signatureKey: null,
      });
      expect(iso(entry.date)).toBe(TOMORROW);
      const absence = await prisma.childAbsence.findFirstOrThrow();
      expect(absence).toMatchObject({
        childId: otherChild.id,
        createdByUserId: null,
      });
      expect(iso(absence.date)).toBe(TOMORROW);
    });
  });

  // From midnight in Berlin the new day is today, although UTC still has the
  // day before until 1:00 (2:00 in summer time). Until midnight in Berlin it
  // is still the future.
  it.each([
    [
      "00:30 on 1 December (winter time)",
      "2026-11-30T23:30:00.000Z",
      TODAY,
      true,
    ],
    [
      "23:30 on 30 November (winter time)",
      "2026-11-30T22:30:00.000Z",
      TODAY,
      false,
    ],
    [
      "00:30 on 1 July (summer time)",
      "2026-06-30T22:30:00.000Z",
      "2026-07-01",
      true,
    ],
    [
      "23:30 on 30 June (summer time)",
      "2026-06-30T21:30:00.000Z",
      "2026-07-01",
      false,
    ],
  ] as const)(
    "counts the 1st by the Berlin clock at %s",
    async (_, now, firstOfMonth, allowed) => {
      vi.setSystemTime(new Date(now));
      actAs(sb);

      const result = await createEventAction({
        type: "WORK",
        date: firstOfMonth,
        childIds: [child.id],
        startTime: "08:00",
        endTime: "12:00",
        signaturePngBase64: SIGNATURE,
      });

      if (allowed) {
        ok(result);
        const entry = await prisma.event.findFirstOrThrow();
        expect(iso(entry.date)).toBe(firstOfMonth);
      } else {
        expect(result).toEqual(REFUSED);
        expect(await prisma.event.count()).toBe(0);
      }
    },
  );
});
