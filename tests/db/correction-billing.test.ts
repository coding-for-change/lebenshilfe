import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import { confirmWorkEventsAction } from "@/features/timesheet/actions";
import {
  createWorkEventAsAdminAction,
  deleteWorkEventAsAdminAction,
  restoreWorkEventAsAdminAction,
  takeBackCorrectionAsAdminAction,
  updateWorkEventAsAdminAction,
} from "@/features/children/actions";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  assign,
  auditRecords,
  createChild,
  createUser,
  describeDb,
  ok,
  resetDatabase,
  signedEntry,
} from "./helpers";
import { billedInNovember, namedAssistant } from "./billing-fixtures";

// An admin's corrections in the child's history change what the export bills.
// Each test drives the corrections through the Server Actions, lets the
// Schulbegleiter confirm what waits for them, and reads the bill back from
// the November CSV export. The entry under correction is the Schulbegleiter's
// signed Monday, 2 November 2026, 08:00-12:00 (4 hours).
// Generated test data only: every name is made up.

const SB_NAME = "Sam Beispiel";
const MONDAY = "2026-11-02";

describeDb("admin corrections: what the export bills", () => {
  let admin: TestUser;
  let sb: TestUser;
  let childId: string;

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
    const assistant = await namedAssistant(SB_NAME);
    sb = assistant.user;
    childId = (await createChild()).id;
    await assign(childId, assistant.profile.id);
  });

  /** The live entry that replaces `originalId`, made by an admin's correction. */
  async function replacementOf(originalId: string) {
    return prisma.event.findFirstOrThrow({
      where: { replacesEventId: originalId, deleted: false },
    });
  }

  /**
   * The Schulbegleiter confirms every entry that waits for their signature.
   * When nothing waits (say, after a refused restore), there is nothing to
   * confirm: the action refuses an empty list.
   */
  async function confirmAllAsSchulbegleiter() {
    const waiting = await prisma.event.findMany({
      where: { userId: sb.id, signatureKey: null, deleted: false },
    });
    if (waiting.length === 0) return { confirmedCount: 0 };
    actAs(sb);
    return ok(
      await confirmWorkEventsAction({
        eventIds: waiting.map((event) => event.id),
        signaturePngBase64: SIGNATURE,
      }),
    );
  }

  it.each([Role.ADMIN, Role.OWNER])(
    "bills a correction only once the Schulbegleiter confirms it, and the original no longer (%s)",
    async (role) => {
      const caller = await createUser(role);
      const original = await signedEntry({ userId: sb.id, childId });
      actAs(caller);
      ok(await updateWorkEventAsAdminAction(original.id, { endTime: "13:00" }));

      // Waiting for the signature: the day bills nothing, and the admin is
      // told the correction is unsigned.
      const waiting = await billedInNovember(caller, childId);
      expect(waiting).toMatchObject({ billedDays: [], total: "0,00" });
      expect(waiting.unsigned).toEqual([
        expect.objectContaining({
          date: MONDAY,
          startTime: "08:00",
          endTime: "13:00",
          isCorrection: true,
        }),
      ]);

      expect(await confirmAllAsSchulbegleiter()).toEqual({
        confirmedCount: 1,
      });

      const confirmed = await billedInNovember(caller, childId);
      expect(confirmed).toEqual({
        billedDays: [["Mo", "02.11.26", "08:00 - 13:00", "5,00", SB_NAME, ""]],
        indirect: "",
        total: "5,00",
        unsigned: [],
      });
    },
  );

  it("does not bill a correction that another Schulbegleiter confirms", async () => {
    const other = (await namedAssistant("Alex Anders")).user;
    const original = await signedEntry({ userId: sb.id, childId });
    actAs(admin);
    ok(await updateWorkEventAsAdminAction(original.id, { endTime: "13:00" }));
    const replacement = await replacementOf(original.id);

    actAs(other);
    expect(
      ok(
        await confirmWorkEventsAction({
          eventIds: [replacement.id],
          signaturePngBase64: SIGNATURE,
        }),
      ),
    ).toEqual({ confirmedCount: 0 });

    const bill = await billedInNovember(admin, childId);
    expect(bill).toMatchObject({ billedDays: [], total: "0,00" });
    expect(bill.unsigned).toHaveLength(1);
    expect(await auditRecords({ action: "ENTRY_SIGNED" })).toEqual([]);
  });

  it.each([Role.ADMIN, Role.OWNER])(
    "bills the original again, with its signature, when an admin takes back a correction that is not confirmed yet (%s)",
    async (role) => {
      const caller = await createUser(role);
      const original = await signedEntry({ userId: sb.id, childId });
      actAs(caller);
      ok(await updateWorkEventAsAdminAction(original.id, { endTime: "13:00" }));
      const correction = await replacementOf(original.id);

      ok(await takeBackCorrectionAsAdminAction(correction.id));

      // "Korrektur zurücknehmen" (#380): the original counts again with its
      // own signature, so the day bills it at once and nothing waits for the
      // Schulbegleiter.
      expect(await billedInNovember(caller, childId)).toEqual({
        billedDays: [["Mo", "02.11.26", "08:00 - 12:00", "4,00", SB_NAME, ""]],
        indirect: "",
        total: "4,00",
        unsigned: [],
      });
      expect(
        await prisma.event.findUniqueOrThrow({ where: { id: original.id } }),
      ).toMatchObject({ deleted: false, signatureKey: original.signatureKey });
      expect(await confirmAllAsSchulbegleiter()).toEqual({
        confirmedCount: 0,
      });
    },
  );

  it("refuses to take back a correction the Schulbegleiter confirmed, and bills the correction", async () => {
    const original = await signedEntry({ userId: sb.id, childId });
    actAs(admin);
    ok(await updateWorkEventAsAdminAction(original.id, { endTime: "13:00" }));
    const correction = await replacementOf(original.id);
    await confirmAllAsSchulbegleiter();

    actAs(admin);
    const result = await takeBackCorrectionAsAdminAction(correction.id);

    expect(result.ok).toBe(false);
    expect(await billedInNovember(admin, childId)).toEqual({
      billedDays: [["Mo", "02.11.26", "08:00 - 13:00", "5,00", SB_NAME, ""]],
      indirect: "",
      total: "5,00",
      unsigned: [],
    });
  });

  it("refuses the correction actions to the Schulbegleiter, even on their own entry, and to anonymous callers", async () => {
    const entry = await signedEntry({ userId: sb.id, childId });
    const deleted = await signedEntry({
      userId: sb.id,
      childId,
      date: "2026-11-03",
      deleted: true,
    });
    const attempts = [
      () => updateWorkEventAsAdminAction(entry.id, { endTime: "18:00" }),
      () => deleteWorkEventAsAdminAction(entry.id),
      () => restoreWorkEventAsAdminAction(deleted.id),
      () => takeBackCorrectionAsAdminAction(entry.id),
      () =>
        createWorkEventAsAdminAction({
          childId,
          userId: sb.id,
          date: "2026-11-04",
          startTime: "08:00",
          endTime: "12:00",
        }),
    ];

    actAs(sb);
    for (const attempt of attempts) {
      await expect(attempt()).rejects.toThrow("not an admin");
    }
    actAs(null);
    for (const attempt of attempts) {
      await expect(attempt()).rejects.toThrow("not signed in");
    }

    expect(await auditRecords()).toEqual([]);
    expect(await billedInNovember(admin, childId)).toMatchObject({
      billedDays: [["Mo", "02.11.26", "08:00 - 12:00", "4,00", SB_NAME, ""]],
      total: "4,00",
      unsigned: [],
    });
  });

  // Fixed by #380: an admin's edit claims only a live entry.
  it("refuses to correct a deleted entry, and bills nothing for it", async () => {
    const entry = await signedEntry({ userId: sb.id, childId });
    actAs(admin);
    ok(await deleteWorkEventAsAdminAction(entry.id));

    const result = await updateWorkEventAsAdminAction(entry.id, {
      endTime: "13:00",
    });

    expect(result.ok).toBe(false);
    expect(await billedInNovember(admin, childId)).toEqual({
      billedDays: [],
      indirect: "",
      total: "0,00",
      unsigned: [],
    });
  });
});
