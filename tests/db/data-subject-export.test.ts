import { createHash } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { downloadObject } from "@/lib/storage";
import { PendingVertretungStatus, Role } from "@/generated/prisma";
import {
  exportChildDataAction,
  exportPersonDataAction,
} from "@/features/data-subject-export/actions";
import { DataSubjectExportFacade } from "@/features/data-subject-export/facade";
import type { DataExportResult } from "@/features/data-subject-export/schemas";
import { generateCostBearerExportAction } from "@/features/kostentraeger-export/actions";
import { createEventAction } from "@/features/timesheet/actions";
import { resolveVertretungRequestAction } from "@/features/vertretung-requests/actions";
import {
  createWorkEventAsAdminAction,
  deleteWorkEventAsAdminAction,
  restoreWorkEventAsAdminAction,
  takeBackCorrectionAsAdminAction,
  updateWorkEventAsAdminAction,
} from "@/features/children/actions";
import { actAs, type TestUser } from "../session";
import {
  createVertretung,
  asText,
  assign,
  auditRecords,
  createChild,
  createEntry,
  createSchoolAssistant,
  createUser,
  describeDb,
  legacyMoveToAnotherPerson,
  ok,
  resetDatabase,
  SIGNATURE,
  shownVersion,
} from "./helpers";

const SESSION_TOKEN = "SESSION-TOKEN-must-not-leak";
const PASSWORD_HASH = "PASSWORD-HASH-must-not-leak";
const TOTP_SECRET = "TOTP-SECRET-must-not-leak";
const BACKUP_CODES = "BACKUP-CODES-must-not-leak";
const INVITATION_TOKEN = "INVITATION-TOKEN-must-not-leak";

function unzip(result: DataExportResult) {
  const bytes = Buffer.from(result.file.base64, "base64");
  const files = unzipSync(bytes);
  return {
    bytes,
    paths: Object.keys(files).sort(),
    data: JSON.parse(strFromU8(files["data.json"])),
    text: Object.values(files)
      .map((content) => strFromU8(content))
      .join("\n"),
  };
}

function sha256(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The path of every field in a JSON value ("entry.date", …); lists count as one. */
function fieldPaths(value: unknown, prefix = ""): string[] {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return [prefix];
  }
  return Object.entries(value).flatMap(([key, field]) =>
    fieldPaths(field, prefix ? `${prefix}.${key}` : key),
  );
}

type ExportedRecord = { aktion: string; details: Record<string, unknown> };

describeDb("data-subject export (Art. 15/20 DSGVO)", () => {
  let owner: TestUser;
  let admin: TestUser;
  let sb: Awaited<ReturnType<typeof createSchoolAssistant>>;
  let child: Awaited<ReturnType<typeof createChild>>;
  let supervisorSignatureKey: string;

  beforeEach(async () => {
    await resetDatabase();
    vi.mocked(downloadObject).mockClear();
    owner = await createUser(Role.OWNER);
    admin = await createUser(Role.ADMIN);
    sb = await createSchoolAssistant();
    child = await createChild({
      firstName: "Mia",
      bemerkung: "Braucht Pausen",
    });
    const userId = sb.user.id;

    // Secrets that live next to the person's data and must stay out.
    await prisma.session.create({
      data: {
        id: "session-active",
        token: SESSION_TOKEN,
        userId,
        expiresAt: new Date(Date.now() + 86_400_000),
        ipAddress: "203.0.113.7",
        userAgent: "Mozilla/5.0 (iPhone)",
      },
    });
    await prisma.session.create({
      data: {
        id: "session-expired",
        token: "expired-token",
        userId,
        expiresAt: new Date(Date.now() - 86_400_000),
      },
    });
    await prisma.account.create({
      data: {
        id: "account-1",
        accountId: userId,
        providerId: "credential",
        userId,
        password: PASSWORD_HASH,
      },
    });
    await prisma.twoFactor.create({
      data: {
        id: "two-factor-1",
        userId,
        secret: TOTP_SECRET,
        backupCodes: BACKUP_CODES,
      },
    });
    await prisma.invitation.create({
      data: {
        email: sb.user.email,
        token: INVITATION_TOKEN,
        role: Role.SCHOOL_ASSISTANT,
        expiresAt: new Date("2026-01-11T10:00:00.000Z"),
        isUsed: true,
      },
    });

    // The person's data.
    await prisma.consentEvent.create({
      data: { userId, type: "GOOGLE_MAPS", granted: true },
    });
    await assign(child.id, sb.profile.id);
    const workshop = await prisma.workshop.create({
      data: { name: "Erste Hilfe" },
    });
    await prisma.workshopAttendance.create({
      data: {
        workshopId: workshop.id,
        profileId: sb.profile.id,
        attendedOn: new Date("2026-02-01T00:00:00.000Z"),
      },
    });
    await createEntry({
      userId,
      childId: child.id,
      note: "Ruhiger Tag",
      signatureKey: `signatures/events/${userId}/a.png`,
    });
    await createEntry({
      userId,
      childId: child.id,
      date: new Date("2026-11-03T00:00:00.000Z"),
      deleted: true,
      signatureKey: `signatures/events/${userId}/b.png`,
    });
    supervisorSignatureKey = `signatures/monthly/${userId}/2026-10.png`;
    await prisma.monthlyReport.create({
      data: {
        userId,
        year: 2026,
        month: 10,
        supervisorName: "Frau Lehrerin",
        supervisorSignatureKey,
      },
    });
    await prisma.pendingVertretungRequest.create({
      data: {
        substituteUserId: userId,
        childNameText: `${child.firstName} ${child.lastName}`,
        date: new Date("2026-11-04T00:00:00.000Z"),
        startTime: "08:00",
        endTime: "11:00",
        signatureKey: "signatures/vertretung-requests/r.png",
        matchedChildId: child.id,
        status: PendingVertretungStatus.RESOLVED,
      },
    });
    await createVertretung(child.id, sb.profile.id, {
      replacedProfileId: (await createSchoolAssistant()).profile.id,
      date: new Date("2026-11-04T00:00:00.000Z"),
      startTime: "08:00",
      endTime: "11:00",
    });
    await prisma.childAbsence.create({
      data: {
        childId: child.id,
        date: new Date("2026-11-05T00:00:00.000Z"),
        note: "Fieber",
        createdByUserId: userId,
      },
    });
  });

  it("lets the Hauptadmin export a Schulbegleiter's data, without secrets", async () => {
    actAs(owner);
    const result = ok(
      await exportPersonDataAction({ profileId: sb.profile.id }),
    );
    const { paths, data, text } = unzip(result);

    expect(paths).toEqual([
      "LIESMICH.txt",
      "data.json",
      "signaturen/a.png",
      "signaturen/b.png",
      "signaturen/r.png",
    ]);
    for (const secret of [
      SESSION_TOKEN,
      "expired-token",
      PASSWORD_HASH,
      TOTP_SECRET,
      BACKUP_CODES,
      INVITATION_TOKEN,
    ]) {
      expect(text).not.toContain(secret);
    }

    expect(data.konto).toMatchObject({
      id: sb.user.id,
      email: sb.user.email,
      rolle: "SCHOOL_ASSISTANT",
      zweiFaktorAnmeldungAktiv: false,
      anmeldeverfahren: [expect.objectContaining({ verfahren: "credential" })],
      zweiFaktorEinrichtung: [
        { bestaetigt: true, fehlversuche: 0, gesperrtBis: null },
      ],
    });
    expect(data.aktiveSitzungen).toHaveLength(1);
    expect(data.aktiveSitzungen[0]).toMatchObject({
      ipAdresse: "203.0.113.7",
      browser: "Mozilla/5.0 (iPhone)",
    });
    // The expired session is still stored, so it is in the export too.
    expect(data.abgelaufeneSitzungen).toHaveLength(1);
    expect(data.einladungen).toEqual([
      expect.objectContaining({
        email: sb.user.email,
        rolle: "SCHOOL_ASSISTANT",
        gueltigBis: "2026-01-11T10:00:00.000Z",
        angenommen: true,
      }),
    ]);
    expect(data.einwilligungen).toHaveLength(1);
    expect(
      data.eintraege.map((e: { geloescht: boolean }) => e.geloescht),
    ).toEqual([false, true]);
    expect(data.eintraege[0]).toMatchObject({
      kind: `Mia ${child.lastName}`,
      notiz: "Ruhiger Tag",
      unterschriftDatei: "signaturen/a.png",
    });
    expect(data.monatsberichte).toEqual([
      expect.objectContaining({
        jahr: 2026,
        monat: 10,
        gegengezeichnetVon: "Frau Lehrerin",
      }),
    ]);
    expect(data.antraege).toHaveLength(1);
    expect(data.zuweisungen[0].kind).toBe(`Mia ${child.lastName}`);
    expect(data.vertretungen).toHaveLength(1);
    expect(data.workshopTeilnahmen).toEqual([
      { workshop: "Erste Hilfe", teilgenommenAm: "2026-02-01" },
    ]);
    // Child data beyond the name stays out of a Schulbegleiter's export.
    expect(text).not.toContain("Braucht Pausen");
    expect(text).not.toContain("Fieber");

    // The supervisor's signature is neither fetched nor packed.
    const fetched = vi.mocked(downloadObject).mock.calls.map(([key]) => key);
    expect(fetched.sort()).toEqual(
      [
        `signatures/events/${sb.user.id}/a.png`,
        `signatures/events/${sb.user.id}/b.png`,
        "signatures/vertretung-requests/r.png",
      ].sort(),
    );
    expect(fetched).not.toContain(supervisorSignatureKey);
    expect(text).not.toContain("2026-10.png");
  });

  it("writes an audit record with subject, counts and the SHA-256 of the ZIP", async () => {
    actAs(owner);
    const result = ok(
      await exportPersonDataAction({ profileId: sb.profile.id }),
    );
    const { bytes } = unzip(result);

    const records = await auditRecords({
      action: "DATA_SUBJECT_EXPORT_GENERATED",
    });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      actorUserId: owner.id,
      actorRole: "OWNER",
      objectType: "User",
      objectId: sb.user.id,
      subjectUserId: sb.user.id,
      details: {
        subject: "person",
        profileId: sb.profile.id,
        formatVersion: 2,
        counts: {
          activeSessions: 1,
          expiredSessions: 1,
          invitations: 1,
          entries: 2,
          deletedEntries: 1,
          monthlyReports: 1,
          requests: 1,
          signatureFiles: 3,
        },
        file: { sha256: sha256(bytes), sizeBytes: bytes.length },
      },
    });
    // No content in the audit record.
    const text = asText(records[0]);
    expect(text).not.toContain(sb.user.name);
    expect(text).not.toContain(sb.user.email);
    expect(text).not.toContain("Ruhiger Tag");
  });

  it("refuses an admin and writes no audit record", async () => {
    actAs(admin);
    await expect(
      exportPersonDataAction({ profileId: sb.profile.id }),
    ).rejects.toThrow("not an owner");
    await expect(exportChildDataAction({ childId: child.id })).rejects.toThrow(
      "not an owner",
    );
    expect(
      await auditRecords({ action: "DATA_SUBJECT_EXPORT_GENERATED" }),
    ).toHaveLength(0);
  });

  it("refuses a Schulbegleiter, also for their own data", async () => {
    actAs(sb.user);
    await expect(
      exportPersonDataAction({ profileId: sb.profile.id }),
    ).rejects.toThrow("not an owner");
    await expect(
      exportPersonDataAction({ userId: sb.user.id }),
    ).rejects.toThrow("not an owner");
    await expect(exportChildDataAction({ childId: child.id })).rejects.toThrow(
      "not an owner",
    );
    expect(
      await auditRecords({ action: "DATA_SUBJECT_EXPORT_GENERATED" }),
    ).toHaveLength(0);
    expect(downloadObject).not.toHaveBeenCalled();
  });

  it("includes a cost-bearer export that contained the person's entries", async () => {
    actAs(admin);
    ok(
      await generateCostBearerExportAction({
        childId: child.id,
        format: "csv",
        scope: "combined",
        from: { year: 2026, month: 11 },
        to: { year: 2026, month: 11 },
        fillWithIndirect: false,
        embedSignatures: false,
        exportWithoutUnsigned: false,
      }),
    );
    actAs(owner);
    const { data, text } = unzip(
      ok(await exportPersonDataAction({ userId: sb.user.id })),
    );
    expect(data.protokoll).toEqual([
      expect.objectContaining({
        aktion: "COST_BEARER_EXPORT_GENERATED",
        bezug: {
          selbstHandelnd: false,
          selbstBetroffen: false,
          inExportEnthalten: true,
        },
        handelndePerson: {
          selbst: false,
          rolle: "ADMIN",
          rolleBezeichnung: "Admin",
        },
        details: {
          format: "csv",
          scope: "combined",
          from: "2026-11",
          to: "2026-11",
        },
      }),
    ]);
    // The admin is named by role only.
    expect(text).not.toContain(admin.id);
  });

  it("names no other person by ID in a child's export: the Schulbegleiter who recorded an entry and the ones in a cost-bearer export", async () => {
    // The Schulbegleiter records an entry for the child ...
    actAs(sb.user);
    ok(
      await createEventAction({
        type: "WORK",
        date: "2026-11-09",
        childIds: [child.id],
        startTime: "08:00",
        endTime: "12:00",
        signaturePngBase64: SIGNATURE,
      }),
    );
    // ... and an admin exports the child's month to the cost bearer.
    actAs(admin);
    ok(
      await generateCostBearerExportAction({
        childId: child.id,
        format: "csv",
        scope: "combined",
        from: { year: 2026, month: 11 },
        to: { year: 2026, month: 11 },
        fillWithIndirect: false,
        embedSignatures: false,
        exportWithoutUnsigned: false,
      }),
    );

    actAs(owner);
    const { data, text } = unzip(
      ok(await exportChildDataAction({ childId: child.id })),
    );

    for (const id of [sb.user.id, sb.profile.id, admin.id, owner.id]) {
      expect(text).not.toContain(id);
    }
    const records = data.protokoll as {
      aktion: string;
      details: Record<string, unknown>;
    }[];
    const created = records.find((r) => r.aktion === "ENTRY_CREATED");
    expect(created?.details).toEqual({
      entry: expect.objectContaining({
        childId: child.id,
        userId: "Schulbegleiter",
      }),
    });
    const exported = records.find(
      (r) => r.aktion === "COST_BEARER_EXPORT_GENERATED",
    );
    expect(exported?.details).toMatchObject({
      format: "csv",
      schulbegleiterUserIds: ["Schulbegleiter"],
    });
  });

  it("names no other Schulbegleiter by ID in a person's export when an entry was moved to them", async () => {
    const other = await createSchoolAssistant();
    actAs(admin);
    ok(
      await createWorkEventAsAdminAction({
        childId: child.id,
        profileId: sb.profile.id,
        date: "2026-11-09",
        startTime: "08:00",
        endTime: "12:00",
      }),
    );
    const entry = await prisma.event.findFirstOrThrow({
      where: { userId: sb.user.id, date: new Date("2026-11-09") },
    });
    // Refused since 2026-12-21; old data still has such entries.
    await legacyMoveToAnotherPerson(entry.id, other.user.id, admin);

    actAs(owner);
    const { data, text } = unzip(
      ok(await exportPersonDataAction({ profileId: sb.profile.id })),
    );

    for (const id of [other.user.id, other.profile.id, child.id, admin.id]) {
      expect(text).not.toContain(id);
    }
    const moved = (
      data.protokoll as { aktion: string; details: Record<string, unknown> }[]
    ).find((r) => r.aktion === "ENTRY_UPDATED");
    expect(moved?.details).toEqual({
      mode: "in-place",
      changes: { userId: { from: sb.user.id, to: "Schulbegleiter" } },
      changedWithoutContent: [],
    });
  });

  describe("after an admin's restore and a correction taken back", () => {
    // Mondays in a month that is over; the Schulbegleiter is assigned on
    // Mondays (weekday 0).
    const RESTORED_DAY = "2026-11-16";
    const CORRECTED_DAY = "2026-11-23";
    const LEGACY_DAY = "2026-11-30";

    /** The Schulbegleiter records and signs an entry for Mia. */
    async function signedEntry(date: string) {
      actAs(sb.user);
      ok(
        await createEventAction({
          type: "WORK",
          date,
          childIds: [child.id],
          startTime: "08:00",
          endTime: "12:00",
          signaturePngBase64: SIGNATURE,
        }),
      );
      return prisma.event.findFirstOrThrow({
        where: { userId: sb.user.id, date: new Date(`${date}T00:00:00.000Z`) },
      });
    }

    /** An admin deletes a signed entry and brings it back: unsigned now. */
    async function restoredEntry() {
      const entry = await signedEntry(RESTORED_DAY);
      actAs(admin);
      ok(await deleteWorkEventAsAdminAction(entry.id));
      ok(await restoreWorkEventAsAdminAction(entry.id));
      const restored = await prisma.event.findUniqueOrThrow({
        where: { id: entry.id },
      });
      expect(restored).toMatchObject({
        signatureKey: null,
        previousSignatureKey: entry.signatureKey,
      });
      return { id: entry.id, key: entry.signatureKey! };
    }

    /** An admin corrects a signed entry and takes the correction back. */
    async function correctionTakenBack() {
      const original = await signedEntry(CORRECTED_DAY);
      actAs(admin);
      ok(
        await updateWorkEventAsAdminAction(original.id, {
          version: await shownVersion(original.id),
          endTime: "13:00",
        }),
      );
      const correction = await prisma.event.findFirstOrThrow({
        where: { replacesEventId: original.id },
      });
      ok(await takeBackCorrectionAsAdminAction(correction.id));
      return { originalId: original.id, correctionId: correction.id };
    }

    it("packs the signature image a restore took off the person's entry", async () => {
      const restored = await restoredEntry();

      actAs(owner);
      const { paths, data, text } = unzip(
        ok(await exportPersonDataAction({ profileId: sb.profile.id })),
      );

      const file = `signaturen/${restored.key.split("/").pop()}`;
      expect(paths).toContain(file);
      expect(
        vi.mocked(downloadObject).mock.calls.map(([key]) => key),
      ).toContain(restored.key);
      const entry = (
        data.eintraege as { id: string; [field: string]: unknown }[]
      ).find((e) => e.id === restored.id);
      expect(entry).toMatchObject({
        unterschrieben: false,
        unterschriftDatei: null,
        unterschriftEntfernt: true,
        entfernteUnterschriftDatei: file,
      });
      expect(data.uebersicht.unterschriftDateien).toBe(4);
      // The record of the restore says so, without the storage key.
      const record = (data.protokoll as ExportedRecord[]).find(
        (r) => r.aktion === "ENTRY_RESTORED",
      );
      expect(record?.details).toMatchObject({
        signatureRemoved: true,
        signatureImageKept: true,
      });
      expect(text).not.toContain(restored.key);
    });

    /**
     * An admin moved an (unsigned) entry to another Schulbegleiter: refused
     * since 2026-12-21, but old data still has such entries.
     */
    async function moveTo(entryId: string) {
      const other = await createSchoolAssistant();
      await legacyMoveToAnotherPerson(entryId, other.user.id, admin);
      return other;
    }

    /** The Hauptadmin exports a Schulbegleiter; also which images were loaded. */
    async function exportOf(profileId: string) {
      vi.mocked(downloadObject).mockClear();
      actAs(owner);
      const zip = unzip(ok(await exportPersonDataAction({ profileId })));
      const loaded = vi.mocked(downloadObject).mock.calls.map(([key]) => key);
      return { ...zip, loaded };
    }

    it("gives the old signature of an entry moved after a restore to the signer, not to the new owner", async () => {
      const restored = await restoredEntry();
      const other = await moveTo(restored.id);

      // The signer's export has the image, under the entry that is not
      // theirs any more.
      const signers = await exportOf(sb.profile.id);
      const file = `signaturen/${restored.key.split("/").pop()}`;
      expect(signers.paths).toContain(file);
      expect(signers.loaded).toContain(restored.key);
      expect(
        (signers.data.eintraege as { id: string }[]).map((e) => e.id),
      ).not.toContain(restored.id);
      expect(
        signers.data.entfernteUnterschriftenUebertragenerEintraege,
      ).toEqual([{ eintragId: restored.id, entfernteUnterschriftDatei: file }]);
      expect(signers.text).not.toContain(other.user.id);

      const theirs = await exportOf(other.profile.id);
      expect(theirs.paths).toEqual(["LIESMICH.txt", "data.json"]);
      expect(theirs.loaded).toEqual([]);
      expect(theirs.data.eintraege).toEqual([
        expect.objectContaining({
          id: restored.id,
          unterschriftEntfernt: true,
          entfernteUnterschriftDatei: null,
        }),
      ]);
      expect(theirs.data.entfernteUnterschriftenUebertragenerEintraege).toEqual(
        [],
      );
      expect(theirs.text).not.toContain(sb.user.id);
    });

    it("gives an old request signature without a user folder only to the person who signed it", async () => {
      // A Vertretung request filed before #378: its key has no user folder.
      const legacyKey = "signatures/vertretung-requests/LEGACY-SB-0001.png";
      const request = await prisma.pendingVertretungRequest.create({
        data: {
          substituteUserId: sb.user.id,
          childNameText: `${child.firstName} ${child.lastName}`,
          date: new Date(`${LEGACY_DAY}T00:00:00.000Z`),
          startTime: "08:00",
          endTime: "12:00",
          signatureKey: legacyKey,
        },
      });
      actAs(admin);
      ok(
        await resolveVertretungRequestAction(request.id, { childId: child.id }),
      );
      const entry = await prisma.event.findFirstOrThrow({
        where: { requestId: request.id },
      });
      expect(entry).toMatchObject({
        userId: sb.user.id,
        signatureKey: legacyKey,
      });
      ok(await deleteWorkEventAsAdminAction(entry.id));
      ok(await restoreWorkEventAsAdminAction(entry.id));
      const other = await moveTo(entry.id);

      const theirs = await exportOf(other.profile.id);
      expect(theirs.paths).toEqual(["LIESMICH.txt", "data.json"]);
      expect(theirs.loaded).not.toContain(legacyKey);
      expect(theirs.data.eintraege).toEqual([
        expect.objectContaining({
          id: entry.id,
          unterschriftEntfernt: true,
          entfernteUnterschriftDatei: null,
        }),
      ]);
      expect(theirs.text).not.toContain("LEGACY-SB-0001");

      const signers = await exportOf(sb.profile.id);
      expect(signers.loaded).toContain(legacyKey);
      expect(signers.paths).toContain("signaturen/LEGACY-SB-0001.png");
      expect(
        signers.data.entfernteUnterschriftenUebertragenerEintraege,
      ).toEqual([
        {
          eintragId: entry.id,
          entfernteUnterschriftDatei: "signaturen/LEGACY-SB-0001.png",
        },
      ]);
    });

    it("leaves out a kept image that no restore record names", async () => {
      // Written without a restore (no audit record): nobody's image here.
      const entry = await createEntry({
        userId: sb.user.id,
        childId: child.id,
        date: new Date(`${LEGACY_DAY}T00:00:00.000Z`),
        previousSignatureKey: `signatures/events/${sb.user.id}/unknown.png`,
      });

      const signers = await exportOf(sb.profile.id);
      expect(signers.loaded).not.toContain(
        `signatures/events/${sb.user.id}/unknown.png`,
      );
      expect(
        (signers.data.eintraege as { id: string }[]).find(
          (e) => e.id === entry.id,
        ),
      ).toMatchObject({
        unterschriftEntfernt: true,
        entfernteUnterschriftDatei: null,
      });
    });

    it("shows a correction taken back in the records of the person and the child", async () => {
      const { originalId, correctionId } = await correctionTakenBack();

      actAs(owner);
      for (const result of [
        await exportPersonDataAction({ profileId: sb.profile.id }),
        await exportChildDataAction({ childId: child.id }),
      ]) {
        const records = unzip(ok(result)).data.protokoll as ExportedRecord[];
        expect(
          records.filter((r) => r.details?.reason === "correction-taken-back"),
        ).toEqual([
          expect.objectContaining({
            aktion: "ENTRY_DELETED",
            details: expect.objectContaining({
              mode: "soft",
              originalEventId: originalId,
            }),
          }),
          expect.objectContaining({
            aktion: "ENTRY_RESTORED",
            details: expect.objectContaining({
              signatureRemoved: false,
              correctionEventId: correctionId,
            }),
          }),
        ]);
      }
    });

    it("keeps every field these flows write to a child's records, with other people's IDs as roles", async () => {
      await restoredEntry();
      await correctionTakenBack();
      // The records the child's export reads (listAuditRecordsForChild).
      const stored = await auditRecords({
        OR: [
          { childId: child.id },
          { objectType: "Child", objectId: child.id },
        ],
      });

      actAs(owner);
      const { data, text } = unzip(
        ok(await exportChildDataAction({ childId: child.id })),
      );

      const records = data.protokoll as ExportedRecord[];
      expect(
        records.map((r) => [r.aktion, fieldPaths(r.details).sort()]),
      ).toEqual(stored.map((r) => [r.action, fieldPaths(r.details).sort()]));
      expect(text).not.toContain("signatures/");
      for (const id of [sb.user.id, sb.profile.id, admin.id, owner.id]) {
        expect(text).not.toContain(id);
      }
    });
  });

  it("exports an admin by account", async () => {
    actAs(owner);
    const { data, paths } = unzip(
      ok(await exportPersonDataAction({ userId: admin.id })),
    );
    expect(paths).toEqual(["LIESMICH.txt", "data.json"]);
    const { twoFactorBackupCodesConfirmedAt } =
      await prisma.user.findUniqueOrThrow({ where: { id: admin.id } });
    expect(data.konto).toMatchObject({
      id: admin.id,
      rolle: "ADMIN",
      zweiFaktorAnmeldungAktiv: true,
      wiederherstellungscodesGespeichertAm:
        twoFactorBackupCodesConfirmedAt!.toISOString(),
    });
    expect(data.schulbegleiterProfil).toBeNull();
  });

  it("exports a Schulbegleiter who has not accepted the invitation yet", async () => {
    const invited = await prisma.schoolAssistantProfile.create({
      data: { email: "eingeladen@example.test", name: "Eingeladene Person" },
    });
    actAs(owner);
    const { data } = unzip(
      ok(await exportPersonDataAction({ profileId: invited.id })),
    );
    expect(data.konto).toBeNull();
    expect(data.schulbegleiterProfil).toMatchObject({
      name: "Eingeladene Person",
      status: "INVITATION_PENDING",
    });
    const [record] = await auditRecords({
      action: "DATA_SUBJECT_EXPORT_GENERATED",
    });
    expect(record).toMatchObject({
      objectType: "SchoolAssistantProfile",
      objectId: invited.id,
      subjectUserId: null,
    });
  });

  describe("Stundenplan and Zuweisungen with versions and changed dates", () => {
    const date = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
    let colleague: Awaited<ReturnType<typeof createSchoolAssistant>>;

    beforeEach(async () => {
      colleague = await createSchoolAssistant();
      // Stundenplan: Monday 08–12 since 2000; no school on 11 November.
      await prisma.schedulePlan.create({
        data: {
          childId: child.id,
          weekday: 0,
          validFrom: date("2000-01-01"),
          blocks: { create: { startTime: "08:00", endTime: "12:00" } },
        },
      });
      await prisma.scheduleDay.create({
        data: { childId: child.id, date: date("2026-11-11") },
      });
      // The person's Zuweisung ends on 1 February; on 9 November only 10–12.
      await prisma.assignmentPlan.create({
        data: {
          childId: child.id,
          profileId: sb.profile.id,
          weekday: 0,
          validFrom: date("2027-02-01"),
        },
      });
      await prisma.assignmentDay.create({
        data: {
          childId: child.id,
          profileId: sb.profile.id,
          date: date("2026-11-09"),
          blocks: { create: { startTime: "10:00", endTime: "12:00" } },
        },
      });
      // The colleague replaces the person on 16 November.
      await createVertretung(child.id, colleague.profile.id, {
        replacedProfileId: sb.profile.id,
        date: date("2026-11-16"),
        startTime: "08:00",
        endTime: "12:00",
      });
    });

    it("are in the person's export, with whom they replaced and who replaced them", async () => {
      actAs(owner);
      const { data } = unzip(
        ok(await exportPersonDataAction({ profileId: sb.profile.id })),
      );

      expect(
        data.zuweisungen.map((z: { gueltigAb: string; zeiten: unknown[] }) => [
          z.gueltigAb,
          z.zeiten.length,
        ]),
      ).toEqual([
        ["2000-01-01", 1],
        ["2027-02-01", 0],
      ]);
      expect(data.zuweisungTageweise).toEqual([
        expect.objectContaining({
          kind: `Mia ${child.lastName}`,
          datum: "2026-11-09",
          zeiten: [{ beginn: "10:00", ende: "12:00" }],
        }),
      ]);
      expect(data.vertretenWorden).toEqual([
        expect.objectContaining({
          datum: "2026-11-16",
          vertretenDurch: colleague.profile.name,
        }),
      ]);
      expect(data.uebersicht).toMatchObject({
        zuweisungen: 2,
        zuweisungTageweise: 1,
        vertretenWorden: 1,
      });
    });

    it("are in the child's export", async () => {
      actAs(owner);
      const { data } = unzip(
        ok(await exportChildDataAction({ childId: child.id })),
      );

      expect(data.stundenplan).toEqual([
        expect.objectContaining({
          wochentag: "Montag",
          gueltigAb: "2000-01-01",
          zeiten: [expect.objectContaining({ beginn: "08:00", ende: "12:00" })],
        }),
      ]);
      expect(data.stundenplanTageweise).toEqual([
        expect.objectContaining({ datum: "2026-11-11", zeiten: [] }),
      ]);
      expect(data.zuweisungTageweise).toEqual([
        expect.objectContaining({
          schulbegleiter: sb.profile.name,
          datum: "2026-11-09",
        }),
      ]);
      expect(
        data.vertretungen.find(
          (v: { datum: string }) => v.datum === "2026-11-16",
        ),
      ).toMatchObject({
        schulbegleiter: colleague.profile.name,
        vertritt: sb.profile.name,
      });
    });
  });

  it("refuses an unknown person with a message", async () => {
    actAs(owner);
    const result = await exportPersonDataAction({ profileId: "nope" });
    expect(result).toEqual({
      ok: false,
      error: "Schulbegleiter nicht gefunden.",
    });
  });

  it("lets the Hauptadmin export a child's data with the staff who did the work", async () => {
    actAs(owner);
    const result = ok(await exportChildDataAction({ childId: child.id }));
    const { paths, data, bytes, text } = unzip(result);

    expect(paths).toEqual(["LIESMICH.txt", "data.json"]);
    expect(data.kind).toMatchObject({
      id: child.id,
      vorname: "Mia",
      bemerkung: "Braucht Pausen",
    });
    expect(data.abwesenheiten).toEqual([
      expect.objectContaining({
        datum: "2026-11-05",
        notiz: "Fieber",
        gemeldetVon: sb.user.name,
      }),
    ]);
    expect(data.zuweisungen[0].schulbegleiter).toBe(sb.profile.name);
    expect(data.vertretungen[0].schulbegleiter).toBe(sb.profile.name);
    expect(data.eintraege).toHaveLength(2);
    expect(data.eintraege[0]).toMatchObject({
      datum: "2026-11-02",
      beginn: "08:00",
      ende: "12:00",
      art: "WORK",
      notiz: "Ruhiger Tag",
      erbrachtVon: sb.user.name,
      unterschrieben: true,
      geloescht: false,
    });
    expect(data.eintraege[1].geloescht).toBe(true);
    expect(data.antraege).toEqual([
      expect.objectContaining({ eingereichtVon: sb.user.name }),
    ]);
    // No signature of the staff, no secret, no email of the staff.
    expect(text).not.toContain(".png");
    expect(text).not.toContain(sb.user.email);
    expect(downloadObject).not.toHaveBeenCalled();

    const [record] = await auditRecords({
      action: "DATA_SUBJECT_EXPORT_GENERATED",
    });
    expect(record).toMatchObject({
      actorUserId: owner.id,
      objectType: "Child",
      objectId: child.id,
      childId: child.id,
      details: {
        subject: "child",
        counts: { entries: 2, deletedEntries: 1, absences: 1, requests: 1 },
        file: { sha256: sha256(bytes) },
      },
    });
    expect(asText(record)).not.toContain("Fieber");
  });

  it("refuses an anonymous caller, loads nothing and writes no audit record", async () => {
    actAs(null);

    await expect(
      exportPersonDataAction({ profileId: sb.profile.id }),
    ).rejects.toThrow("not signed in");
    await expect(exportChildDataAction({ childId: child.id })).rejects.toThrow(
      "not signed in",
    );
    expect(downloadObject).not.toHaveBeenCalled();
    expect(
      await auditRecords({ action: "DATA_SUBJECT_EXPORT_GENERATED" }),
    ).toEqual([]);
  });

  it("refuses a child that does not exist, and writes no audit record", async () => {
    actAs(owner);

    const result = await exportChildDataAction({ childId: "no-such-child" });

    expect(result).toEqual({ ok: false, error: "Kind nicht gefunden." });
    expect(
      await auditRecords({ action: "DATA_SUBJECT_EXPORT_GENERATED" }),
    ).toEqual([]);
  });

  it("refuses an account ID that belongs to nobody, and writes no audit record", async () => {
    actAs(owner);

    const byAccount = await exportPersonDataAction({ userId: "no-such-user" });
    const byProfile = await exportPersonDataAction({ profileId: "nope" });

    expect(byAccount).toEqual({ ok: false, error: "Person nicht gefunden." });
    expect(byProfile).toEqual({
      ok: false,
      error: "Schulbegleiter nicht gefunden.",
    });
    expect(downloadObject).not.toHaveBeenCalled();
    expect(
      await auditRecords({ action: "DATA_SUBJECT_EXPORT_GENERATED" }),
    ).toEqual([]);
  });

  it("finds no audit records for a subject without account and profile, rather than everyone's", async () => {
    actAs(owner);
    ok(await exportPersonDataAction({ profileId: sb.profile.id }));
    expect(await prisma.auditLog.count()).toBeGreaterThan(0);

    await expect(
      DataSubjectExportFacade.listAuditRecordsForPerson({
        userId: null,
        profileId: null,
      }),
    ).resolves.toEqual([]);
  });

  describe("with signature images that storage cannot deliver", () => {
    afterEach(() => {
      vi.mocked(downloadObject).mockImplementation(async () => Buffer.from(""));
    });

    it("packs the images it could load and counts the others, in the ZIP and in the audit record", async () => {
      const missingKey = `signatures/events/${sb.user.id}/b.png`;
      vi.mocked(downloadObject).mockImplementation(async (key: string) => {
        if (key === missingKey) throw new Error("NoSuchKey");
        return Buffer.from(`png:${key}`);
      });
      actAs(owner);

      const result = ok(
        await exportPersonDataAction({ profileId: sb.profile.id }),
      );
      const { paths, data, bytes } = unzip(result);

      expect(result.missingSignatures).toBe(1);
      expect(paths).toEqual([
        "LIESMICH.txt",
        "data.json",
        "signaturen/a.png",
        "signaturen/r.png",
      ]);
      expect(strFromU8(unzipSync(bytes)["signaturen/a.png"])).toBe(
        `png:signatures/events/${sb.user.id}/a.png`,
      );
      expect(data.eintraege[1]).toMatchObject({
        geloescht: true,
        unterschrieben: true,
        unterschriftDatei: null,
      });
      expect(data.uebersicht).toMatchObject({
        unterschriftDateien: 2,
        fehlendeUnterschriftDateien: 1,
      });
      const [record] = await auditRecords({
        action: "DATA_SUBJECT_EXPORT_GENERATED",
      });
      expect(record.details).toMatchObject({
        counts: { signatureFiles: 2, missingSignatureFiles: 1 },
        file: { sha256: sha256(bytes) },
      });
    });

    it("loads many images at most ten at a time, and packs every one", async () => {
      for (let day = 10; day < 20; day += 1) {
        await createEntry({
          userId: sb.user.id,
          childId: child.id,
          date: `2026-11-${day}`,
          signatureKey: `signatures/events/${sb.user.id}/extra-${day}.png`,
        });
      }
      let loading = 0;
      let mostAtOnce = 0;
      vi.mocked(downloadObject).mockImplementation(async (key: string) => {
        loading += 1;
        mostAtOnce = Math.max(mostAtOnce, loading);
        await new Promise((resolve) => setTimeout(resolve, 5));
        loading -= 1;
        return Buffer.from(`png:${key}`);
      });
      actAs(owner);

      const result = ok(
        await exportPersonDataAction({ profileId: sb.profile.id }),
      );
      const { paths } = unzip(result);

      expect(downloadObject).toHaveBeenCalledTimes(13);
      expect(mostAtOnce).toBe(10);
      expect(result.missingSignatures).toBe(0);
      expect(
        paths.filter((path) => path.startsWith("signaturen/")),
      ).toHaveLength(13);
    });
  });
});
