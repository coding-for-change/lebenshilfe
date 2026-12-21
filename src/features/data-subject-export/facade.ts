import "server-only";

import { createHash } from "crypto";
import { UserError } from "@/lib/action-result";
import type { AuditActor } from "@/lib/audit";
import { logger } from "@/lib/logger";
import {
  EXPORT_FORMAT_VERSION,
  assembleChildExport,
  assemblePersonExport,
  entriesWithOwnRemovedSignature,
  personSignatureKeys,
  signaturePaths,
  toJson,
} from "./assemble";
import { childReadme, personReadme } from "./readme";
import type {
  ChildExportSource,
  DataExportResult,
  PersonExportSource,
} from "./schemas";
import {
  downloadSignatureFiles,
  insertExportAuditRecord,
  listAuditRecordsForChild,
  listAuditRecordsForPerson,
  listEntryRestoreRecords,
} from "./services";
import { buildZip } from "./zip";

const ZIP_MIME_TYPE = "application/zip";

function fileNamePart(value: string): string {
  return value
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/Ä/g, "Ae")
    .replace(/Ö/g, "Oe")
    .replace(/Ü/g, "Ue")
    .replace(/ß/g, "ss")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
}

// The calendar date in Germany: the UTC date would still be yesterday's
// between midnight and 1:00 (2:00 in summer).
const berlinDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function zipFileName(subject: string, generatedAt: Date): string {
  const date = berlinDate.format(generatedAt);
  return `${fileNamePart(`Datenauskunft_${subject}_${date}`)}.zip`;
}

function checksum(bytes: Buffer) {
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    sizeBytes: bytes.length,
  };
}

/**
 * Data-subject access export (Art. 15 and 20 DSGVO): one ZIP with LIESMICH.txt,
 * data.json and, for a person, the signature images they drew themselves.
 *
 * The data comes from the other features through the use cases in
 * src/use-cases/export-*-data.ts; this facade adds the audit records, packs
 * the ZIP and records the export. Free of session context: the actor is
 * passed in by the caller.
 */
export const DataSubjectExportFacade = {
  async listAuditRecordsForPerson(subject: {
    userId: string | null;
    profileId: string | null;
  }) {
    return listAuditRecordsForPerson(subject);
  },

  async listAuditRecordsForChild(childId: string) {
    return listAuditRecordsForChild(childId);
  },

  /**
   * The entries whose kept signature image (`previousSignatureKey`) the user
   * drew, by the audit record of the restore that took it off: their own
   * entries among `ownEntryIds`, and entries an admin has since moved to
   * someone else. See entriesWithOwnRemovedSignature.
   */
  async listEntriesWithOwnRemovedSignature(
    userId: string,
    ownEntryIds: string[],
  ): Promise<string[]> {
    const restores = await listEntryRestoreRecords({
      subjectUserId: userId,
      eventIds: ownEntryIds,
    });
    return entriesWithOwnRemovedSignature(restores, userId);
  },

  /**
   * Builds the ZIP for a person (account and/or Schulbegleiter profile) and
   * writes its audit record before the file is handed out.
   */
  async exportPerson(
    actor: AuditActor,
    source: PersonExportSource,
  ): Promise<DataExportResult> {
    const { account, profile } = source;
    // The record the export is filed under: the account, else the profile.
    const subject = account
      ? { type: "User" as const, id: account.id, name: account.name }
      : profile
        ? {
            type: "SchoolAssistantProfile" as const,
            id: profile.id,
            name: profile.name,
          }
        : null;
    if (!subject) {
      throw new UserError("Person nicht gefunden.");
    }
    const generatedAt = new Date();

    const keys = personSignatureKeys(source);
    const signatures = await downloadSignatureFiles(keys);
    if (signatures.missing.length > 0) {
      logger.warn(
        { missing: signatures.missing.length, total: keys.length },
        "[data-subject-export] some signature images could not be loaded",
      );
    }
    const paths = signaturePaths(
      keys.filter((key) => signatures.files.has(key)),
    );

    const data = assemblePersonExport(source, {
      generatedAt,
      signatureFiles: paths,
      missingSignatureFiles: signatures.missing.length,
    });
    const files = new Map<string, string | Uint8Array>([
      ["LIESMICH.txt", personReadme(generatedAt)],
      ["data.json", toJson(data)],
    ]);
    for (const [key, path] of paths) {
      const image = signatures.files.get(key);
      if (image) files.set(path, image);
    }
    const bytes = buildZip(files, generatedAt);

    const counts = data.uebersicht;
    const userId = account?.id ?? profile?.userId ?? null;
    // No file leaves the server without its audit record.
    await insertExportAuditRecord({
      actor,
      action: "DATA_SUBJECT_EXPORT_GENERATED",
      objectType: subject.type,
      objectId: subject.id,
      subjectUserId: userId,
      details: {
        subject: "person",
        profileId: profile?.id ?? null,
        formatVersion: EXPORT_FORMAT_VERSION,
        counts: {
          activeSessions: counts.aktiveSitzungen,
          expiredSessions: counts.abgelaufeneSitzungen,
          invitations: counts.einladungen,
          consentEvents: counts.einwilligungen,
          entries: counts.eintraege,
          deletedEntries: counts.davonGeloeschteEintraege,
          monthlyReports: counts.monatsberichte,
          requests: counts.antraege,
          assignments: counts.zuweisungen,
          assignmentDays: counts.zuweisungTageweise,
          vertretungen: counts.vertretungen,
          replacedInVertretungen: counts.vertretenWorden,
          workshopAttendances: counts.workshopTeilnahmen,
          removedSignaturesOfMovedEntries:
            counts.entfernteUnterschriftenUebertragenerEintraege,
          auditRecords: counts.protokoll,
          signatureFiles: counts.unterschriftDateien,
          missingSignatureFiles: counts.fehlendeUnterschriftDateien,
        },
        file: checksum(bytes),
      },
    });

    return {
      file: {
        filename: zipFileName(subject.name, generatedAt),
        mimeType: ZIP_MIME_TYPE,
        base64: bytes.toString("base64"),
      },
      missingSignatures: signatures.missing.length,
    };
  },

  /** Builds the ZIP for a child and writes its audit record first. */
  async exportChild(
    actor: AuditActor,
    source: ChildExportSource,
  ): Promise<DataExportResult> {
    const generatedAt = new Date();
    const data = assembleChildExport(source, { generatedAt });
    const bytes = buildZip(
      new Map([
        ["LIESMICH.txt", childReadme(generatedAt)],
        ["data.json", toJson(data)],
      ]),
      generatedAt,
    );

    const counts = data.uebersicht;
    // No file leaves the server without its audit record.
    await insertExportAuditRecord({
      actor,
      action: "DATA_SUBJECT_EXPORT_GENERATED",
      objectType: "Child",
      objectId: source.child.id,
      childId: source.child.id,
      details: {
        subject: "child",
        formatVersion: EXPORT_FORMAT_VERSION,
        counts: {
          schedules: counts.stundenplan,
          scheduleDays: counts.stundenplanTageweise,
          absences: counts.abwesenheiten,
          assignments: counts.zuweisungen,
          assignmentDays: counts.zuweisungTageweise,
          vertretungen: counts.vertretungen,
          entries: counts.eintraege,
          deletedEntries: counts.davonGeloeschteEintraege,
          requests: counts.antraege,
          auditRecords: counts.protokoll,
        },
        file: checksum(bytes),
      },
    });

    const { firstName, lastName } = source.child;
    return {
      file: {
        filename: zipFileName(`Kind_${firstName}_${lastName}`, generatedAt),
        mimeType: ZIP_MIME_TYPE,
        base64: bytes.toString("base64"),
      },
      missingSignatures: 0,
    };
  },
};
