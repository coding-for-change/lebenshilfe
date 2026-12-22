import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma/client";
import {
  cancelChildSickAction,
  updateAbsenceNoteAction,
} from "@/features/children/actions";
import { ChildrenFacade } from "@/features/children/facade";
import { serializeChild } from "@/features/children/serialize";
import { actAs, type TestUser } from "../session";
import {
  asText,
  assign,
  auditRecords,
  createAbsence,
  createChild,
  createSchoolAssistant,
  createUser,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// "Notiz bearbeiten" on a child's sick day (decided 2026-12-21): since a
// second sick report for the same day is refused (#416), an admin changes the
// note of the stored one instead. Only admins, for any sick day, whoever
// reported it. The note keeps the limit of a sick report's note (2,000
// characters); an empty one clears it. The save sends the version of the
// sick day the dialog showed, so a dialog opened before another change can't
// overwrite it. Each change is written to the audit log in its transaction
// (tests/db/same-transaction.test.ts): who, which sick day of which child,
// its date, and the note only as changed and present, never its text, since
// it is health data about a minor.

const MONDAY = "2026-11-02";
const FIRST_NOTE = "Fieber, Eltern haben angerufen";
const NEW_NOTE = "Arzttermin, kommt am Mittwoch wieder";
const REPORTED_AT = new Date("2026-11-02T07:00:00.000Z");

const NOT_FOUND = "Krankheitstag nicht gefunden. Bitte die Ansicht neu laden.";
const CHANGED_SINCE =
  "Die Notiz wurde inzwischen geändert. Bitte die Ansicht neu laden.";
const NOT_AN_ADMIN = "test auth guard: not an admin";

describeDb("an admin edits the note of a child's sick day", () => {
  let admin: TestUser;
  let sb: TestUser;
  let child: Awaited<ReturnType<typeof createChild>>;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    child = await createChild({ firstName: "Ben", lastName: "Beispiel" });
    await assign(child.id, assistant.profile.id, 0);
  });

  afterEach(() => {
    vi.useRealTimers();
    actAs(null);
  });

  /**
   * A sick day on MONDAY that the Schulbegleiter reported in the morning, so
   * a change now gives it another version.
   */
  function reportedSickDay(note: string | null = FIRST_NOTE) {
    return createAbsence(child.id, {
      date: MONDAY,
      note,
      createdByUserId: sb.id,
      updatedAt: REPORTED_AT,
    });
  }

  /** The sick day as the child's calendar shows it to the admin. */
  async function shownSickDay(id: string) {
    const children = (await ChildrenFacade.list()).map(serializeChild);
    const shown = children
      .flatMap((c) => c.absences)
      .find((absence) => absence.id === id);
    if (!shown) throw new Error(`sick day ${id} is not shown`);
    return shown;
  }

  /** The audit records, without their ids and times. */
  async function records() {
    return (await auditRecords()).map((r) => ({
      action: r.action,
      actorUserId: r.actorUserId,
      actorRole: r.actorRole,
      objectType: r.objectType,
      objectId: r.objectId,
      childId: r.childId,
      subjectUserId: r.subjectUserId,
      details: r.details,
    }));
  }

  function noteRecord(
    absenceId: string,
    by: TestUser,
    notes: { hadNote: boolean; hasNote: boolean },
  ) {
    return {
      action: "CHILD_ABSENCE_NOTE_UPDATED",
      actorUserId: by.id,
      actorRole: by.role,
      objectType: "ChildAbsence",
      objectId: absenceId,
      childId: child.id,
      subjectUserId: null,
      details: {
        date: MONDAY,
        ...notes,
        changedWithoutContent: ["note"],
      },
    };
  }

  it("stores the new note, keeps the reporter, and records the change without the text", async () => {
    const absence = await reportedSickDay();
    const shown = await shownSickDay(absence.id);
    actAs(admin);

    ok(
      await updateAbsenceNoteAction(absence.id, {
        version: shown.version,
        note: NEW_NOTE,
      }),
    );

    const stored = await prisma.childAbsence.findUniqueOrThrow({
      where: { id: absence.id },
    });
    expect(stored).toMatchObject({
      childId: child.id,
      date: dateOnly(MONDAY),
      note: NEW_NOTE,
      createdByUserId: sb.id,
    });
    // A new version, so a dialog still showing the old one is refused.
    expect(stored.updatedAt.toISOString()).not.toBe(shown.version);
    expect((await shownSickDay(absence.id)).note).toBe(NEW_NOTE);
    expect(await records()).toEqual([
      noteRecord(absence.id, admin, { hadNote: true, hasNote: true }),
    ]);
    // Health data: neither the old nor the new note is in the log.
    const log = asText(await auditRecords());
    expect(log).not.toContain("Fieber");
    expect(log).not.toContain("Arzttermin");
    expect(revalidatePath).toHaveBeenCalledWith("/admin/children");
  });

  it("lets the Hauptadmin edit the note too", async () => {
    const owner = await createUser(Role.OWNER);
    const absence = await reportedSickDay();
    const { version } = await shownSickDay(absence.id);
    actAs(owner);

    ok(await updateAbsenceNoteAction(absence.id, { version, note: NEW_NOTE }));

    expect(
      (
        await prisma.childAbsence.findUniqueOrThrow({
          where: { id: absence.id },
        })
      ).note,
    ).toBe(NEW_NOTE);
    expect(await records()).toEqual([
      noteRecord(absence.id, owner, { hadNote: true, hasNote: true }),
    ]);
  });

  it.each<[string, string | null]>([
    ["an empty text", ""],
    ["only spaces", "   "],
    ["no text", null],
  ])("clears the note when the admin saves %s", async (_, note) => {
    const absence = await reportedSickDay();
    const { version } = await shownSickDay(absence.id);
    actAs(admin);

    ok(await updateAbsenceNoteAction(absence.id, { version, note }));

    expect(
      await prisma.childAbsence.findUniqueOrThrow({
        where: { id: absence.id },
      }),
    ).toMatchObject({ note: null, createdByUserId: sb.id });
    expect(await records()).toEqual([
      noteRecord(absence.id, admin, { hadNote: true, hasNote: false }),
    ]);
    expect(asText(await auditRecords())).not.toContain("Fieber");
  });

  it("adds a note to a sick day that had none", async () => {
    const absence = await reportedSickDay(null);
    const { version } = await shownSickDay(absence.id);
    actAs(admin);

    ok(await updateAbsenceNoteAction(absence.id, { version, note: NEW_NOTE }));

    expect(await records()).toEqual([
      noteRecord(absence.id, admin, { hadNote: false, hasNote: true }),
    ]);
  });

  it("writes nothing and no record when the note stays as it is", async () => {
    const absence = await reportedSickDay();
    const { version } = await shownSickDay(absence.id);
    const before = await prisma.childAbsence.findUniqueOrThrow({
      where: { id: absence.id },
    });
    actAs(admin);

    ok(
      await updateAbsenceNoteAction(absence.id, { version, note: FIRST_NOTE }),
    );

    expect(
      await prisma.childAbsence.findUniqueOrThrow({
        where: { id: absence.id },
      }),
    ).toEqual(before);
    expect(await auditRecords()).toEqual([]);
  });

  it("trims the note on the server: spaces around an unedited note change nothing", async () => {
    // Stored with spaces around it; the dialog sends it back trimmed.
    const absence = await reportedSickDay(`  ${FIRST_NOTE}  `);
    const { version } = await shownSickDay(absence.id);
    const before = await prisma.childAbsence.findUniqueOrThrow({
      where: { id: absence.id },
    });
    actAs(admin);

    for (const note of [FIRST_NOTE, ` ${FIRST_NOTE}\n`]) {
      ok(await updateAbsenceNoteAction(absence.id, { version, note }));
    }
    expect(
      await prisma.childAbsence.findUniqueOrThrow({
        where: { id: absence.id },
      }),
    ).toEqual(before);
    expect(await auditRecords()).toEqual([]);

    // A changed note is stored trimmed, also when sent with spaces around it.
    ok(
      await updateAbsenceNoteAction(absence.id, {
        version,
        note: `  ${NEW_NOTE}  `,
      }),
    );
    expect(
      (
        await prisma.childAbsence.findUniqueOrThrow({
          where: { id: absence.id },
        })
      ).note,
    ).toBe(NEW_NOTE);
    expect(await records()).toEqual([
      noteRecord(absence.id, admin, { hadNote: true, hasNote: true }),
    ]);
  });

  it("refuses a dialog that showed an older version, and keeps the newer note", async () => {
    // Two admins open the dialog on the same version; the other one saves.
    const absence = await reportedSickDay();
    const { version } = await shownSickDay(absence.id);
    const other = await createUser(Role.ADMIN);
    actAs(other);
    ok(await updateAbsenceNoteAction(absence.id, { version, note: NEW_NOTE }));

    actAs(admin);
    for (const note of ["Erkältung", null, FIRST_NOTE]) {
      expect(
        await updateAbsenceNoteAction(absence.id, { version, note }),
      ).toEqual({ ok: false, error: CHANGED_SINCE });
    }

    // Saving the note that is stored now overwrites nothing: it passes and
    // writes nothing.
    ok(await updateAbsenceNoteAction(absence.id, { version, note: NEW_NOTE }));

    expect(
      (
        await prisma.childAbsence.findUniqueOrThrow({
          where: { id: absence.id },
        })
      ).note,
    ).toBe(NEW_NOTE);
    expect(await records()).toEqual([
      noteRecord(absence.id, other, { hadNote: true, hasNote: true }),
    ]);
  });

  it("refuses a sick day that does not exist, also one deleted since the dialog opened", async () => {
    const absence = await reportedSickDay();
    const { version } = await shownSickDay(absence.id);
    await prisma.childAbsence.delete({ where: { id: absence.id } });
    actAs(admin);

    for (const id of [absence.id, "no-such-sick-day"]) {
      expect(
        await updateAbsenceNoteAction(id, { version, note: NEW_NOTE }),
      ).toEqual({ ok: false, error: NOT_FOUND });
    }
    expect(await prisma.childAbsence.count()).toBe(0);
    expect(await auditRecords()).toEqual([]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("keeps the limit of a sick report's note: 2,000 characters", async () => {
    const absence = await reportedSickDay();
    const { version } = await shownSickDay(absence.id);
    actAs(admin);

    expect(
      await updateAbsenceNoteAction(absence.id, {
        version,
        note: "x".repeat(2001),
      }),
    ).toEqual({ ok: false, error: "Eingabe ist zu lang." });
    expect(
      (
        await prisma.childAbsence.findUniqueOrThrow({
          where: { id: absence.id },
        })
      ).note,
    ).toBe(FIRST_NOTE);

    ok(
      await updateAbsenceNoteAction(absence.id, {
        version,
        note: "x".repeat(2000),
      }),
    );
    expect(
      (
        await prisma.childAbsence.findUniqueOrThrow({
          where: { id: absence.id },
        })
      ).note,
    ).toHaveLength(2000);
  });

  it("refuses a Schulbegleiter, also the one who reported the sick day, and anonymous callers", async () => {
    const absence = await reportedSickDay();
    const { version } = await shownSickDay(absence.id);
    const input = { version, note: NEW_NOTE };

    actAs(sb);
    await expect(updateAbsenceNoteAction(absence.id, input)).rejects.toThrow(
      NOT_AN_ADMIN,
    );
    actAs(null);
    await expect(updateAbsenceNoteAction(absence.id, input)).rejects.toThrow(
      "test auth guard: not signed in",
    );

    expect(
      (
        await prisma.childAbsence.findUniqueOrThrow({
          where: { id: absence.id },
        })
      ).note,
    ).toBe(FIRST_NOTE);
    expect(await auditRecords()).toEqual([]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("leaves the Schulbegleiter who reported the sick day able to withdraw it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-02T10:00:00.000Z"));
    const absence = await reportedSickDay();
    const { version } = await shownSickDay(absence.id);
    actAs(admin);
    ok(await updateAbsenceNoteAction(absence.id, { version, note: NEW_NOTE }));

    actAs(sb);
    ok(await cancelChildSickAction(absence.id));

    expect(await prisma.childAbsence.count()).toBe(0);
  });
});
