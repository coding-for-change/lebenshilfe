import "server-only";

import type {
  Event,
  PendingVertretungRequest,
  Prisma,
} from "@/generated/prisma";

/**
 * Audit log (issue #81): who signed in, and who created, changed, deleted,
 * confirmed or exported which record, and when.
 *
 * Rules every caller follows:
 * - Write the record with the transaction client of the change it records
 *   (`recordAudit(tx, …)`), so the change and its record commit or fail
 *   together. Sign-in events have no change of ours to share a transaction
 *   with and are written right after Better Auth's own write.
 * - Never write free text into `details`: notes are recorded only as
 *   "changed" or "present" (`hasNote`), never with their content, and typed
 *   child names not at all. Structured fields (dates, times, child, person,
 *   entry type, counts) are stored with their values.
 * - That includes health data: the record of a sick day stores its type
 *   ("SICK") and date, so it shows that the person was ill on that day.
 *   Sign-in records also store the full IP address and the browser's user
 *   agent (in their own columns, not in `details`).
 * - How long records are kept is not decided yet: there is no deletion period,
 *   also not after the person is deleted. That is open in issue #75.
 * - The app only inserts here. There is no update or delete of audit records,
 *   and the table has no foreign keys, so records survive the deletion of the
 *   acting user and of the records they point to.
 * - A new action, or a new field in `details`, also gets a rule in the
 *   data-subject export (`DETAIL_RULES` in
 *   src/features/data-subject-export/assemble.ts): which of its fields the
 *   person may see, and which hold someone else's ID. Until then the export
 *   leaves the field out. A field that holds a role code is listed as
 *   "rolle", not "value", so the export names the role beside the code. A
 *   unit test checks that every action has a rule; it cannot check the
 *   fields.
 *
 * The actor comes from the session in the Server Action (requireAuth /
 * requireAdmin) and is passed down through the facade to the service, so the
 * facades stay free of session context (AGENTS.md).
 */

/** The acting user and their role at the time of the action. */
export type AuditActor = { userId: string; role: string | null };

/** The actor for a session user as returned by requireAuth/requireAdmin. */
export function auditActor(user: {
  id: string;
  role?: string | null;
}): AuditActor {
  return { userId: user.id, role: user.role ?? null };
}

export const AUDIT_ACTIONS = [
  // Sign-in
  "SIGN_IN_SUCCEEDED",
  "SIGN_IN_FAILED",
  "SIGN_IN_SECOND_FACTOR_REQUIRED",
  "SIGN_OUT",
  "PASSWORD_RESET_REQUESTED",
  "PASSWORD_RESET_COMPLETED",
  "TWO_FACTOR_ENABLED",
  "TWO_FACTOR_DISABLED",
  "TWO_FACTOR_RESET",
  "TWO_FACTOR_UNLOCKED",
  // The user confirmed in the 2FA set-up that they saved their backup codes,
  // which finishes the set-up (decided 2026-12-23). Never the codes.
  "TWO_FACTOR_BACKUP_CODES_CONFIRMED",
  "INVITATION_ACCEPTED",
  // Entries
  "ENTRY_CREATED",
  "ENTRY_UPDATED",
  "ENTRY_DELETED",
  "ENTRY_RESTORED",
  "ENTRY_SIGNED",
  // An admin confirmed an entry saved by a typed name that another child has
  // too ("Gleicher Name" in Handlungsbedarf, decided 2026-12-23). No longer
  // written since 2026-12-24, when the entry form began to ask the
  // Schulbegleiter instead; kept so that old records still read and export.
  "ENTRY_SHARED_NAME_CHECKED",
  "VERTRETUNG_REQUEST_CREATED",
  "VERTRETUNG_REQUEST_RESOLVED",
  "VERTRETUNG_REQUEST_REJECTED",
  "VERTRETUNG_REQUEST_WITHDRAWN",
  // An admin confirmed a request whose typed name was matched to a child on
  // submission (decided 2026-12-23).
  "VERTRETUNG_REQUEST_CHECKED",
  // An admin took such a match back before confirming it: chose another
  // child, declined the request, or deleted its entry (decided 2026-12-23).
  // The request is open again, without a child.
  "VERTRETUNG_REQUEST_UNMATCHED",
  "INDIRECT_REQUEST_CREATED",
  "INDIRECT_REQUEST_RESOLVED",
  "INDIRECT_REQUEST_REJECTED",
  "INDIRECT_REQUEST_WITHDRAWN",
  "INDIRECT_REQUEST_CHECKED",
  "INDIRECT_REQUEST_UNMATCHED",
  "MONTHLY_REPORT_SUBMITTED",
  // Exports
  "COST_BEARER_EXPORT_GENERATED",
  "POOL_EXPORT_GENERATED",
  // Data-subject access export (Art. 15/20 DSGVO): subject, counts and the
  // checksum of the ZIP, never its content.
  "DATA_SUBJECT_EXPORT_GENERATED",
  // Users
  "USER_INVITED",
  "INVITATION_RESENT",
  "INVITATION_CANCELLED",
  "USER_ROLE_CHANGED",
  "USER_REMOVED",
  "SCHOOL_ASSISTANT_DELETED",
  "SIGNATURE_FILES_DELETED",
  // Holiday plans and their holidays: they decide on which days direct work
  // can be recorded and billed (#424). Dates with their values; the names
  // only as present or changed (free text, see the rules above).
  "HOLIDAY_PLAN_CREATED",
  "HOLIDAY_PLAN_UPDATED",
  "HOLIDAY_PLAN_DELETED",
  "HOLIDAY_CREATED",
  "HOLIDAY_UPDATED",
  "HOLIDAY_DELETED",
  // A school's holiday plan assigned, switched or removed (decided
  // 2026-12-21): the plan's IDs before and after, never its name.
  "SCHOOL_HOLIDAY_PLAN_CHANGED",
  // An admin changed the note of a child's sick day (decided 2026-12-21):
  // its date, and the note only as changed and present, never its text
  // (health data, see the rules above).
  "CHILD_ABSENCE_NOTE_UPDATED",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export type AuditObjectType =
  | "Event"
  | "MonthlyReport"
  | "PendingVertretungRequest"
  | "User"
  | "Invitation"
  | "SchoolAssistantProfile"
  | "Session"
  | "Child"
  | "Pool"
  | "HolidayPlan"
  | "HolidayPlanEntry"
  | "School"
  | "ChildAbsence";

export type AuditDetails = Prisma.InputJsonObject;

export type AuditEntry = {
  actor: AuditActor | null;
  action: AuditAction;
  objectType?: AuditObjectType | null;
  objectId?: string | null;
  /** The child the record is about, for filtering the log by child. */
  childId?: string | null;
  /** The person whose data the record is about (e.g. the Schulbegleiter). */
  subjectUserId?: string | null;
  /** Sign-in events only. */
  ipAddress?: string | null;
  userAgent?: string | null;
  details?: AuditDetails;
};

/** The client recordAudit writes with: a transaction client, or prisma. */
export type AuditDb = Pick<Prisma.TransactionClient, "auditLog">;

const MAX_USER_AGENT = 512;
const MAX_IP = 64;

function clip(value: string | null | undefined, max: number): string | null {
  if (!value) return null;
  return value.length > max ? value.slice(0, max) : value;
}

/**
 * The row an entry becomes in the audit log, with IP address and browser
 * clipped to their columns. Sign-in events log it when it cannot be written
 * (src/lib/auth-audit.ts).
 */
export function auditLogRow(entry: AuditEntry, createdAt: Date) {
  return {
    createdAt,
    actorUserId: entry.actor?.userId ?? null,
    actorRole: entry.actor?.role ?? null,
    action: entry.action,
    objectType: entry.objectType ?? null,
    objectId: entry.objectId ?? null,
    childId: entry.childId ?? null,
    subjectUserId: entry.subjectUserId ?? null,
    ipAddress: clip(entry.ipAddress, MAX_IP),
    userAgent: clip(entry.userAgent, MAX_USER_AGENT),
    details: entry.details,
  };
}

/**
 * Writes audit records with the caller's transaction client, so they commit
 * together with the change they describe. Records of one call keep their order.
 */
export async function recordAudit(
  db: AuditDb,
  entries: AuditEntry | AuditEntry[],
): Promise<void> {
  const list = Array.isArray(entries) ? entries : [entries];
  if (list.length === 0) return;
  // Server time in UTC (Prisma stores DateTime as UTC).
  const createdAt = new Date();
  await db.auditLog.createMany({
    data: list.map((entry) => auditLogRow(entry, createdAt)),
  });
}

// ----- Changes -------------------------------------------------------------

type AuditValue = string | number | boolean | null;

export type AuditChanges = {
  /** Structured fields that changed, with their old and new value. */
  changes: { [field: string]: { from: AuditValue; to: AuditValue } };
  /** Free-text or health fields that changed; their content is not recorded. */
  changedWithoutContent: string[];
};

/**
 * Compares two snapshots field by field. Fields listed in `withoutContent`
 * are reported by name only; all others with their old and new value.
 */
export function auditChanges<T extends Record<string, AuditValue>>(
  before: T,
  after: T,
  withoutContent: readonly (keyof T & string)[] = [],
): AuditChanges {
  const hidden = new Set<string>(withoutContent);
  const result: AuditChanges = { changes: {}, changedWithoutContent: [] };
  for (const field of Object.keys(before)) {
    const from = before[field] ?? null;
    const to = after[field] ?? null;
    if (from === to) continue;
    if (hidden.has(field)) result.changedWithoutContent.push(field);
    else result.changes[field] = { from, to };
  }
  return result;
}

// ----- Entries (Event) -----------------------------------------------------

export type AuditedEvent = Pick<
  Event,
  | "id"
  | "type"
  | "date"
  | "startTime"
  | "endTime"
  | "childId"
  | "poolId"
  | "userId"
  | "signatureKey"
  | "note"
  | "replacesEventId"
>;

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Field values of an entry that may be stored in the audit log. */
function entryFields(event: AuditedEvent) {
  return {
    type: event.type as string,
    date: isoDate(event.date),
    startTime: event.startTime,
    endTime: event.endTime,
    childId: event.childId,
    poolId: event.poolId,
    userId: event.userId,
    // Free text: only whether there is one (see the rules above).
    note: event.note ?? null,
  };
}

/** The structured content of an entry; the note only as present or not. */
export function entrySnapshot(event: AuditedEvent): AuditDetails {
  const { note, ...fields } = entryFields(event);
  return {
    ...fields,
    hasNote: Boolean(note && note.trim()),
    signed: event.signatureKey !== null,
    replacesEventId: event.replacesEventId,
  };
}

/** Old → new for an edited entry; a changed note is recorded as changed only. */
export function entryChanges(
  before: AuditedEvent,
  after: AuditedEvent,
): AuditChanges {
  return auditChanges(entryFields(before), entryFields(after), ["note"]);
}

/** An audit record about one entry, with its snapshot in `details.entry`. */
export function entryAudit(
  action: Extract<
    AuditAction,
    | "ENTRY_CREATED"
    | "ENTRY_UPDATED"
    | "ENTRY_DELETED"
    | "ENTRY_RESTORED"
    | "ENTRY_SIGNED"
  >,
  actor: AuditActor | null,
  event: AuditedEvent,
  details: AuditDetails = {},
): AuditEntry {
  return {
    actor,
    action,
    objectType: "Event",
    objectId: event.id,
    childId: event.childId,
    subjectUserId: event.userId,
    details:
      action === "ENTRY_UPDATED"
        ? details
        : { entry: entrySnapshot(event), ...details },
  };
}

// ----- Requests (PendingVertretungRequest) ---------------------------------

/** The fields of a Vertretung or indirect-service request its record holds. */
export type AuditedRequest = Pick<
  PendingVertretungRequest,
  | "id"
  | "kind"
  | "status"
  | "date"
  | "startTime"
  | "endTime"
  | "matchedChildId"
  | "resolvedChildId"
  | "substituteUserId"
  | "note"
>;

/**
 * An audit record about a request, `VERTRETUNG_REQUEST_<step>` or
 * `INDIRECT_REQUEST_<step>` by its kind, with its structured fields in
 * `details.request`. The typed child name and the note are free text and stay
 * out of it (see the rules above).
 */
export function requestAudit(
  step:
    "CREATED" | "RESOLVED" | "REJECTED" | "WITHDRAWN" | "CHECKED" | "UNMATCHED",
  actor: AuditActor,
  request: AuditedRequest,
  details: AuditDetails = {},
): AuditEntry {
  const prefix =
    request.kind === "INDIRECT" ? "INDIRECT_REQUEST" : "VERTRETUNG_REQUEST";
  return {
    actor,
    action: `${prefix}_${step}`,
    objectType: "PendingVertretungRequest",
    objectId: request.id,
    childId: request.resolvedChildId ?? request.matchedChildId,
    subjectUserId: request.substituteUserId,
    details: {
      request: {
        kind: request.kind,
        status: request.status,
        date: isoDate(request.date),
        startTime: request.startTime,
        endTime: request.endTime,
        matchedChildId: request.matchedChildId,
        resolvedChildId: request.resolvedChildId,
        hasNote: Boolean(request.note && request.note.trim()),
      },
      ...details,
    },
  };
}
