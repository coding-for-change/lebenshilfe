import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import { confirmWorkEventsAction } from "@/features/timesheet/actions";
import {
  createWorkEventAsAdminAction,
  deleteWorkEventAsAdminAction,
  restoreWorkEventAsAdminAction,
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
    "bills the original again when an admin undoes a correction that is not confirmed yet, once the Schulbegleiter confirms it (%s)",
    async (role) => {
      const caller = await createUser(role);
      const original = await signedEntry({ userId: sb.id, childId });
      actAs(caller);
      ok(await updateWorkEventAsAdminAction(original.id, { endTime: "13:00" }));

      ok(await restoreWorkEventAsAdminAction(original.id));

      // A restored entry comes back without its signature (#380): the day
      // bills nothing until the Schulbegleiter confirms the original again.
      const waiting = await billedInNovember(caller, childId);
      expect(waiting).toMatchObject({ billedDays: [], total: "0,00" });
      expect(waiting.unsigned).toEqual([
        expect.objectContaining({
          date: MONDAY,
          startTime: "08:00",
          endTime: "12:00",
          isCorrection: false,
        }),
      ]);

      expect(await confirmAllAsSchulbegleiter()).toEqual({
        confirmedCount: 1,
      });

      expect(await billedInNovember(caller, childId)).toEqual({
        billedDays: [["Mo", "02.11.26", "08:00 - 12:00", "4,00", SB_NAME, ""]],
        indirect: "",
        total: "4,00",
        unsigned: [],
      });
    },
  );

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

  // Known bug E1 (#396): restoring an original whose replacement the Schulbegleiter already signed leaves both live, and both are billed once the Schulbegleiter confirms the restored original (it comes back unsigned since #380). Remove .fails when fixed.
  it.fails(
    "bills the entry once when an admin restores the original of a confirmed correction",
    async () => {
      const original = await signedEntry({ userId: sb.id, childId });
      actAs(admin);
      ok(await updateWorkEventAsAdminAction(original.id, { endTime: "13:00" }));
      await confirmAllAsSchulbegleiter();

      // #396 accepts two fixes: the restore is refused (option B), or it
      // withdraws the correction (option A). So the restore may fail, and
      // after it nothing may wait for a signature. Either way the day bills
      // one version: the original or the correction.
      actAs(admin);
      await restoreWorkEventAsAdminAction(original.id);
      await confirmAllAsSchulbegleiter();

      const bill = await billedInNovember(admin, childId);
      expect(bill.billedDays).toBeOneOf([
        [["Mo", "02.11.26", "08:00 - 12:00", "4,00", SB_NAME, ""]],
        [["Mo", "02.11.26", "08:00 - 13:00", "5,00", SB_NAME, ""]],
      ]);
      expect(bill.total).toBe(bill.billedDays[0][3]);
    },
  );

  // Known bug E2 (#396): after correct, back to the original, confirm, correct again, restoring the first correction leaves two live replacements, and both are billed once confirmed. (The restored original comes back unsigned since #380; without the confirmation the second correction edits it in place.) Remove .fails when fixed.
  it.fails(
    "bills the entry once after a chain of corrections and restores",
    async () => {
      const original = await signedEntry({ userId: sb.id, childId });
      actAs(admin);
      ok(await updateWorkEventAsAdminAction(original.id, { endTime: "13:00" }));
      const first = await replacementOf(original.id);
      // Back to the original: delete the correction, then restore. Today the
      // restore alone would withdraw it; under a fix that refuses a restore
      // while another version is live, deleting first is the way back.
      ok(await deleteWorkEventAsAdminAction(first.id));
      ok(await restoreWorkEventAsAdminAction(original.id));
      await confirmAllAsSchulbegleiter();
      actAs(admin);
      ok(await updateWorkEventAsAdminAction(original.id, { endTime: "14:00" }));

      // Restoring the first correction is refused (option B of #396) or
      // withdraws the second one (option A), so it may fail.
      await restoreWorkEventAsAdminAction(first.id);
      await confirmAllAsSchulbegleiter();

      // One version of the entry: the first correction or the second.
      const bill = await billedInNovember(admin, childId);
      expect(bill.billedDays).toBeOneOf([
        [["Mo", "02.11.26", "08:00 - 13:00", "5,00", SB_NAME, ""]],
        [["Mo", "02.11.26", "08:00 - 14:00", "6,00", SB_NAME, ""]],
      ]);
      expect(bill.total).toBe(bill.billedDays[0][3]);
    },
  );

  // Known bug E3 (#415): correcting an entry an admin deleted creates a live replacement, so the deleted work is billed again once confirmed. Remove .fails when fixed.
  it.fails(
    "refuses to correct a deleted entry, and bills nothing for it",
    async () => {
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
    },
  );

  // Known bug E4 (#415): an admin can book or move an entry onto an account that is not a Schulbegleiter, such as another admin's. Remove .fails when fixed.
  it.fails(
    "refuses an entry booked on an account that is not a Schulbegleiter",
    async () => {
      const otherAdmin = await createUser(Role.ADMIN);
      const entry = await signedEntry({ userId: sb.id, childId });
      actAs(admin);

      const created = await createWorkEventAsAdminAction({
        childId,
        userId: otherAdmin.id,
        date: "2026-11-03",
        startTime: "08:00",
        endTime: "12:00",
      });
      const moved = await updateWorkEventAsAdminAction(entry.id, {
        userId: otherAdmin.id,
      });

      expect([created.ok, moved.ok]).toEqual([false, false]);
      expect(
        await prisma.event.count({ where: { userId: otherAdmin.id } }),
      ).toBe(0);
    },
  );

  // Known bug B5 (#399): an admin's entry or correction may end before it starts, and the export then bills negative hours. Remove .fails when fixed.
  it.fails(
    "refuses an entry or a correction that ends before it starts",
    async () => {
      const entry = await signedEntry({ userId: sb.id, childId });
      actAs(admin);

      const created = await createWorkEventAsAdminAction({
        childId,
        userId: sb.id,
        date: "2026-11-03",
        startTime: "14:00",
        endTime: "08:00",
      });
      const corrected = await updateWorkEventAsAdminAction(entry.id, {
        endTime: "07:00",
      });

      expect([created.ok, corrected.ok]).toEqual([false, false]);
      expect(await prisma.event.count()).toBe(1);
    },
  );
});
