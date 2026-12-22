import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { deleteObjects, uploadSignaturePng } from "@/lib/storage";
import { Role } from "@/generated/prisma/client";
import { confirmWorkEventsAction } from "@/features/timesheet/actions";
import { CONFIRMATION_OUTDATED } from "@/features/timesheet/entries-awaiting-confirmation";
import { updateWorkEventAsAdminAction } from "@/features/children/actions";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  assign,
  auditRecords,
  createChild,
  createEntry,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
  shownEntries,
  shownVersion,
  signedEntry,
} from "./helpers";

// A save carries the version of the entry the person was shown
// (entryVersion), and the server refuses it when the entry changed since:
// the Schulbegleiter's confirmation in "Änderungen bestätigen" (#491), so a
// signature covers only times they saw, and an admin's edit dialog (review
// of #380, F1), so an edit never lands on an entry the Schulbegleiter
// confirmed or someone else changed in the meantime.

/** The admin's edit refused because the entry changed since the dialog. */
const EDIT_CHANGED =
  "Der Eintrag wurde inzwischen zurückgezogen oder geändert. Bitte die Ansicht neu laden.";

describeDb("a save applies only to the entry as it was shown", () => {
  let admin: TestUser;
  let sb: TestUser;
  let childId: string;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    childId = (await createChild()).id;
    await assign(childId, assistant.profile.id, 0);
  });

  /**
   * The Schulbegleiter's signed entry on 2 November 2026, 08:00–12:00 (or
   * `date`), and an admin's correction of it to end at 13:00, which waits for
   * their confirmation. Returns the correction.
   */
  async function correction(date?: string) {
    const original = await signedEntry({ userId: sb.id, childId, date });
    actAs(admin);
    ok(
      await updateWorkEventAsAdminAction(original.id, {
        version: await shownVersion(original.id),
        endTime: "13:00",
      }),
    );
    return prisma.event.findFirstOrThrow({
      where: { replacesEventId: original.id },
    });
  }

  /** An admin changes the entry to end at `endTime`, from a fresh dialog. */
  async function adminChanges(id: string, endTime: string) {
    actAs(await createUser(Role.ADMIN));
    ok(
      await updateWorkEventAsAdminAction(id, {
        version: await shownVersion(id),
        endTime,
      }),
    );
  }

  function confirm(entries: { id: string; version: string }[]) {
    actAs(sb);
    return confirmWorkEventsAction({
      entries,
      signaturePngBase64: SIGNATURE,
    });
  }

  async function row(id: string) {
    return prisma.event.findUniqueOrThrow({ where: { id } });
  }

  describe("the Schulbegleiter's confirmation (#491)", () => {
    it("confirms nothing, and stores no signature, when an admin changed the correction after it was shown", async () => {
      const corrected = await correction();
      // "Änderungen bestätigen" shows 08:00–13:00. Meanwhile an admin changes
      // the correction again.
      const shown = await shownEntries([corrected.id]);
      await adminChanges(corrected.id, "14:00");

      expect(await confirm(shown)).toEqual({
        ok: false,
        error: CONFIRMATION_OUTDATED,
      });

      expect(await row(corrected.id)).toMatchObject({
        endTime: "14:00",
        signatureKey: null,
        deleted: false,
      });
      expect(uploadSignaturePng).not.toHaveBeenCalled();
      expect(await auditRecords({ action: "ENTRY_SIGNED" })).toEqual([]);

      // Loaded again, it shows 08:00–14:00, and that can be confirmed.
      expect(ok(await confirm(await shownEntries([corrected.id])))).toEqual({
        confirmedCount: 1,
      });
      expect(await row(corrected.id)).toMatchObject({
        endTime: "14:00",
        signatureKey: expect.stringMatching(
          `^signatures/events/${sb.id}/confirm-`,
        ),
      });
    });

    it("confirms none of the entries shown together when one of them changed", async () => {
      const monday = await correction();
      const tuesday = await correction("2026-11-03");
      const shown = await shownEntries([monday.id, tuesday.id]);
      await adminChanges(tuesday.id, "14:00");
      const before = await databaseSnapshot();

      expect(await confirm(shown)).toEqual({
        ok: false,
        error: CONFIRMATION_OUTDATED,
      });

      expect(await databaseSnapshot()).toEqual(before);
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });

    it("confirms nothing, and deletes the signature again, when an admin changes an entry while the signature uploads", async () => {
      const monday = await correction();
      const tuesday = await correction("2026-11-03");
      const shown = await shownEntries([monday.id, tuesday.id]);
      // The admin's change commits after the check before the upload, and
      // before the entries are signed.
      vi.mocked(uploadSignaturePng).mockImplementationOnce(async (key) => {
        await prisma.event.update({
          where: { id: tuesday.id },
          data: { endTime: "14:00" },
        });
        return key;
      });

      expect(await confirm(shown)).toEqual({
        ok: false,
        error: CONFIRMATION_OUTDATED,
      });

      const [[key]] = vi.mocked(uploadSignaturePng).mock.calls;
      expect(vi.mocked(deleteObjects).mock.calls).toEqual([[[key]]]);
      expect(await row(monday.id)).toMatchObject({ signatureKey: null });
      expect(await row(tuesday.id)).toMatchObject({
        endTime: "14:00",
        signatureKey: null,
      });
      expect(await auditRecords({ action: "ENTRY_SIGNED" })).toEqual([]);
    });
  });

  describe("an admin's edit", () => {
    it("is refused when the Schulbegleiter confirmed the correction after the dialog opened, and changes nothing", async () => {
      const corrected = await correction();
      // The admin opens the edit dialog of the correction. Meanwhile the
      // Schulbegleiter confirms it.
      const version = await shownVersion(corrected.id);
      ok(await confirm(await shownEntries([corrected.id])));
      const before = await databaseSnapshot();

      actAs(admin);
      expect(
        await updateWorkEventAsAdminAction(corrected.id, {
          version,
          endTime: "14:00",
        }),
      ).toEqual({ ok: false, error: EDIT_CHANGED });

      // It stays as the Schulbegleiter confirmed it, and no new correction
      // replaces it.
      expect(await databaseSnapshot()).toEqual(before);
      expect(await row(corrected.id)).toMatchObject({
        endTime: "13:00",
        deleted: false,
        signatureKey: expect.stringMatching(
          `^signatures/events/${sb.id}/confirm-`,
        ),
      });
    });

    it("is refused when someone else changed the entry after the dialog opened; a fresh dialog saves", async () => {
      const entry = await createEntry({ userId: sb.id, childId });
      // Two admins open the entry, 08:00–12:00. The other one saves first.
      const version = await shownVersion(entry.id);
      await adminChanges(entry.id, "13:00");

      actAs(admin);
      expect(
        await updateWorkEventAsAdminAction(entry.id, {
          version,
          endTime: "14:00",
        }),
      ).toEqual({ ok: false, error: EDIT_CHANGED });
      expect(await row(entry.id)).toMatchObject({ endTime: "13:00" });

      // Opened again, the dialog shows 13:00, and its change is saved.
      ok(
        await updateWorkEventAsAdminAction(entry.id, {
          version: await shownVersion(entry.id),
          endTime: "14:00",
        }),
      );
      expect(await row(entry.id)).toMatchObject({ endTime: "14:00" });
    });
  });
});
