import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import {
  createBlockAction,
  removeBlockAction,
  setDayCoverAction,
  updateBlockAction,
} from "@/features/children/actions";
import { ChildrenFacade } from "@/features/children/facade";
import { planOn, type ChangeScope, type DayBlock } from "@/lib/block-plan";
import type { IsoDate } from "@/lib/dates";
import { actAs, type TestUser } from "../session";
import {
  auditRecords,
  createChild,
  createMonthlyReport,
  createSchoolAssistant,
  createUser,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// Stundenplan blocks with validity periods (#516, draft): every change asks
// from when it applies. The issue's example: Ben's Monday is 08:00-12:00
// with Sam; on 25 November the admin changes it to 09:00-13:00. In 2024
// those days are Mondays: 11, 18 and 25 November, 2 December.

const FROM_18_NOV: ChangeScope = { kind: "from", date: "2024-11-18" };
const ALWAYS: ChangeScope = { kind: "always" };
const ONLY_25_NOV: ChangeScope = { kind: "day", date: "2024-11-25" };

describeDb("Stundenplan blocks with validity periods (#516)", () => {
  let admin: TestUser;
  let sam: { user: TestUser; profileId: string };
  let anna: { user: TestUser; profileId: string };
  let alex: { user: TestUser; profileId: string };
  let names: Record<string, string>;
  let ben: string;
  let blockId: string;

  async function person() {
    const { user, profile } = await createSchoolAssistant();
    return { user, profileId: profile.id };
  }

  async function plan(date: IsoDate): Promise<DayBlock[]> {
    return planOn(await ChildrenFacade.listPlanBlocks(ben), date, {
      includeCancelled: true,
    });
  }

  /** A day's blocks as "start–end people", with markers. */
  async function show(date: IsoDate) {
    return (await plan(date)).map(
      (b) =>
        `${b.startTime}–${b.endTime} ${
          b.profileIds
            .map((id) => names[id])
            .sort()
            .join("+") || "-"
        }${b.isVertretung ? " (Vertretung)" : ""}${b.cancelled ? " (fällt aus)" : ""}`,
    );
  }

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
    actAs(admin);
    sam = await person();
    anna = await person();
    alex = await person();
    names = {
      [sam.profileId]: "Sam",
      [anna.profileId]: "Anna",
      [alex.profileId]: "Alex",
    };
    ben = (await createChild({ firstName: "Ben" })).id;
    blockId = ok(
      await createBlockAction({
        childId: ben,
        weekday: 0,
        startTime: "08:00",
        endTime: "12:00",
        profileIds: [sam.profileId],
        scope: ALWAYS,
      }),
    ).id;
  });

  describe("the times of a block", () => {
    it("Ab 18.11.: the weeks before keep 08:00-12:00, from that Monday on it is 09:00-13:00", async () => {
      ok(
        await updateBlockAction(blockId, {
          times: { startTime: "09:00", endTime: "13:00" },
          scope: FROM_18_NOV,
        }),
      );

      expect(await show("2024-11-11")).toEqual(["08:00–12:00 Sam"]);
      expect(await show("2024-11-18")).toEqual(["09:00–13:00 Sam"]);
      expect(await show("2024-11-25")).toEqual(["09:00–13:00 Sam"]);
      expect(await show("2027-01-04")).toEqual(["09:00–13:00 Sam"]);

      const [record] = await auditRecords({
        action: "SCHEDULE_BLOCK_TIMES_CHANGED",
      });
      expect(record).toMatchObject({
        actorUserId: admin.id,
        objectType: "ScheduleBlock",
        objectId: blockId,
        childId: ben,
        details: {
          scope: "from",
          from: "2024-11-18",
          changes: {
            startTime: { from: "08:00", to: "09:00" },
            endTime: { from: "12:00", to: "13:00" },
          },
        },
      });
    });

    it("Für alle Wochen: the new times apply everywhere, also in the past", async () => {
      ok(
        await updateBlockAction(blockId, {
          times: { startTime: "09:00", endTime: "13:00" },
          scope: FROM_18_NOV,
        }),
      );
      ok(
        await updateBlockAction(blockId, {
          times: { startTime: "07:30", endTime: "11:30" },
          scope: ALWAYS,
        }),
      );

      expect(await show("2024-11-11")).toEqual(["07:30–11:30 Sam"]);
      expect(await show("2024-11-25")).toEqual(["07:30–11:30 Sam"]);
      expect(
        await prisma.scheduleBlockVersion.count({ where: { blockId } }),
      ).toBe(1);
    });

    it("Nur an diesem Tag: only 25 November changes, the regular plan stays", async () => {
      ok(
        await updateBlockAction(blockId, {
          times: { startTime: "09:00", endTime: "13:00" },
          scope: ONLY_25_NOV,
        }),
      );

      expect(await show("2024-11-18")).toEqual(["08:00–12:00 Sam"]);
      expect(await show("2024-11-25")).toEqual(["09:00–13:00 Sam"]);
      expect(await show("2024-12-02")).toEqual(["08:00–12:00 Sam"]);
      const [day] = await plan("2024-11-25");
      expect(day).toMatchObject({
        timesChanged: true,
        regularStartTime: "08:00",
        regularEndTime: "12:00",
      });
    });

    it("refuses a day that is not on the block's weekday, and one before the block starts", async () => {
      expect(
        await updateBlockAction(blockId, {
          times: { startTime: "09:00", endTime: "13:00" },
          scope: { kind: "day", date: "2024-11-26" },
        }),
      ).toEqual({
        ok: false,
        error: "An diesem Tag ist der Block nicht geplant.",
      });
      const later = ok(
        await createBlockAction({
          childId: ben,
          weekday: 1,
          startTime: "08:00",
          endTime: "10:00",
          scope: { kind: "from", date: "2024-12-03" },
        }),
      ).id;
      expect(await show("2024-11-26")).toEqual([]);
      expect(await show("2024-12-03")).toEqual(["08:00–10:00 -"]);
      expect(
        await removeBlockAction(later, { kind: "day", date: "2024-11-26" }),
      ).toEqual({
        ok: false,
        error: "An diesem Tag ist der Block nicht geplant.",
      });
    });

    it("refuses an end before the start, and changes nothing", async () => {
      const result = await updateBlockAction(blockId, {
        times: { startTime: "12:00", endTime: "08:00" },
        scope: ALWAYS,
      });
      expect(result.ok).toBe(false);
      expect(await show("2024-11-11")).toEqual(["08:00–12:00 Sam"]);
    });
  });

  describe("who covers a block", () => {
    it("Anna instead of Sam only on 2 December is a Vertretung; a later time change reaches it", async () => {
      ok(
        await updateBlockAction(blockId, {
          profileIds: [anna.profileId],
          scope: { kind: "day", date: "2024-12-02" },
        }),
      );
      expect(await show("2024-12-02")).toEqual([
        "08:00–12:00 Anna (Vertretung)",
      ]);
      expect(await show("2024-12-09")).toEqual(["08:00–12:00 Sam"]);

      // No copy into the Vertretung is needed (#504): it stores no times.
      ok(
        await updateBlockAction(blockId, {
          times: { startTime: "09:00", endTime: "13:00" },
          scope: ALWAYS,
        }),
      );
      expect(await show("2024-12-02")).toEqual([
        "09:00–13:00 Anna (Vertretung)",
      ]);

      const [record] = await auditRecords({
        action: "SCHEDULE_BLOCK_COVER_CHANGED",
      });
      expect(record.details).toEqual({
        scope: "day",
        date: "2024-12-02",
        changes: {
          profileIds: { from: [sam.profileId], to: [anna.profileId] },
        },
      });
    });

    it("Anna from 1 December on: November keeps Sam", async () => {
      ok(
        await updateBlockAction(blockId, {
          profileIds: [anna.profileId],
          scope: { kind: "from", date: "2024-12-01" },
        }),
      );
      expect(await show("2024-11-25")).toEqual(["08:00–12:00 Sam"]);
      expect(await show("2024-12-02")).toEqual(["08:00–12:00 Anna"]);
    });

    it("keeps two people on one block possible, and a Vertretung to one person per block unless the plan has two", async () => {
      expect(
        await updateBlockAction(blockId, {
          profileIds: [anna.profileId, alex.profileId],
          scope: { kind: "day", date: "2024-12-02" },
        }),
      ).toEqual({
        ok: false,
        error:
          "Eine Vertretung ist eine Person pro Block. Für eine zweite Person bitte den Block teilen oder den Plan ab einem Datum ändern.",
      });

      ok(
        await updateBlockAction(blockId, {
          profileIds: [sam.profileId, alex.profileId],
          scope: ALWAYS,
        }),
      );
      expect(await show("2024-11-25")).toEqual(["08:00–12:00 Alex+Sam"]);
      ok(
        await updateBlockAction(blockId, {
          profileIds: [anna.profileId, alex.profileId],
          scope: { kind: "day", date: "2024-12-02" },
        }),
      );
      expect(await show("2024-12-02")).toEqual([
        "08:00–12:00 Alex+Anna (Vertretung)",
      ]);
    });

    it("drops a Vertretung that the regular plan has caught up with", async () => {
      ok(
        await updateBlockAction(blockId, {
          profileIds: [anna.profileId],
          scope: { kind: "day", date: "2024-12-02" },
        }),
      );
      ok(
        await updateBlockAction(blockId, {
          profileIds: [anna.profileId],
          scope: { kind: "from", date: "2024-12-01" },
        }),
      );
      expect(await show("2024-12-02")).toEqual(["08:00–12:00 Anna"]);
      expect(await prisma.scheduleBlockException.count()).toBe(0);
    });

    it("one person for the whole day sets every block of that day", async () => {
      ok(
        await createBlockAction({
          childId: ben,
          weekday: 0,
          startTime: "13:00",
          endTime: "15:00",
          scope: ALWAYS,
        }),
      );
      ok(
        await setDayCoverAction({
          childId: ben,
          date: "2024-11-25",
          profileIds: [alex.profileId],
          scope: ALWAYS,
        }),
      );
      expect(await show("2024-11-11")).toEqual([
        "08:00–12:00 Alex",
        "13:00–15:00 Alex",
      ]);
      ok(
        await setDayCoverAction({
          childId: ben,
          date: "2024-12-02",
          profileIds: [anna.profileId],
          scope: { kind: "day", date: "2024-12-02" },
        }),
      );
      expect(await show("2024-12-02")).toEqual([
        "08:00–12:00 Anna (Vertretung)",
        "13:00–15:00 Anna (Vertretung)",
      ]);
      expect(
        await setDayCoverAction({
          childId: ben,
          date: "2024-12-03",
          profileIds: [anna.profileId],
          scope: ALWAYS,
        }),
      ).toEqual({
        ok: false,
        error:
          "Für diesen Tag ist im Stundenplan kein Block geplant. Bitte zuerst einen Block anlegen.",
      });
    });

    it("refuses someone who does not exist, and changes nothing", async () => {
      expect(
        await updateBlockAction(blockId, {
          profileIds: ["no-such-profile"],
          scope: ALWAYS,
        }),
      ).toEqual({
        ok: false,
        error:
          "Eine der Schulbegleitungen gibt es nicht mehr. Bitte die Ansicht neu laden.",
      });
      expect(await show("2024-11-11")).toEqual(["08:00–12:00 Sam"]);
    });
  });

  describe("months already handed over (proposed default)", () => {
    beforeEach(async () => {
      await createMonthlyReport(sam.user.id, { year: 2024, month: 11 });
    });

    it("Für alle Wochen stops at the last handed-over month", async () => {
      ok(
        await updateBlockAction(blockId, {
          times: { startTime: "09:00", endTime: "13:00" },
          scope: ALWAYS,
        }),
      );
      expect(await show("2024-11-25")).toEqual(["08:00–12:00 Sam"]);
      expect(await show("2024-12-02")).toEqual(["09:00–13:00 Sam"]);
      const [record] = await auditRecords({
        action: "SCHEDULE_BLOCK_TIMES_CHANGED",
      });
      expect(record.details).toMatchObject({
        scope: "always",
        from: "2024-12-01",
      });
    });

    it("refuses Ab [Datum] and Nur an diesem Tag in a handed-over month, naming the earliest date", async () => {
      const error = `${sam.user.name} hat November 2024 bereits an die Lehrkraft übergeben. Bitte ein Datum ab dem 01.12.2024 wählen.`;
      for (const scope of [FROM_18_NOV, ONLY_25_NOV]) {
        expect(
          await updateBlockAction(blockId, {
            times: { startTime: "09:00", endTime: "13:00" },
            scope,
          }),
        ).toEqual({ ok: false, error });
      }
      // Also a new person whose month is handed over.
      const other = ok(
        await createBlockAction({
          childId: ben,
          weekday: 2,
          startTime: "08:00",
          endTime: "12:00",
          scope: ALWAYS,
        }),
      ).id;
      expect(
        await updateBlockAction(other, {
          profileIds: [sam.profileId],
          scope: { kind: "from", date: "2024-11-20" },
        }),
      ).toEqual({ ok: false, error });
      expect(await removeBlockAction(blockId, ONLY_25_NOV)).toEqual({
        ok: false,
        error,
      });
      expect(await show("2024-11-25")).toEqual(["08:00–12:00 Sam"]);
    });

    it("lets a block nobody handed over change from any date", async () => {
      const other = ok(
        await createBlockAction({
          childId: ben,
          weekday: 0,
          startTime: "13:00",
          endTime: "15:00",
          profileIds: [anna.profileId],
          scope: ALWAYS,
        }),
      ).id;
      ok(
        await updateBlockAction(other, {
          times: { startTime: "13:30", endTime: "15:30" },
          scope: FROM_18_NOV,
        }),
      );
      expect(await show("2024-11-18")).toEqual([
        "08:00–12:00 Sam",
        "13:30–15:30 Anna",
      ]);
    });
  });

  describe("removing a block", () => {
    it("Ab [Datum] ends it the day before and drops its later exceptions; Nur an diesem Tag cancels one day", async () => {
      ok(
        await updateBlockAction(blockId, {
          profileIds: [anna.profileId],
          scope: { kind: "day", date: "2024-12-09" },
        }),
      );
      ok(await removeBlockAction(blockId, ONLY_25_NOV));
      expect(await show("2024-11-25")).toEqual(["08:00–12:00 Sam (fällt aus)"]);

      ok(
        await removeBlockAction(blockId, { kind: "from", date: "2024-12-02" }),
      );
      expect(await show("2024-11-18")).toEqual(["08:00–12:00 Sam"]);
      expect(await show("2024-12-02")).toEqual([]);
      expect(await show("2024-12-09")).toEqual([]);
      const records = await auditRecords({ action: "SCHEDULE_BLOCK_REMOVED" });
      expect(records.map((r) => r.details)).toContainEqual({
        scope: "day",
        date: "2024-11-25",
        exceptionsRemoved: 0,
      });
      expect(records.at(-1)!.details).toEqual({
        scope: "from",
        from: "2024-12-02",
        exceptionsRemoved: 1,
      });
      expect(
        await updateBlockAction(blockId, {
          times: { startTime: "09:00", endTime: "13:00" },
          scope: { kind: "from", date: "2024-12-16" },
        }),
      ).toEqual({
        ok: false,
        error: "Der Block gilt ab diesem Datum nicht mehr.",
      });
    });

    it("Für alle Wochen deletes the block with its history", async () => {
      ok(await removeBlockAction(blockId, ALWAYS));
      expect(await prisma.scheduleBlock.count()).toBe(0);
      expect(
        await updateBlockAction(blockId, { profileIds: [], scope: ALWAYS }),
      ).toEqual({
        ok: false,
        error: "Block nicht gefunden. Bitte die Ansicht neu laden.",
      });
    });
  });

  describe("a new block", () => {
    it("Nur an diesem Tag is a block of that date only, on its weekday", async () => {
      expect(
        await createBlockAction({
          childId: ben,
          weekday: 3,
          startTime: "08:00",
          endTime: "12:00",
          scope: { kind: "day", date: "2024-11-27" },
        }),
      ).toEqual({
        ok: false,
        error: "Das Datum liegt nicht auf dem Wochentag des Blocks.",
      });
      ok(
        await createBlockAction({
          childId: ben,
          weekday: 2,
          startTime: "08:00",
          endTime: "12:00",
          profileIds: [anna.profileId],
          scope: { kind: "day", date: "2024-11-27" },
        }),
      );
      expect(await show("2024-11-27")).toEqual(["08:00–12:00 Anna"]);
      expect(await show("2024-11-20")).toEqual([]);
      expect(await show("2024-12-04")).toEqual([]);
    });

    it("is refused for a child that does not exist, and for a Schulbegleiter", async () => {
      expect(
        await createBlockAction({
          childId: "no-such-child",
          weekday: 0,
          startTime: "08:00",
          endTime: "12:00",
          scope: ALWAYS,
        }),
      ).toMatchObject({ ok: false });
      actAs(sam.user);
      await expect(
        createBlockAction({
          childId: ben,
          weekday: 0,
          startTime: "08:00",
          endTime: "12:00",
          scope: ALWAYS,
        }),
      ).rejects.toThrow("not an admin");
      expect(await prisma.scheduleBlock.count()).toBe(1);
    });
  });

  describe("who may book for the child", () => {
    async function mayBook(user: TestUser, date: string) {
      return ChildrenFacade.assertChildrenAccessForUser(
        user.id,
        [ben],
        new Date(`${date}T00:00:00.000Z`),
      ).then(
        () => true,
        () => false,
      );
    }

    it("follows the plan of the date: the regular people on the block's days, a substitute on the Vertretung's date only", async () => {
      ok(
        await updateBlockAction(blockId, {
          profileIds: [anna.profileId],
          scope: { kind: "from", date: "2024-12-01" },
        }),
      );
      ok(
        await updateBlockAction(blockId, {
          profileIds: [alex.profileId],
          scope: { kind: "day", date: "2024-12-09" },
        }),
      );

      expect(await mayBook(sam.user, "2024-11-25")).toBe(true);
      expect(await mayBook(sam.user, "2024-11-26")).toBe(false);
      expect(await mayBook(sam.user, "2024-12-02")).toBe(false);
      expect(await mayBook(anna.user, "2024-11-25")).toBe(false);
      expect(await mayBook(anna.user, "2024-12-02")).toBe(true);
      expect(await mayBook(alex.user, "2024-12-09")).toBe(true);
      expect(await mayBook(alex.user, "2024-12-16")).toBe(false);
      // Replaced by the Vertretung that day, Anna may still book (as with a
      // Zuweisung before #516).
      expect(await mayBook(anna.user, "2024-12-09")).toBe(true);
      // Someone without a profile never.
      expect(await mayBook(admin, "2024-11-25")).toBe(false);
    });
  });
});
