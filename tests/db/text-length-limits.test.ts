import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { sendMail } from "@/lib/mail";
import { uploadSignaturePng } from "@/lib/storage";
import { EventType, Role } from "@/generated/prisma";
import {
  createEventAction,
  createIndirectEventByNameAction,
  submitMonthlyReportAction,
} from "@/features/timesheet/actions";
import { createVertretungRequestAction } from "@/features/vertretung-requests/actions";
import { createSchoolAssistantAction } from "@/features/school-assistants/actions";
import { updateWorkEventAsAdminAction } from "@/features/children/actions";
import { actAs, type TestUser } from "../session";
import {
  SIGNATURE,
  createChild,
  createEntry,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
  shownVersion,
  signedEntry,
  asShown,
} from "./helpers";

// Text longer than its database column (#401). The columns hold 191
// characters (Prisma's `String` on MySQL), but the inputs allowed 200 or
// 2,000 characters, or had no limit. MySQL refused the longer value, the
// action threw, and the user got the generic error. A refused request had
// already uploaded its signature image, which then signed nothing.
//
// Now each input stops at 191 characters with a message that names the field,
// before anything is uploaded or stored. Every field is tested at its schema
// in tests/unit/text-length-limits.test.ts; these tests go through the actions
// and the database.

const MONDAY = "2026-11-02";

/** A text of `length` characters, with no space a schema would trim. */
function text(length: number): string {
  return "Elterngespräch-mit-der-Lehrkraft-".repeat(20).slice(0, length);
}

describeDb("text longer than its database column (#401)", () => {
  let admin: TestUser;
  let sb: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    admin = await createUser(Role.ADMIN);
    sb = (await createSchoolAssistant()).user;
  });

  describe("the note on an indirect-service request for a name no child has", () => {
    // The typed name matches no child, so the entry waits for the admin in
    // pending_vertretung_request, whose note column holds 191 characters.
    const request = (note: string) =>
      createIndirectEventByNameAction({
        childNameText: "Unbekanntes Kind",
        date: MONDAY,
        startTime: "13:00",
        endTime: "14:00",
        note,
        signaturePngBase64: SIGNATURE,
      });

    it("is refused at 192 characters with a message, and nothing is stored, no signature image either", async () => {
      actAs(sb);
      const before = await databaseSnapshot();

      expect(await request(text(192))).toEqual({
        ok: false,
        error: "Die Notiz ist zu lang (höchstens 191 Zeichen).",
      });

      expect(await databaseSnapshot()).toEqual(before);
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });

    it("is stored in full at 191 characters", async () => {
      actAs(sb);
      const note = text(191);

      expect(ok(await request(note))).toMatchObject({ status: "QUEUED" });

      const stored = await prisma.pendingVertretungRequest.findFirstOrThrow();
      expect(stored.note).toBe(note);
      expect(uploadSignaturePng).toHaveBeenCalledTimes(1);
    });
  });

  it("refuses a Vertretung for a child's name of 192 characters with a message, and stores nothing, no signature image either", async () => {
    actAs(sb);
    const before = await databaseSnapshot();

    const result = await createVertretungRequestAction({
      childNameText: text(192),
      date: MONDAY,
      startTime: "08:00",
      endTime: "12:00",
      signaturePngBase64: SIGNATURE,
    });

    expect(result).toEqual({
      ok: false,
      error: "Der Name des Kindes ist zu lang (höchstens 191 Zeichen).",
    });
    expect(await databaseSnapshot()).toEqual(before);
    expect(uploadSignaturePng).not.toHaveBeenCalled();
  });

  // The note on the Schulbegleiter's own sick day took 2,000 characters
  // before; it keeps to 191 like every other note now (decided 2026-12-21).
  describe("the note on the Schulbegleiter's own sick day", () => {
    const sickDay = (note: string) =>
      createEventAction({
        type: "SICK",
        date: MONDAY,
        childIds: [],
        note,
        signaturePngBase64: SIGNATURE,
      });

    it("is refused at 192 characters with a message, and nothing is stored, no signature image either", async () => {
      actAs(sb);
      const before = await databaseSnapshot();

      expect(await sickDay(text(192))).toEqual({
        ok: false,
        error: "Die Notiz ist zu lang (höchstens 191 Zeichen).",
      });

      expect(await databaseSnapshot()).toEqual(before);
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });

    it("is stored in full at 191 characters", async () => {
      actAs(sb);
      const note = text(191);

      ok(await sickDay(note));

      expect(
        await prisma.event.findFirstOrThrow({ where: { userId: sb.id } }),
      ).toMatchObject({ type: EventType.SICK, note });
    });
  });

  describe("the supervisor's name at the monthly handover", () => {
    const handOver = async (supervisorName: string) =>
      submitMonthlyReportAction(
        await asShown(sb.id, {
          year: 2026,
          month: 11,
          supervisorName,
          signaturePngBase64: SIGNATURE,
        }),
      );

    it("is refused at 192 characters before the supervisor's signature is stored", async () => {
      actAs(sb);
      const before = await databaseSnapshot();

      expect(await handOver(text(192))).toEqual({
        ok: false,
        error: "Der Name ist zu lang (höchstens 191 Zeichen).",
      });

      expect(await databaseSnapshot()).toEqual(before);
      expect(uploadSignaturePng).not.toHaveBeenCalled();
    });

    it("is stored in full at 191 characters", async () => {
      actAs(sb);
      const supervisorName = text(191);

      ok(await handOver(supervisorName));

      expect(
        await prisma.monthlyReport.findFirstOrThrow({
          where: { userId: sb.id },
        }),
      ).toMatchObject({ supervisorName });
    });
  });

  describe("a new Schulbegleiter's name", () => {
    const create = (name: string) =>
      createSchoolAssistantAction({
        name,
        email: "lang@example.test",
        leosOne: false,
        outlook: false,
        zvNeuNachBescheid: false,
        workshops: [],
      });

    it("is refused at 192 characters with a message: nobody is created and no invitation is sent", async () => {
      actAs(admin);
      const before = await databaseSnapshot();

      expect(await create(text(192))).toEqual({
        ok: false,
        error: "Der Name ist zu lang (höchstens 191 Zeichen).",
      });

      expect(await databaseSnapshot()).toEqual(before);
      expect(sendMail).not.toHaveBeenCalled();
    });

    it("is stored in full at 191 characters", async () => {
      actAs(admin);
      const name = text(191);

      ok(await create(name));

      expect(
        await prisma.schoolAssistantProfile.findUniqueOrThrow({
          where: { email: "lang@example.test" },
        }),
      ).toMatchObject({ name });
    });
  });

  // Entry notes are TEXT and allowed 2,000 characters before #401, so an
  // entry may hold a longer note than an entry may get now. The admin's
  // dialog sends the note back with every change; the stored note must not
  // stop a change of something else.
  describe("an admin's change of an entry whose note was stored before the limit", () => {
    const LONG_NOTE = text(500);
    const HINT_TOO_LONG = "Der Hinweis ist zu lang (höchstens 191 Zeichen).";
    let entryId: string;

    beforeEach(async () => {
      const child = await createChild();
      entryId = (
        await signedEntry({
          userId: sb.id,
          childId: child.id,
          date: MONDAY,
          note: LONG_NOTE,
        })
      ).id;
      actAs(admin);
    });

    /** The entry that is live now: the correction of a signed entry. */
    const liveEntry = () =>
      prisma.event.findFirstOrThrow({ where: { deleted: false } });

    it("saves a change of the time with the note sent back as it was", async () => {
      ok(
        await updateWorkEventAsAdminAction(entryId, {
          version: await shownVersion(entryId),
          endTime: "13:00",
          note: LONG_NOTE,
        }),
      );

      expect(await liveEntry()).toMatchObject({
        endTime: "13:00",
        note: LONG_NOTE,
        replacesEventId: entryId,
      });
    });

    it("refuses a changed note longer than 191 characters, and changes nothing", async () => {
      const version = await shownVersion(entryId);
      const before = await databaseSnapshot();

      expect(
        await updateWorkEventAsAdminAction(entryId, {
          version,
          endTime: "13:00",
          note: `${LONG_NOTE.slice(0, -1)}!`,
        }),
      ).toEqual({ ok: false, error: HINT_TOO_LONG });

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("takes the note shortened to 191 characters", async () => {
      const shortened = LONG_NOTE.slice(0, 191);

      ok(
        await updateWorkEventAsAdminAction(entryId, {
          version: await shownVersion(entryId),
          note: shortened,
        }),
      );

      expect(await liveEntry()).toMatchObject({ note: shortened });
    });
  });

  // The same for an own sick day whose note was stored before the limit of
  // 191 characters (decided 2026-12-21): it stays as long as the change
  // sends it back as it was.
  describe("an admin's change of an own sick day whose note was stored before the limit", () => {
    const LONG_NOTE = text(500);
    let entryId: string;

    beforeEach(async () => {
      entryId = (
        await signedEntry({
          userId: sb.id,
          type: EventType.SICK,
          date: MONDAY,
          startTime: null,
          endTime: null,
          note: LONG_NOTE,
        })
      ).id;
      actAs(admin);
    });

    it("saves a change of the day with the note sent back as it was", async () => {
      ok(
        await updateWorkEventAsAdminAction(entryId, {
          version: await shownVersion(entryId),
          date: "2026-11-03",
          note: LONG_NOTE,
        }),
      );

      const live = await prisma.event.findFirstOrThrow({
        where: { deleted: false },
      });
      expect(live).toMatchObject({
        type: EventType.SICK,
        date: new Date("2026-11-03T00:00:00.000Z"),
        note: LONG_NOTE,
      });
    });

    it("refuses a changed note longer than 191 characters, and changes nothing", async () => {
      const version = await shownVersion(entryId);
      const before = await databaseSnapshot();

      expect(
        await updateWorkEventAsAdminAction(entryId, {
          version,
          note: text(192),
        }),
      ).toEqual({
        ok: false,
        error: "Der Hinweis ist zu lang (höchstens 191 Zeichen).",
      });

      expect(await databaseSnapshot()).toEqual(before);
    });
  });

  // A Schulbegleiter writes the note in a textarea, so it may hold line
  // breaks, as \n or \r\n. The admin's dialog sends it back as it was (a
  // textarea, see tab-history.test.tsx), and the note must stay byte for
  // byte: a note that came back different would count as changed, and as too
  // long. Signed entries get a correction, unsigned ones change in place.
  describe.each([
    { what: "a signed entry", signed: true },
    { what: "an unsigned entry", signed: false },
  ])(
    "an admin's change of the time of $what with a long note with line breaks",
    ({ signed }) => {
      const NOTE = `Elterngespräch mit der Lehrkraft.\r\nAbsprache zum Förderplan.\n${text(400)}\r\n\r\nTermin folgt.\n`;

      it("saves, and keeps the note byte for byte", async () => {
        expect(NOTE.length).toBeGreaterThan(191);
        const child = await createChild();
        const entry = await (signed ? signedEntry : createEntry)({
          userId: sb.id,
          childId: child.id,
          date: MONDAY,
          note: NOTE,
        });
        expect(entry.note).toBe(NOTE);
        actAs(admin);

        ok(
          await updateWorkEventAsAdminAction(entry.id, {
            version: await shownVersion(entry.id),
            endTime: "13:00",
            note: NOTE,
          }),
        );

        const live = await prisma.event.findFirstOrThrow({
          where: { deleted: false },
        });
        expect(live).toMatchObject({
          endTime: "13:00",
          replacesEventId: signed ? entry.id : null,
        });
        expect(Buffer.from(live.note ?? "")).toEqual(Buffer.from(NOTE));
      });
    },
  );
});
