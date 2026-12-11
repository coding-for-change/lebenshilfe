import { createHash } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
}));

import {
  assembleChildExport,
  assemblePersonExport,
  personSignatureKeys,
  signaturePaths,
} from "./assemble";
import { DataSubjectExportFacade } from "./facade";
import type {
  AuditRecordSource,
  ChildExportSource,
  PersonExportSource,
} from "./schemas";
import * as services from "./services";

const USER_ID = "user-sb";
const PROFILE_ID = "profile-sb";
const ADMIN_ID = "user-admin";
const OWNER = { userId: "user-owner", role: "OWNER" };
const GENERATED_AT = new Date("2026-12-11T09:00:00.000Z");

// Values that must never reach the export. The sources below carry them the
// way a careless query would (extra fields), to prove the assembly copies
// fields by name.
const SESSION_TOKEN = "SESSION-TOKEN-must-not-leak";
const PASSWORD_HASH = "scrypt$PASSWORD-HASH-must-not-leak";
const TOTP_SECRET = "TOTP-SECRET-must-not-leak";
const BACKUP_CODES = "BACKUP-CODES-must-not-leak";
const SUPERVISOR_SIGNATURE = "signatures/monthly/user-sb/2026-10.png";
const ENTRY_SIGNATURE = "signatures/events/user-sb/batch-1.png";
const CONFIRM_SIGNATURE = "signatures/events/user-sb/confirm-2.png";
const REQUEST_SIGNATURE = "signatures/vertretung-requests/req-3.png";
const OTHER_SB_SIGNATURE = "signatures/events/user-other/batch-9.png";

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
    banned: false,
    banReason: null,
    banExpires: null,
    createdAt: t("2026-01-05T10:00:00.000Z"),
    updatedAt: t("2026-11-01T10:00:00.000Z"),
    // Not part of AccountSource: must be ignored.
    accounts: [{ providerId: "credential", password: PASSWORD_HASH }],
    twoFactors: [{ secret: TOTP_SECRET, backupCodes: BACKUP_CODES }],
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
      assignments: [
        {
          weekday: 0,
          startTime: "08:00",
          endTime: "12:00",
          tandem: false,
          createdAt: t("2026-01-10T10:00:00.000Z"),
          child: { firstName: "Mia", lastName: "Muster" },
        },
      ],
      substituteVertretungen: [
        {
          date: d("2026-11-03"),
          startTime: "08:00",
          endTime: "11:00",
          createdAt: t("2026-11-02T10:00:00.000Z"),
          child: { firstName: "Leo", lastName: "Lustig" },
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
      // An admin corrected their entry.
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
          changes: { endTime: { from: "12:00", to: "12:30" } },
          changedWithoutContent: [],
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
      schedules: [
        {
          weekday: 0,
          startTime: "08:00",
          endTime: "12:00",
          createdAt: t("2026-01-01T10:00:00.000Z"),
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
      assignments: [
        {
          weekday: 0,
          startTime: "08:00",
          endTime: "12:00",
          tandem: false,
          createdAt: t("2026-01-10T10:00:00.000Z"),
          profile: { name: "Sam Beispiel" },
        },
      ],
      vertretungen: [
        {
          date: d("2026-11-03"),
          startTime: "08:00",
          endTime: "11:00",
          createdAt: t("2026-11-02T10:00:00.000Z"),
          substituteProfile: { name: "Kim Vertretung" },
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
        details: { changes: {}, changedWithoutContent: ["note"] },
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
      PASSWORD_HASH,
      TOTP_SECRET,
      BACKUP_CODES,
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
        beginn: "08:00",
        ende: "12:00",
        tandem: false,
        angelegtAm: "2026-01-10T10:00:00.000Z",
      },
    ]);
    expect(data.vertretungen[0]).toMatchObject({
      kind: "Leo Lustig",
      datum: "2026-11-03",
    });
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
      handelndePerson: { selbst: false, rolle: "ADMIN" },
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
      handelndePerson: { selbst: true, rolle: "ADMIN" },
      objektTyp: "Event",
      ipAdresse: null,
      browser: null,
    });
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
    expect(data.stundenplan[0]).toMatchObject({ wochentag: "Montag" });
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
    expect(data.zuweisungen[0].schulbegleiter).toBe("Sam Beispiel");
    expect(data.vertretungen[0].schulbegleiter).toBe("Kim Vertretung");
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
      handelndePerson: { rolle: "ADMIN" },
    });
  });
});

describe("DataSubjectExportFacade: ZIP", () => {
  beforeEach(() => {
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
      version: 1,
      art: "person",
    });
    const readme = strFromU8(zip["LIESMICH.txt"]);
    expect(readme).toContain("Daten anderer Personen");
    expect(readme).toContain("ihre Unterschrift nicht");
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
        formatVersion: 1,
        counts: {
          activeSessions: 1,
          consentEvents: 1,
          entries: 3,
          deletedEntries: 1,
          monthlyReports: 1,
          requests: 1,
          assignments: 1,
          vertretungen: 1,
          workshopAttendances: 1,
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
