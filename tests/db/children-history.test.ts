import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Role, EventType } from "@/generated/prisma";
import { downloadObject } from "@/lib/storage";
import { entryVersion } from "@/lib/entry-version";
import {
  listWorkEventsForChildAction,
  listChildWeekEntriesAction,
} from "@/features/children/actions";
import type { ActionData } from "@/lib/action-result";
import { actAs, type TestUser } from "../session";
import {
  assign,
  createChild,
  createEntry,
  createPool,
  createSchoolAssistant,
  createUser,
  createVertretung,
  describeDb,
  ok,
  resetDatabase,
  signedEntry,
} from "./helpers";
import { TIME_ZONES, describeAdminOnly } from "./fixtures/children-admin";
import { runInTimeZone } from "../time-zone";

// A child's entry history (L7), read by admins and the Hauptadmin:
// - the Historie tab (listWorkEventsForChildAction): one month, with deleted
//   entries marked and each signature image;
// - the week calendar (listChildWeekEntriesAction): the live work entries of
//   one week, with whether each is signed.
// Dates are stored at UTC midnight and read as UTC, so the results must not
// depend on the server's time zone.
//
// Not here: correcting, deleting, restoring and taking back entries, and
// which entries offer "Korrektur zurücknehmen" (tests/db/entries.test.ts,
// restore.test.ts and take-back-correction.test.ts). None of the entries
// below has a correction to take back. Also not here: "Alle" (no month).
// Today it is the calendar year; #452 makes it the school year, and its
// tests come with that change.

type History = ActionData<typeof listWorkEventsForChildAction>;

/** What the mocked storage returns for a signature key. */
function png(key: string) {
  return Buffer.from(`png:${key}`);
}

/**
 * A child's November 2026, entered by one Schulbegleiter (`sb`) and an admin,
 * with one entry in October, and entries of another child and of a pool that
 * the history must leave out.
 */
async function historyFixture() {
  const { user: sb, profile } = await createSchoolAssistant();
  const child = await createChild();
  const other = await createChild();
  const october = await signedEntry({
    userId: sb.id,
    childId: child.id,
    date: "2026-10-30",
  });
  const work = await signedEntry({
    userId: sb.id,
    childId: child.id,
    date: "2026-11-02",
    note: "Ausflug",
  });
  const indirect = await createEntry({
    userId: sb.id,
    childId: child.id,
    type: EventType.INDIRECT,
    date: "2026-11-03",
    startTime: "13:00",
    endTime: "14:00",
  });
  const deleted = await signedEntry({
    userId: sb.id,
    childId: child.id,
    date: "2026-11-04",
    deleted: true,
  });
  await signedEntry({ userId: sb.id, childId: other.id, date: "2026-11-02" });
  const pool = await createPool({
    childIds: [child.id],
    profileIds: [profile.id],
  });
  await signedEntry({ userId: sb.id, poolId: pool.id, date: "2026-11-02" });
  return { sb, child, october, work, indirect, deleted };
}

type HistoryFixture = Awaited<ReturnType<typeof historyFixture>>;

describeDb("children: entry history", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    vi.mocked(downloadObject).mockImplementation(async (key: string) =>
      png(key),
    );
    admin = await createUser(Role.ADMIN);
  });

  afterEach(() => {
    vi.useRealTimers();
    actAs(null);
  });

  describeAdminOnly<HistoryFixture>(historyFixture, (f) => f.sb, [
    {
      name: "listWorkEventsForChildAction",
      readOnly: true,
      call: (f) => listWorkEventsForChildAction(f.child.id),
      outcome: async (f, data) => {
        expect((data as History).events.map((e) => e.id)).toEqual([
          f.deleted.id,
          f.indirect.id,
          f.work.id,
        ]);
      },
    },
    {
      name: "listChildWeekEntriesAction",
      readOnly: true,
      call: (f) => listChildWeekEntriesAction(f.child.id, "2026-11-02"),
      outcome: async (f, data) => {
        expect(
          (data as { entries: { id: string }[] }).entries.map((e) => e.id),
        ).toEqual([f.work.id, f.indirect.id]);
      },
    },
  ]);

  it("downloads no signature for a refused caller", async () => {
    const { child, sb } = await historyFixture();

    for (const caller of [sb, null]) {
      actAs(caller);
      await expect(listWorkEventsForChildAction(child.id)).rejects.toThrow(
        "test auth guard",
      );
    }

    expect(downloadObject).not.toHaveBeenCalled();
  });

  describe.each(TIME_ZONES)("with the process set to %s", (timeZone) => {
    runInTimeZone(timeZone);

    it("opens on the latest month with entries, newest first, deleted ones marked, with each signature", async () => {
      const { sb, child, work, indirect, deleted } = await historyFixture();
      actAs(admin);

      const history = ok(await listWorkEventsForChildAction(child.id));

      expect(history).toEqual({
        year: 2026,
        month: 11,
        earliest: { year: 2026, month: 10 },
        events: [
          {
            id: deleted.id,
            // The edit dialog sends it back with a change.
            version: entryVersion(deleted),
            date: "2026-11-04",
            startTime: "08:00",
            endTime: "12:00",
            note: null,
            type: "WORK",
            userName: sb.name,
            userId: sb.id,
            deleted: true,
            signed: true,
            signatureBase64: png(deleted.signatureKey!).toString("base64"),
            canTakeBackCorrection: false,
            isOpenCorrection: false,
            hasCorrectionToTakeBack: false,
            correctionToTakeBackMonth: null,
          },
          {
            id: indirect.id,
            // The edit dialog sends it back with a change.
            version: entryVersion(indirect),
            date: "2026-11-03",
            startTime: "13:00",
            endTime: "14:00",
            note: null,
            type: "INDIRECT",
            userName: sb.name,
            userId: sb.id,
            deleted: false,
            signed: false,
            signatureBase64: null,
            canTakeBackCorrection: false,
            isOpenCorrection: false,
            hasCorrectionToTakeBack: false,
            correctionToTakeBackMonth: null,
          },
          {
            id: work.id,
            // The edit dialog sends it back with a change.
            version: entryVersion(work),
            date: "2026-11-02",
            startTime: "08:00",
            endTime: "12:00",
            note: "Ausflug",
            type: "WORK",
            userName: sb.name,
            userId: sb.id,
            deleted: false,
            signed: true,
            signatureBase64: png(work.signatureKey!).toString("base64"),
            canTakeBackCorrection: false,
            isOpenCorrection: false,
            hasCorrectionToTakeBack: false,
            correctionToTakeBackMonth: null,
          },
        ],
      });
      // Only the signatures of the month shown are fetched.
      expect(
        vi
          .mocked(downloadObject)
          .mock.calls.map(([key]) => key)
          .sort(),
      ).toEqual([deleted.signatureKey, work.signatureKey].sort());
    });

    // The first and last day of a month are where a local-time reading
    // slips into the month before (America/New_York) or after.
    it("keeps December and January apart", async () => {
      const { user: sb } = await createSchoolAssistant();
      const child = await createChild();
      const entry = (date: string) =>
        createEntry({ userId: sb.id, childId: child.id, date });
      const nov1 = await entry("2026-11-01");
      const dec1 = await entry("2026-12-01");
      const dec31 = await entry("2026-12-31");
      const jan1 = await entry("2027-01-01");
      actAs(admin);
      const ids = (history: History) => history.events.map((e) => e.id);

      const latest = ok(await listWorkEventsForChildAction(child.id));
      expect(latest).toMatchObject({
        year: 2027,
        month: 1,
        earliest: { year: 2026, month: 11 },
      });
      expect(ids(latest)).toEqual([jan1.id]);

      const december = ok(
        await listWorkEventsForChildAction(child.id, {
          year: 2026,
          month: 12,
          order: "asc",
        }),
      );
      expect(december).toMatchObject({ year: 2026, month: 12 });
      expect(ids(december)).toEqual([dec1.id, dec31.id]);

      const november = ok(
        await listWorkEventsForChildAction(child.id, {
          year: 2026,
          month: 11,
          order: "asc",
        }),
      );
      expect(ids(november)).toEqual([nov1.id]);
    });

    it("lists the work and indirect entries of one week, Monday to Sunday, without deleted ones", async () => {
      const {
        sb,
        child,
        work,
        indirect: fixtureIndirect,
      } = await historyFixture();
      const { user: substitute } = await createSchoolAssistant();
      const entry = (data: Parameters<typeof createEntry>[0]) =>
        createEntry({ childId: child.id, ...data });
      await entry({ userId: sb.id, date: "2026-11-01" });
      const thursday = await entry({
        userId: substitute.id,
        date: "2026-11-05",
        startTime: "09:00",
        endTime: "11:00",
      });
      const sunday = await entry({ userId: sb.id, date: "2026-11-08" });
      await entry({ userId: sb.id, date: "2026-11-09" });
      const indirect = await entry({
        userId: sb.id,
        date: "2026-11-06",
        type: EventType.INDIRECT,
        startTime: "13:00",
        endTime: "14:00",
        note: "Gespräch mit der Lehrerin",
      });
      await entry({
        userId: sb.id,
        date: "2026-11-07",
        type: EventType.INDIRECT,
        deleted: true,
      });
      actAs(admin);

      const week = ok(await listChildWeekEntriesAction(child.id, "2026-11-02"));

      expect(week.entries).toEqual([
        {
          id: work.id,
          date: "2026-11-02",
          startTime: "08:00",
          endTime: "12:00",
          userId: sb.id,
          reported: false,
          kind: "work",
          userName: sb.name,
          signed: true,
          // Shown as the Begründung in the calendar's popover.
          note: "Ausflug",
        },
        {
          id: fixtureIndirect.id,
          date: "2026-11-03",
          startTime: "13:00",
          endTime: "14:00",
          userId: sb.id,
          reported: false,
          kind: "indirect",
          userName: sb.name,
          signed: false,
          note: null,
        },
        {
          id: thursday.id,
          date: "2026-11-05",
          startTime: "09:00",
          endTime: "11:00",
          userId: substitute.id,
          reported: false,
          kind: "work",
          userName: substitute.name,
          signed: false,
          note: null,
        },
        {
          id: indirect.id,
          date: "2026-11-06",
          startTime: "13:00",
          endTime: "14:00",
          userId: sb.id,
          reported: false,
          kind: "indirect",
          userName: sb.name,
          signed: false,
          // Shown as the Grund of the indirect service.
          note: "Gespräch mit der Lehrerin",
        },
        {
          id: sunday.id,
          date: "2026-11-08",
          startTime: "08:00",
          endTime: "12:00",
          userId: sb.id,
          reported: false,
          kind: "work",
          userName: sb.name,
          signed: false,
          note: null,
        },
      ]);
      // Nobody covering the child reported sick that week.
      expect(week.sick).toEqual([]);
    });

    it("lists the sick days that week of the Schulbegleiter who cover the child, and of nobody else", async () => {
      const { child } = await historyFixture();
      // Assigned on Tuesdays; the substitute covers Wednesday 4 November.
      const { user: assigned, profile } = await createSchoolAssistant();
      await assign(child.id, profile.id, 1);
      const { user: substitute, profile: substituteProfile } =
        await createSchoolAssistant();
      const { user: stranger } = await createSchoolAssistant();
      await createVertretung(child.id, substituteProfile.id, {
        date: "2026-11-04",
      });
      const sick = (userId: string, date: string) =>
        createEntry({
          userId,
          date,
          type: EventType.SICK,
          startTime: null,
          endTime: null,
        });
      await sick(assigned.id, "2026-11-03");
      await sick(substitute.id, "2026-11-04");
      await sick(stranger.id, "2026-11-04");
      // Outside the week.
      await sick(assigned.id, "2026-11-09");
      actAs(admin);

      const week = ok(await listChildWeekEntriesAction(child.id, "2026-11-02"));

      expect(week.sick).toEqual([
        { userId: assigned.id, date: "2026-11-03" },
        { userId: substitute.id, date: "2026-11-04" },
      ]);
    });
  });

  it("lists the entries of one day in the order they were made, or the other way round", async () => {
    const { user: sb } = await createSchoolAssistant();
    const child = await createChild();
    const entry = (createdAt: string) =>
      createEntry({
        userId: sb.id,
        childId: child.id,
        date: "2026-11-02",
        createdAt: new Date(createdAt),
      });
    const second = await entry("2026-11-02T12:00:00.000Z");
    const first = await entry("2026-11-02T09:00:00.000Z");
    const later = await createEntry({
      userId: sb.id,
      childId: child.id,
      date: "2026-11-03",
      createdAt: new Date("2026-11-01T00:00:00.000Z"),
    });
    actAs(admin);
    const query = (order: "asc" | "desc") =>
      listWorkEventsForChildAction(child.id, { year: 2026, month: 11, order });

    expect(ok(await query("asc")).events.map((e) => e.id)).toEqual([
      first.id,
      second.id,
      later.id,
    ]);
    expect(ok(await query("desc")).events.map((e) => e.id)).toEqual([
      later.id,
      second.id,
      first.id,
    ]);
  });

  it("opens on the current month for a child without entries", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-19T12:00:00.000Z"));
    const child = await createChild();
    actAs(admin);

    expect(ok(await listWorkEventsForChildAction(child.id))).toEqual({
      year: 2026,
      month: 12,
      earliest: null,
      events: [],
    });
    expect(
      ok(await listChildWeekEntriesAction(child.id, "2026-12-14")),
    ).toEqual({ entries: [], sick: [] });
  });

  // The page must still load when a signature image is missing or storage
  // fails for one of them.
  it("shows an entry without its image when the signature cannot be downloaded, and the others with theirs", async () => {
    const { child, work, deleted } = await historyFixture();
    vi.mocked(downloadObject).mockImplementation(async (key: string) => {
      if (key === work.signatureKey) throw new Error("NoSuchKey");
      return png(key);
    });
    actAs(admin);

    const { events } = ok(await listWorkEventsForChildAction(child.id));

    expect(
      events.map((e) => [e.id, e.signed, e.signatureBase64 !== null]),
    ).toEqual([
      [deleted.id, true, true],
      [expect.any(String), false, false],
      [work.id, true, false],
    ]);
  });

  it.each([
    ["month 13", { year: 2026, month: 13, order: "desc" as const }],
    ["month 0", { year: 2026, month: 0, order: "desc" as const }],
    ["year 1899", { year: 1899, month: 1, order: "desc" as const }],
    [
      "a year that is not whole",
      { year: 2026.5, month: 1, order: "desc" as const },
    ],
  ])(
    "refuses a history query for %s, and loads nothing",
    async (_why, query) => {
      const { child } = await historyFixture();
      actAs(admin);

      const result = await listWorkEventsForChildAction(child.id, query);

      expect(result.ok).toBe(false);
      expect(downloadObject).not.toHaveBeenCalled();
    },
  );
});
