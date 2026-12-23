import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { deleteObjects, uploadSignaturePng } from "@/lib/storage";
import { lockChildren } from "@/lib/entry-overlap";
import { lockHandOver } from "@/lib/month-handover";
import { EventType, Role, type Prisma } from "@/generated/prisma";
import {
  createEventAction,
  deleteEventAction,
  submitMonthlyReportAction,
} from "@/features/timesheet/actions";
import { deleteWorkEventAsAdminAction } from "@/features/children/actions";
import {
  HANDOVER_OUTDATED,
  HANDOVER_TOO_FAR_BACK,
} from "@/features/timesheet/handover-as-shown";
import { actAs, type TestUser } from "../session";
import { describeInEachTimeZone } from "../time-zone";
import {
  SIGNATURE,
  asShown,
  assign,
  createChild,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
  shownMonth,
  signedEntry,
  whileHeld,
} from "./helpers";

// The teacher signs the month as the hand-over dialog shows it (#524). The
// dialog sends the month's entries it counted, each with its version (when
// it was last written), and the server hands the month over only while the
// month's live entries are exactly those: none added, withdrawn, deleted or
// changed since. It compares them under the hand-over lock, so a change is
// caught even when the total stays the same. Otherwise nothing is signed and
// the teacher is asked to open the hand-over again.
//
// Generated test data only: every name is made up.

const november = {
  year: 2026,
  month: 11,
  supervisorName: "Frau Lehrerin",
  signaturePngBase64: SIGNATURE,
};
const OUTDATED = { ok: false, error: HANDOVER_OUTDATED };

describeDb("the hand-over signs the month as it was shown (#524)", () => {
  let admin: TestUser;
  let sb: TestUser;
  let child: Awaited<ReturnType<typeof createChild>>;
  let monday: Awaited<ReturnType<typeof signedEntry>>;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    child = await createChild({ firstName: "Ben", lastName: "Beispielkind" });
    // Monday (0) and Tuesday (1): the Schulbegleiter works with Ben then.
    await assign(child.id, assistant.profile.id, 0);
    await assign(child.id, assistant.profile.id, 1);
    monday = await signedEntry({
      userId: sb.id,
      childId: child.id,
      date: "2026-11-02",
    });
    await signedEntry({ userId: sb.id, childId: child.id, date: "2026-11-03" });
  });

  const uploadedKeys = () =>
    vi.mocked(uploadSignaturePng).mock.calls.map(([key]) => key);
  const deletedKeys = () =>
    vi.mocked(deleteObjects).mock.calls.flatMap(([keys]) => keys);

  /** The Schulbegleiter's own work entry with Ben, as their form saves it. */
  const recordWork = (date: string, startTime = "08:00", endTime = "12:00") =>
    createEventAction({
      type: EventType.WORK,
      date,
      childIds: [child.id],
      startTime,
      endTime,
      signaturePngBase64: SIGNATURE,
    });

  it("hands over the month as it was shown", async () => {
    actAs(sb);

    ok(await submitMonthlyReportAction(await asShown(sb.id, november)));

    expect(
      await prisma.monthlyReport.findMany({
        select: { userId: true, year: true, month: true },
      }),
    ).toEqual([{ userId: sb.id, year: 2026, month: 11 }]);
  });

  it("hands over a month without entries", async () => {
    actAs(sb);

    ok(
      await submitMonthlyReportAction({ ...november, month: 10, entries: [] }),
    );

    expect(await prisma.monthlyReport.count()).toBe(1);
  });

  it("refuses when an admin deleted a signed entry after the dialog opened, and stores nothing", async () => {
    actAs(sb);
    const shown = await asShown(sb.id, november);
    actAs(admin);
    ok(await deleteWorkEventAsAdminAction(monday.id));
    actAs(sb);
    const before = await databaseSnapshot();

    expect(await submitMonthlyReportAction(shown)).toEqual(OUTDATED);

    expect(await databaseSnapshot()).toEqual(before);
    // Refused before the teacher's signature was stored.
    expect(uploadSignaturePng).not.toHaveBeenCalled();
  });

  it("refuses when the total stayed the same: an entry withdrawn and recorded again with the same times", async () => {
    actAs(sb);
    const shown = await asShown(sb.id, november);
    ok(await deleteEventAction(monday.id));
    ok(await recordWork("2026-11-02"));

    expect(await submitMonthlyReportAction(shown)).toEqual(OUTDATED);

    expect(await prisma.monthlyReport.count()).toBe(0);
  });

  it("refuses when an entry was added after the dialog opened", async () => {
    actAs(sb);
    const shown = await asShown(sb.id, november);
    // From another device, say.
    ok(await recordWork("2026-11-09"));

    expect(await submitMonthlyReportAction(shown)).toEqual(OUTDATED);

    expect(await prisma.monthlyReport.count()).toBe(0);
  });

  it("refuses when an entry the dialog showed is in another version now", async () => {
    actAs(sb);
    const shown = await asShown(sb.id, november);
    // Every write of the app gives the entry a new version
    // (src/lib/entry-version.ts); here one that keeps it live and signed.
    await prisma.event.update({
      where: { id: monday.id },
      data: { note: "Ausflug" },
    });

    expect(await submitMonthlyReportAction(shown)).toEqual(OUTDATED);

    expect(await prisma.monthlyReport.count()).toBe(0);
  });

  it("refuses when the dialog counted an entry twice instead of another one", async () => {
    actAs(sb);
    const { entries, ...input } = await asShown(sb.id, november);
    const [first] = entries;

    expect(
      await submitMonthlyReportAction({ ...input, entries: [first, first] }),
    ).toEqual(OUTDATED);

    expect(await prisma.monthlyReport.count()).toBe(0);
  });

  // The check before the upload can't see what another transaction has not
  // committed yet; the check under the hand-over lock sees it once that
  // commits. An own entry takes the same lock (#526).
  it("waits for an own entry being saved at that moment, then refuses, and keeps no image", async () => {
    actAs(sb);
    const shown = await asShown(sb.id, november);

    const { outcome, result } = await whileHeld(
      async (tx: Prisma.TransactionClient) => {
        await lockChildren(tx, [child.id]);
        await lockHandOver(tx, sb.id);
        await tx.event.create({
          data: {
            userId: sb.id,
            childId: child.id,
            type: EventType.WORK,
            date: dateOnly("2026-11-09"),
            startTime: "08:00",
            endTime: "12:00",
            signatureKey: `signatures/events/${sb.id}/${randomUUID()}.png`,
          },
        });
      },
      () => submitMonthlyReportAction(shown),
    );

    expect(outcome).toBe("waiting");
    expect(result).toEqual(OUTDATED);
    expect(await prisma.monthlyReport.count()).toBe(0);
    expect(uploadedKeys()).toHaveLength(1);
    expect(deletedKeys()).toEqual(uploadedKeys());
  });

  // The month's first and last day are the dialog's, the days just outside
  // it are not, whatever time zone the server runs in.
  describeInEachTimeZone("at the month's edges", () => {
    beforeEach(async () => {
      for (const date of [
        "2026-10-31",
        "2026-11-01",
        "2026-11-30",
        "2026-12-01",
      ]) {
        await signedEntry({ userId: sb.id, childId: child.id, date });
      }
    });

    it("counts the entries of 1 and 30 November, not those of 31 October and 1 December", async () => {
      actAs(sb);
      const shown = await asShown(sb.id, november);
      const days = await prisma.event.findMany({
        where: { id: { in: shown.entries.map((entry) => entry.id) } },
        select: { date: true },
        orderBy: { date: "asc" },
      });
      expect(days.map((day) => day.date)).toEqual(
        ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-30"].map(dateOnly),
      );

      ok(await submitMonthlyReportAction(shown));
    });

    it("refuses a dialog that did not count the entry of 30 November", async () => {
      actAs(sb);
      const all = await shownMonth(sb.id, 2026, 11);
      const last = await prisma.event.findFirstOrThrow({
        where: { userId: sb.id, date: dateOnly("2026-11-30") },
      });

      expect(
        await submitMonthlyReportAction({
          ...november,
          entries: all.filter((entry) => entry.id !== last.id),
        }),
      ).toEqual(OUTDATED);
    });
  });

  // The start page loads the entries from the first day of the month six
  // months back (loadedRange). At 00:30 on 1 December in Berlin that is
  // 1 June, while UTC still has 30 November. The dialog of an older month
  // shows none of its entries, so a hand-over of it is refused, and the
  // refusal says why rather than that something changed.
  describeInEachTimeZone("for a month too far back for the page", () => {
    beforeEach(async () => {
      await signedEntry({
        userId: sb.id,
        childId: child.id,
        date: "2026-05-04",
      });
      await signedEntry({
        userId: sb.id,
        childId: child.id,
        date: "2026-06-01",
      });
      vi.useFakeTimers({
        toFake: ["Date"],
        now: new Date("2026-11-30T23:30:00.000Z"),
      });
      actAs(sb);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("refuses May, before the page's first day, as too far back", async () => {
      expect(
        await submitMonthlyReportAction({ ...november, month: 5, entries: [] }),
      ).toEqual({ ok: false, error: HANDOVER_TOO_FAR_BACK });
      expect(await prisma.monthlyReport.count()).toBe(0);
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });

    it("refuses June, the page's first month, as changed", async () => {
      expect(
        await submitMonthlyReportAction({ ...november, month: 6, entries: [] }),
      ).toEqual(OUTDATED);
      expect(await prisma.monthlyReport.count()).toBe(0);
    });
  });
});
