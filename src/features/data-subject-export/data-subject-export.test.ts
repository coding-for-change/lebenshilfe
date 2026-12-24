import { createHash } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The JSON assembly and the ZIP, without a database: the facade runs for
// real, its services (audit log, object storage) are mocked.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
  logBusinessEvent: vi.fn(),
}));
vi.mock("./services", () => ({
  listAuditRecordsForPerson: vi.fn(),
  listAuditRecordsForChild: vi.fn(),
  insertExportAuditRecord: vi.fn(),
  downloadSignatureFiles: vi.fn(),
  listEntryRestoreRecords: vi.fn(),
}));

import { AUDIT_ACTIONS } from "@/lib/audit";
import {
  DETAIL_RULES,
  assembleChildExport,
  assemblePersonExport,
  childAuditRecords,
  entriesWithOwnRemovedSignature,
  exportedAuditDetails,
  personAuditRecords,
  personSignatureKeys,
  signaturePaths,
} from "./assemble";
import { DataSubjectExportFacade } from "./facade";
import type {
  AccountSource,
  AuditRecordSource,
  ChildExportSource,
  PersonExportSource,
} from "./schemas";
import * as services from "./services";

const USER_ID = "user-sb";
const PROFILE_ID = "profile-sb";
const ADMIN_ID = "user-admin";
// Another Schulbegleiter and another child: their IDs must never reach an
// export about someone else.
const OTHER_SB_ID = "user-other-sb";
const OTHER_CHILD_ID = "child-other";
const OWNER = { userId: "user-owner", role: "OWNER" };
const GENERATED_AT = new Date("2026-12-11T09:00:00.000Z");

// Values that must never reach the export. The sources below carry them the
// way a careless query would (extra fields), to prove the assembly copies
// fields by name.
const SESSION_TOKEN = "SESSION-TOKEN-must-not-leak";
const PASSWORD_HASH = "scrypt$PASSWORD-HASH-must-not-leak";
const TOTP_SECRET = "TOTP-SECRET-must-not-leak";
const BACKUP_CODES = "BACKUP-CODES-must-not-leak";
const INVITATION_TOKEN = "INVITATION-TOKEN-must-not-leak";
const SUPERVISOR_SIGNATURE = "signatures/monthly/user-sb/2026-10.png";
const ENTRY_SIGNATURE = "signatures/events/user-sb/batch-1.png";
const CONFIRM_SIGNATURE = "signatures/events/user-sb/confirm-2.png";
const REQUEST_SIGNATURE = "signatures/vertretung-requests/req-3.png";
const OTHER_SB_SIGNATURE = "signatures/events/user-other/batch-9.png";
const RESTORED_SIGNATURE = "signatures/events/user-sb/restored-4.png";
const LEGACY_REQUEST_SIGNATURE = "signatures/vertretung-requests/legacy-5.png";
const MOVED_AWAY_SIGNATURE = "signatures/vertretung-requests/legacy-6.png";

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const t = (iso: string) => new Date(iso);

function audit(overrides: Partial<AuditRecordSource>): AuditRecordSource {
  return {
    id: BigInt(1),
    createdAt: t("2026-11-02T08:00:00.000Z"),
    actorUserId: null,
    actorRole: null,
    action: "ENTRY_CREATED",
    objectType: null,
    objectId: null,
    childId: null,
    subjectUserId: null,
    ipAddress: null,
    userAgent: null,
    details: null,
    ...overrides,
  };
}

function personSource(): PersonExportSource {
  const account = {
    id: USER_ID,
    name: "Sam Beispiel",
    email: "sam@example.test",
    role: "SCHOOL_ASSISTANT",
    emailVerified: true,
    twoFactorEnabled: false,
    twoFactorBackupCodesConfirmedAt: null,
    banned: false,
    banReason: null,
    banExpires: null,
    createdAt: t("2026-01-05T10:00:00.000Z"),
    updatedAt: t("2026-11-01T10:00:00.000Z"),
    // The secrets next to the sign-in method and the 2FA state are not part
    // of AccountSource: they must be ignored.
    accounts: [
      {
        providerId: "credential",
        createdAt: t("2026-01-05T10:00:00.000Z"),
        updatedAt: t("2026-06-01T10:00:00.000Z"),
        password: PASSWORD_HASH,
      },
    ] as unknown as AccountSource["accounts"],
    twoFactors: [
      {
        verified: true,
        failedVerificationCount: 2,
        lockedUntil: null,
        secret: TOTP_SECRET,
        backupCodes: BACKUP_CODES,
      },
    ] as unknown as AccountSource["twoFactors"],
    sessions: [
      {
        createdAt: t("2026-12-10T07:00:00.000Z"),
        updatedAt: t("2026-12-10T07:30:00.000Z"),
        expiresAt: t("2026-12-17T07:00:00.000Z"),
        ipAddress: "203.0.113.7",
        userAgent: "Mozilla/5.0 (iPhone)",
        token: SESSION_TOKEN,
        id: "session-1",
      },
      // Expired before the export, still stored.
      {
        createdAt: t("2026-11-01T07:00:00.000Z"),
        updatedAt: t("2026-11-01T07:10:00.000Z"),
        expiresAt: t("2026-11-08T07:00:00.000Z"),
        ipAddress: "198.51.100.4",
        userAgent: "Mozilla/5.0 (Windows)",
        token: "EXPIRED-TOKEN-must-not-leak",
        id: "session-0",
      },
    ],
  };
  return {
    account,
    profile: {
      id: PROFILE_ID,
      userId: USER_ID,
      name: "Sam Beispiel",
      email: "sam@example.test",
      status: "ACCEPTED",
      leosOne: true,
      outlook: false,
      weeklyHours: 19.5,
      zvNeuNachBescheid: false,
      zvNeuNote: null,
      introductionDay: d("2026-01-10"),
      createdAt: t("2026-01-04T10:00:00.000Z"),
      updatedAt: t("2026-11-01T10:00:00.000Z"),
      pool: { name: "Pool Nord" },
      attendances: [
        { attendedOn: d("2026-02-01"), workshop: { name: "Erste Hilfe" } },
      ],
      assignmentPlans: [
        {
          weekday: 0,
          validFrom: d("2000-01-01"),
          createdAt: t("2026-01-10T10:00:00.000Z"),
          child: { firstName: "Mia", lastName: "Muster" },
          blocks: [
            {
              startTime: "08:00",
              endTime: "12:00",
              createdAt: t("2026-01-10T10:00:00.000Z"),
            },
          ],
        },
        // From 1 February no longer with Mia.
        {
          weekday: 0,
          validFrom: d("2027-02-01"),
          createdAt: t("2026-12-01T10:00:00.000Z"),
          child: { firstName: "Mia", lastName: "Muster" },
          blocks: [],
        },
      ],
      assignmentDays: [
        {
          date: d("2026-11-09"),
          createdAt: t("2026-11-06T10:00:00.000Z"),
          updatedAt: t("2026-11-06T11:00:00.000Z"),
          child: { firstName: "Mia", lastName: "Muster" },
          blocks: [{ startTime: "10:00", endTime: "12:00" }],
        },
      ],
      substituteVertretungen: [
        {
          date: d("2026-11-03"),
          startTime: "08:00",
          endTime: "11:00",
          createdAt: t("2026-11-02T10:00:00.000Z"),
          child: { firstName: "Leo", lastName: "Lustig" },
          replacedProfile: { name: "Kim Vertretung" },
        },
      ],
      replacedVertretungen: [
        {
          date: d("2026-11-16"),
          startTime: "08:00",
          endTime: "12:00",
          createdAt: t("2026-11-16T06:30:00.000Z"),
          child: { firstName: "Mia", lastName: "Muster" },
          substituteProfile: { name: "Kim Vertretung" },
        },
      ],
    },
    consentEvents: [
      {
        type: "GOOGLE_MAPS",
        granted: true,
        createdAt: t("2026-03-01T10:00:00.000Z"),
      },
    ],
    entries: [
      {
        id: "evt-1",
        type: "WORK",
        date: d("2026-11-02"),
        startTime: "08:00",
        endTime: "12:00",
        note: "Ruhiger Tag",
        signatureKey: ENTRY_SIGNATURE,
        previousSignatureKey: null,
        deleted: false,
        replacesEventId: null,
        createdAt: t("2026-11-02T12:00:00.000Z"),
        updatedAt: t("2026-11-02T12:00:00.000Z"),
        child: { firstName: "Mia", lastName: "Muster" },
        pool: null,
      },
      {
        id: "evt-2",
        type: "WORK",
        date: d("2026-11-04"),
        startTime: "08:00",
        endTime: "12:30",
        note: null,
        signatureKey: CONFIRM_SIGNATURE,
        previousSignatureKey: null,
        deleted: true,
        replacesEventId: null,
        createdAt: t("2026-11-04T12:00:00.000Z"),
        updatedAt: t("2026-11-05T12:00:00.000Z"),
        child: { firstName: "Mia", lastName: "Muster" },
        pool: null,
      },
      {
        id: "evt-3",
        type: "SICK",
        date: d("2026-11-06"),
        startTime: null,
        endTime: null,
        note: null,
        signatureKey: null,
        previousSignatureKey: null,
        deleted: false,
        replacesEventId: null,
        createdAt: t("2026-11-06T06:00:00.000Z"),
        updatedAt: t("2026-11-06T06:00:00.000Z"),
        child: null,
        pool: null,
      },
    ],
    monthlyReports: [
      {
        year: 2026,
        month: 10,
        supervisorName: "Frau Lehrerin",
        createdAt: t("2026-11-01T09:00:00.000Z"),
        // Not part of MonthlyReportSource: the supervisor's signature.
        supervisorSignatureKey: SUPERVISOR_SIGNATURE,
      } as PersonExportSource["monthlyReports"][number],
    ],
    requests: [
      {
        id: "req-3",
        kind: "VERTRETUNG",
        childNameText: "leo lustig",
        date: d("2026-11-03"),
        startTime: "08:00",
        endTime: "11:00",
        note: null,
        status: "RESOLVED",
        signatureKey: REQUEST_SIGNATURE,
        createdAt: t("2026-11-03T12:00:00.000Z"),
        resolvedAt: null,
        resolvedChild: null,
      },
    ],
    invitations: [
      {
        email: "sam@example.test",
        name: null,
        role: "SCHOOL_ASSISTANT",
        createdAt: t("2026-01-04T10:00:00.000Z"),
        expiresAt: t("2026-01-11T10:00:00.000Z"),
        isUsed: true,
        // Not part of InvitationSource: must be ignored.
        token: INVITATION_TOKEN,
      } as PersonExportSource["invitations"][number],
    ],
    auditRecords: [
      // Signed in themselves.
      audit({
        id: BigInt(1),
        action: "SIGN_IN_SUCCEEDED",
        actorUserId: USER_ID,
        actorRole: "SCHOOL_ASSISTANT",
        objectType: "Session",
        objectId: "session-1",
        subjectUserId: USER_ID,
        ipAddress: "203.0.113.7",
        userAgent: "Mozilla/5.0 (iPhone)",
        details: { method: "password", secondFactor: false },
      }),
      // An admin corrected their entry and gave it to another Schulbegleiter.
      audit({
        id: BigInt(2),
        action: "ENTRY_UPDATED",
        actorUserId: ADMIN_ID,
        actorRole: "ADMIN",
        objectType: "Event",
        objectId: "evt-1",
        childId: "child-mia",
        subjectUserId: USER_ID,
        details: {
          mode: "in-place",
          changes: {
            endTime: { from: "12:00", to: "12:30" },
            userId: { from: USER_ID, to: OTHER_SB_ID },
          },
          changedWithoutContent: ["note"],
        },
      }),
      // Their entries went to a cost bearer, together with another person's.
      audit({
        id: BigInt(3),
        action: "COST_BEARER_EXPORT_GENERATED",
        actorUserId: ADMIN_ID,
        actorRole: "ADMIN",
        objectType: "Child",
        objectId: "child-mia",
        childId: "child-mia",
        details: {
          format: "pdf",
          scope: "combined",
          from: "2026-11",
          to: "2026-11",
          entryCount: 7,
          schulbegleiterUserIds: [USER_ID, "user-other"],
          files: [{ sha256: "abc", sizeBytes: 1 }],
        },
      }),
    ],
    removedSignatures: [],
  };
}

function childSource(): ChildExportSource {
  return {
    child: {
      id: "child-mia",
      firstName: "Mia",
      lastName: "Muster",
      leosOne: false,
      bescheid: "Bescheid vom 1.8.",
      sbIb: "SB",
      approvedDirectHours: 80,
      approvedIndirectHours: 4,
      vorviertelstunde: true,
      nachviertelstunde: false,
      ausflugSchullandheim: false,
      schweigepflichtsentbindung: true,
      bemerkung: "Braucht Pausen",
      createdAt: t("2026-01-01T10:00:00.000Z"),
      updatedAt: t("2026-11-01T10:00:00.000Z"),
      school: { name: "Grundschule Am Park" },
      kostentraeger: { name: "Jugendamt" },
      pool: null,
      schedulePlans: [
        {
          weekday: 0,
          validFrom: d("2000-01-01"),
          createdAt: t("2026-01-01T10:00:00.000Z"),
          blocks: [
            {
              startTime: "08:00",
              endTime: "12:00",
              createdAt: t("2026-01-01T10:00:00.000Z"),
            },
          ],
        },
      ],
      scheduleDays: [
        {
          date: d("2026-11-11"),
          createdAt: t("2026-11-10T10:00:00.000Z"),
          updatedAt: t("2026-11-10T10:00:00.000Z"),
          blocks: [],
        },
      ],
      absences: [
        {
          date: d("2026-11-05"),
          note: "Fieber",
          createdAt: t("2026-11-05T07:00:00.000Z"),
          createdByUser: { name: "Sam Beispiel" },
        },
      ],
      assignmentPlans: [
        {
          weekday: 0,
          validFrom: d("2000-01-01"),
          createdAt: t("2026-01-10T10:00:00.000Z"),
          profile: { name: "Sam Beispiel" },
          blocks: [
            {
              startTime: "08:00",
              endTime: "12:00",
              createdAt: t("2026-01-10T10:00:00.000Z"),
            },
          ],
        },
      ],
      assignmentDays: [
        {
          date: d("2026-11-09"),
          createdAt: t("2026-11-06T10:00:00.000Z"),
          updatedAt: t("2026-11-06T11:00:00.000Z"),
          profile: { name: "Sam Beispiel" },
          blocks: [],
        },
      ],
      vertretungen: [
        {
          date: d("2026-11-03"),
          startTime: "08:00",
          endTime: "11:00",
          createdAt: t("2026-11-02T10:00:00.000Z"),
          substituteProfile: { name: "Kim Vertretung" },
          replacedProfile: { name: "Sam Beispiel" },
        },
      ],
    },
    entries: [
      {
        id: "evt-1",
        type: "WORK",
        date: d("2026-11-02"),
        startTime: "08:00",
        endTime: "12:00",
        note: "Ruhiger Tag",
        signed: true,
        deleted: false,
        replacesEventId: null,
        createdAt: t("2026-11-02T12:00:00.000Z"),
        updatedAt: t("2026-11-02T12:00:00.000Z"),
        // Not part of ChildEntrySource: the Schulbegleiter's signature.
        signatureKey: OTHER_SB_SIGNATURE,
        user: { name: "Sam Beispiel" },
        pool: null,
      } as ChildExportSource["entries"][number],
    ],
    requests: [
      {
        id: "req-3",
        kind: "VERTRETUNG",
        childNameText: "mia muster",
        date: d("2026-11-03"),
        startTime: "08:00",
        endTime: "11:00",
        note: null,
        status: "RESOLVED",
        createdAt: t("2026-11-03T12:00:00.000Z"),
        resolvedAt: t("2026-11-04T12:00:00.000Z"),
        substituteUser: { name: "Kim Vertretung" },
      },
    ],
    auditRecords: [
      audit({
        id: BigInt(9),
        action: "ENTRY_UPDATED",
        actorUserId: ADMIN_ID,
        actorRole: "ADMIN",
        objectType: "Event",
        objectId: "evt-1",
        childId: "child-mia",
        subjectUserId: USER_ID,
        details: {
          mode: "in-place",
          changes: { userId: { from: USER_ID, to: OTHER_SB_ID } },
          changedWithoutContent: ["note"],
        },
      }),
      // The Schulbegleiter recorded the entry: their ID is in the snapshot.
      audit({
        id: BigInt(10),
        action: "ENTRY_CREATED",
        actorUserId: USER_ID,
        actorRole: "SCHOOL_ASSISTANT",
        objectType: "Event",
        objectId: "evt-1",
        childId: "child-mia",
        subjectUserId: USER_ID,
        details: {
          entry: {
            type: "WORK",
            date: "2026-11-02",
            startTime: "08:00",
            endTime: "12:00",
            childId: "child-mia",
            poolId: null,
            userId: USER_ID,
            hasNote: true,
            signed: true,
            replacesEventId: null,
          },
        },
      }),
      // A request first matched to another child, then given to this one.
      audit({
        id: BigInt(11),
        action: "VERTRETUNG_REQUEST_RESOLVED",
        actorUserId: ADMIN_ID,
        actorRole: "ADMIN",
        objectType: "PendingVertretungRequest",
        objectId: "req-3",
        childId: "child-mia",
        subjectUserId: OTHER_SB_ID,
        details: {
          request: {
            kind: "VERTRETUNG",
            status: "RESOLVED",
            date: "2026-11-03",
            startTime: "08:00",
            endTime: "11:00",
            matchedChildId: OTHER_CHILD_ID,
            resolvedChildId: "child-mia",
            hasNote: false,
          },
        },
      }),
      // An export to the cost bearer with two Schulbegleiter in it.
      audit({
        id: BigInt(12),
        action: "COST_BEARER_EXPORT_GENERATED",
        actorUserId: ADMIN_ID,
        actorRole: "ADMIN",
        objectType: "Child",
        objectId: "child-mia",
        childId: "child-mia",
        details: {
          format: "pdf",
          scope: "combined",
          from: "2026-11",
          to: "2026-11",
          embedSignatures: false,
          exportWithoutUnsigned: false,
          entryCount: 7,
          schulbegleiterUserIds: [USER_ID, OTHER_SB_ID],
          files: [{ sha256: "abc", sizeBytes: 1 }],
          fillWithIndirect: false,
        },
      }),
    ],
  };
}

function personJson(source = personSource()) {
  const keys = personSignatureKeys(source);
  return assemblePersonExport(source, {
    generatedAt: GENERATED_AT,
    signatureFiles: signaturePaths(keys),
    missingSignatureFiles: 0,
  });
}

describe("person export: data.json", () => {
  it("contains no password hash, 2FA secret, backup code or session token", () => {
    const text = JSON.stringify(personJson());
    for (const secret of [
      SESSION_TOKEN,
      "EXPIRED-TOKEN-must-not-leak",
      PASSWORD_HASH,
      TOTP_SECRET,
      BACKUP_CODES,
      INVITATION_TOKEN,
    ]) {
      expect(text).not.toContain(secret);
    }
    // No such key anywhere ("password" as a sign-in method value is fine).
    expect(text).not.toMatch(/"(token|password|secret|backupCodes)":/);
  });

  it("lists the account, its 2FA state and the active sessions without tokens", () => {
    const data = personJson();
    expect(data.konto).toMatchObject({
      id: USER_ID,
      name: "Sam Beispiel",
      email: "sam@example.test",
      rolle: "SCHOOL_ASSISTANT",
      rolleBezeichnung: "Schulbegleiter",
      zweiFaktorAnmeldungAktiv: false,
      wiederherstellungscodesGespeichertAm: null,
      angelegtAm: "2026-01-05T10:00:00.000Z",
    });
    expect(data.aktiveSitzungen).toEqual([
      {
        angelegtAm: "2026-12-10T07:00:00.000Z",
        zuletztAktualisiertAm: "2026-12-10T07:30:00.000Z",
        laeuftAbAm: "2026-12-17T07:00:00.000Z",
        ipAdresse: "203.0.113.7",
        browser: "Mozilla/5.0 (iPhone)",
      },
    ]);
  });

  it("lists the expired sessions that are still stored, the sign-in methods and the 2FA set-up", () => {
    const data = personJson();
    expect(data.abgelaufeneSitzungen).toEqual([
      {
        angelegtAm: "2026-11-01T07:00:00.000Z",
        zuletztAktualisiertAm: "2026-11-01T07:10:00.000Z",
        laeuftAbAm: "2026-11-08T07:00:00.000Z",
        ipAdresse: "198.51.100.4",
        browser: "Mozilla/5.0 (Windows)",
      },
    ]);
    expect(data.konto?.anmeldeverfahren).toEqual([
      {
        verfahren: "credential",
        angelegtAm: "2026-01-05T10:00:00.000Z",
        geaendertAm: "2026-06-01T10:00:00.000Z",
      },
    ]);
    expect(data.konto?.zweiFaktorEinrichtung).toEqual([
      { bestaetigt: true, fehlversuche: 2, gesperrtBis: null },
    ]);
    expect(data.uebersicht).toMatchObject({
      aktiveSitzungen: 1,
      abgelaufeneSitzungen: 1,
    });
  });

  it("lists the invitations sent to the person, without the link's key", () => {
    const data = personJson();
    expect(data.einladungen).toEqual([
      {
        email: "sam@example.test",
        name: null,
        rolle: "SCHOOL_ASSISTANT",
        rolleBezeichnung: "Schulbegleiter",
        angelegtAm: "2026-01-04T10:00:00.000Z",
        gueltigBis: "2026-01-11T10:00:00.000Z",
        angenommen: true,
      },
    ]);
    expect(data.uebersicht.einladungen).toBe(1);
  });

  // An Admin or Hauptadmin invitation stores the name the admin entered for
  // the person: their data too.
  it("lists the name the admin entered on an admin invitation", () => {
    const source = personSource();
    source.invitations = [
      {
        email: "sam@example.test",
        name: "Sam Beispiel",
        role: "ADMIN",
        createdAt: t("2026-01-04T10:00:00.000Z"),
        expiresAt: t("2026-01-11T10:00:00.000Z"),
        isUsed: false,
      },
    ];

    expect(personJson(source).einladungen).toEqual([
      expect.objectContaining({ name: "Sam Beispiel", rolle: "ADMIN" }),
    ]);
  });

  // The file names the role as the app does: OWNER is "Hauptadmin".
  it("names an account's and an invitation's role as the app shows it", () => {
    const source = personSource();
    source.account = { ...source.account!, role: "OWNER" };
    source.invitations = [
      { ...source.invitations[0], role: "ADMIN" },
      { ...source.invitations[0], role: "OWNER" },
    ];

    const data = personJson(source);

    expect(data.konto).toMatchObject({
      rolle: "OWNER",
      rolleBezeichnung: "Hauptadmin",
    });
    expect(data.einladungen.map((i) => [i.rolle, i.rolleBezeichnung])).toEqual([
      ["ADMIN", "Admin"],
      ["OWNER", "Hauptadmin"],
    ]);
  });

  it("names the supervisor of a monthly report but leaves out their signature", () => {
    const source = personSource();
    const data = personJson(source);
    expect(data.monatsberichte).toEqual([
      {
        jahr: 2026,
        monat: 10,
        uebergebenAm: "2026-11-01T09:00:00.000Z",
        gegengezeichnetVon: "Frau Lehrerin",
      },
    ]);
    expect(JSON.stringify(data)).not.toContain("2026-10.png");
    expect(personSignatureKeys(source)).not.toContain(SUPERVISOR_SIGNATURE);
  });

  it("includes soft-deleted entries, flagged as deleted, with the child's name only", () => {
    const data = personJson();
    expect(data.eintraege.map((e) => [e.id, e.geloescht])).toEqual([
      ["evt-1", false],
      ["evt-2", true],
      ["evt-3", false],
    ]);
    expect(data.eintraege[0]).toMatchObject({
      datum: "2026-11-02",
      art: "WORK",
      artBezeichnung: "Arbeitszeit",
      kind: "Mia Muster",
      notiz: "Ruhiger Tag",
      unterschrieben: true,
      unterschriftDatei: "signaturen/batch-1.png",
    });
    expect(data.eintraege[2]).toMatchObject({
      art: "SICK",
      unterschrieben: false,
      unterschriftDatei: null,
    });
    expect(data.uebersicht).toMatchObject({
      eintraege: 3,
      davonGeloeschteEintraege: 1,
    });
  });

  it("collects only the signatures the person drew: entries, confirmations, requests", () => {
    expect(personSignatureKeys(personSource()).sort()).toEqual(
      [CONFIRM_SIGNATURE, ENTRY_SIGNATURE, REQUEST_SIGNATURE].sort(),
    );
  });

  it("includes the signatures a restore took off entries while they were the person's, also of entries moved away", () => {
    const source = personSource();
    // Restored by an admin: the image is kept in previousSignatureKey.
    source.entries[0].previousSignatureKey = RESTORED_SIGNATURE;
    // Moved to the person after a restore: the image is the other
    // Schulbegleiter's, whatever its key looks like.
    source.entries[1].previousSignatureKey = OTHER_SB_SIGNATURE;
    // A request's signature from an earlier app version has no user folder;
    // no record says the person drew it.
    source.entries[2].previousSignatureKey = LEGACY_REQUEST_SIGNATURE;
    // What the use case found through the audit log: the person's image on
    // evt-1, and one on an entry an admin has since moved to someone else.
    source.removedSignatures = [
      { eventId: "evt-1", key: RESTORED_SIGNATURE },
      { eventId: "evt-moved", key: MOVED_AWAY_SIGNATURE },
    ];

    expect(personSignatureKeys(source).sort()).toEqual(
      [
        CONFIRM_SIGNATURE,
        ENTRY_SIGNATURE,
        MOVED_AWAY_SIGNATURE,
        REQUEST_SIGNATURE,
        RESTORED_SIGNATURE,
      ].sort(),
    );
    const data = personJson(source);
    expect(
      data.eintraege.map((e) => [
        e.unterschrieben,
        e.unterschriftEntfernt,
        e.entfernteUnterschriftDatei,
      ]),
    ).toEqual([
      [true, true, "signaturen/restored-4.png"],
      [true, true, null],
      [false, true, null],
    ]);
    expect(data.entfernteUnterschriftenUebertragenerEintraege).toEqual([
      {
        eintragId: "evt-moved",
        entfernteUnterschriftDatei: "signaturen/legacy-6.png",
      },
    ]);
    expect(data.uebersicht.entfernteUnterschriftenUebertragenerEintraege).toBe(
      1,
    );
    expect(JSON.stringify(data)).not.toContain("batch-9");
    expect(JSON.stringify(data)).not.toContain("legacy-5");
  });

  it("marks an entry without a removed signature", () => {
    expect(
      personJson().eintraege.map((e) => [
        e.unterschriftEntfernt,
        e.entfernteUnterschriftDatei,
      ]),
    ).toEqual([
      [false, null],
      [false, null],
      [false, null],
    ]);
  });

  it("lists requests, assignments, Vertretungen, workshops and pool", () => {
    const data = personJson();
    expect(data.antraege[0]).toMatchObject({
      art: "VERTRETUNG",
      kindEingabe: "leo lustig",
      status: "RESOLVED",
      statusBezeichnung: "zugeordnet",
      unterschriftDatei: "signaturen/req-3.png",
    });
    expect(data.zuweisungen).toEqual([
      {
        kind: "Mia Muster",
        wochentag: "Montag",
        gueltigAb: "2000-01-01",
        zeiten: [
          {
            beginn: "08:00",
            ende: "12:00",
            angelegtAm: "2026-01-10T10:00:00.000Z",
          },
        ],
        angelegtAm: "2026-01-10T10:00:00.000Z",
      },
      // No times: no longer assigned from that date.
      {
        kind: "Mia Muster",
        wochentag: "Montag",
        gueltigAb: "2027-02-01",
        zeiten: [],
        angelegtAm: "2026-12-01T10:00:00.000Z",
      },
    ]);
    expect(data.zuweisungTageweise).toEqual([
      {
        kind: "Mia Muster",
        datum: "2026-11-09",
        zeiten: [{ beginn: "10:00", ende: "12:00" }],
        angelegtAm: "2026-11-06T10:00:00.000Z",
        geaendertAm: "2026-11-06T11:00:00.000Z",
      },
    ]);
    expect(data.vertretungen[0]).toMatchObject({
      kind: "Leo Lustig",
      datum: "2026-11-03",
      vertritt: "Kim Vertretung",
    });
    expect(data.vertretenWorden).toEqual([
      {
        kind: "Mia Muster",
        datum: "2026-11-16",
        beginn: "08:00",
        ende: "12:00",
        vertretenDurch: "Kim Vertretung",
        angelegtAm: "2026-11-16T06:30:00.000Z",
      },
    ]);
    expect(data.workshopTeilnahmen).toEqual([
      { workshop: "Erste Hilfe", teilgenommenAm: "2026-02-01" },
    ]);
    expect(data.schulbegleiterProfil?.pool).toBe("Pool Nord");
    expect(data.einwilligungen).toEqual([
      {
        art: "GOOGLE_MAPS",
        erteilt: true,
        zeitpunkt: "2026-03-01T10:00:00.000Z",
      },
    ]);
  });

  it("names another actor in the audit records by role only", () => {
    const data = personJson();
    const text = JSON.stringify(data.protokoll);
    expect(text).not.toContain(ADMIN_ID);
    expect(data.protokoll[1]).toMatchObject({
      aktion: "ENTRY_UPDATED",
      bezug: { selbstHandelnd: false, selbstBetroffen: true },
      handelndePerson: { selbst: false, rolle: "ADMIN" },
      objektId: "evt-1",
    });
    expect(data.protokoll[0]).toMatchObject({
      aktion: "SIGN_IN_SUCCEEDED",
      handelndePerson: { selbst: true },
      ipAdresse: "203.0.113.7",
    });
  });

  it("names another Schulbegleiter in a record's details by role only, and keeps the person's own ID", () => {
    const data = personJson();
    // An admin gave the person's entry to another Schulbegleiter.
    expect(data.protokoll[1]).toHaveProperty("details", {
      mode: "in-place",
      changes: {
        endTime: { from: "12:00", to: "12:30" },
        userId: { from: USER_ID, to: "Schulbegleiter" },
      },
      changedWithoutContent: ["note"],
    });
    expect(JSON.stringify(data)).not.toContain(OTHER_SB_ID);
  });

  it("shows an export of the person's entries with period and format, without the other Schulbegleiter", () => {
    const record = personJson().protokoll[2];
    expect(record).toEqual({
      zeitpunkt: "2026-11-02T08:00:00.000Z",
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
      objektTyp: "Child",
      details: {
        format: "pdf",
        scope: "combined",
        from: "2026-11",
        to: "2026-11",
      },
    });
  });

  it("gives only time, action and kind of record where the person acted on someone else's data", () => {
    const source = personSource();
    source.auditRecords = [
      audit({
        action: "ENTRY_UPDATED",
        actorUserId: USER_ID,
        actorRole: "ADMIN",
        objectType: "Event",
        objectId: "evt-of-someone-else",
        childId: "child-x",
        subjectUserId: "user-someone-else",
        details: { changes: { endTime: { from: "12:00", to: "13:00" } } },
      }),
    ];
    const [record] = personJson(source).protokoll;
    expect(record).toEqual({
      zeitpunkt: "2026-11-02T08:00:00.000Z",
      aktion: "ENTRY_UPDATED",
      bezug: {
        selbstHandelnd: true,
        selbstBetroffen: false,
        inExportEnthalten: false,
      },
      handelndePerson: {
        selbst: true,
        rolle: "ADMIN",
        rolleBezeichnung: "Admin",
      },
      objektTyp: "Event",
      ipAdresse: null,
      browser: null,
    });
  });

  // Each record gives the role's code and, beside it, the name the app shows
  // (OWNER is "Hauptadmin"), as the account and the invitations do.
  it("names the role of whoever acted as the app shows it, and none where the record stores no role", () => {
    const source = personSource();
    source.auditRecords = [
      audit({
        action: "SIGN_IN_SUCCEEDED",
        actorUserId: USER_ID,
        actorRole: "SCHOOL_ASSISTANT",
        subjectUserId: USER_ID,
      }),
      audit({
        action: "TWO_FACTOR_RESET",
        actorUserId: ADMIN_ID,
        actorRole: "ADMIN",
        subjectUserId: USER_ID,
      }),
      audit({
        action: "USER_ROLE_CHANGED",
        actorUserId: OWNER.userId,
        actorRole: OWNER.role,
        subjectUserId: USER_ID,
      }),
      audit({ action: "SIGN_OUT", subjectUserId: USER_ID }),
    ];

    expect(personJson(source).protokoll.map((r) => r.handelndePerson)).toEqual([
      {
        selbst: true,
        rolle: "SCHOOL_ASSISTANT",
        rolleBezeichnung: "Schulbegleiter",
      },
      { selbst: false, rolle: "ADMIN", rolleBezeichnung: "Admin" },
      { selbst: false, rolle: "OWNER", rolleBezeichnung: "Hauptadmin" },
      { selbst: false, rolle: null, rolleBezeichnung: null },
    ]);
  });

  it("names a role in the details of a record about the person beside its code", () => {
    const source = personSource();
    source.auditRecords = [
      audit({
        action: "USER_ROLE_CHANGED",
        actorUserId: OWNER.userId,
        actorRole: OWNER.role,
        objectType: "User",
        objectId: USER_ID,
        subjectUserId: USER_ID,
        details: { from: "ADMIN", to: "OWNER" },
      }),
    ];

    expect(personJson(source).protokoll[0]).toHaveProperty("details", {
      from: "ADMIN",
      fromBezeichnung: "Admin",
      to: "OWNER",
      toBezeichnung: "Hauptadmin",
    });
  });
});

describe("entriesWithOwnRemovedSignature", () => {
  const restore = (
    objectId: string | null,
    subjectUserId: string | null,
    details: unknown,
  ) => ({ objectId, subjectUserId, details });
  const removed = { signatureRemoved: true, signatureImageKept: true };

  it("gives the image to whoever owned the entry at the latest restore that took a signature off", () => {
    expect(
      entriesWithOwnRemovedSignature(
        [
          // The person's: restored while theirs, since moved or not.
          restore("evt-own", USER_ID, removed),
          // Restored while theirs, moved, confirmed by the other person and
          // restored again: the image now kept is the other person's.
          restore("evt-again", USER_ID, removed),
          restore("evt-again", OTHER_SB_ID, removed),
          // Moved to the person after the restore: not theirs.
          restore("evt-moved-in", OTHER_SB_ID, removed),
          // A restore that removed no signature (a sick day, a correction
          // taken back) does not change the image.
          restore("evt-kept", USER_ID, removed),
          restore("evt-kept", OTHER_SB_ID, {
            signatureRemoved: false,
            reason: "correction-taken-back",
          }),
          restore("evt-none", USER_ID, { signatureRemoved: false }),
          // Records without an entry or with odd details count for nothing.
          restore(null, USER_ID, removed),
          restore("evt-odd", USER_ID, "removed"),
          restore("evt-odd-2", USER_ID, { signatureRemoved: "yes" }),
        ],
        USER_ID,
      ).sort(),
    ).toEqual(["evt-kept", "evt-own"]);
  });

  it("finds nothing without a record", () => {
    expect(entriesWithOwnRemovedSignature([], USER_ID)).toEqual([]);
  });
});

describe("signaturePaths", () => {
  it("keeps file names safe and unique", () => {
    const paths = signaturePaths([
      "signatures/events/a/x.png",
      "signatures/events/b/x.png",
      "signatures/events/c/../../evil name.png",
    ]);
    expect([...paths.values()]).toEqual([
      "signaturen/x.png",
      "signaturen/x-2.png",
      "signaturen/evil_name.png",
    ]);
  });
});

describe("child export: data.json", () => {
  it("contains every field of the child record, its schedule and absences", () => {
    const data = assembleChildExport(childSource(), {
      generatedAt: GENERATED_AT,
    });
    expect(data.kind).toMatchObject({
      vorname: "Mia",
      nachname: "Muster",
      schule: "Grundschule Am Park",
      kostentraeger: "Jugendamt",
      bescheid: "Bescheid vom 1.8.",
      sbIb: "SB",
      genehmigteDirekteStundenProMonat: 80,
      genehmigteIndirekteStundenProMonat: 4,
      vorviertelstunde: true,
      schweigepflichtsentbindung: true,
      bemerkung: "Braucht Pausen",
    });
    expect(data.stundenplan).toEqual([
      {
        wochentag: "Montag",
        gueltigAb: "2000-01-01",
        zeiten: [
          {
            beginn: "08:00",
            ende: "12:00",
            angelegtAm: "2026-01-01T10:00:00.000Z",
          },
        ],
        angelegtAm: "2026-01-01T10:00:00.000Z",
      },
    ]);
    // No times: no school that day.
    expect(data.stundenplanTageweise).toEqual([
      {
        datum: "2026-11-11",
        zeiten: [],
        angelegtAm: "2026-11-10T10:00:00.000Z",
        geaendertAm: "2026-11-10T10:00:00.000Z",
      },
    ]);
    expect(data.abwesenheiten[0]).toMatchObject({
      datum: "2026-11-05",
      notiz: "Fieber",
      gemeldetVon: "Sam Beispiel",
    });
  });

  it("names the staff who did the work, without their signatures", () => {
    const data = assembleChildExport(childSource(), {
      generatedAt: GENERATED_AT,
    });
    expect(data.eintraege[0]).toMatchObject({
      datum: "2026-11-02",
      beginn: "08:00",
      ende: "12:00",
      art: "WORK",
      notiz: "Ruhiger Tag",
      erbrachtVon: "Sam Beispiel",
      unterschrieben: true,
    });
    expect(data.zuweisungen[0]).toMatchObject({
      schulbegleiter: "Sam Beispiel",
      wochentag: "Montag",
      gueltigAb: "2000-01-01",
    });
    expect(data.zuweisungTageweise).toEqual([
      expect.objectContaining({
        schulbegleiter: "Sam Beispiel",
        datum: "2026-11-09",
        zeiten: [],
      }),
    ]);
    expect(data.vertretungen[0]).toMatchObject({
      schulbegleiter: "Kim Vertretung",
      vertritt: "Sam Beispiel",
    });
    expect(data.antraege[0].eingereichtVon).toBe("Kim Vertretung");
    expect(JSON.stringify(data)).not.toContain(".png");
  });

  it("names who acted in the audit records by role only", () => {
    const data = assembleChildExport(childSource(), {
      generatedAt: GENERATED_AT,
    });
    expect(JSON.stringify(data.protokoll)).not.toContain(ADMIN_ID);
    expect(data.protokoll[0]).toMatchObject({
      aktion: "ENTRY_UPDATED",
      handelndePerson: { rolle: "ADMIN", rolleBezeichnung: "Admin" },
    });
  });

  // The audit log stores the role as text. A code the app does not know (any
  // more) is shown as it is, like every other "...Bezeichnung"; so is one that
  // is the name of a built-in property of every JS object.
  it("names the role of whoever acted as the app shows it, a code it does not know as it is, and none where there is none", () => {
    const records = ["OWNER", null, "FORMER_ROLE", "toString"].map(
      (actorRole) => audit({ action: "CHILD_ABSENCE_NOTE_UPDATED", actorRole }),
    );

    expect(
      childAuditRecords(records, "child-mia").map((r) => r.handelndePerson),
    ).toEqual([
      { rolle: "OWNER", rolleBezeichnung: "Hauptadmin" },
      { rolle: null, rolleBezeichnung: null },
      { rolle: "FORMER_ROLE", rolleBezeichnung: "FORMER_ROLE" },
      { rolle: "toString", rolleBezeichnung: "toString" },
    ]);
  });

  it("names the staff and other children in the records' details by role only, and keeps the child's own ID", () => {
    const data = assembleChildExport(childSource(), {
      generatedAt: GENERATED_AT,
    });
    const text = JSON.stringify(data);
    for (const id of [USER_ID, OTHER_SB_ID, ADMIN_ID, OTHER_CHILD_ID]) {
      expect(text).not.toContain(id);
    }
    const details = data.protokoll.map((record) => record.details);
    expect(details[0]).toEqual({
      mode: "in-place",
      changes: {
        userId: { from: "Schulbegleiter", to: "Schulbegleiter" },
      },
      changedWithoutContent: ["note"],
    });
    expect(details[1]).toEqual({
      entry: {
        type: "WORK",
        date: "2026-11-02",
        startTime: "08:00",
        endTime: "12:00",
        childId: "child-mia",
        poolId: null,
        userId: "Schulbegleiter",
        hasNote: true,
        signed: true,
        replacesEventId: null,
      },
    });
    expect(details[2]).toMatchObject({
      request: { matchedChildId: "Kind", resolvedChildId: "child-mia" },
    });
    expect(details[3]).toMatchObject({
      format: "pdf",
      entryCount: 7,
      schulbegleiterUserIds: ["Schulbegleiter", "Schulbegleiter"],
      files: [{ sha256: "abc", sizeBytes: 1 }],
    });
  });
});

describe("DataSubjectExportFacade: ZIP", () => {
  beforeEach(() => {
    // The export is made "now": the time the fixtures were written for.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(GENERATED_AT);
    vi.mocked(services.insertExportAuditRecord).mockReset();
    vi.mocked(services.downloadSignatureFiles).mockReset();
    vi.mocked(services.downloadSignatureFiles).mockImplementation(
      async (keys: string[]) => ({
        files: new Map(keys.map((key) => [key, Buffer.from(`png:${key}`)])),
        missing: [],
      }),
    );
  });

  it("packs LIESMICH.txt, data.json and the person's own signatures", async () => {
    const result = await DataSubjectExportFacade.exportPerson(
      OWNER,
      personSource(),
    );
    expect(result.file.mimeType).toBe("application/zip");
    expect(result.file.filename).toMatch(
      /^Datenauskunft_Sam_Beispiel_\d{4}-\d{2}-\d{2}\.zip$/,
    );

    const zip = unzipSync(Buffer.from(result.file.base64, "base64"));
    expect(Object.keys(zip).sort()).toEqual([
      "LIESMICH.txt",
      "data.json",
      "signaturen/batch-1.png",
      "signaturen/confirm-2.png",
      "signaturen/req-3.png",
    ]);
    // Only the person's own signatures were fetched, never the supervisor's.
    const [requested] = vi.mocked(services.downloadSignatureFiles).mock
      .calls[0];
    expect(requested).not.toContain(SUPERVISOR_SIGNATURE);
    expect(strFromU8(zip["signaturen/batch-1.png"])).toBe(
      `png:${ENTRY_SIGNATURE}`,
    );

    const data = JSON.parse(strFromU8(zip["data.json"]));
    expect(data.datenauskunft).toMatchObject({
      format: "datenauskunft",
      version: 2,
      art: "person",
    });
    const readme = strFromU8(zip["LIESMICH.txt"]);
    expect(readme).toContain("Daten anderer Personen");
    expect(readme).toContain("ihre Unterschrift nicht");
    // The fields of a removed signature are explained, and images no row
    // points at any more are named as not included.
    expect(readme).toContain('"entfernteUnterschriftDatei"');
    const notIncluded = readme.slice(readme.indexOf("Nicht enthalten"));
    expect(notIncluded).toContain("Unterschriftsbilder, auf die kein Eintrag");
    // Old signatures on entries moved away are explained, those without a
    // restore record are named as not included, and so are notes the
    // person did not write.
    expect(readme).toContain("entfernteUnterschriftenUebertragenerEintraege");
    expect(notIncluded).toContain(
      "Bilder von beim Wiederherstellen entfernten Unterschriften",
    );
    expect(readme).toContain("Nicht jede Notiz stammt von der Person selbst.");
    // A role in the audit records comes with its name.
    expect(readme).toContain('("rolleBezeichnung", z. B. "Hauptadmin")');
    // Another person in a record's details is named as data.json names them.
    expect(readme).toContain('("Schulbegleiter" bzw. "Kind")');
    expect(readme).not.toContain('"Schulbegleitung"');
  });

  it("records the export with subject, counts and the SHA-256 of the ZIP, no content", async () => {
    const result = await DataSubjectExportFacade.exportPerson(
      OWNER,
      personSource(),
    );
    const bytes = Buffer.from(result.file.base64, "base64");
    expect(services.insertExportAuditRecord).toHaveBeenCalledTimes(1);
    const [entry] = vi.mocked(services.insertExportAuditRecord).mock.calls[0];
    expect(entry).toEqual({
      actor: OWNER,
      action: "DATA_SUBJECT_EXPORT_GENERATED",
      objectType: "User",
      objectId: USER_ID,
      subjectUserId: USER_ID,
      details: {
        subject: "person",
        profileId: PROFILE_ID,
        formatVersion: 2,
        counts: {
          activeSessions: 1,
          expiredSessions: 1,
          invitations: 1,
          consentEvents: 1,
          entries: 3,
          deletedEntries: 1,
          monthlyReports: 1,
          requests: 1,
          assignments: 2,
          assignmentDays: 1,
          vertretungen: 1,
          replacedInVertretungen: 1,
          workshopAttendances: 1,
          removedSignaturesOfMovedEntries: 0,
          auditRecords: 3,
          signatureFiles: 3,
          missingSignatureFiles: 0,
        },
        file: {
          sha256: createHash("sha256").update(bytes).digest("hex"),
          sizeBytes: bytes.length,
        },
      },
    });
    const text = JSON.stringify(entry);
    expect(text).not.toContain("Sam Beispiel");
    expect(text).not.toContain("Ruhiger Tag");
  });

  it("marks signatures that could not be loaded instead of failing", async () => {
    vi.mocked(services.downloadSignatureFiles).mockImplementation(
      async (keys: string[]) => ({
        files: new Map(
          keys
            .filter((key) => key !== CONFIRM_SIGNATURE)
            .map((key) => [key, Buffer.from("png")]),
        ),
        missing: [CONFIRM_SIGNATURE],
      }),
    );
    const result = await DataSubjectExportFacade.exportPerson(
      OWNER,
      personSource(),
    );
    expect(result.missingSignatures).toBe(1);
    const zip = unzipSync(Buffer.from(result.file.base64, "base64"));
    expect(Object.keys(zip)).not.toContain("signaturen/confirm-2.png");
    const data = JSON.parse(strFromU8(zip["data.json"]));
    expect(data.eintraege[1]).toMatchObject({
      unterschrieben: true,
      unterschriftDatei: null,
    });
    expect(data.uebersicht.fehlendeUnterschriftDateien).toBe(1);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["winter", "2026-12-17T23:30:00.000Z", "2026-12-18"],
    ["summer", "2026-07-01T22:30:00.000Z", "2026-07-02"],
  ])(
    "dates the file name with the day in Germany, also just after midnight in %s",
    async (_, now, day) => {
      vi.setSystemTime(new Date(now));

      const person = await DataSubjectExportFacade.exportPerson(
        OWNER,
        personSource(),
      );
      const child = await DataSubjectExportFacade.exportChild(
        OWNER,
        childSource(),
      );

      expect(person.file.filename).toBe(
        `Datenauskunft_Sam_Beispiel_${day}.zip`,
      );
      expect(child.file.filename).toBe(
        `Datenauskunft_Kind_Mia_Muster_${day}.zip`,
      );
    },
  );

  it("packs a child's export without any signature image", async () => {
    const result = await DataSubjectExportFacade.exportChild(
      OWNER,
      childSource(),
    );
    const zip = unzipSync(Buffer.from(result.file.base64, "base64"));
    expect(Object.keys(zip).sort()).toEqual(["LIESMICH.txt", "data.json"]);
    expect(result.file.filename).toMatch(
      /^Datenauskunft_Kind_Mia_Muster_\d{4}-\d{2}-\d{2}\.zip$/,
    );
    // Another person in a record's details is named as data.json names them.
    const readme = strFromU8(zip["LIESMICH.txt"]);
    expect(readme).toContain('"Schulbegleiter" statt ihrer Kennung');
    expect(readme).not.toContain('"Schulbegleitung"');
    expect(services.downloadSignatureFiles).not.toHaveBeenCalled();
    const [entry] = vi.mocked(services.insertExportAuditRecord).mock.calls[0];
    expect(entry).toMatchObject({
      action: "DATA_SUBJECT_EXPORT_GENERATED",
      objectType: "Child",
      objectId: "child-mia",
      childId: "child-mia",
      details: { subject: "child", counts: { entries: 1, absences: 1 } },
    });
  });
});

describe("exportedAuditDetails", () => {
  const own = { userId: USER_ID, profileId: PROFILE_ID, childId: null };

  it("keeps only the fields listed for the action", () => {
    expect(
      exportedAuditDetails(
        "MONTHLY_REPORT_SUBMITTED",
        { year: 2026, month: 11, supervisorName: "Frau Lehrerin" },
        own,
      ),
    ).toEqual({ year: 2026, month: 11 });
    expect(
      exportedAuditDetails(
        "ENTRY_DELETED",
        {
          entry: { date: "2026-11-02", note: "Freitext", userId: USER_ID },
          mode: "soft",
          somethingNew: OTHER_SB_ID,
        },
        own,
      ),
    ).toEqual({ entry: { date: "2026-11-02", userId: USER_ID }, mode: "soft" });
  });

  it("leaves out an object where a plain value is expected, and anything but numbers in counts", () => {
    expect(
      exportedAuditDetails(
        "DATA_SUBJECT_EXPORT_GENERATED",
        {
          subject: { userId: OTHER_SB_ID },
          profileId: PROFILE_ID,
          counts: { entries: 3, who: OTHER_SB_ID },
          file: { sha256: "abc", sizeBytes: 1, name: "x" },
        },
        own,
      ),
    ).toEqual({
      profileId: PROFILE_ID,
      counts: { entries: 3 },
      file: { sha256: "abc", sizeBytes: 1 },
    });
  });

  it("keeps an empty ID empty, and leaves out a field that should be an object but is not", () => {
    expect(
      exportedAuditDetails(
        "ENTRY_CREATED",
        { entry: { childId: null, poolId: "pool-1", userId: USER_ID } },
        own,
      ),
    ).toEqual({ entry: { childId: null, poolId: "pool-1", userId: USER_ID } });
    expect(
      exportedAuditDetails("ENTRY_CREATED", { entry: OTHER_SB_ID }, own),
    ).toEqual({});
  });

  it("gives an unknown action no details, and keeps a missing one as null", () => {
    expect(
      exportedAuditDetails("SOMETHING_NEW", { userId: OTHER_SB_ID }, own),
    ).toEqual({});
    expect(exportedAuditDetails("ENTRY_CREATED", null, own)).toBeNull();
  });

  it("has a rule for every action of the audit log, and none for an action it does not know", () => {
    // A new action must be a conscious decision: which of its fields may the
    // data subject see? Without a rule its details would silently stay out.
    expect(
      AUDIT_ACTIONS.filter((action) => !Object.hasOwn(DETAIL_RULES, action)),
    ).toEqual([]);
    const known = new Set<string>(AUDIT_ACTIONS);
    expect(Object.keys(DETAIL_RULES).filter((a) => !known.has(a))).toEqual([]);
  });

  it("shows that a restore removed the signature and kept its image, without a storage key", () => {
    const entry = { date: "2026-11-02", signed: false, userId: USER_ID };
    expect(
      exportedAuditDetails(
        "ENTRY_RESTORED",
        {
          entry,
          signatureRemoved: true,
          signatureImageKept: true,
          // Never written by the app; must stay out if it ever is.
          signatureKey: ENTRY_SIGNATURE,
          previousSignatureKey: CONFIRM_SIGNATURE,
        },
        own,
      ),
    ).toEqual({ entry, signatureRemoved: true, signatureImageKept: true });
  });

  it("shows a correction taken back, with the correction that went", () => {
    const entry = { date: "2026-11-02", signed: true, userId: USER_ID };
    expect(
      exportedAuditDetails(
        "ENTRY_RESTORED",
        {
          entry,
          signatureRemoved: false,
          reason: "correction-taken-back",
          correctionEventId: "evt-9",
        },
        own,
      ),
    ).toEqual({
      entry,
      signatureRemoved: false,
      reason: "correction-taken-back",
      correctionEventId: "evt-9",
    });
    expect(
      exportedAuditDetails(
        "ENTRY_DELETED",
        {
          entry: { ...entry, signed: false },
          mode: "soft",
          reason: "correction-taken-back",
          originalEventId: "evt-1",
        },
        own,
      ),
    ).toEqual({
      entry: { ...entry, signed: false },
      mode: "soft",
      reason: "correction-taken-back",
      originalEventId: "evt-1",
    });
  });

  it("shows why signature files were deleted, with counts and no storage key", () => {
    expect(
      exportedAuditDetails(
        "SIGNATURE_FILES_DELETED",
        {
          reason: "replaced-on-restore",
          deleted: 1,
          failed: 0,
          keys: [ENTRY_SIGNATURE],
        },
        own,
      ),
    ).toEqual({ reason: "replaced-on-restore", deleted: 1, failed: 0 });
  });

  it("gives an action without details none, also if a field turns up", () => {
    expect(
      exportedAuditDetails("TWO_FACTOR_UNLOCKED", { userId: OTHER_SB_ID }, own),
    ).toEqual({});
    expect(exportedAuditDetails("SIGN_OUT", null, own)).toBeNull();
  });

  // A role keeps its code, and the name the app shows goes beside it, in the
  // field's name with "Bezeichnung" appended.
  it.each([
    [
      "INVITATION_ACCEPTED",
      { role: "SCHOOL_ASSISTANT" },
      { role: "SCHOOL_ASSISTANT", roleBezeichnung: "Schulbegleiter" },
    ],
    [
      "USER_INVITED",
      { role: "OWNER", replacesEarlier: false },
      { role: "OWNER", roleBezeichnung: "Hauptadmin", replacesEarlier: false },
    ],
    [
      "INVITATION_RESENT",
      { role: "ADMIN", replacesEarlier: true },
      { role: "ADMIN", roleBezeichnung: "Admin", replacesEarlier: true },
    ],
    [
      "INVITATION_CANCELLED",
      { role: "OWNER" },
      { role: "OWNER", roleBezeichnung: "Hauptadmin" },
    ],
    [
      "USER_REMOVED",
      { role: "ADMIN" },
      { role: "ADMIN", roleBezeichnung: "Admin" },
    ],
    [
      "TWO_FACTOR_RESET",
      { targetRole: "OWNER", wasEnabled: true, removedEnrollments: 1 },
      {
        targetRole: "OWNER",
        targetRoleBezeichnung: "Hauptadmin",
        wasEnabled: true,
        removedEnrollments: 1,
      },
    ],
    [
      "USER_ROLE_CHANGED",
      { from: "ADMIN", to: "OWNER" },
      {
        from: "ADMIN",
        fromBezeichnung: "Admin",
        to: "OWNER",
        toBezeichnung: "Hauptadmin",
      },
    ],
  ])(
    "names the role in %s's details beside its code",
    (action, details, expected) => {
      expect(exportedAuditDetails(action, details, own)).toEqual(expected);
    },
  );

  it("keeps an empty role empty, shows a code it does not know as it is, leaves out a role that is no plain value, and takes no name from the record", () => {
    expect(
      exportedAuditDetails("INVITATION_ACCEPTED", { role: null }, own),
    ).toEqual({ role: null, roleBezeichnung: null });
    expect(
      exportedAuditDetails("USER_REMOVED", { role: "FORMER_ROLE" }, own),
    ).toEqual({ role: "FORMER_ROLE", roleBezeichnung: "FORMER_ROLE" });
    expect(
      exportedAuditDetails("USER_REMOVED", { role: { code: "ADMIN" } }, own),
    ).toEqual({});
    expect(
      exportedAuditDetails(
        "USER_REMOVED",
        { role: "ADMIN", roleBezeichnung: "Chefin" },
        own,
      ),
    ).toEqual({ role: "ADMIN", roleBezeichnung: "Admin" });
    // A rule applies to each element of a list; so does the name.
    expect(
      exportedAuditDetails(
        "USER_ROLE_CHANGED",
        { from: ["ADMIN", null, { code: "OWNER" }], to: "OWNER" },
        own,
      ),
    ).toEqual({
      from: ["ADMIN", null],
      fromBezeichnung: ["Admin", null],
      to: "OWNER",
      toBezeichnung: "Hauptadmin",
    });
  });

  it("replaces another profile's ID with the role", () => {
    expect(
      exportedAuditDetails(
        "DATA_SUBJECT_EXPORT_GENERATED",
        { profileId: "profile-other" },
        own,
      ),
    ).toEqual({ profileId: "Schulbegleiter" });
  });

  it("calls another Schulbegleiter by the same word it shows as the role's name", () => {
    // One word for one role: the name beside the code SCHOOL_ASSISTANT and
    // what stands in for another Schulbegleiter's user or profile ID.
    const roleName = exportedAuditDetails(
      "USER_INVITED",
      { role: "SCHOOL_ASSISTANT" },
      own,
    )?.roleBezeichnung;
    expect(roleName).toBe("Schulbegleiter");
    expect(
      exportedAuditDetails(
        "ENTRY_CREATED",
        { entry: { userId: OTHER_SB_ID } },
        own,
      ),
    ).toEqual({ entry: { userId: roleName } });
    expect(
      exportedAuditDetails(
        "DATA_SUBJECT_EXPORT_GENERATED",
        { profileId: "profile-other" },
        own,
      ),
    ).toEqual({ profileId: roleName });
  });

  it("shows an admin's change of a sick-day note with its date and whether there was and is a note, never a note", () => {
    const details = {
      date: "2026-11-02",
      hadNote: true,
      hasNote: false,
      changedWithoutContent: ["note"],
    };
    expect(
      exportedAuditDetails(
        "CHILD_ABSENCE_NOTE_UPDATED",
        // Never written by the app; must stay out if it ever is.
        { ...details, note: "Fieber" },
        { userId: null, profileId: null, childId: "child-1" },
      ),
    ).toEqual(details);
  });
});

describe("personAuditRecords: details in an unexpected shape", () => {
  const subject = { userId: USER_ID, profileId: PROFILE_ID };
  // A record the person made themselves, and one an admin made about others.
  const own = (details: unknown) =>
    audit({
      action: "ENTRY_CREATED",
      actorUserId: USER_ID,
      actorRole: "SCHOOL_ASSISTANT",
      objectType: "Event",
      ipAddress: "203.0.113.7",
      details: details as AuditRecordSource["details"],
    });

  it.each([
    ["no details", null],
    ["a list", [USER_ID]],
    ["a text", USER_ID],
    ["the IDs as a text instead of a list", { schulbegleiterUserIds: USER_ID }],
  ])(
    "does not read a record with %s as an export that contained the person",
    (_, details) => {
      const [record] = personAuditRecords([own(details)], subject);

      expect(record.bezug).toEqual({
        selbstHandelnd: true,
        selbstBetroffen: false,
        inExportEnthalten: false,
      });
      expect(record).not.toHaveProperty("details");
      expect(record).toMatchObject({ ipAdresse: "203.0.113.7" });
    },
  );

  it("finds the person among the IDs of an export even when other values are mixed in", () => {
    const [record] = personAuditRecords(
      [
        audit({
          action: "COST_BEARER_EXPORT_GENERATED",
          actorUserId: ADMIN_ID,
          actorRole: "ADMIN",
          objectType: "Child",
          objectId: "child-mia",
          ipAddress: "198.51.100.9",
          details: {
            schulbegleiterUserIds: [42, null, OTHER_SB_ID, USER_ID],
            format: "csv",
            from: "2026-10",
          },
        }),
      ],
      subject,
    );

    expect(record.bezug.inExportEnthalten).toBe(true);
    expect(record).toMatchObject({
      details: { format: "csv", from: "2026-10" },
    });
    // The admin's address and the other Schulbegleiter stay out.
    expect(record).not.toHaveProperty("ipAdresse");
    expect(JSON.stringify(record)).not.toContain(OTHER_SB_ID);
  });
});

describe("DataSubjectExportFacade.exportPerson without a person", () => {
  beforeEach(() => {
    vi.mocked(services.insertExportAuditRecord).mockReset();
    vi.mocked(services.downloadSignatureFiles).mockReset();
  });

  it("refuses with a message, and neither loads signatures nor writes an audit record", async () => {
    const source = { ...personSource(), account: null, profile: null };

    await expect(
      DataSubjectExportFacade.exportPerson(OWNER, source),
    ).rejects.toThrow("Person nicht gefunden.");
    expect(services.downloadSignatureFiles).not.toHaveBeenCalled();
    expect(services.insertExportAuditRecord).not.toHaveBeenCalled();
  });
});
