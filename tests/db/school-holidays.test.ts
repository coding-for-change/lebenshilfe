import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { uploadSignaturePng } from "@/lib/storage";
import {
  EventType,
  PendingRequestKind,
  PendingVertretungStatus,
  Role,
} from "@/generated/prisma";
import {
  createEventAction,
  createIndirectEventByNameAction,
  createPoolWorkEventAction,
} from "@/features/timesheet/actions";
import type { CreateEventInput } from "@/features/timesheet/schemas";
import {
  createVertretungRequestAction,
  lookupVertretungPrefillAction,
  resolveIndirectRequestAction,
  resolveVertretungRequestAction,
} from "@/features/vertretung-requests/actions";
import {
  createWorkEventAsAdminAction,
  updateWorkEventAsAdminAction,
} from "@/features/children/actions";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  assign,
  createChild,
  createEntry,
  createHolidayPlan,
  createPool,
  createSchool,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
  signedEntry,
  shownVersion,
} from "./helpers";

// No direct work on a day the child has no school (#424, decided
// 2026-12-21): a public or school holiday of the holiday plan of the child's
// school. Refused, with the day and the holiday named, for the
// Schulbegleiter's work entry, a Vertretung's work entry (a matched name, or
// an admin's decision on a request), an admin's new entry and a correction
// moved onto such a day. Indirect service stays allowed (#423 flags it), and
// so does everything for a child whose school has no plan: the app knows no
// holidays of its own. Pool work has no child and stays as it was.
// Generated test data only: every name is made up.

const HOLIDAY = "2026-10-19"; // Monday, the first day of the autumn holidays
const LAST_HOLIDAY = "2026-10-30"; // Friday, their last day
const UNNAMED_DAY_OFF = "2026-11-18"; // Wednesday, a day off without a name
const SCHOOL_DAY = "2026-11-02"; // Monday
const LATER_SCHOOL_DAY = "2026-11-16"; // Monday

const AUTUMN_OFF = "Am 19. Oktober ist schulfrei (Herbstferien).";

describeDb("no direct work on a holiday of the child's school (#424)", () => {
  let admin: TestUser;
  let sb: TestUser;
  let substitute: TestUser;
  /** Her school has a plan with the holidays below. */
  let mia: string;
  /** Her school has no holiday plan. */
  let lea: string;
  /** He has no school. */
  let ben: string;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    substitute = (await createSchoolAssistant()).user;
    const plan = await createHolidayPlan({
      name: "Ferienplan Nord",
      holidays: [
        { name: "Herbstferien", startDate: HOLIDAY, endDate: LAST_HOLIDAY },
        { startDate: UNNAMED_DAY_OFF, endDate: UNNAMED_DAY_OFF },
        // A public holiday inside school holidays.
        {
          name: "Herbstferien",
          startDate: "2025-09-29",
          endDate: "2025-10-10",
        },
        {
          name: "Tag der Deutschen Einheit",
          startDate: "2025-10-03",
          endDate: "2025-10-03",
        },
      ],
    });
    const withPlan = await createSchool({ holidayPlanId: plan.id });
    const withoutPlan = await createSchool();
    mia = (
      await createChild({
        firstName: "Mia",
        lastName: "Beispielkind",
        schoolId: withPlan.id,
      })
    ).id;
    lea = (
      await createChild({
        firstName: "Lea",
        lastName: "Muster",
        schoolId: withoutPlan.id,
      })
    ).id;
    ben = (await createChild({ firstName: "Ben", lastName: "Probe" })).id;
    // Mondays to Fridays with Mia; Mondays with Lea and Ben.
    for (const weekday of [0, 1, 2, 3, 4]) {
      await assign(mia, assistant.profile.id, weekday);
    }
    await assign(lea, assistant.profile.id, 0);
    await assign(ben, assistant.profile.id, 0);
  });

  function work(overrides: Partial<CreateEventInput> = {}): CreateEventInput {
    return {
      type: "WORK",
      date: HOLIDAY,
      childIds: [mia],
      startTime: "08:00",
      endTime: "12:00",
      signaturePngBase64: SIGNATURE,
      ...overrides,
    };
  }

  /**
   * The live entries, as whose, for which child, which type, which day; by
   * day, then child.
   */
  async function liveEntries() {
    const rows = await prisma.event.findMany({ where: { deleted: false } });
    const child = (id: string | null) =>
      id === mia ? "mia" : id === lea ? "lea" : id === ben ? "ben" : id;
    const user = (id: string) =>
      id === sb.id ? "sb" : id === substitute.id ? "substitute" : id;
    const key = ([who, kid, type, day]: (string | null)[]) =>
      `${day} ${kid} ${type} ${who}`;
    return rows
      .map((e) => [
        user(e.userId),
        child(e.childId),
        e.type,
        e.date.toISOString().slice(0, 10),
      ])
      .sort((a, b) => key(a).localeCompare(key(b)));
  }

  describe("the Schulbegleiter's work entry", () => {
    it.each([
      {
        what: "the first day of the holidays",
        date: HOLIDAY,
        error: AUTUMN_OFF,
      },
      {
        what: "their last day",
        date: LAST_HOLIDAY,
        error: "Am 30. Oktober ist schulfrei (Herbstferien).",
      },
      {
        what: "a day off without a name",
        date: UNNAMED_DAY_OFF,
        error: "Am 18. November ist schulfrei.",
      },
    ])(
      "is refused on $what, names the day, and stores nothing",
      async ({ date, error }) => {
        actAs(sb);
        const before = await databaseSnapshot();

        expect(await createEventAction(work({ date }))).toEqual({
          ok: false,
          error,
        });

        expect(await databaseSnapshot()).toEqual(before);
        // Refused before the signature is stored.
        expect(uploadSignaturePng).not.toHaveBeenCalled();
      },
    );

    it("is refused for two children when one of them has a day off, and stores neither", async () => {
      actAs(sb);

      expect(await createEventAction(work({ childIds: [lea, mia] }))).toEqual({
        ok: false,
        error: AUTUMN_OFF,
      });

      expect(await liveEntries()).toEqual([]);
    });

    it("is saved on a school day, and on the holiday for children whose school has no plan or who have no school", async () => {
      actAs(sb);

      ok(await createEventAction(work({ date: SCHOOL_DAY })));
      ok(await createEventAction(work({ childIds: [lea, ben] })));

      expect(await liveEntries()).toEqual([
        ["sb", "ben", "WORK", HOLIDAY],
        ["sb", "lea", "WORK", HOLIDAY],
        ["sb", "mia", "WORK", SCHOOL_DAY],
      ]);
    });

    it("leaves indirect service on the holiday allowed, entered for the child or by the child's name", async () => {
      actAs(sb);

      ok(
        await createEventAction(
          work({ type: "INDIRECT", note: "Elterngespräch vorbereitet" }),
        ),
      );
      expect(
        ok(
          await createIndirectEventByNameAction({
            childNameText: "Mia Beispielkind",
            date: HOLIDAY,
            startTime: "13:00",
            endTime: "14:00",
            note: "Förderplan geschrieben",
            signaturePngBase64: SIGNATURE,
          }),
        ),
      ).toEqual({ status: "CREATED" });

      expect(await liveEntries()).toEqual([
        ["sb", "mia", "INDIRECT", HOLIDAY],
        ["sb", "mia", "INDIRECT", HOLIDAY],
      ]);
    });

    // Not decided by #424: pool work has no child, so it is left as it was,
    // also on a holiday of the pool's school.
    it("leaves pool work on a holiday of the pool's school as it was", async () => {
      const pooled = await createSchoolAssistant();
      const school = await prisma.child.findUniqueOrThrow({
        where: { id: mia },
        select: { schoolId: true },
      });
      await createPool({
        schoolId: school.schoolId!,
        profileIds: [pooled.profile.id],
      });
      actAs(pooled.user);

      ok(
        await createPoolWorkEventAction({
          date: HOLIDAY,
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
      );

      expect(
        await prisma.event.count({ where: { userId: pooled.user.id } }),
      ).toBe(1);
    });
  });

  describe("a Vertretung", () => {
    const vertretung = (childNameText: string, date = HOLIDAY) => ({
      childNameText,
      date,
      startTime: "08:00",
      endTime: "12:00",
      signaturePngBase64: SIGNATURE,
    });

    it("is refused for a matched child on the holiday, and stores nothing", async () => {
      actAs(substitute);
      const before = await databaseSnapshot();

      expect(
        await createVertretungRequestAction(vertretung("Mia Beispielkind")),
      ).toEqual({ ok: false, error: AUTUMN_OFF });

      expect(await databaseSnapshot()).toEqual(before);
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });

    it("is saved for a matched child on a school day, and for a child whose school has no plan", async () => {
      actAs(substitute);

      ok(
        await createVertretungRequestAction(
          vertretung("Mia Beispielkind", SCHOOL_DAY),
        ),
      );
      ok(await createVertretungRequestAction(vertretung("Lea Muster")));

      expect(await liveEntries()).toEqual([
        ["substitute", "lea", "WORK", HOLIDAY],
        ["substitute", "mia", "WORK", SCHOOL_DAY],
      ]);
    });

    it("shows the day as off when the typed name is looked up, and only then", async () => {
      actAs(substitute);

      const onHoliday = ok(
        await lookupVertretungPrefillAction({
          name: "Mia Beispielkind",
          date: HOLIDAY,
        }),
      );
      const onSchoolDay = ok(
        await lookupVertretungPrefillAction({
          name: "Mia Beispielkind",
          date: SCHOOL_DAY,
        }),
      );
      const withoutPlan = ok(
        await lookupVertretungPrefillAction({
          name: "Lea Muster",
          date: HOLIDAY,
        }),
      );

      expect(onHoliday).toMatchObject({ matched: true, schoolOff: AUTUMN_OFF });
      expect(onSchoolDay).toMatchObject({ matched: true });
      expect(onSchoolDay).not.toHaveProperty("schoolOff");
      expect(withoutPlan).toMatchObject({ matched: true });
      expect(withoutPlan).not.toHaveProperty("schoolOff");
    });

    it("goes to the admin's queue by a name that matches no child, and the admin can't assign it to a child with the day off", async () => {
      actAs(substitute);
      ok(await createVertretungRequestAction(vertretung("M. Beispielkind")));
      const request = await prisma.pendingVertretungRequest.findFirstOrThrow({
        where: { status: PendingVertretungStatus.PENDING },
      });
      actAs(admin);
      const before = await databaseSnapshot();

      expect(
        await resolveVertretungRequestAction(request.id, { childId: mia }),
      ).toEqual({ ok: false, error: AUTUMN_OFF });

      // The request stays open; no Vertretung, no entry.
      expect(await databaseSnapshot()).toEqual(before);

      // Assigned to a child whose school has no plan, it is saved.
      ok(await resolveVertretungRequestAction(request.id, { childId: lea }));
      expect(await liveEntries()).toEqual([
        ["substitute", "lea", "WORK", HOLIDAY],
      ]);
    });

    it("leaves the admin's assignment of indirect service on the holiday allowed", async () => {
      const request = await prisma.pendingVertretungRequest.create({
        data: {
          kind: PendingRequestKind.INDIRECT,
          substituteUserId: sb.id,
          childNameText: "M. Beispielkind",
          date: dateOnly(HOLIDAY),
          startTime: "08:00",
          endTime: "12:00",
          note: "Elterngespräch vorbereitet",
          signatureKey: `signatures/indirect-requests/${sb.id}/stored.png`,
        },
      });
      actAs(admin);

      ok(await resolveIndirectRequestAction(request.id, { childId: mia }));

      expect(await liveEntries()).toEqual([["sb", "mia", "INDIRECT", HOLIDAY]]);
    });
  });

  describe("an admin", () => {
    const entry = (date: string, childId = mia) => ({
      childId,
      userId: sb.id,
      date,
      startTime: "08:00",
      endTime: "12:00",
    });

    it.each([
      { date: HOLIDAY, error: AUTUMN_OFF },
      // A public holiday inside school holidays is named as such.
      {
        date: "2025-10-03",
        error: "Am 3. Oktober ist schulfrei (Tag der Deutschen Einheit).",
      },
      {
        date: "2025-10-02",
        error: "Am 2. Oktober ist schulfrei (Herbstferien).",
      },
    ])(
      "can't add work on $date, and is told which day is off",
      async ({ date, error }) => {
        actAs(admin);
        const before = await databaseSnapshot();

        expect(await createWorkEventAsAdminAction(entry(date))).toEqual({
          ok: false,
          error,
        });

        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    it("adds work on a school day, and on the holiday for children whose school has no plan or who have no school", async () => {
      actAs(admin);

      ok(await createWorkEventAsAdminAction(entry(SCHOOL_DAY)));
      ok(await createWorkEventAsAdminAction(entry(HOLIDAY, lea)));
      ok(await createWorkEventAsAdminAction(entry(HOLIDAY, ben)));

      expect(await liveEntries()).toEqual([
        ["sb", "ben", "WORK", HOLIDAY],
        ["sb", "lea", "WORK", HOLIDAY],
        ["sb", "mia", "WORK", SCHOOL_DAY],
      ]);
    });

    it("can't move a signed entry onto a holiday with a correction, and changes nothing", async () => {
      const signed = await signedEntry({
        userId: sb.id,
        childId: mia,
        date: SCHOOL_DAY,
      });
      actAs(admin);
      const before = await databaseSnapshot();

      expect(
        await updateWorkEventAsAdminAction(signed.id, {
          version: await shownVersion(signed.id),
          date: HOLIDAY,
        }),
      ).toEqual({ ok: false, error: AUTUMN_OFF });
      expect(
        await updateWorkEventAsAdminAction(signed.id, {
          version: await shownVersion(signed.id),
          date: UNNAMED_DAY_OFF,
          startTime: "09:00",
        }),
      ).toEqual({ ok: false, error: "Am 18. November ist schulfrei." });

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("can't move an unsigned entry onto a holiday either", async () => {
      const unsigned = await createEntry({
        userId: sb.id,
        childId: mia,
        date: SCHOOL_DAY,
      });
      actAs(admin);

      expect(
        await updateWorkEventAsAdminAction(unsigned.id, {
          version: await shownVersion(unsigned.id),
          date: HOLIDAY,
        }),
      ).toEqual({ ok: false, error: AUTUMN_OFF });

      expect(await liveEntries()).toEqual([["sb", "mia", "WORK", SCHOOL_DAY]]);
    });

    it("moves an entry to another school day, and indirect service onto the holiday", async () => {
      const signed = await signedEntry({
        userId: sb.id,
        childId: mia,
        date: SCHOOL_DAY,
      });
      const indirect = await signedEntry({
        userId: sb.id,
        childId: mia,
        type: EventType.INDIRECT,
        date: SCHOOL_DAY,
        startTime: "13:00",
        endTime: "14:00",
        note: "Elterngespräch vorbereitet",
      });
      actAs(admin);

      ok(
        await updateWorkEventAsAdminAction(signed.id, {
          version: await shownVersion(signed.id),
          date: LATER_SCHOOL_DAY,
        }),
      );
      ok(
        await updateWorkEventAsAdminAction(indirect.id, {
          version: await shownVersion(indirect.id),
          date: HOLIDAY,
        }),
      );

      expect(await liveEntries()).toEqual([
        ["sb", "mia", "INDIRECT", HOLIDAY],
        ["sb", "mia", "WORK", LATER_SCHOOL_DAY],
      ]);
    });

    // Entries stored on a holiday before the rule stay as they are (#423
    // shows them); they can still be corrected on their day.
    it("corrects an entry that already lies on a holiday without moving it", async () => {
      const stored = await signedEntry({
        userId: sb.id,
        childId: mia,
        date: HOLIDAY,
      });
      actAs(admin);

      ok(
        await updateWorkEventAsAdminAction(stored.id, {
          version: await shownVersion(stored.id),
          date: HOLIDAY,
          endTime: "11:00",
        }),
      );

      const live = await prisma.event.findMany({ where: { deleted: false } });
      expect(live.map((e) => [e.date, e.startTime, e.endTime])).toEqual([
        [dateOnly(HOLIDAY), "08:00", "11:00"],
      ]);
    });
  });
});
