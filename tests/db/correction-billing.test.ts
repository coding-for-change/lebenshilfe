import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { entryVersion } from "@/lib/entry-version";
import { Role } from "@/generated/prisma/client";
import { confirmWorkEventsAction } from "@/features/timesheet/actions";
import { CONFIRMATION_OUTDATED } from "@/features/timesheet/entries-awaiting-confirmation";
import { TimesheetFacade } from "@/features/timesheet/facade";
import { generatePoolExportAction } from "@/features/kostentraeger-export/actions";
import {
  createWorkEventAsAdminAction,
  deleteWorkEventAsAdminAction,
  previewRestoreWorkEventAsAdminAction,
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
  createEntry,
  createPool,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
  signedEntry,
  shownVersion,
  shownEntries,
} from "./helpers";
import {
  NOVEMBER,
  billedInNovember,
  csvMonth,
  namedAssistant,
} from "./billing-fixtures";

// An admin's corrections in the child's history change what the export bills.
// Each test drives the corrections through the Server Actions, lets the
// Schulbegleiter confirm what waits for them, and reads the bill back from
// the November CSV export. The entry under correction is the Schulbegleiter's
// signed Monday, 2 November 2026, 08:00-12:00 (4 hours).
// Generated test data only: every name is made up.

const SB_NAME = "Sam Beispiel";
const MONDAY = "2026-11-02";
const SCHULBEGLEITUNG_STAYS =
  "Die Schulbegleitung eines Eintrags kann nicht geändert werden. Bitte den Eintrag löschen und für die richtige Person neu anlegen.";

describeDb("admin corrections: what the export bills", () => {
  let admin: TestUser;
  let sb: TestUser;
  let sbProfileId: string;
  let childId: string;

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
    const assistant = await namedAssistant(SB_NAME);
    sb = assistant.user;
    sbProfileId = assistant.profile.id;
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
        entries: waiting.map((event) => ({
          id: event.id,
          version: entryVersion(event),
        })),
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
      ok(
        await updateWorkEventAsAdminAction(original.id, {
          version: await shownVersion(original.id),
          endTime: "13:00",
        }),
      );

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

  // A correction of signed pool work stays in the pool: otherwise, once
  // confirmed, it would be billed by no export, and the pool would lose the
  // hours.
  it("keeps an admin's correction of pool work in its pool, and the pool export bills it once confirmed", async () => {
    const pool = await createPool({ name: "Pool Nord" });
    const original = await signedEntry({ userId: sb.id, poolId: pool.id });
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        endTime: "13:00",
      }),
    );

    expect(await replacementOf(original.id)).toMatchObject({
      poolId: pool.id,
      childId: null,
    });
    expect(await confirmAllAsSchulbegleiter()).toEqual({
      confirmedCount: 1,
    });
    actAs(admin);
    const { files } = ok(
      await generatePoolExportAction({
        poolId: pool.id,
        format: "csv",
        scope: "combined",
        from: NOVEMBER,
        to: NOVEMBER,
        embedSignatures: false,
        exportWithoutUnsigned: false,
      }),
    );
    expect(files).toHaveLength(1);
    expect(csvMonth(files[0])).toEqual({
      billedDays: [["Mo", "02.11.26", "08:00 - 13:00", "5,00", SB_NAME, ""]],
      indirect: "",
      total: "5,00",
    });
  });

  it("does not bill a correction that another Schulbegleiter confirms", async () => {
    const other = (await namedAssistant("Alex Anders")).user;
    const original = await signedEntry({ userId: sb.id, childId });
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        endTime: "13:00",
      }),
    );
    const replacement = await replacementOf(original.id);

    actAs(other);
    expect(
      await confirmWorkEventsAction({
        entries: await shownEntries([replacement.id]),
        signaturePngBase64: SIGNATURE,
      }),
    ).toEqual({ ok: false, error: CONFIRMATION_OUTDATED });

    const bill = await billedInNovember(admin, childId);
    expect(bill).toMatchObject({ billedDays: [], total: "0,00" });
    expect(bill.unsigned).toHaveLength(1);
    expect(await auditRecords({ action: "ENTRY_SIGNED" })).toEqual([]);
  });

  // Decided 2026-12-21: an admin's edit keeps the entry's Schulbegleiter.
  // Given to someone else, it would wait for the confirmation of a person who
  // did not do the work, and they could not reject it. A wrong person's entry
  // is deleted and entered anew for the right one.
  it.each([
    { what: "a signed entry", signed: true },
    { what: "an unsigned entry", signed: false },
  ])(
    "refuses to give $what to another Schulbegleiter, and changes nothing",
    async ({ signed }) => {
      const other = (await namedAssistant("Alex Anders")).user;
      const entry = signed
        ? await signedEntry({ userId: sb.id, childId })
        : await createEntry({ userId: sb.id, childId });
      const version = await shownVersion(entry.id);
      const before = await databaseSnapshot();
      actAs(admin);

      expect(
        await updateWorkEventAsAdminAction(entry.id, {
          version,
          userId: other.id,
          endTime: "13:00",
        }),
      ).toEqual({ ok: false, error: SCHULBEGLEITUNG_STAYS });

      // The entry and its versions are as they were, nothing waits for the
      // other person's confirmation, and no audit record was written.
      expect(await databaseSnapshot()).toEqual(before);
      expect(
        await TimesheetFacade.listEntriesAwaitingConfirmation(other.id),
      ).toEqual([]);
    },
  );

  it("saves a change that names the entry's own Schulbegleiter, or none", async () => {
    const original = await signedEntry({ userId: sb.id, childId });
    actAs(admin);

    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        userId: sb.id,
        endTime: "13:00",
      }),
    );
    const correction = await replacementOf(original.id);
    expect(correction).toMatchObject({ userId: sb.id, endTime: "13:00" });
    ok(
      await updateWorkEventAsAdminAction(correction.id, {
        version: await shownVersion(correction.id),
        endTime: "14:00",
      }),
    );

    expect(
      (await TimesheetFacade.listEntriesAwaitingConfirmation(sb.id)).map(
        (e) => [e.id, e.userId, e.endTime],
      ),
    ).toEqual([[correction.id, sb.id, "14:00"]]);
  });

  // #399: an admin's entry or correction may end before it starts, and the
  // export then bills negative hours.
  it("refuses an entry or a correction that ends before it starts (#399)", async () => {
    const entry = await signedEntry({ userId: sb.id, childId });
    actAs(admin);

    const created = await createWorkEventAsAdminAction({
      childId,
      profileId: sbProfileId,
      date: "2026-11-03",
      startTime: "14:00",
      endTime: "08:00",
    });
    const corrected = await updateWorkEventAsAdminAction(entry.id, {
      version: await shownVersion(entry.id),
      endTime: "07:00",
    });

    // Refused for its times, not for another reason, such as a field the
    // action does not take (the person is `profileId`, not `userId`).
    expect([created, corrected]).toEqual([
      { ok: false, error: "Ende muss nach Start liegen." },
      { ok: false, error: "Ende muss nach Start liegen." },
    ]);
    expect(await prisma.event.count()).toBe(1);
  });

  // #399: a correction that sends only one of the two times is checked
  // against the other one as stored. A clock time must be real (00:00 to
  // 23:59, or 24:00 as an end).
  it("refuses a correction whose new start lies after the stored end, and impossible clock times (#399)", async () => {
    const entry = await signedEntry({ userId: sb.id, childId });
    actAs(admin);

    // The stored entry runs 08:00–12:00; a start of 13:00 would end it
    // before it starts.
    expect(
      await updateWorkEventAsAdminAction(entry.id, {
        version: await shownVersion(entry.id),
        startTime: "13:00",
      }),
    ).toEqual({ ok: false, error: "Ende muss nach Start liegen." });
    expect(
      await updateWorkEventAsAdminAction(entry.id, {
        version: await shownVersion(entry.id),
        endTime: "25:00",
      }),
    ).toEqual({ ok: false, error: "Ungültige Uhrzeit (HH:MM)." });
    expect(
      await createWorkEventAsAdminAction({
        childId,
        profileId: sbProfileId,
        date: "2026-11-03",
        startTime: "07:75",
        endTime: "12:00",
      }),
    ).toEqual({ ok: false, error: "Ungültige Uhrzeit (HH:MM)." });
    expect(
      await updateWorkEventAsAdminAction("no-such-entry", {
        version: "2026-11-02T08:00:00.000Z",
        endTime: "13:00",
      }),
    ).toEqual({ ok: false, error: "Eintrag nicht gefunden." });

    expect(await prisma.event.findMany()).toEqual([
      expect.objectContaining({
        id: entry.id,
        startTime: "08:00",
        endTime: "12:00",
        deleted: false,
      }),
    ]);
    expect(await auditRecords({ action: "ENTRY_UPDATED" })).toEqual([]);
  });

  // #399, decided 2026-12-19: "24:00" stays allowed as an end time.
  it("bills an admin's entry that ends at 24:00, the end of the day (#399)", async () => {
    actAs(admin);
    ok(
      await createWorkEventAsAdminAction({
        childId,
        profileId: sbProfileId,
        date: MONDAY,
        startTime: "20:00",
        endTime: "24:00",
      }),
    );

    expect(await confirmAllAsSchulbegleiter()).toEqual({ confirmedCount: 1 });
    expect(await billedInNovember(admin, childId)).toMatchObject({
      billedDays: [["Mo", "02.11.26", "20:00 - 24:00", "4,00", SB_NAME, ""]],
      total: "4,00",
    });
  });

  it.each([Role.ADMIN, Role.OWNER])(
    "bills the original again, with its signature, when an admin takes back a correction that is not confirmed yet (%s)",
    async (role) => {
      const caller = await createUser(role);
      const original = await signedEntry({ userId: sb.id, childId });
      actAs(caller);
      ok(
        await updateWorkEventAsAdminAction(original.id, {
          version: await shownVersion(original.id),
          endTime: "13:00",
        }),
      );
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
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        endTime: "13:00",
      }),
    );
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

  // #396: restoring the original of a correction the Schulbegleiter already
  // confirmed leaves both versions live, and both are billed once the restored
  // original (it comes back unsigned, #380) is confirmed too.
  it("bills the entry once when an admin restores the original of a confirmed correction (#396)", async () => {
    const original = await signedEntry({ userId: sb.id, childId });
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        endTime: "13:00",
      }),
    );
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
    // One live version, not two that the export happens to bill once (#412
    // bills overlapping entries of one Schulbegleiter once).
    expect(
      await prisma.event.count({ where: { childId, deleted: false } }),
    ).toBe(1);
  });

  // #396: correct, take the correction back, correct again, then restore the
  // first correction: both corrections are live, and both are billed once the
  // Schulbegleiter confirms them.
  it("bills the entry once after a chain of corrections, a take-back and a restore (#396)", async () => {
    const original = await signedEntry({ userId: sb.id, childId });
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        endTime: "13:00",
      }),
    );
    const first = await replacementOf(original.id);
    // Back to the original, which counts again with its signature.
    ok(await takeBackCorrectionAsAdminAction(first.id));
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        endTime: "14:00",
      }),
    );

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
    // One live version, not two that the export happens to bill once (#412
    // bills overlapping entries of one Schulbegleiter once).
    expect(
      await prisma.event.count({ where: { childId, deleted: false } }),
    ).toBe(1);
  });

  // #396: correcting a confirmed correction replaces the correction, not the
  // original. Restoring the original still withdraws that later correction,
  // and the confirmed one it replaced stays withdrawn.
  it("bills the entry once when an admin restores the original after correcting a confirmed correction (#396)", async () => {
    const original = await signedEntry({ userId: sb.id, childId });
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        endTime: "13:00",
      }),
    );
    const first = await replacementOf(original.id);
    await confirmAllAsSchulbegleiter();
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(first.id, {
        version: await shownVersion(first.id),
        endTime: "14:00",
      }),
    );
    const second = await replacementOf(first.id);
    const before = (await auditRecords()).at(-1)!.id;

    ok(await restoreWorkEventAsAdminAction(original.id));
    await confirmAllAsSchulbegleiter();

    expect(
      await prisma.event.findMany({
        where: { childId, deleted: false },
        select: { id: true },
      }),
    ).toEqual([{ id: original.id }]);
    const bill = await billedInNovember(admin, childId);
    expect(bill.billedDays).toEqual([
      ["Mo", "02.11.26", "08:00 - 12:00", "4,00", SB_NAME, ""],
    ]);
    expect(bill.total).toBe("4,00");
    // The restore records what it withdrew, and why.
    const records = await auditRecords({
      id: { gt: before },
      action: { in: ["ENTRY_RESTORED", "ENTRY_DELETED"] },
    });
    expect(
      records.map((r) => [r.action, r.objectId, r.actorUserId, r.details]),
    ).toEqual([
      ["ENTRY_RESTORED", original.id, admin.id, expect.anything()],
      [
        "ENTRY_DELETED",
        second.id,
        admin.id,
        expect.objectContaining({
          mode: "soft",
          reason: "other-version-restored",
          restoredEventId: original.id,
        }),
      ],
    ]);
  });

  it("records the confirmed correction a restore of the original withdraws (#396)", async () => {
    const original = await signedEntry({ userId: sb.id, childId });
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        endTime: "13:00",
      }),
    );
    const correction = await replacementOf(original.id);
    await confirmAllAsSchulbegleiter();
    const before = (await auditRecords()).at(-1)!.id;

    actAs(admin);
    ok(await restoreWorkEventAsAdminAction(original.id));

    expect(
      await prisma.event.findUniqueOrThrow({ where: { id: correction.id } }),
    ).toMatchObject({ deleted: true });
    expect(
      (await auditRecords({ id: { gt: before } })).map((r) => [
        r.action,
        r.objectId,
        r.details,
      ]),
    ).toEqual([
      ["ENTRY_RESTORED", original.id, expect.anything()],
      [
        "ENTRY_DELETED",
        correction.id,
        expect.objectContaining({
          mode: "soft",
          reason: "original-restored",
          originalEventId: original.id,
          // It was confirmed: the record says a signed version went.
          entry: expect.objectContaining({ signed: true }),
        }),
      ],
    ]);
  });

  it("leaves another entry of the same day alone when an admin restores a version (#396)", async () => {
    const original = await signedEntry({ userId: sb.id, childId });
    // The afternoon is a separate entry, not a version of the morning.
    const afternoon = await signedEntry({
      userId: sb.id,
      childId,
      startTime: "13:00",
      endTime: "15:00",
    });
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        endTime: "11:00",
      }),
    );
    await confirmAllAsSchulbegleiter();

    actAs(admin);
    ok(await restoreWorkEventAsAdminAction(original.id));
    await confirmAllAsSchulbegleiter();

    expect(
      (
        await prisma.event.findMany({
          where: { childId, deleted: false },
          select: { id: true },
        })
      )
        .map((e) => e.id)
        .sort(),
    ).toEqual([original.id, afternoon.id].sort());
    expect((await billedInNovember(admin, childId)).total).toBe("6,00");
  });

  // #396: the admin's restore question names what a restore withdraws. The
  // server says it first, and the restore refuses if it is no longer true.
  it("tells the admin which versions a restore would withdraw: whose, when, confirmed or not (#396)", async () => {
    const original = await signedEntry({ userId: sb.id, childId });
    const unrelated = await signedEntry({
      userId: sb.id,
      childId,
      date: "2026-11-03",
      deleted: true,
    });
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        endTime: "13:00",
      }),
    );
    const first = await replacementOf(original.id);
    await confirmAllAsSchulbegleiter();
    actAs(admin);
    const before = await databaseSnapshot();

    // The correction the Schulbegleiter confirmed.
    expect(ok(await previewRestoreWorkEventAsAdminAction(original.id))).toEqual(
      {
        withdrawals: [
          {
            id: first.id,
            userName: SB_NAME,
            date: MONDAY,
            startTime: "08:00",
            endTime: "13:00",
            confirmed: true,
            isCorrection: true,
          },
        ],
        handedOverMonth: null,
      },
    );
    // Nothing for an entry with no other version.
    expect(
      ok(await previewRestoreWorkEventAsAdminAction(unrelated.id)),
    ).toEqual({ withdrawals: [], handedOverMonth: null });
    // Asking changes nothing.
    expect(await databaseSnapshot()).toEqual(before);

    // Corrected again: the later correction, not confirmed yet, is live now.
    ok(
      await updateWorkEventAsAdminAction(first.id, {
        version: await shownVersion(first.id),
        endTime: "14:00",
      }),
    );
    const second = await replacementOf(first.id);
    expect(ok(await previewRestoreWorkEventAsAdminAction(original.id))).toEqual(
      {
        withdrawals: [
          expect.objectContaining({
            id: second.id,
            endTime: "14:00",
            confirmed: false,
            isCorrection: true,
          }),
        ],
        handedOverMonth: null,
      },
    );
  });

  it("lists every other live version, oldest first, and withdraws exactly those (#396)", async () => {
    // Two live versions next to a deleted one: what a restore could leave
    // before #396, and may still be stored.
    const original = await signedEntry({ userId: sb.id, childId });
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        endTime: "13:00",
      }),
    );
    const first = await replacementOf(original.id);
    await confirmAllAsSchulbegleiter();
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(first.id, {
        version: await shownVersion(first.id),
        endTime: "14:00",
      }),
    );
    const second = await replacementOf(first.id);
    await prisma.event.update({
      where: { id: original.id },
      data: { deleted: false },
    });

    actAs(admin);
    const { withdrawals } = ok(
      await previewRestoreWorkEventAsAdminAction(first.id),
    );
    expect(withdrawals.map((w) => [w.id, w.confirmed, w.isCorrection])).toEqual(
      [
        [original.id, true, false],
        [second.id, false, true],
      ],
    );

    ok(await restoreWorkEventAsAdminAction(first.id, withdrawals));
    expect(
      await prisma.event.findMany({
        where: { childId, deleted: false },
        select: { id: true },
      }),
    ).toEqual([{ id: first.id }]);
  });

  it("refuses the restore, and changes nothing, when what it withdraws changed since the admin was told (#396)", async () => {
    const original = await signedEntry({ userId: sb.id, childId });
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        endTime: "13:00",
      }),
    );
    const told = ok(await previewRestoreWorkEventAsAdminAction(original.id));
    expect(told.withdrawals).toEqual([
      expect.objectContaining({ confirmed: false }),
    ]);
    // Meanwhile the Schulbegleiter confirms the correction.
    await confirmAllAsSchulbegleiter();
    const before = await databaseSnapshot();

    actAs(admin);
    expect(
      await restoreWorkEventAsAdminAction(original.id, told.withdrawals),
    ).toEqual({
      ok: false,
      error:
        "Der Eintrag wurde inzwischen geändert. Bitte die Ansicht neu laden.",
    });
    expect(await databaseSnapshot()).toEqual(before);

    // Asked again, the admin is told the correction is confirmed now.
    const now = ok(await previewRestoreWorkEventAsAdminAction(original.id));
    expect(now.withdrawals).toEqual([
      expect.objectContaining({ confirmed: true }),
    ]);
    ok(await restoreWorkEventAsAdminAction(original.id, now.withdrawals));
    expect(
      await prisma.event.findMany({
        where: { childId, deleted: false },
        select: { id: true },
      }),
    ).toEqual([{ id: original.id }]);
  });

  it("refuses a restore told that nothing is withdrawn when a version is live (#396)", async () => {
    const original = await signedEntry({ userId: sb.id, childId });
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        endTime: "13:00",
      }),
    );
    const before = await databaseSnapshot();

    expect(await restoreWorkEventAsAdminAction(original.id, [])).toEqual({
      ok: false,
      error:
        "Der Eintrag wurde inzwischen geändert. Bitte die Ansicht neu laden.",
    });
    expect(await databaseSnapshot()).toEqual(before);
  });

  it("refuses the correction actions to the Schulbegleiter, even on their own entry, and to anonymous callers", async () => {
    const entry = await signedEntry({ userId: sb.id, childId });
    const deleted = await signedEntry({
      userId: sb.id,
      childId,
      date: "2026-11-03",
      deleted: true,
    });
    const version = await shownVersion(entry.id);
    const attempts = [
      () =>
        updateWorkEventAsAdminAction(entry.id, { version, endTime: "18:00" }),
      () => deleteWorkEventAsAdminAction(entry.id),
      () => restoreWorkEventAsAdminAction(deleted.id),
      () => previewRestoreWorkEventAsAdminAction(deleted.id),
      () => takeBackCorrectionAsAdminAction(entry.id),
      () =>
        createWorkEventAsAdminAction({
          childId,
          profileId: sbProfileId,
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
      version: await shownVersion(entry.id),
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
