import { z } from "zod";

// Data-subject export (Art. 15 and 20 DSGVO): a machine-readable copy of the
// data the app holds about one person or one child, as a ZIP file.

/** A person by Schulbegleiter profile, or by account (admins, Hauptadmins). */
export const PersonExportRequestSchema = z.union([
  z.strictObject({ profileId: z.string().min(1, "Keine Person ausgewählt.") }),
  z.strictObject({ userId: z.string().min(1, "Keine Person ausgewählt.") }),
]);
export type PersonExportRequest = z.infer<typeof PersonExportRequestSchema>;

export const ChildExportRequestSchema = z.strictObject({
  childId: z.string().min(1, "Kein Kind ausgewählt."),
});
export type ChildExportRequest = z.infer<typeof ChildExportRequestSchema>;

/** The ZIP as the client downloads it. */
export type DataExportFile = {
  filename: string;
  mimeType: string;
  base64: string;
};

export type DataExportResult = {
  file: DataExportFile;
  /** Signature images that are referenced but could not be loaded. */
  missingSignatures: number;
};

// ----- What the export is built from ---------------------------------------
// The use case reads these from the features' facades. Each feature selects
// the fields by name, so no secret (password hash, 2FA secret, session token)
// is ever read; the assembly in ./assemble.ts copies fields by name as well.

type Name = { firstName: string; lastName: string };

export type AccountSource = {
  id: string;
  name: string;
  email: string;
  role: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  /** When the person confirmed that they saved their 2FA backup codes. */
  twoFactorBackupCodesConfirmedAt: Date | null;
  banned: boolean | null;
  banReason: string | null;
  banExpires: Date | null;
  createdAt: Date;
  updatedAt: Date;
  /** Every stored session, the expired ones included. */
  sessions: {
    createdAt: Date;
    updatedAt: Date;
    expiresAt: Date;
    ipAddress: string | null;
    userAgent: string | null;
  }[];
  /** Sign-in methods (e.g. "credential" for email and password). */
  accounts: { providerId: string; createdAt: Date; updatedAt: Date }[];
  /** 2FA enrolments: their state only, never the secret or backup codes. */
  twoFactors: {
    verified: boolean;
    failedVerificationCount: number;
    lockedUntil: Date | null;
  }[];
};

export type InvitationSource = {
  email: string;
  /** The name the admin entered (Admin and Hauptadmin invitations). */
  name: string | null;
  role: string;
  createdAt: Date;
  expiresAt: Date;
  isUsed: boolean;
};

export type ProfileSource = {
  id: string;
  userId: string | null;
  name: string;
  email: string;
  status: string;
  leosOne: boolean;
  outlook: boolean;
  weeklyHours: number | null;
  zvNeuNachBescheid: boolean;
  zvNeuNote: string | null;
  introductionDay: Date | null;
  createdAt: Date;
  updatedAt: Date;
  pool: { name: string } | null;
  attendances: { attendedOn: Date; workshop: { name: string } }[];
  /** Zuweisung versions ("gültig ab") with their windows. */
  assignmentPlans: (AssignmentPlanSource & { child: Name })[];
  /** Dates whose Zuweisung differs from the version ("Nur dieser Tag"). */
  assignmentDays: (DayChangeSource & { child: Name })[];
  /** Vertretungen the person covered, and whom they replaced. */
  substituteVertretungen: (VertretungSource & {
    child: Name;
    replacedProfile: { name: string };
  })[];
  /** Vertretungen in which someone else replaced the person. */
  replacedVertretungen: (VertretungSource & {
    child: Name;
    substituteProfile: { name: string };
  })[];
};

/** When a Vertretung was; no times = all of the replaced person's time. */
type VertretungSource = {
  date: Date;
  startTime: string | null;
  endTime: string | null;
  createdAt: Date;
};

/** A weekly version of a Zuweisung and its blocks (no times = whole day). */
export type AssignmentPlanSource = {
  weekday: number;
  validFrom: Date;
  createdAt: Date;
  blocks: {
    startTime: string | null;
    endTime: string | null;
    createdAt: Date;
  }[];
};

/** A date with times of its own (no blocks = none that day). */
export type DayChangeSource = {
  date: Date;
  createdAt: Date;
  updatedAt: Date;
  /** No times = the whole Stundenplan (Zuweisung). */
  blocks: { startTime: string | null; endTime: string | null }[];
};

export type ConsentEventSource = {
  type: string;
  granted: boolean;
  createdAt: Date;
};

export type PersonEntrySource = {
  id: string;
  type: string;
  date: Date;
  startTime: string | null;
  endTime: string | null;
  note: string | null;
  signatureKey: string | null;
  /** The signature an admin's restore took off the entry; its image is kept. */
  previousSignatureKey: string | null;
  deleted: boolean;
  replacesEventId: string | null;
  createdAt: Date;
  updatedAt: Date;
  child: Name | null;
  pool: { name: string } | null;
};

export type MonthlyReportSource = {
  year: number;
  month: number;
  supervisorName: string;
  createdAt: Date;
};

export type PersonRequestSource = {
  id: string;
  kind: string;
  childNameText: string;
  date: Date;
  startTime: string;
  endTime: string;
  note: string | null;
  status: string;
  signatureKey: string;
  createdAt: Date;
  resolvedAt: Date | null;
  resolvedChild: Name | null;
};

export type AuditRecordSource = {
  id: bigint;
  createdAt: Date;
  actorUserId: string | null;
  actorRole: string | null;
  action: string;
  objectType: string | null;
  objectId: string | null;
  childId: string | null;
  subjectUserId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  details: unknown;
};

export type PersonExportSource = {
  account: AccountSource | null;
  profile: ProfileSource | null;
  consentEvents: ConsentEventSource[];
  entries: PersonEntrySource[];
  monthlyReports: MonthlyReportSource[];
  requests: PersonRequestSource[];
  /** Invitations sent to the person's email addresses. */
  invitations: InvitationSource[];
  auditRecords: AuditRecordSource[];
  /**
   * Signature images the person drew that an admin's restore took off an
   * entry (`previousSignatureKey`), also of entries since moved to someone
   * else; see entriesWithOwnRemovedSignature.
   */
  removedSignatures: RemovedSignatureSource[];
};

export type RemovedSignatureSource = { eventId: string; key: string };

export type ChildSource = Name & {
  id: string;
  leosOne: boolean;
  bescheid: string | null;
  sbIb: string | null;
  approvedDirectHours: number | null;
  approvedIndirectHours: number | null;
  vorviertelstunde: boolean;
  nachviertelstunde: boolean;
  ausflugSchullandheim: boolean;
  schweigepflichtsentbindung: boolean;
  bemerkung: string | null;
  createdAt: Date;
  updatedAt: Date;
  school: { name: string } | null;
  kostentraeger: { name: string } | null;
  pool: { name: string } | null;
  /** Stundenplan versions per weekday ("gültig ab") with their blocks. */
  schedulePlans: {
    weekday: number;
    validFrom: Date;
    createdAt: Date;
    blocks: { startTime: string; endTime: string; createdAt: Date }[];
  }[];
  /** Dates with a Stundenplan of their own. */
  scheduleDays: DayChangeSource[];
  absences: {
    date: Date;
    note: string | null;
    createdAt: Date;
    createdByUser: { name: string } | null;
  }[];
  assignmentPlans: (AssignmentPlanSource & { profile: { name: string } })[];
  assignmentDays: (DayChangeSource & { profile: { name: string } })[];
  vertretungen: (VertretungSource & {
    substituteProfile: { name: string };
    replacedProfile: { name: string };
  })[];
};

export type ChildEntrySource = {
  id: string;
  type: string;
  date: Date;
  startTime: string | null;
  endTime: string | null;
  note: string | null;
  signed: boolean;
  deleted: boolean;
  replacesEventId: string | null;
  createdAt: Date;
  updatedAt: Date;
  user: { name: string };
  pool: { name: string } | null;
};

export type ChildRequestSource = {
  id: string;
  kind: string;
  childNameText: string;
  date: Date;
  startTime: string;
  endTime: string;
  note: string | null;
  status: string;
  createdAt: Date;
  resolvedAt: Date | null;
  substituteUser: { name: string };
};

export type ChildExportSource = {
  child: ChildSource;
  entries: ChildEntrySource[];
  requests: ChildRequestSource[];
  auditRecords: AuditRecordSource[];
};
