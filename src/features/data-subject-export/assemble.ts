import type { AuditAction } from "@/lib/audit";
import { ROLE_LABELS } from "@/lib/roles";
import type {
  AccountSource,
  AuditRecordSource,
  ChildExportSource,
  PersonExportSource,
} from "./schemas";

// Builds data.json of a data-subject export from what the features return.
// Pure functions without database or storage access, so they can be tested on
// their own. Every field is copied by name: a field that is not listed here
// (a token, a hash, a storage key of someone else's signature) never reaches
// the file, even if a caller passes it in.

export const EXPORT_FORMAT = "datenauskunft";
// 2: Stundenplan and Zuweisungen as versions ("gültig ab") with their times,
// dates changed on their own, and whom a Vertretung replaced.
export const EXPORT_FORMAT_VERSION = 2;
export const LEGAL_BASIS = "Art. 15 und Art. 20 DSGVO";

/** The folder in the ZIP with the signature images. */
export const SIGNATURE_FOLDER = "signaturen";

const WEEKDAYS = [
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
  "Sonntag",
];

const PROFILE_STATUS: Record<string, string> = {
  INVITATION_PENDING: "eingeladen",
  ACCEPTED: "Einladung angenommen",
};

const ENTRY_TYPES: Record<string, string> = {
  WORK: "Arbeitszeit",
  INDIRECT: "Indirekte Leistung",
  SICK: "Krankmeldung",
};

const REQUEST_KINDS: Record<string, string> = {
  VERTRETUNG: "Vertretung",
  INDIRECT: "Indirekte Leistung",
};

const REQUEST_STATUS: Record<string, string> = {
  PENDING: "offen",
  RESOLVED: "zugeordnet",
  REJECTED: "abgelehnt",
};

// A code without a name stays as it is. Own keys only: the audit log stores
// roles as text, and a code such as "toString" must not find a built-in
// property of the object.
function label(labels: Record<string, string>, code: string): string {
  return Object.hasOwn(labels, code) ? labels[code] : code;
}

/**
 * The name users read for a role code (`ROLE_LABELS`: OWNER is "Hauptadmin"),
 * beside the code wherever the export shows a role. null where there is no
 * role: an audit record without one, or a value that is no text.
 */
function roleName(role: unknown): string | null {
  return typeof role === "string" ? label(ROLE_LABELS, role) : null;
}

/** `@db.Date` values: YYYY-MM-DD. */
function day(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Points in time: ISO 8601 in UTC. */
function instant(date: Date): string;
function instant(date: Date | null): string | null;
function instant(date: Date | null): string | null {
  return date ? date.toISOString() : null;
}

function fullName(name: { firstName: string; lastName: string }): string {
  return `${name.firstName} ${name.lastName}`.trim();
}

function weekday(index: number): string {
  return WEEKDAYS[index] ?? String(index);
}

/** The times of a Stundenplan or Zuweisung version (null = whole day). */
function versionTimes(
  blocks: {
    startTime: string | null;
    endTime: string | null;
    createdAt: Date;
  }[],
) {
  return blocks.map((block) => ({
    beginn: block.startTime,
    ende: block.endTime,
    angelegtAm: instant(block.createdAt),
  }));
}

/** A date with times of its own (no times = none that day). */
function dayChange(change: {
  date: Date;
  createdAt: Date;
  updatedAt: Date;
  blocks: { startTime: string | null; endTime: string | null }[];
}) {
  return {
    datum: day(change.date),
    zeiten: change.blocks.map((block) => ({
      beginn: block.startTime,
      ende: block.endTime,
    })),
    angelegtAm: instant(change.createdAt),
    geaendertAm: instant(change.updatedAt),
  };
}

// ----- Signatures ----------------------------------------------------------

/**
 * Which entries' kept signature image (`Event.previousSignatureKey`) the user
 * drew, from the `ENTRY_RESTORED` records of those entries (oldest first).
 *
 * Only a restore writes `previousSignatureKey`: it takes the signature off the
 * entry and records `signatureRemoved: true`, with the entry's owner at that
 * moment as the subject. That owner drew the signature, because a signed entry
 * is never moved in place (an admin's change of a signed entry makes a new,
 * unsigned row). The latest such record belongs to the image the entry keeps
 * now: a later restore replaces the key. So the image is the user's iff that
 * record names them, also when an admin has since moved the entry to someone
 * else, and not when the entry was moved to the user after the restore. The
 * storage key cannot tell: keys of requests filed before #378 have no user
 * folder. An entry with an image but no such record is nobody's here.
 */
export function entriesWithOwnRemovedSignature(
  restores: Pick<AuditRecordSource, "objectId" | "subjectUserId" | "details">[],
  userId: string,
): string[] {
  const latestRemoval = new Map<string, string | null>();
  for (const record of restores) {
    if (!record.objectId || !isPlainObject(record.details)) continue;
    if (record.details.signatureRemoved !== true) continue;
    latestRemoval.set(record.objectId, record.subjectUserId);
  }
  return [...latestRemoval]
    .filter(([, signer]) => signer === userId)
    .map(([eventId]) => eventId);
}

/**
 * Storage keys of the signature images the person drew themselves: on their
 * entries (deleted ones included) and on their requests, and the ones a
 * restore took off an entry while it was theirs (`removedSignatures`, also on
 * entries since moved to someone else). The signature on a monthly report is
 * the supervisor's and is never part of it. An image no row points at any
 * more (that of a request the person withdrew) is not found and not included.
 */
export function personSignatureKeys(source: PersonExportSource): string[] {
  const keys = new Set<string>();
  for (const entry of source.entries) {
    if (entry.signatureKey) keys.add(entry.signatureKey);
  }
  for (const removed of source.removedSignatures) keys.add(removed.key);
  for (const request of source.requests) {
    if (request.signatureKey) keys.add(request.signatureKey);
  }
  return [...keys];
}

/**
 * The path of each signature in the ZIP: `signaturen/<file name>`. File names
 * are reduced to safe characters and made unique.
 */
export function signaturePaths(keys: string[]): Map<string, string> {
  const paths = new Map<string, string>();
  const used = new Set<string>();
  for (const key of keys) {
    const base =
      (key.split("/").pop() ?? "").replace(/[^A-Za-z0-9._-]/g, "_") ||
      "unterschrift.png";
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : ".png";
    let name = `${stem}${ext}`;
    for (let n = 2; used.has(name); n += 1) name = `${stem}-${n}${ext}`;
    used.add(name);
    paths.set(key, `${SIGNATURE_FOLDER}/${name}`);
  }
  return paths;
}

// ----- Audit records -------------------------------------------------------

function schulbegleiterIdsIn(details: unknown): string[] {
  if (!details || typeof details !== "object" || Array.isArray(details)) {
    return [];
  }
  const ids = (details as Record<string, unknown>).schulbegleiterUserIds;
  return Array.isArray(ids)
    ? ids.filter((id): id is string => typeof id === "string")
    : [];
}

function pick(details: unknown, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!details || typeof details !== "object" || Array.isArray(details)) {
    return out;
  }
  for (const key of keys) {
    const value = (details as Record<string, unknown>)[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

// What a field of an audit record's `details` may show in an export. Only the
// fields listed per action below are copied; any other field is left out, so
// a field added to the audit log later stays out until it is listed here.
// Every action of the audit log has a rule (a unit test checks it), so a new
// action is a conscious decision too.
// - "value": a date, time, count, code or a list of those; an object in such
//   a field is left out.
// - "counts": an object of numbers only.
// - "schulbegleitung", "profil", "kind": the user ID of a Schulbegleiter, the
//   ID of a Schulbegleiter profile, the ID of a child. The subject's own ID
//   stays; anyone else's is replaced with their role ("Schulbegleiter",
//   "Kind"), so the export names no other person by ID.
// - "rolle": a role code (OWNER, ADMIN, SCHOOL_ASSISTANT), copied like
//   "value". Beside it goes the name users read (roleName), in a field named
//   after it with "Bezeichnung" appended: `role` gets `roleBezeichnung`. The
//   name comes from the code, never from the record. No other field of the
//   same object may be listed under that name, or one would overwrite the
//   other.
// - an object: a nested object, with a rule per field.
// A rule applies to each element of a list.
type DetailRule =
  | "value"
  | "counts"
  | "schulbegleitung"
  | "profil"
  | "kind"
  | "rolle"
  | { [field: string]: DetailRule };

/** The subject of an export: whose IDs stay. */
type OwnIds = {
  userId: string | null;
  profileId: string | null;
  childId: string | null;
};

// What stands in for another person's ID. Another Schulbegleiter gets the
// role's name, the same word the export shows beside the role's code.
const SCHULBEGLEITER = ROLE_LABELS.SCHOOL_ASSISTANT;
const KIND = "Kind";

const fromTo = (rule: DetailRule): DetailRule => ({ from: rule, to: rule });

const ENTRY: DetailRule = {
  type: "value",
  date: "value",
  startTime: "value",
  endTime: "value",
  childId: "kind",
  poolId: "value",
  userId: "schulbegleitung",
  hasNote: "value",
  signed: "value",
  replacesEventId: "value",
};

const ENTRY_RECORD: DetailRule = {
  entry: ENTRY,
  mode: "value",
  reason: "value",
  requestId: "value",
  originalEventId: "value",
  replacementEventId: "value",
  // A restore that took the signature off the entry, and whether its image
  // was kept (Event.previousSignatureKey); never the storage key itself.
  signatureRemoved: "value",
  signatureImageKept: "value",
  // Taking back a correction: the correction that went.
  correctionEventId: "value",
  changes: {
    type: fromTo("value"),
    date: fromTo("value"),
    startTime: fromTo("value"),
    endTime: fromTo("value"),
    childId: fromTo("kind"),
    poolId: fromTo("value"),
    userId: fromTo("schulbegleitung"),
  },
  changedWithoutContent: "value",
};

const REQUEST_RECORD: DetailRule = {
  request: {
    kind: "value",
    status: "value",
    date: "value",
    startTime: "value",
    endTime: "value",
    matchedChildId: "kind",
    resolvedChildId: "kind",
    hasNote: "value",
  },
};

// A match taken back before an admin confirmed it, and why: another child,
// declined, or its entry deleted (decided 2026-12-23).
const UNMATCHED_REQUEST_RECORD: DetailRule = {
  ...REQUEST_RECORD,
  reason: "value",
};

const FILE: DetailRule = { sha256: "value", sizeBytes: "value" };

const EXPORT_RECORD = {
  format: "value",
  scope: "value",
  from: "value",
  to: "value",
  embedSignatures: "value",
  exportWithoutUnsigned: "value",
  entryCount: "value",
  schulbegleiterUserIds: "schulbegleitung",
  files: FILE,
} satisfies DetailRule;

const ROLE: DetailRule = { role: "rolle" };

// For actions whose records have no details today.
const NO_DETAILS: DetailRule = {};

// Holiday plans and holidays (#424), and the plan a school follows (decided
// 2026-12-21). Their records are about no person, so a person's export never
// carries their details (personAuditRecords); listed all the same, with
// values only: dates, counts, IDs of plans and holidays.
const HOLIDAY: DetailRule = {
  planId: "value",
  startDate: "value",
  endDate: "value",
  hasName: "value",
};

const HOLIDAY_RECORD: DetailRule = {
  holiday: HOLIDAY,
  reason: "value",
  planId: "value",
  changes: { startDate: fromTo("value"), endDate: fromTo("value") },
  changedWithoutContent: "value",
};

const HOLIDAY_PLAN_RECORD: DetailRule = {
  holidayCount: "value",
  changedWithoutContent: "value",
};

// A school's plan before and after: IDs of plans, or null for none.
const SCHOOL_HOLIDAY_PLAN_RECORD: DetailRule = {
  changes: { holidayPlanId: fromTo("value") },
};

// An admin's change of a child's sick-day note (decided 2026-12-21): the
// sick day's date, and whether it had and has a note; never the note itself.
// The record names the child, so it is in the child's export.
const CHILD_ABSENCE_NOTE_RECORD: DetailRule = {
  date: "value",
  hadNote: "value",
  hasNote: "value",
  changedWithoutContent: "value",
};

export const DETAIL_RULES: Record<AuditAction, DetailRule> = {
  SIGN_IN_SUCCEEDED: { method: "value", secondFactor: "value" },
  SIGN_IN_FAILED: { stage: "value", method: "value", reason: "value" },
  SIGN_IN_SECOND_FACTOR_REQUIRED: { stage: "value" },
  SIGN_OUT: NO_DETAILS,
  PASSWORD_RESET_REQUESTED: { reason: "value" },
  PASSWORD_RESET_COMPLETED: NO_DETAILS,
  TWO_FACTOR_ENABLED: NO_DETAILS,
  TWO_FACTOR_DISABLED: NO_DETAILS,
  TWO_FACTOR_RESET: {
    targetRole: "rolle",
    wasEnabled: "value",
    removedEnrollments: "value",
  },
  TWO_FACTOR_UNLOCKED: NO_DETAILS,
  TWO_FACTOR_BACKUP_CODES_CONFIRMED: NO_DETAILS,
  INVITATION_ACCEPTED: ROLE,
  ENTRY_CREATED: ENTRY_RECORD,
  ENTRY_UPDATED: ENTRY_RECORD,
  ENTRY_DELETED: ENTRY_RECORD,
  ENTRY_RESTORED: ENTRY_RECORD,
  ENTRY_SIGNED: ENTRY_RECORD,
  ENTRY_SHARED_NAME_CHECKED: ENTRY_RECORD,
  VERTRETUNG_REQUEST_CREATED: REQUEST_RECORD,
  VERTRETUNG_REQUEST_RESOLVED: REQUEST_RECORD,
  VERTRETUNG_REQUEST_REJECTED: REQUEST_RECORD,
  VERTRETUNG_REQUEST_WITHDRAWN: REQUEST_RECORD,
  VERTRETUNG_REQUEST_CHECKED: REQUEST_RECORD,
  VERTRETUNG_REQUEST_UNMATCHED: UNMATCHED_REQUEST_RECORD,
  INDIRECT_REQUEST_CREATED: REQUEST_RECORD,
  INDIRECT_REQUEST_RESOLVED: REQUEST_RECORD,
  INDIRECT_REQUEST_REJECTED: REQUEST_RECORD,
  INDIRECT_REQUEST_WITHDRAWN: REQUEST_RECORD,
  INDIRECT_REQUEST_CHECKED: REQUEST_RECORD,
  INDIRECT_REQUEST_UNMATCHED: UNMATCHED_REQUEST_RECORD,
  MONTHLY_REPORT_SUBMITTED: { year: "value", month: "value" },
  COST_BEARER_EXPORT_GENERATED: {
    ...EXPORT_RECORD,
    fillWithIndirect: "value",
  },
  POOL_EXPORT_GENERATED: EXPORT_RECORD,
  DATA_SUBJECT_EXPORT_GENERATED: {
    subject: "value",
    profileId: "profil",
    formatVersion: "value",
    counts: "counts",
    file: FILE,
  },
  USER_INVITED: { role: "rolle", replacesEarlier: "value" },
  INVITATION_RESENT: { role: "rolle", replacesEarlier: "value" },
  INVITATION_CANCELLED: ROLE,
  USER_ROLE_CHANGED: { from: "rolle", to: "rolle" },
  USER_REMOVED: ROLE,
  SCHOOL_ASSISTANT_DELETED: {
    account: "value",
    typedConfirmation: "value",
    deleted: {
      entries: {
        total: "value",
        signed: "value",
        firstDate: "value",
        lastDate: "value",
        history: "value",
      },
      monthlyReports: "value",
      requests: { total: "value", open: "value" },
      assignedChildren: "value",
      vertretungen: "value",
      workshopAttendances: "value",
    },
  },
  SIGNATURE_FILES_DELETED: {
    reason: "value",
    deleted: "value",
    failed: "value",
  },
  HOLIDAY_PLAN_CREATED: HOLIDAY_PLAN_RECORD,
  HOLIDAY_PLAN_UPDATED: HOLIDAY_PLAN_RECORD,
  HOLIDAY_PLAN_DELETED: HOLIDAY_PLAN_RECORD,
  HOLIDAY_CREATED: HOLIDAY_RECORD,
  HOLIDAY_UPDATED: HOLIDAY_RECORD,
  HOLIDAY_DELETED: HOLIDAY_RECORD,
  SCHOOL_HOLIDAY_PLAN_CHANGED: SCHOOL_HOLIDAY_PLAN_RECORD,
  CHILD_ABSENCE_NOTE_UPDATED: CHILD_ABSENCE_NOTE_RECORD,
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isScalar(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

/** One ID: the subject's own stays, anyone else's becomes their role. */
function ownOrRole(value: unknown, own: string | null, role: string): unknown {
  if (value === null) return null;
  return typeof value === "string" && value === own ? value : role;
}

function applyRule(value: unknown, rule: DetailRule, own: OwnIds): unknown {
  if (Array.isArray(value)) {
    return value
      .map((element) => applyRule(element, rule, own))
      .filter((element) => element !== undefined);
  }
  switch (rule) {
    case "value":
    case "rolle":
      return isScalar(value) ? value : undefined;
    case "counts":
      return isPlainObject(value)
        ? Object.fromEntries(
            Object.entries(value).filter(([, v]) => typeof v === "number"),
          )
        : undefined;
    case "schulbegleitung":
      return ownOrRole(value, own.userId, SCHULBEGLEITER);
    case "profil":
      return ownOrRole(value, own.profileId, SCHULBEGLEITER);
    case "kind":
      return ownOrRole(value, own.childId, KIND);
    default: {
      if (!isPlainObject(value)) return undefined;
      const out: Record<string, unknown> = {};
      for (const [field, fieldRule] of Object.entries(rule)) {
        if (!(field in value)) continue;
        const copied = applyRule(value[field], fieldRule, own);
        if (copied === undefined) continue;
        out[field] = copied;
        if (fieldRule === "rolle") {
          out[`${field}Bezeichnung`] = Array.isArray(copied)
            ? copied.map(roleName)
            : roleName(copied);
        }
      }
      return out;
    }
  }
}

/**
 * The `details` of an audit record as an export shows them: only the fields
 * listed for its action (DETAIL_RULES), other people's IDs replaced with
 * their role ("Schulbegleiter", "Kind"), and each role code with its name
 * beside it ("Hauptadmin"). null when the record has none; an
 * empty object for an action without listed fields.
 */
export function exportedAuditDetails(
  action: string,
  details: unknown,
  own: OwnIds,
): Record<string, unknown> | null {
  if (details === null || details === undefined) return null;
  if (!Object.hasOwn(DETAIL_RULES, action)) return {};
  const rule = DETAIL_RULES[action as AuditAction];
  return (applyRule(details, rule, own) as Record<string, unknown>) ?? {};
}

/**
 * The audit records of a person. Who else acted is given by role only, never
 * by name or id; so is anyone else in a record's details. Where the person
 * acted on someone else's data, only the time, the action and the kind of
 * record are given; the record's details are the other person's data.
 */
export function personAuditRecords(
  records: AuditRecordSource[],
  subject: { userId: string | null; profileId: string | null },
) {
  return records.map((record) => {
    const selbstHandelnd =
      subject.userId !== null && record.actorUserId === subject.userId;
    const selbstBetroffen =
      (subject.userId !== null && record.subjectUserId === subject.userId) ||
      (subject.profileId !== null &&
        record.objectType === "SchoolAssistantProfile" &&
        record.objectId === subject.profileId);
    const inExportEnthalten =
      subject.userId !== null &&
      schulbegleiterIdsIn(record.details).includes(subject.userId);

    const common = {
      zeitpunkt: instant(record.createdAt),
      aktion: record.action,
      bezug: { selbstHandelnd, selbstBetroffen, inExportEnthalten },
      handelndePerson: {
        selbst: selbstHandelnd,
        rolle: record.actorRole,
        rolleBezeichnung: roleName(record.actorRole),
      },
      objektTyp: record.objectType,
    };

    if (selbstBetroffen) {
      return {
        ...common,
        objektId: record.objectId,
        ipAdresse: record.ipAddress,
        browser: record.userAgent,
        details: exportedAuditDetails(record.action, record.details, {
          userId: subject.userId,
          profileId: subject.profileId,
          childId: null,
        }),
      };
    }
    if (inExportEnthalten) {
      // Export of the person's entries to a cost bearer: which period, which
      // format. The other Schulbegleiter in it and the child stay out.
      return {
        ...common,
        details: pick(record.details, ["format", "scope", "from", "to"]),
      };
    }
    return {
      ...common,
      ipAdresse: record.ipAddress,
      browser: record.userAgent,
    };
  });
}

/**
 * The audit records about a child. Who acted is given by role only; so is
 * anyone else in a record's details, and another child by "Kind".
 */
export function childAuditRecords(
  records: AuditRecordSource[],
  childId: string,
) {
  return records.map((record) => ({
    zeitpunkt: instant(record.createdAt),
    aktion: record.action,
    handelndePerson: {
      rolle: record.actorRole,
      rolleBezeichnung: roleName(record.actorRole),
    },
    objektTyp: record.objectType,
    objektId: record.objectId,
    details: exportedAuditDetails(record.action, record.details, {
      userId: null,
      profileId: null,
      childId,
    }),
  }));
}

// ----- Person --------------------------------------------------------------

export type PersonExportCounts = {
  aktiveSitzungen: number;
  abgelaufeneSitzungen: number;
  einladungen: number;
  einwilligungen: number;
  eintraege: number;
  davonGeloeschteEintraege: number;
  monatsberichte: number;
  antraege: number;
  zuweisungen: number;
  zuweisungTageweise: number;
  vertretungen: number;
  vertretenWorden: number;
  workshopTeilnahmen: number;
  entfernteUnterschriftenUebertragenerEintraege: number;
  protokoll: number;
  unterschriftDateien: number;
  fehlendeUnterschriftDateien: number;
};

/**
 * data.json for a person. `signatureFiles` maps the storage key of each
 * signature image that is in the ZIP to its path there; a signed entry whose
 * image could not be loaded gets `unterschriftDatei: null`.
 */
export function assemblePersonExport(
  source: PersonExportSource,
  options: {
    generatedAt: Date;
    signatureFiles: Map<string, string>;
    missingSignatureFiles: number;
  },
) {
  const { account, profile } = source;
  const userId = account?.id ?? profile?.userId ?? null;
  const fileFor = (key: string | null) =>
    key ? (options.signatureFiles.get(key) ?? null) : null;
  const removedSignatureKey = new Map(
    source.removedSignatures.map((removed) => [removed.eventId, removed.key]),
  );

  const konto = account
    ? {
        id: account.id,
        name: account.name,
        email: account.email,
        rolle: account.role,
        rolleBezeichnung: label(ROLE_LABELS, account.role),
        emailBestaetigt: account.emailVerified,
        zweiFaktorAnmeldungAktiv: account.twoFactorEnabled,
        wiederherstellungscodesGespeichertAm: instant(
          account.twoFactorBackupCodesConfirmedAt,
        ),
        gesperrt: account.banned ?? false,
        sperrgrund: account.banReason,
        gesperrtBis: instant(account.banExpires),
        angelegtAm: instant(account.createdAt),
        geaendertAm: instant(account.updatedAt),
        // How the person signs in; never the password hash or a token.
        anmeldeverfahren: account.accounts.map((method) => ({
          verfahren: method.providerId,
          angelegtAm: instant(method.createdAt),
          geaendertAm: instant(method.updatedAt),
        })),
        // The state of the 2FA set-up; never the secret or the backup codes.
        zweiFaktorEinrichtung: account.twoFactors.map((enrolment) => ({
          bestaetigt: enrolment.verified,
          fehlversuche: enrolment.failedVerificationCount,
          gesperrtBis: instant(enrolment.lockedUntil),
        })),
      }
    : null;

  const sitzung = (session: AccountSource["sessions"][number]) => ({
    angelegtAm: instant(session.createdAt),
    zuletztAktualisiertAm: instant(session.updatedAt),
    laeuftAbAm: instant(session.expiresAt),
    ipAdresse: session.ipAddress,
    browser: session.userAgent,
  });
  const sessions = account?.sessions ?? [];
  const isActive = (session: AccountSource["sessions"][number]) =>
    session.expiresAt.getTime() > options.generatedAt.getTime();
  const aktiveSitzungen = sessions.filter(isActive).map(sitzung);
  const abgelaufeneSitzungen = sessions
    .filter((session) => !isActive(session))
    .map(sitzung);

  const einladungen = source.invitations.map((invitation) => ({
    email: invitation.email,
    name: invitation.name,
    rolle: invitation.role,
    rolleBezeichnung: label(ROLE_LABELS, invitation.role),
    angelegtAm: instant(invitation.createdAt),
    gueltigBis: instant(invitation.expiresAt),
    angenommen: invitation.isUsed,
  }));

  const schulbegleiterProfil = profile
    ? {
        id: profile.id,
        name: profile.name,
        email: profile.email,
        status: profile.status,
        statusBezeichnung: label(PROFILE_STATUS, profile.status),
        leosOne: profile.leosOne,
        outlook: profile.outlook,
        wochenstunden: profile.weeklyHours,
        zvNeuNachBescheid: profile.zvNeuNachBescheid,
        zvNeuNotiz: profile.zvNeuNote,
        einfuehrungstag: profile.introductionDay
          ? day(profile.introductionDay)
          : null,
        pool: profile.pool?.name ?? null,
        angelegtAm: instant(profile.createdAt),
        geaendertAm: instant(profile.updatedAt),
      }
    : null;

  const einwilligungen = source.consentEvents.map((event) => ({
    art: event.type,
    erteilt: event.granted,
    zeitpunkt: instant(event.createdAt),
  }));

  const eintraege = source.entries.map((entry) => ({
    id: entry.id,
    datum: day(entry.date),
    art: entry.type,
    artBezeichnung: label(ENTRY_TYPES, entry.type),
    beginn: entry.startTime,
    ende: entry.endTime,
    kind: entry.child ? fullName(entry.child) : null,
    pool: entry.pool?.name ?? null,
    notiz: entry.note,
    unterschrieben: entry.signatureKey !== null,
    unterschriftDatei: fileFor(entry.signatureKey),
    // The signature an admin's restore took off the entry: kept as evidence
    // that it was signed. The image only if the person drew it.
    unterschriftEntfernt: entry.previousSignatureKey !== null,
    entfernteUnterschriftDatei: fileFor(
      removedSignatureKey.get(entry.id) ?? null,
    ),
    geloescht: entry.deleted,
    ersetztEintrag: entry.replacesEventId,
    angelegtAm: instant(entry.createdAt),
    geaendertAm: instant(entry.updatedAt),
  }));

  // The supervisor's name only; their signature is their data (Art. 15(4)).
  const monatsberichte = source.monthlyReports.map((report) => ({
    jahr: report.year,
    monat: report.month,
    uebergebenAm: instant(report.createdAt),
    gegengezeichnetVon: report.supervisorName,
  }));

  const antraege = source.requests.map((request) => ({
    id: request.id,
    art: request.kind,
    artBezeichnung: label(REQUEST_KINDS, request.kind),
    kindEingabe: request.childNameText,
    zugeordnetesKind: request.resolvedChild
      ? fullName(request.resolvedChild)
      : null,
    datum: day(request.date),
    beginn: request.startTime,
    ende: request.endTime,
    notiz: request.note,
    status: request.status,
    statusBezeichnung: label(REQUEST_STATUS, request.status),
    unterschriftDatei: fileFor(request.signatureKey),
    angelegtAm: instant(request.createdAt),
    bearbeitetAm: instant(request.resolvedAt),
  }));

  const zuweisungen = (profile?.assignmentPlans ?? []).map((plan) => ({
    kind: fullName(plan.child),
    wochentag: weekday(plan.weekday),
    gueltigAb: day(plan.validFrom),
    zeiten: versionTimes(plan.blocks),
    angelegtAm: instant(plan.createdAt),
  }));

  const zuweisungTageweise = (profile?.assignmentDays ?? []).map((change) => ({
    kind: fullName(change.child),
    ...dayChange(change),
  }));

  const vertretungen = (profile?.substituteVertretungen ?? []).map(
    (vertretung) => ({
      kind: fullName(vertretung.child),
      datum: day(vertretung.date),
      beginn: vertretung.startTime,
      ende: vertretung.endTime,
      vertritt: vertretung.replacedProfile.name,
      angelegtAm: instant(vertretung.createdAt),
    }),
  );

  const vertretenWorden = (profile?.replacedVertretungen ?? []).map(
    (vertretung) => ({
      kind: fullName(vertretung.child),
      datum: day(vertretung.date),
      beginn: vertretung.startTime,
      ende: vertretung.endTime,
      vertretenDurch: vertretung.substituteProfile.name,
      angelegtAm: instant(vertretung.createdAt),
    }),
  );

  // Signatures the person drew that a restore took off an entry an admin has
  // since moved to someone else: the entry is not theirs any more, the image
  // is. The entry itself is in the other person's export.
  const ownEntryIds = new Set(source.entries.map((entry) => entry.id));
  const entfernteUnterschriftenUebertragenerEintraege = source.removedSignatures
    .filter((removed) => !ownEntryIds.has(removed.eventId))
    .map((removed) => ({
      eintragId: removed.eventId,
      entfernteUnterschriftDatei: fileFor(removed.key),
    }));

  const workshopTeilnahmen = (profile?.attendances ?? []).map((attendance) => ({
    workshop: attendance.workshop.name,
    teilgenommenAm: day(attendance.attendedOn),
  }));

  const protokoll = personAuditRecords(source.auditRecords, {
    userId,
    profileId: profile?.id ?? null,
  });

  const uebersicht: PersonExportCounts = {
    aktiveSitzungen: aktiveSitzungen.length,
    abgelaufeneSitzungen: abgelaufeneSitzungen.length,
    einladungen: einladungen.length,
    einwilligungen: einwilligungen.length,
    eintraege: eintraege.length,
    davonGeloeschteEintraege: eintraege.filter((e) => e.geloescht).length,
    monatsberichte: monatsberichte.length,
    antraege: antraege.length,
    zuweisungen: zuweisungen.length,
    zuweisungTageweise: zuweisungTageweise.length,
    vertretungen: vertretungen.length,
    vertretenWorden: vertretenWorden.length,
    workshopTeilnahmen: workshopTeilnahmen.length,
    entfernteUnterschriftenUebertragenerEintraege:
      entfernteUnterschriftenUebertragenerEintraege.length,
    protokoll: protokoll.length,
    unterschriftDateien: options.signatureFiles.size,
    fehlendeUnterschriftDateien: options.missingSignatureFiles,
  };

  return {
    datenauskunft: {
      format: EXPORT_FORMAT,
      version: EXPORT_FORMAT_VERSION,
      art: "person",
      rechtsgrundlage: LEGAL_BASIS,
      erstelltAm: instant(options.generatedAt),
      beschreibung: "Aufbau und Felder: siehe LIESMICH.txt.",
    },
    uebersicht,
    konto,
    aktiveSitzungen,
    abgelaufeneSitzungen,
    einladungen,
    schulbegleiterProfil,
    einwilligungen,
    eintraege,
    monatsberichte,
    antraege,
    zuweisungen,
    zuweisungTageweise,
    vertretungen,
    vertretenWorden,
    workshopTeilnahmen,
    entfernteUnterschriftenUebertragenerEintraege,
    protokoll,
  };
}

// ----- Child ---------------------------------------------------------------

export type ChildExportCounts = {
  stundenplan: number;
  stundenplanTageweise: number;
  abwesenheiten: number;
  zuweisungen: number;
  zuweisungTageweise: number;
  vertretungen: number;
  eintraege: number;
  davonGeloeschteEintraege: number;
  antraege: number;
  protokoll: number;
};

/** data.json for a child. */
export function assembleChildExport(
  source: ChildExportSource,
  options: { generatedAt: Date },
) {
  const { child } = source;

  const kind = {
    id: child.id,
    vorname: child.firstName,
    nachname: child.lastName,
    schule: child.school?.name ?? null,
    kostentraeger: child.kostentraeger?.name ?? null,
    pool: child.pool?.name ?? null,
    leosOne: child.leosOne,
    bescheid: child.bescheid,
    sbIb: child.sbIb,
    genehmigteDirekteStundenProMonat: child.approvedDirectHours,
    genehmigteIndirekteStundenProMonat: child.approvedIndirectHours,
    vorviertelstunde: child.vorviertelstunde,
    nachviertelstunde: child.nachviertelstunde,
    ausflugSchullandheim: child.ausflugSchullandheim,
    schweigepflichtsentbindung: child.schweigepflichtsentbindung,
    bemerkung: child.bemerkung,
    angelegtAm: instant(child.createdAt),
    geaendertAm: instant(child.updatedAt),
  };

  const stundenplan = child.schedulePlans.map((plan) => ({
    wochentag: weekday(plan.weekday),
    gueltigAb: day(plan.validFrom),
    zeiten: versionTimes(plan.blocks),
    angelegtAm: instant(plan.createdAt),
  }));

  const stundenplanTageweise = child.scheduleDays.map(dayChange);

  const abwesenheiten = child.absences.map((absence) => ({
    datum: day(absence.date),
    notiz: absence.note,
    gemeldetVon: absence.createdByUser?.name ?? null,
    angelegtAm: instant(absence.createdAt),
  }));

  const zuweisungen = child.assignmentPlans.map((plan) => ({
    schulbegleiter: plan.profile.name,
    wochentag: weekday(plan.weekday),
    gueltigAb: day(plan.validFrom),
    zeiten: versionTimes(plan.blocks),
    angelegtAm: instant(plan.createdAt),
  }));

  const zuweisungTageweise = child.assignmentDays.map((change) => ({
    schulbegleiter: change.profile.name,
    ...dayChange(change),
  }));

  const vertretungen = child.vertretungen.map((vertretung) => ({
    schulbegleiter: vertretung.substituteProfile.name,
    vertritt: vertretung.replacedProfile.name,
    datum: day(vertretung.date),
    beginn: vertretung.startTime,
    ende: vertretung.endTime,
    angelegtAm: instant(vertretung.createdAt),
  }));

  const eintraege = source.entries.map((entry) => ({
    id: entry.id,
    datum: day(entry.date),
    art: entry.type,
    artBezeichnung: label(ENTRY_TYPES, entry.type),
    beginn: entry.startTime,
    ende: entry.endTime,
    notiz: entry.note,
    erbrachtVon: entry.user.name,
    pool: entry.pool?.name ?? null,
    unterschrieben: entry.signed,
    geloescht: entry.deleted,
    ersetztEintrag: entry.replacesEventId,
    angelegtAm: instant(entry.createdAt),
    geaendertAm: instant(entry.updatedAt),
  }));

  const antraege = source.requests.map((request) => ({
    id: request.id,
    art: request.kind,
    artBezeichnung: label(REQUEST_KINDS, request.kind),
    kindEingabe: request.childNameText,
    datum: day(request.date),
    beginn: request.startTime,
    ende: request.endTime,
    notiz: request.note,
    status: request.status,
    statusBezeichnung: label(REQUEST_STATUS, request.status),
    eingereichtVon: request.substituteUser.name,
    angelegtAm: instant(request.createdAt),
    bearbeitetAm: instant(request.resolvedAt),
  }));

  const protokoll = childAuditRecords(source.auditRecords, child.id);

  const uebersicht: ChildExportCounts = {
    stundenplan: stundenplan.length,
    stundenplanTageweise: stundenplanTageweise.length,
    abwesenheiten: abwesenheiten.length,
    zuweisungen: zuweisungen.length,
    zuweisungTageweise: zuweisungTageweise.length,
    vertretungen: vertretungen.length,
    eintraege: eintraege.length,
    davonGeloeschteEintraege: eintraege.filter((e) => e.geloescht).length,
    antraege: antraege.length,
    protokoll: protokoll.length,
  };

  return {
    datenauskunft: {
      format: EXPORT_FORMAT,
      version: EXPORT_FORMAT_VERSION,
      art: "kind",
      rechtsgrundlage: LEGAL_BASIS,
      erstelltAm: instant(options.generatedAt),
      beschreibung: "Aufbau und Felder: siehe LIESMICH.txt.",
    },
    uebersicht,
    kind,
    stundenplan,
    stundenplanTageweise,
    abwesenheiten,
    zuweisungen,
    zuweisungTageweise,
    vertretungen,
    eintraege,
    antraege,
    protokoll,
  };
}

/** JSON text of data.json, with bigint values as strings. */
export function toJson(data: unknown): string {
  return `${JSON.stringify(
    data,
    (_key, value) => (typeof value === "bigint" ? value.toString() : value),
    2,
  )}\n`;
}
