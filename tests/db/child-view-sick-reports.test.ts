import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import {
  cancelChildSickAction,
  reportChildSickAction,
  searchAssignedChildrenAction,
} from "@/features/children/actions";
import { actAs, type TestUser } from "../session";
import {
  asText,
  assign,
  createAbsence,
  createChild,
  createSchoolAssistant,
  createUser,
  createVertretung,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// What a Schulbegleiter reports about the children in their care: a child's
// sick day (health data about a minor) and the child search of the entry form.
// A Schulbegleiter may only reach children assigned to them, on an assigned
// weekday or on the date of a Vertretung.
//
// The reporter may withdraw a report up to and including the day of the
// absence, or on the day the report was made (#362). The rule is tested with
// times well inside a day; the exact midnight boundary belongs to the
// Berlin-time change.

const MONDAY = "2026-11-02";
const TUESDAY = "2026-11-03";
const WEDNESDAY = "2026-11-04";
const NEXT_WEDNESDAY = "2026-11-11";
const SICK_NOTE = "Fieber, Eltern haben angerufen";

const NOT_ASSIGNED = "Ein Kind ist diesem Konto nicht zugewiesen.";
const NOT_YOURS = "Krankmeldung nicht gefunden oder nicht von dir erstellt.";
const TOO_LATE =
  "Rücknahme ist nur bis zum Tag der Abwesenheit oder am Tag der Meldung möglich.";

describeDb("a Schulbegleiter's sick reports and child search", () => {
  let sb: TestUser;
  let sbProfileId: string;
  let other: TestUser;
  let otherProfileId: string;
  let admin: TestUser;
  let owner: TestUser;
  let child: Awaited<ReturnType<typeof createChild>>;
  let otherChild: Awaited<ReturnType<typeof createChild>>;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    sbProfileId = assistant.profile.id;
    const otherAssistant = await createSchoolAssistant();
    other = otherAssistant.user;
    otherProfileId = otherAssistant.profile.id;
    admin = await createUser(Role.ADMIN);
    owner = await createUser(Role.OWNER);
    // The caller's child, on Mondays; another Schulbegleiter's child.
    child = await createChild({ firstName: "Ben", lastName: "Beispiel" });
    await assign(child.id, sbProfileId, 0);
    otherChild = await createChild({ firstName: "Lena", lastName: "Muster" });
    await assign(otherChild.id, otherAssistant.profile.id, 0);
  });

  afterEach(() => {
    vi.useRealTimers();
    actAs(null);
  });

  /** Freezes the clock (Date only, so the database client keeps working). */
  function setNow(iso: string) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(iso));
  }

  describe("reporting a child sick", () => {
    it("stores the report for an assigned child, with the note and the reporter", async () => {
      actAs(sb);

      ok(
        await reportChildSickAction({
          childId: child.id,
          date: MONDAY,
          note: SICK_NOTE,
        }),
      );

      expect(await prisma.childAbsence.findMany()).toEqual([
        expect.objectContaining({
          childId: child.id,
          date: dateOnly(MONDAY),
          note: SICK_NOTE,
          createdByUserId: sb.id,
        }),
      ]);
      expect(revalidatePath).toHaveBeenCalledWith("/");
    });

    it("refuses a child that is not the caller's, without telling whether it exists", async () => {
      actAs(sb);

      for (const childId of [otherChild.id, "no-such-child"]) {
        expect(
          await reportChildSickAction({ childId, date: MONDAY, note: "x" }),
        ).toEqual({ ok: false, error: NOT_ASSIGNED });
      }
      expect(await prisma.childAbsence.count()).toBe(0);
    });

    it("refuses an assigned child on a weekday without an assignment", async () => {
      actAs(sb);

      expect(
        await reportChildSickAction({ childId: child.id, date: TUESDAY }),
      ).toEqual({ ok: false, error: NOT_ASSIGNED });
      expect(await prisma.childAbsence.count()).toBe(0);
    });

    it("allows a substitute to report on the date of the Vertretung only", async () => {
      await createVertretung(otherChild.id, sbProfileId, { date: WEDNESDAY });
      actAs(sb);

      ok(
        await reportChildSickAction({
          childId: otherChild.id,
          date: WEDNESDAY,
        }),
      );
      expect(
        await reportChildSickAction({
          childId: otherChild.id,
          date: NEXT_WEDNESDAY,
        }),
      ).toEqual({ ok: false, error: NOT_ASSIGNED });

      expect(await prisma.childAbsence.findMany()).toEqual([
        expect.objectContaining({
          childId: otherChild.id,
          date: dateOnly(WEDNESDAY),
          note: null,
          createdByUserId: sb.id,
        }),
      ]);
    });

    it("refuses anonymous callers and admins, and stores nothing", async () => {
      const input = { childId: child.id, date: MONDAY, note: SICK_NOTE };

      actAs(null);
      await expect(reportChildSickAction(input)).rejects.toThrow(
        "test auth guard: not signed in",
      );
      // Admins record sick days in the child's record, not through this
      // action; here they have no assignment of their own.
      for (const user of [admin, owner]) {
        actAs(user);
        expect(await reportChildSickAction(input)).toEqual({
          ok: false,
          error: NOT_ASSIGNED,
        });
      }

      expect(await prisma.childAbsence.count()).toBe(0);
      expect(revalidatePath).not.toHaveBeenCalled();
    });

    it("accepts a date in the future", async () => {
      setNow("2026-12-14T10:00:00.000Z");
      actAs(sb);

      // A Monday, months ahead: a planned absence may be reported early.
      ok(
        await reportChildSickAction({ childId: child.id, date: "2027-03-01" }),
      );

      expect(await prisma.childAbsence.findFirstOrThrow()).toMatchObject({
        childId: child.id,
        date: dateOnly("2027-03-01"),
      });
    });

    // Fixed by #362: a date that does not exist, such as 2026-02-30, was
    // accepted and stored as another day.
    it("refuses a date that does not exist", async () => {
      actAs(sb);

      // 2026-02-30 would roll over to Monday 2026-03-02, an assigned day.
      const result = await reportChildSickAction({
        childId: child.id,
        date: "2026-02-30",
      });

      expect(result).toEqual({ ok: false, error: "Ungültiges Datum." });
      expect(await prisma.childAbsence.count()).toBe(0);
    });
  });

  describe("withdrawing a sick report", () => {
    it("deletes the caller's own report on the day it was made", async () => {
      setNow("2026-12-14T15:00:00.000Z");
      const report = await createAbsence(child.id, {
        date: "2026-12-14",
        createdByUserId: sb.id,
        createdAt: new Date("2026-12-14T08:00:00.000Z"),
      });
      actAs(sb);

      ok(await cancelChildSickAction(report.id));

      expect(await prisma.childAbsence.count()).toBe(0);
      expect(revalidatePath).toHaveBeenCalledWith("/");
    });

    it.each<[string, string, string, string, boolean]>([
      // [the report, day of the absence, made at, withdrawn at, allowed]
      [
        "made ahead, before the day of the absence",
        "2026-12-16",
        "2026-12-14T08:00:00.000Z",
        "2026-12-15T10:00:00.000Z",
        true,
      ],
      [
        "made ahead, on the day of the absence",
        "2026-12-16",
        "2026-12-14T08:00:00.000Z",
        "2026-12-16T15:00:00.000Z",
        true,
      ],
      [
        "made ahead, after the day of the absence",
        "2026-12-16",
        "2026-12-14T08:00:00.000Z",
        "2026-12-17T10:00:00.000Z",
        false,
      ],
      [
        "for a past day, on the day it was made",
        "2026-12-10",
        "2026-12-14T08:00:00.000Z",
        "2026-12-14T15:00:00.000Z",
        true,
      ],
      [
        "for a past day, on the next day",
        "2026-12-10",
        "2026-12-14T08:00:00.000Z",
        "2026-12-15T10:00:00.000Z",
        false,
      ],
      [
        "for its own day, on the next day",
        "2026-12-14",
        "2026-12-14T10:00:00.000Z",
        "2026-12-15T10:00:00.000Z",
        false,
      ],
    ])(
      "lets the reporter withdraw a report %s (absence %s, made %s, now %s): %s",
      async (_, date, madeAt, now, allowed) => {
        setNow(now);
        const report = await createAbsence(child.id, {
          date,
          createdByUserId: sb.id,
          createdAt: new Date(madeAt),
        });
        actAs(sb);

        const result = await cancelChildSickAction(report.id);

        if (allowed) {
          ok(result);
          expect(await prisma.childAbsence.count()).toBe(0);
        } else {
          expect(result).toEqual({ ok: false, error: TOO_LATE });
          expect(await prisma.childAbsence.count()).toBe(1);
        }
      },
    );

    it("lets only the reporter withdraw: a colleague's report and one an admin entered are refused", async () => {
      // Every report is within its time window (made today, for today or
      // tomorrow), so only the reporter rule can refuse it. The colleague
      // covers the child today and reported it sick for today.
      setNow("2026-12-14T15:00:00.000Z");
      await createVertretung(child.id, otherProfileId, { date: "2026-12-14" });
      const createdAt = new Date("2026-12-14T08:00:00.000Z");
      const own = await createAbsence(child.id, {
        date: "2026-12-15",
        createdByUserId: sb.id,
        createdAt,
      });
      const byColleague = await createAbsence(child.id, {
        date: "2026-12-14",
        createdByUserId: other.id,
        createdAt,
      });
      const byAdmin = await createAbsence(otherChild.id, {
        date: "2026-12-15",
        createdByUserId: null,
        createdAt,
      });
      actAs(sb);

      for (const id of [byColleague.id, byAdmin.id, "no-such-report"]) {
        expect(await cancelChildSickAction(id)).toEqual({
          ok: false,
          error: NOT_YOURS,
        });
      }
      expect(await prisma.childAbsence.count()).toBe(3);

      ok(await cancelChildSickAction(own.id));
      actAs(other);
      ok(await cancelChildSickAction(byColleague.id));
      expect(await prisma.childAbsence.findMany()).toEqual([
        expect.objectContaining({ id: byAdmin.id }),
      ]);
    });

    it("refuses anonymous callers and admins, and keeps the report", async () => {
      setNow("2026-12-14T15:00:00.000Z");
      const report = await createAbsence(child.id, {
        date: "2026-12-14",
        createdByUserId: sb.id,
        createdAt: new Date("2026-12-14T08:00:00.000Z"),
      });

      actAs(null);
      await expect(cancelChildSickAction(report.id)).rejects.toThrow(
        "test auth guard: not signed in",
      );
      for (const user of [admin, owner]) {
        actAs(user);
        expect(await cancelChildSickAction(report.id)).toEqual({
          ok: false,
          error: NOT_YOURS,
        });
      }

      expect(await prisma.childAbsence.count()).toBe(1);
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  });

  describe("searching children for the entry form", () => {
    it("finds only the caller's own children, by first or last name, with nothing but the name", async () => {
      // Assigned on two weekdays, found once. The other Schulbegleiter's
      // child and an unassigned child match the query but stay hidden.
      await assign(child.id, sbProfileId, 1);
      await createChild({
        firstName: "Benedikt",
        lastName: "Niemand",
        bescheid: "Bescheid eines fremden Kindes",
      });
      const ownWithRecord = await createChild({
        firstName: "Anna",
        lastName: "Beispielhaft",
        bescheid: "Bescheid im Datensatz",
        bemerkung: "Bemerkung im Datensatz",
      });
      await assign(ownWithRecord.id, sbProfileId, 2);
      await prisma.child.update({
        where: { id: otherChild.id },
        data: { firstName: "Ben" },
      });

      actAs(sb);
      const byFirstName = ok(await searchAssignedChildrenAction("Ben"));
      const byLastName = ok(await searchAssignedChildrenAction("Beispiel"));

      expect(byFirstName).toEqual([
        { id: child.id, firstName: "Ben", lastName: "Beispiel" },
      ]);
      expect(byLastName).toEqual([
        { id: child.id, firstName: "Ben", lastName: "Beispiel" },
        { id: ownWithRecord.id, firstName: "Anna", lastName: "Beispielhaft" },
      ]);
      expect(asText(byLastName)).not.toMatch(/Bescheid|Bemerkung/);
      expect(ok(await searchAssignedChildrenAction("   "))).toEqual([]);
    });

    it("gives admins nothing and refuses anonymous callers", async () => {
      actAs(admin);
      expect(ok(await searchAssignedChildrenAction("Ben"))).toEqual([]);

      actAs(null);
      await expect(searchAssignedChildrenAction("Ben")).rejects.toThrow(
        "test auth guard: not signed in",
      );
    });
  });
});
