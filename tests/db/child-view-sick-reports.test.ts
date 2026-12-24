import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import {
  cancelChildSickAction,
  reportChildSickAction,
  saveAbsenceAction,
} from "@/features/children/actions";
import {
  createVertretungRequestAction,
  markRequestsCheckedAction,
} from "@/features/vertretung-requests/actions";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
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
  whileHeld,
} from "./helpers";

// What a Schulbegleiter reports about the children in their care: a child's
// sick day (health data about a minor). A Schulbegleiter may only reach children assigned to them, on an assigned
// weekday or on the date of a Vertretung, but not one whose typed-name match
// still waits for an admin's check.
//
// The reporter may withdraw a report up to and including the day of the
// absence, or on the day the report was made (#362). The rule is tested with
// times well inside a day; the exact midnight boundary belongs to the
// Berlin-time change.
//
// A child has one sick day per date. A second report for that date, by a
// Schulbegleiter or by an admin in the child's record, is refused and leaves
// the first as it is (#416).

const MONDAY = "2026-11-02";
const TUESDAY = "2026-11-03";
const WEDNESDAY = "2026-11-04";
const NEXT_WEDNESDAY = "2026-11-11";
const NEXT_MONDAY = "2026-11-09";
const SICK_NOTE = "Fieber, Eltern haben angerufen";

const NOT_ASSIGNED = "Ein Kind ist diesem Konto nicht zugewiesen.";
const NOT_YOURS = "Krankmeldung nicht gefunden oder nicht von Ihnen erstellt.";
const GONE_MEANWHILE =
  "Krankmeldung nicht gefunden. Bitte die Ansicht neu laden.";
const TOO_LATE =
  "Rücknahme ist nur bis zum Tag der Abwesenheit oder am Tag der Meldung möglich.";
const ALREADY_SICK_TO_SCHULBEGLEITER =
  "Das Kind ist für diesen Tag bereits krank gemeldet. Sie müssen es nicht noch einmal melden.";
const ALREADY_SICK_TO_ADMIN =
  "Das Kind ist für diesen Tag bereits krank gemeldet. Der vorhandene Krankheitstag bleibt unverändert.";

describeDb("a Schulbegleiter's sick reports", () => {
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

    // Since 2026-12-24, as for direct work by a child's id: a Vertretung
    // whose typed-name match waits for an admin's check (decided 2026-12-23)
    // doesn't count until it is checked.
    it("refuses a substitute whose Vertretung, matched by its typed name, an admin has not checked yet, until it is checked", async () => {
      actAs(sb);
      expect(
        ok(
          await createVertretungRequestAction({
            childNameText: "Lena Muster",
            date: MONDAY,
            startTime: "08:00",
            endTime: "10:00",
            signaturePngBase64: SIGNATURE,
          }),
        ),
      ).toEqual({ status: "QUEUED" });

      expect(
        await reportChildSickAction({ childId: otherChild.id, date: MONDAY }),
      ).toEqual({ ok: false, error: NOT_ASSIGNED });
      expect(await prisma.childAbsence.count()).toBe(0);

      const request = await prisma.pendingVertretungRequest.findFirstOrThrow();
      actAs(admin);
      ok(await markRequestsCheckedAction({ ids: [request.id] }));
      actAs(sb);

      ok(await reportChildSickAction({ childId: otherChild.id, date: MONDAY }));
      expect(await prisma.childAbsence.findMany()).toEqual([
        expect.objectContaining({
          childId: otherChild.id,
          date: dateOnly(MONDAY),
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

  describe("a second report for the same child and day (#416)", () => {
    // The caller's Schulbegleiter, a colleague who covers the child on MONDAY
    // (a Vertretung), or an admin in the child's record.
    type Reporter = "Schulbegleiter" | "colleague" | "admin";
    const FIRST_NOTE = "Arzttermin laut Schule";

    beforeEach(async () => {
      await createVertretung(child.id, otherProfileId, { date: MONDAY });
    });

    /** Reports `child` sick for MONDAY, the way `by` does it. */
    function report(by: Reporter, note?: string) {
      const input = { childId: child.id, date: MONDAY, note };
      if (by === "admin") {
        actAs(admin);
        return saveAbsenceAction(input);
      }
      actAs(by === "Schulbegleiter" ? sb : other);
      return reportChildSickAction(input);
    }

    /** Who a report by `by` is stored as: nobody for an admin (#81). */
    function creatorOf(by: Reporter) {
      return { Schulbegleiter: sb.id, colleague: other.id, admin: null }[by];
    }

    it.each<[string, Reporter, Reporter, string]>([
      [
        "an admin, then a Schulbegleiter",
        "admin",
        "Schulbegleiter",
        ALREADY_SICK_TO_SCHULBEGLEITER,
      ],
      [
        "a Schulbegleiter, then another one",
        "Schulbegleiter",
        "colleague",
        ALREADY_SICK_TO_SCHULBEGLEITER,
      ],
      [
        "a Schulbegleiter, then an admin",
        "Schulbegleiter",
        "admin",
        ALREADY_SICK_TO_ADMIN,
      ],
      [
        "the same Schulbegleiter twice",
        "Schulbegleiter",
        "Schulbegleiter",
        ALREADY_SICK_TO_SCHULBEGLEITER,
      ],
      ["an admin twice", "admin", "admin", ALREADY_SICK_TO_ADMIN],
    ])(
      "refuses the second report (%s), with or without a note, and keeps the first one's note and reporter",
      async (_, first, second, refusal) => {
        ok(await report(first, FIRST_NOTE));
        const stored = await prisma.childAbsence.findMany();
        expect(stored).toEqual([
          expect.objectContaining({
            childId: child.id,
            date: dateOnly(MONDAY),
            note: FIRST_NOTE,
            createdByUserId: creatorOf(first),
          }),
        ]);
        vi.mocked(revalidatePath).mockClear();

        for (const note of [undefined, "Fieber"]) {
          expect(await report(second, note)).toEqual({
            ok: false,
            error: refusal,
          });
        }

        expect(await prisma.childAbsence.findMany()).toEqual(stored);
        expect(revalidatePath).not.toHaveBeenCalled();
      },
    );

    it("still stores a sick day for another day or another child", async () => {
      ok(await report("Schulbegleiter", SICK_NOTE));

      actAs(sb);
      ok(await reportChildSickAction({ childId: child.id, date: NEXT_MONDAY }));
      actAs(other);
      ok(await reportChildSickAction({ childId: otherChild.id, date: MONDAY }));
      actAs(admin);
      ok(await saveAbsenceAction({ childId: child.id, date: TUESDAY }));

      const stored = await prisma.childAbsence.findMany();
      expect(
        stored.map((a) => [
          a.childId,
          a.date.toISOString().slice(0, 10),
          a.note,
          a.createdByUserId,
        ]),
      ).toEqual(
        expect.arrayContaining([
          [child.id, MONDAY, SICK_NOTE, sb.id],
          [otherChild.id, MONDAY, null, other.id],
          [child.id, TUESDAY, null, null],
          [child.id, NEXT_MONDAY, null, sb.id],
        ]),
      );
      expect(stored).toHaveLength(4);
    });

    it("tells a Schulbegleiter who doesn't accompany the child that day only that it isn't theirs", async () => {
      actAs(admin);
      ok(await saveAbsenceAction({ childId: otherChild.id, date: MONDAY }));

      actAs(sb);
      expect(
        await reportChildSickAction({ childId: otherChild.id, date: MONDAY }),
      ).toEqual({ ok: false, error: NOT_ASSIGNED });
    });

    it("does not call a child that does not exist already reported sick", async () => {
      actAs(admin);

      // A child that is gone, for example deleted by another admin, is
      // refused as such (#449).
      expect(
        await saveAbsenceAction({ childId: "no-such-child", date: MONDAY }),
      ).toEqual({ ok: false, error: "Kind nicht gefunden." });
      expect(await prisma.childAbsence.count()).toBe(0);
    });

    it("lets the first reporter still withdraw the report, and not the one refused", async () => {
      setNow("2026-11-02T15:00:00.000Z");
      ok(await report("Schulbegleiter", SICK_NOTE));
      const { id } = await prisma.childAbsence.findFirstOrThrow();

      expect(await report("colleague")).toEqual({
        ok: false,
        error: ALREADY_SICK_TO_SCHULBEGLEITER,
      });
      expect(await cancelChildSickAction(id)).toEqual({
        ok: false,
        error: NOT_YOURS,
      });
      expect(await prisma.childAbsence.count()).toBe(1);

      actAs(sb);
      ok(await cancelChildSickAction(id));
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

    // #449: an admin deletes the sick day in the child's record while the
    // Schulbegleiter withdraws it. The withdrawal waits for the deletion and
    // then says, in the Schulbegleiter's words, that the report is gone.
    it("says so when an admin deletes the report at the same moment", async () => {
      setNow("2026-12-14T15:00:00.000Z");
      const report = await createAbsence(child.id, {
        date: "2026-12-14",
        createdByUserId: sb.id,
        createdAt: new Date("2026-12-14T08:00:00.000Z"),
      });
      actAs(sb);

      const { outcome, result } = await whileHeld(
        (tx) => tx.childAbsence.delete({ where: { id: report.id } }),
        () => cancelChildSickAction(report.id),
      );

      expect(outcome).toBe("waiting");
      expect(result).toEqual({ ok: false, error: GONE_MEANWHILE });
      expect(await prisma.childAbsence.count()).toBe(0);
      expect(revalidatePath).not.toHaveBeenCalled();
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
});
