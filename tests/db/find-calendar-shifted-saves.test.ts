import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  EventType,
  PendingRequestKind,
  PendingVertretungStatus,
} from "@/generated/prisma";
import {
  assign,
  createChild,
  createSchoolAssistant,
  databaseSnapshot,
  describeDb,
  resetDatabase,
} from "./helpers";

// The read-only query that finds Vertretungen and Krankheitstage the old admin
// week calendar saved one day early (#398). It lives in docs-internal/sql and
// is run by hand on production; these tests run the committed file against
// seeded rows, so it cannot silently break or drift.
//
// Origin: new with the review fixes of PR #409.

const SQL_FILE = fileURLToPath(
  new URL(
    "../../docs-internal/sql/find-calendar-shifted-saves.sql",
    import.meta.url,
  ),
);
const PLACEHOLDER = "TIMESTAMP 'YYYY-MM-DD hh:mm:ss'";
/** When this fix goes live in the tests: before the 2027 summer time. */
const FIX_LIVE = "2027-01-15 09:00:00";

/** Page opened in the week of 19 Oct 2026, which starts in summer time. */
const IN_SUMMER = "2026-10-20T08:00:00.000Z";
/** Sunday 25 Oct 2026, 21:00 in Berlin: still the week of 19 Oct. */
const LAST_SUMMER_EVENING = "2026-10-25T20:00:00.000Z";
/** Page opened in winter time: the calendar was not shifted. */
const IN_WINTER = "2026-11-03T09:00:00.000Z";

const ASSESSMENT = {
  1: "Sonntag: fast sicher einen Tag zu früh",
  2: "Sonntag vor der Winterzeit: zu früh oder richtig",
  3: "Stundenplan nur am Folgetag: fast sicher einen Tag zu früh",
  4: "Mo-Sa: einen Tag zu früh, falls im Kalender angelegt",
} as const;

function sqlFile() {
  return readFileSync(SQL_FILE, "utf8");
}

/** The committed query, with the time the fix went live filled in. */
function queryWithFixLive(fixLiveUtc: string) {
  const sql = sqlFile();
  expect(sql.split(PLACEHOLDER)).toHaveLength(2);
  return sql.replace(PLACEHOLDER, `TIMESTAMP '${fixLiveUtc}'`);
}

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const isoDay = (value: unknown) => (value as Date).toISOString().slice(0, 10);
const flag = (value: unknown) => (value === null ? null : Number(value));

describeDb("query for saves the calendar shifted (#398)", () => {
  /** childId → the name of the scenario it stands for. */
  let names: Map<string, string>;
  /** substituteProfileId → the name of the Schulbegleiter. */
  let substitutes: Map<string, string>;

  async function child(name: string, planWeekdays: number[]) {
    const created = await createChild({ firstName: name });
    for (const weekday of planWeekdays) {
      await prisma.schedule.create({
        data: {
          childId: created.id,
          weekday,
          startTime: "08:00",
          endTime: "12:00",
        },
      });
    }
    names.set(created.id, name);
    return created.id;
  }

  async function vertretung(
    childId: string,
    substituteProfileId: string,
    date: string,
    createdAt: string,
    times = "08:00-12:00",
  ) {
    const [startTime, endTime] = times.split("-");
    await prisma.childVertretung.create({
      data: {
        childId,
        substituteProfileId,
        date: day(date),
        startTime,
        endTime,
        createdAt: new Date(createdAt),
      },
    });
  }

  async function sickDay(
    childId: string,
    date: string,
    createdAt: string,
    createdByUserId: string | null = null,
  ) {
    await prisma.childAbsence.create({
      data: {
        childId,
        date: day(date),
        createdAt: new Date(createdAt),
        createdByUserId,
      },
    });
  }

  /** A Schulbegleiter's request, already matched or approved. */
  async function resolvedRequest(
    substituteUserId: string,
    date: string,
    data: {
      kind?: PendingRequestKind;
      matchedChildId?: string;
      resolvedChildId?: string;
    },
  ) {
    await prisma.pendingVertretungRequest.create({
      data: {
        substituteUserId,
        childNameText: "Freitext Name",
        date: day(date),
        startTime: "08:00",
        endTime: "12:00",
        signatureKey: "signatures/vertretung-requests/test.png",
        status: PendingVertretungStatus.RESOLVED,
        createdAt: new Date(IN_SUMMER),
        ...data,
      },
    });
  }

  async function run(fixLiveUtc = FIX_LIVE) {
    const rows = await prisma.$queryRawUnsafe<Record<string, unknown>[]>(
      queryWithFixLive(fixLiveUtc),
    );
    return rows.map((row) => ({
      child: names.get(row.childId as string),
      kind: row.kind,
      substitute:
        row.substituteProfileId === null
          ? null
          : substitutes.get(row.substituteProfileId as string),
      times: row.times,
      saved: isoDay(row.saved_date),
      weekday: row.saved_weekday,
      column: row.old_column_label,
      meant: isoDay(row.meant_if_by_weekday),
      plan: [flag(row.plan_on_saved_day), flag(row.plan_on_meant_day)],
      sbSick: [flag(row.sb_sick_on_saved_day), flag(row.sb_sick_on_meant_day)],
      nonCandidateOnMeantDay: flag(row.non_candidate_on_meant_day),
      priority: flag(row.priority),
      assessment: row.assessment,
    }));
  }

  type Listed = Awaited<ReturnType<typeof run>>[number];

  function listed(
    row: Omit<Listed, "assessment" | "kind" | "substitute" | "times"> &
      Partial<Pick<Listed, "kind" | "substitute" | "times">>,
  ): Listed {
    const kind = row.kind ?? "Vertretung";
    return {
      kind,
      substitute: kind === "Vertretung" ? "Sophie" : null,
      times: kind === "Vertretung" ? "08:00-12:00" : null,
      ...row,
      assessment: ASSESSMENT[row.priority as keyof typeof ASSESSMENT],
    };
  }

  // Mon = 0 … Sun = 6, as in schedule.weekday.
  const MO_FR = [0, 1, 2, 3, 4];

  let expected: Listed[];

  beforeEach(async () => {
    await resetDatabase();
    names = new Map();
    const sophie = await createSchoolAssistant();
    const tom = await createSchoolAssistant();
    substitutes = new Map([[sophie.profile.id, "Sophie"]]);
    const sophieId = sophie.profile.id;

    // The reviewer's case: a Vertretung for Mo-Fr of the week of 26 Oct 2026,
    // entered from a shifted week, landed on Sun 25 - Thu 29 Oct. Each meant
    // day holds the next shifted row; none of them is a correction.
    const moFr = await child("moFr", MO_FR);
    await vertretung(moFr, sophieId, "2026-10-25", IN_SUMMER, "00:00-23:59");
    for (const date of [
      "2026-10-26",
      "2026-10-27",
      "2026-10-28",
      "2026-10-29",
    ]) {
      await vertretung(moFr, sophieId, date, IN_SUMMER);
    }

    // A shifted sick day (Sun 1 Nov for Mon 2 Nov), corrected later in
    // winter time: the correction is not listed, but counted on the meant day.
    const corrected = await child("corrected", MO_FR);
    await sickDay(corrected, "2026-11-01", IN_SUMMER);
    await sickDay(corrected, "2026-11-02", IN_WINTER);

    // A shifted sick day next to the Schulbegleiter's own sick report for the
    // meant day: the report counts on the meant day, and is not listed.
    const reported = await child("reported", MO_FR);
    await sickDay(reported, "2026-11-08", IN_SUMMER);
    await sickDay(reported, "2026-11-09", IN_SUMMER, sophie.user.id);

    // The day-number case: the shifted week showed Tue 27 Oct as "Mi 27". An
    // admin who wanted Tuesday the 27th and picked the column by its number
    // saved the right date. The query cannot tell; it lists the row.
    const byNumber = await child("byNumber", MO_FR);
    await vertretung(byNumber, sophieId, "2026-10-27", IN_SUMMER);

    // A Schulbegleiter's request matched to the child automatically
    // (resolvedChildId stays empty), and one approved by an admin: not listed.
    const autoMatched = await child("autoMatched", MO_FR);
    await resolvedRequest(sophie.user.id, "2026-11-02", {
      matchedChildId: autoMatched,
    });
    await vertretung(autoMatched, sophieId, "2026-11-02", IN_SUMMER);
    const approved = await child("approved", MO_FR);
    await resolvedRequest(sophie.user.id, "2026-11-02", {
      resolvedChildId: approved,
    });
    await vertretung(approved, sophieId, "2026-11-02", IN_SUMMER);

    // A resolved request for an indirect service creates no Vertretung, so it
    // does not explain a Vertretung on that day: listed.
    const indirect = await child("indirect", MO_FR);
    await resolvedRequest(sophie.user.id, "2026-11-02", {
      kind: PendingRequestKind.INDIRECT,
      resolvedChildId: indirect,
    });
    await vertretung(indirect, sophieId, "2026-11-02", IN_SUMMER);

    // Stundenplan only on Tuesdays: a whole-day Vertretung on Monday.
    const tuesdays = await child("tuesdays", [1]);
    await vertretung(
      tuesdays,
      sophieId,
      "2026-11-09",
      IN_SUMMER,
      "00:00-23:59",
    );

    // Tom, assigned Tue-Thu, reported sick for Tue 27 and Thu 29 Oct. The
    // Vertretung on Tue 27 fits a correct save (e.g. from Handlungsbedarf),
    // the one on Wed 28 a shifted "Do".
    const tomSick = await child("tomSick", MO_FR);
    for (const weekday of [1, 2, 3]) {
      await assign(tomSick, tom.profile.id, weekday);
    }
    for (const date of ["2026-10-27", "2026-10-29"]) {
      await prisma.event.create({
        data: { type: EventType.SICK, userId: tom.user.id, date: day(date) },
      });
    }
    await vertretung(tomSick, sophieId, "2026-10-27", LAST_SUMMER_EVENING);
    await vertretung(tomSick, sophieId, "2026-10-28", LAST_SUMMER_EVENING);

    // Not listed: saved from a page opened in winter time, saved for a week
    // that starts in summer time, and saved in summer 2027, after the fix went
    // live.
    const notShifted = await child("notShifted", MO_FR);
    await vertretung(notShifted, sophieId, "2026-11-08", IN_WINTER);
    await sickDay(notShifted, "2026-09-13", "2026-09-01T08:00:00.000Z");
    await vertretung(
      notShifted,
      sophieId,
      "2027-11-07",
      "2027-06-01T08:00:00.000Z",
      "00:00-23:59",
    );

    expected = [
      listed({
        child: "corrected",
        kind: "Krankheitstag",
        saved: "2026-11-01",
        weekday: "So",
        column: "Mo 01.11.",
        meant: "2026-11-02",
        plan: [0, 1],
        sbSick: [null, null],
        nonCandidateOnMeantDay: 1,
        priority: 1,
      }),
      listed({
        child: "reported",
        kind: "Krankheitstag",
        saved: "2026-11-08",
        weekday: "So",
        column: "Mo 08.11.",
        meant: "2026-11-09",
        plan: [0, 1],
        sbSick: [null, null],
        nonCandidateOnMeantDay: 1,
        priority: 1,
      }),
      listed({
        child: "moFr",
        times: "00:00-23:59",
        saved: "2026-10-25",
        weekday: "So",
        column: "Mo 25.10.",
        meant: "2026-10-26",
        plan: [0, 1],
        sbSick: [0, 0],
        nonCandidateOnMeantDay: 0,
        priority: 2,
      }),
      listed({
        child: "tuesdays",
        times: "00:00-23:59",
        saved: "2026-11-09",
        weekday: "Mo",
        column: "Di 09.11.",
        meant: "2026-11-10",
        plan: [0, 1],
        sbSick: [0, 0],
        nonCandidateOnMeantDay: 0,
        priority: 3,
      }),
      ...[
        ["2026-10-26", "Mo", "Di 26.10.", "2026-10-27"],
        ["2026-10-27", "Di", "Mi 27.10.", "2026-10-28"],
        ["2026-10-28", "Mi", "Do 28.10.", "2026-10-29"],
        ["2026-10-29", "Do", "Fr 29.10.", "2026-10-30"],
      ].map(([saved, weekday, column, meant]) =>
        listed({
          child: "moFr",
          saved,
          weekday,
          column,
          meant,
          plan: [1, 1],
          sbSick: [0, 0],
          nonCandidateOnMeantDay: 0,
          priority: 4,
        }),
      ),
      listed({
        child: "byNumber",
        saved: "2026-10-27",
        weekday: "Di",
        column: "Mi 27.10.",
        meant: "2026-10-28",
        plan: [1, 1],
        sbSick: [0, 0],
        nonCandidateOnMeantDay: 0,
        priority: 4,
      }),
      listed({
        child: "tomSick",
        saved: "2026-10-27",
        weekday: "Di",
        column: "Mi 27.10.",
        meant: "2026-10-28",
        plan: [1, 1],
        sbSick: [1, 0],
        nonCandidateOnMeantDay: 0,
        priority: 4,
      }),
      listed({
        child: "tomSick",
        saved: "2026-10-28",
        weekday: "Mi",
        column: "Do 28.10.",
        meant: "2026-10-29",
        plan: [1, 1],
        sbSick: [0, 1],
        nonCandidateOnMeantDay: 0,
        priority: 4,
      }),
      listed({
        child: "indirect",
        saved: "2026-11-02",
        weekday: "Mo",
        column: "Di 02.11.",
        meant: "2026-11-03",
        plan: [1, 1],
        sbSick: [0, 0],
        nonCandidateOnMeantDay: 0,
        priority: 4,
      }),
    ];
  });

  /** Rows in a fixed order: the query sorts by priority and date only. */
  const sorted = (rows: Listed[]) =>
    [...rows].sort(
      (a, b) =>
        (a.priority ?? 0) - (b.priority ?? 0) ||
        a.saved.localeCompare(b.saved) ||
        (a.child ?? "").localeCompare(b.child ?? "") ||
        String(a.kind).localeCompare(String(b.kind)),
    );

  it("lists the shifted saves and classifies them", async () => {
    const rows = await run();

    expect(sorted(rows)).toEqual(sorted(expected));
    // Sorted by priority, then by date.
    expect(rows.map((row) => [row.priority, row.saved])).toEqual(
      sorted(rows).map((row) => [row.priority, row.saved]),
    );
  });

  it("does not take a shifted row on the meant day for a correction", async () => {
    // In the reviewer's Mo-Fr case, each meant day but the last holds the next
    // shifted row. Only rows that are not listed themselves count.
    const moFr = (await run()).filter((row) => row.child === "moFr");

    expect(moFr.map((row) => row.saved)).toEqual([
      "2026-10-25",
      "2026-10-26",
      "2026-10-27",
      "2026-10-28",
      "2026-10-29",
    ]);
    expect(moFr.map((row) => row.nonCandidateOnMeantDay)).toEqual([
      0, 0, 0, 0, 0,
    ]);
  });

  it("ends the summer-time windows when the fix went live", async () => {
    // Had the fix gone live only in December 2027, the save of June 2027 for
    // Sunday 7 Nov would be listed, as a Sunday.
    const rows = await run("2027-12-01 00:00:00");

    expect(sorted(rows)).toEqual(
      sorted([
        ...expected,
        listed({
          child: "notShifted",
          times: "00:00-23:59",
          saved: "2027-11-07",
          weekday: "So",
          column: "Mo 07.11.",
          meant: "2027-11-08",
          plan: [0, 1],
          sbSick: [0, 0],
          nonCandidateOnMeantDay: 0,
          priority: 1,
        }),
      ]),
    );
  });

  it("refuses to run until the time the fix went live is filled in", async () => {
    await expect(prisma.$queryRawUnsafe(sqlFile())).rejects.toThrow(
      /Incorrect DATETIME value: 'YYYY-MM-DD hh:mm:ss'/,
    );
  });

  it("only reads", async () => {
    // Without comments and string literals.
    const statement = sqlFile()
      .replace(/--.*$/gm, "")
      .replace(/'[^']*'/g, "''")
      .trim()
      .replace(/;$/, "");
    expect(statement).toMatch(/^WITH\b/);
    expect(statement).not.toContain(";");
    expect(statement).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP|TRUNCATE|CREATE|RENAME|GRANT|REVOKE|SET|CALL|LOCK|HANDLER|LOAD|DO)\b/i,
    );

    const before = await databaseSnapshot();
    await run();
    expect(await databaseSnapshot()).toEqual(before);
  });
});
