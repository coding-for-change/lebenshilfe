import "server-only";

import { randomUUID } from "crypto";
import { uploadSignaturePng } from "@/lib/storage";
import { writeSignedOrDeleteSignature } from "@/lib/signature-cleanup";
import { countExactMatches, exactMatchChild } from "@/lib/child-matching";
import { isChildNamed } from "@/lib/child-name";
import {
  CreateIndirectPendingRequestSchema,
  CreateVertretungRequestSchema,
  MarkRequestsCheckedSchema,
  ResolveIndirectRequestSchema,
  ResolveVertretungRequestSchema,
  type ChildOption,
  type CreateByNameResult,
  type QueueRow,
  type MarkRequestsCheckedInput,
  type CreateIndirectPendingRequestInput,
  type CreateVertretungRequestInput,
  type ResolveIndirectRequestInput,
  type ResolveVertretungRequestInput,
} from "./schemas";
import { MONTHS_LONG, parseIsoDate } from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";
import type { AuditActor } from "@/lib/audit";
import {
  countPendingRequests,
  createPendingVertretungRequest,
  deleteChildVertretungForSubstitute,
  deleteOwnRequest,
  deletePendingVertretungRequestById,
  deleteVertretungBlocksOfRequest,
  findHandedOverMonths,
  findHolidayOfChild,
  findOverlappingEntries,
  findRequestById,
  findVertretungEntryVersions,
  getScheduleTimeBlocks,
  hasVertretungBlocks,
  insertChildVertretungBlocks,
  insertIndirectWorkEvent,
  insertVertretungWorkEvent,
  listAllRequestsForUserDataExport,
  listChildOptions,
  listIndirectRequestsForUser,
  listOwnAssignedChildren,
  listPlannedVertretungBlocks,
  listQueueRequests,
  listRequestsForChildDataExport,
  listRequestsForUser,
  listUncheckedMatchesForUser,
  markChecked,
  rejectRequest,
  resolveRequest,
  runInChildTransaction,
  runInHandOverTransaction,
  runInOwnEntryTransaction,
  softDeleteVertretungWorkEvents,
  undoMatch,
  type Db,
} from "./services";
import {
  EventType,
  PendingRequestKind,
  PendingVertretungStatus,
  type PendingVertretungRequest,
} from "@/generated/prisma";
import { UserError } from "@/lib/action-result";
import { byQueueOrder } from "./queue-order";
import { assertNotFutureDate } from "@/lib/future-date";
import { assertMonthNotLocked } from "@/lib/month-lock";
import { overlapRefusal, type EntrySlot } from "@/lib/entry-overlap";
import { entryHolidayRefusal } from "@/lib/entry-holiday";
import type { OwnChildAnswer } from "@/lib/own-child-answer";

/**
 * Refuses a submission for a day in a month the Schulbegleiter has handed
 * over to the teacher, as for an own entry (TimesheetFacade.createEvent).
 * Called before the signature is uploaded, so a refusal stores nothing, and
 * again where the submission is written, under the Schulbegleiter's
 * hand-over lock: a request for the admin's queue (writeOpenRequest), and the
 * entry of a planned Vertretung, after the child's lock
 * (runInOwnEntryTransaction, #526).
 */
async function assertSubmissionMonthOpen(userId: string, date: Date, db?: Db) {
  const [handedOver] = await findHandedOverMonths(
    userId,
    [{ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 }],
    db,
  );
  assertMonthNotLocked(handedOver);
}

/**
 * Stores a request for the admin's queue, signed with the image the
 * Schulbegleiter just uploaded. The hand-over of the request's month waits
 * until it is decided (F11), so it is written under the Schulbegleiter's
 * hand-over lock, after checking once more that the month is not handed
 * over (src/lib/month-handover.ts): a hand-over at the same moment either
 * counts this request and is refused, or was first, and this is refused.
 * A refused request keeps no image that signs nothing.
 */
async function writeOpenRequest(
  actor: AuditActor,
  data: Parameters<typeof createPendingVertretungRequest>[0],
) {
  const { substituteUserId, date, signatureKey } = data;
  return writeSignedOrDeleteSignature(
    signatureKey,
    "PendingVertretungRequest",
    () =>
      runInHandOverTransaction(substituteUserId, async (tx) => {
        await assertSubmissionMonthOpen(substituteUserId, date, tx);
        return createPendingVertretungRequest(data, actor, tx);
      }),
  );
}

/**
 * Refuses to assign a request whose day lies in a month the Schulbegleiter
 * has handed over to the teacher: the entry it would create is signed, so it
 * would be billed without being in the total the teacher signed. The
 * hand-over waits for open requests (F11), so this is a safety net, for
 * requests sent before that rule. Run it in the transaction that assigns, after the
 * claim, so the claim rolls back. A hand-over can't slip in after this check:
 * while the claim is not committed, the hand-over still counts the request as
 * open and is refused.
 */
async function assertRequestMonthNotHandedOver(
  request: { substituteUserId: string; date: Date },
  db: Db,
) {
  const [handedOver] = await findHandedOverMonths(
    request.substituteUserId,
    [
      {
        year: request.date.getUTCFullYear(),
        month: request.date.getUTCMonth() + 1,
      },
    ],
    db,
  );
  if (handedOver) {
    throw new UserError(
      `Der Monat wurde bereits an die Lehrkraft übergeben (${MONTHS_LONG[handedOver.month - 1]} ${handedOver.year}). Der Antrag kann deshalb nicht mehr zugeordnet, nur noch abgelehnt werden.`,
    );
  }
}

/**
 * Refuses an entry when the Schulbegleiter already has one for the child at
 * an overlapping time (#412), naming its time: to the Schulbegleiter when
 * they enter a Vertretung, to the admin who assigns a request. Run it in the
 * transaction that writes, after the child's lock.
 */
async function assertNoOverlappingEntry(
  slot: EntrySlot,
  to: "schulbegleiter" | "admin",
  db?: Db,
) {
  const [existing] = await findOverlappingEntries(slot, db);
  if (existing) throw new UserError(overlapRefusal(existing, to, "child"));
}

/**
 * Refuses a Vertretung's work entry on a day the child's school is off, a
 * public or school holiday of its holiday plan (#424), naming the day: to the
 * Schulbegleiter when they record a Vertretung planned for them, to the admin
 * who assigns a request to the child.
 */
async function assertNoSchoolHoliday(childId: string, date: Date, db?: Db) {
  const holiday = await findHolidayOfChild(childId, date, db);
  if (holiday) throw new UserError(entryHolidayRefusal(date, holiday));
}

/**
 * The children the Schulbegleiter sees anyway whose name the typed one is:
 * those with a Vertretung planned for them that day that they see
 * (`planned`), and those they support with a Zuweisung, on any weekday. The
 * entry form asks about these children, from what the start page holds
 * (src/lib/own-child-answer.ts), and only these count, so whether the typed
 * name is also that of another child never changes what the Schulbegleiter
 * is asked or gets back (decided 2026-12-23 and 2026-12-24). The Vertretung
 * route works these out itself; indirect service gets the same set from its
 * caller (childrenSeenOnDay, see the facade's decideTypedName).
 */
async function ownChildrenNamed(
  nameText: string,
  substituteUserId: string,
  date: Date,
): Promise<{ childId: string; planned: boolean }[]> {
  const [blocks, own] = await Promise.all([
    listPlannedVertretungBlocks({ substituteUserId, date }),
    listOwnAssignedChildren(substituteUserId),
  ]);
  const planned = new Set(
    blocks.filter((b) => isChildNamed(b.child, nameText)).map((b) => b.childId),
  );
  const named = new Set([
    ...planned,
    ...own.filter((c) => isChildNamed(c, nameText)).map((c) => c.id),
  ]);
  return [...named].map((childId) => ({
    childId,
    planned: planned.has(childId),
  }));
}

/**
 * The refusal of an answer that names a child the Schulbegleiter doesn't see
 * under the typed name that day. The same for every such child, whether or
 * not it exists, so the answer says nothing about other children.
 */
const ANSWER_OUT_OF_DATE =
  "Die Auswahl des Kindes passt nicht mehr. Bitte laden Sie die Seite neu und versuchen Sie es erneut.";

/** One of the Schulbegleiter's children of the day with the typed name. */
type OwnChild = { childId: string };

/**
 * What a submission by a typed name does (decided 2026-12-24):
 * - "own": "Ja" for one of the Schulbegleiter's children of that day with
 *   the name (ownChildrenNamed for a Vertretung, childrenSeenOnDay for
 *   indirect service). The entry is saved for it, as it always was.
 *   An answer for any other child is refused before anything is stored.
 * - "open": "Nein, ein anderes Kind", or no answer for a name of one of
 *   their children (the page was out of date, or the date lies outside
 *   what it loaded). The request goes to the admins' queue, open: no name is
 *   matched, the admin picks the child.
 * - "byName": no answer for any other name. Matched on submission when
 *   exactly one child has the name, and checked by an admin later, as
 *   before.
 * The Schulbegleiter gets the same answer for "open" and "byName".
 */
export type TypedNameDecision<C extends OwnChild = OwnChild> =
  ({ kind: "own" } & C) | { kind: "open" } | { kind: "byName" };

/**
 * The decision (TypedNameDecision) from the answer and `own`, the
 * Schulbegleiter's children of that day with the typed name.
 */
function decideFromAnswer<C extends OwnChild>(
  own: C[],
  answer: OwnChildAnswer | undefined,
): TypedNameDecision<C> {
  if (answer?.answer === "yes") {
    const chosen = own.find((c) => c.childId === answer.childId);
    if (!chosen) throw new UserError(ANSWER_OUT_OF_DATE);
    return { kind: "own", ...chosen };
  }
  if (answer?.answer === "no" || own.length > 0) return { kind: "open" };
  return { kind: "byName" };
}

/**
 * The blocks of a Vertretung for the child on the day that has none planned
 * yet: the child's Stundenplan that weekday, or the entered time when it has
 * none.
 */
async function vertretungBlocks(
  childId: string,
  date: Date,
  times: { startTime: string; endTime: string },
) {
  const weekday = (date.getUTCDay() + 6) % 7;
  const schedules = await getScheduleTimeBlocks(childId, weekday);
  return schedules.length > 0
    ? schedules.map((s) => ({ startTime: s.startTime, endTime: s.endTime }))
    : [{ startTime: times.startTime, endTime: times.endTime }];
}

/**
 * Writes a Vertretung matched to a child as matching on submission always
 * wrote it, so the entry is billed the same: the day's blocks (unless the
 * Schulbegleiter has blocks for the child that day already), the request as
 * RESOLVED with the matched child, and the signed work entry, linked to the
 * request so that undoing the Vertretung finds it. Run it in the transaction
 * that holds the child's lock.
 */
async function insertMatchedVertretung(
  actor: AuditActor,
  open: OpenRequestData,
  match: {
    childId: string;
    blocks: { startTime: string; endTime: string }[];
    awaitingAdminCheck: boolean;
  },
  tx: Db,
) {
  const { childId, blocks, awaitingAdminCheck } = match;
  const { substituteUserId, date, startTime, endTime, signatureKey } = open;
  if (!(await hasVertretungBlocks({ childId, substituteUserId, date }, tx))) {
    await insertChildVertretungBlocks(
      { childId, substituteUserId, date, blocks },
      tx,
    );
  }
  const request = await createPendingVertretungRequest(
    {
      ...open,
      matchedChildId: childId,
      status: PendingVertretungStatus.RESOLVED,
      awaitingAdminCheck,
    },
    actor,
    tx,
  );
  const event = await insertVertretungWorkEvent(
    {
      childId,
      userId: substituteUserId,
      date,
      startTime,
      endTime,
      signatureKey,
      requestId: request.id,
    },
    actor,
    tx,
  );
  return { request, event };
}

/**
 * The data of a request as the Schulbegleiter typed it, and when they sent
 * it, open for the admin's queue: what writeOpenRequest stores.
 */
type OpenRequestData = Parameters<typeof createPendingVertretungRequest>[0];

/**
 * Writes a Vertretung whose typed name matched one child that the
 * Schulbegleiter doesn't see (insertMatchedVertretung): the same records, so
 * it is billed as before. The request waits for an admin's check ("Zu
 * prüfen"), and until then the Schulbegleiter sees it as open, like one whose
 * name matched no child.
 *
 * An entry that would overlap one the Schulbegleiter has for the child at
 * that time (#412) is not matched: the request goes to the admin's queue as
 * open, and the admin's decision refuses the overlap. So the Schulbegleiter
 * gets no answer that depends on the child. Written under the child's lock
 * and the hand-over lock, after checking once more that the month is open.
 */
async function writeMatchedVertretung(
  actor: AuditActor,
  open: OpenRequestData,
  childId: string,
) {
  const { substituteUserId, date, signatureKey } = open;
  const blocks = await vertretungBlocks(childId, date, open);
  // A refused write leaves no image that signs nothing (#412).
  return writeSignedOrDeleteSignature(signatureKey, "Event", () =>
    runInOwnEntryTransaction(substituteUserId, childId, async (tx) => {
      await assertSubmissionMonthOpen(substituteUserId, date, tx);
      const { startTime, endTime } = open;
      const slot = {
        userId: substituteUserId,
        childId,
        date,
        startTime,
        endTime,
      };
      const [overlapping] = await findOverlappingEntries(slot, tx);
      if (overlapping) return createPendingVertretungRequest(open, actor, tx);
      return insertMatchedVertretung(
        actor,
        open,
        { childId, blocks, awaitingAdminCheck: true },
        tx,
      );
    }),
  );
}

/**
 * Writes indirect service whose typed name matched one child that the
 * Schulbegleiter doesn't see: the signed indirect entry, billed as an entry
 * by a matched name always was, and the request it comes from, as RESOLVED
 * with the matched child and linked to the entry, as an admin's assignment
 * of the request writes them (resolveIndirect). The request waits for an
 * admin's check, and until then the Schulbegleiter sees it as open. An entry
 * that would overlap one the Schulbegleiter has for the child (#412) is not
 * matched: the request goes to the admin's queue as open (see
 * writeMatchedVertretung).
 */
async function writeMatchedIndirect(
  actor: AuditActor,
  open: OpenRequestData & { note: string },
  childId: string,
) {
  const { substituteUserId, date, startTime, endTime, signatureKey, note } =
    open;
  return writeSignedOrDeleteSignature(signatureKey, "Event", () =>
    runInOwnEntryTransaction(substituteUserId, childId, async (tx) => {
      await assertSubmissionMonthOpen(substituteUserId, date, tx);
      const slot = {
        userId: substituteUserId,
        childId,
        date,
        startTime,
        endTime,
      };
      const [overlapping] = await findOverlappingEntries(slot, tx);
      if (overlapping) return createPendingVertretungRequest(open, actor, tx);
      const request = await createPendingVertretungRequest(
        {
          ...open,
          matchedChildId: childId,
          status: PendingVertretungStatus.RESOLVED,
          awaitingAdminCheck: true,
        },
        actor,
        tx,
      );
      await insertIndirectWorkEvent(
        {
          childId,
          userId: substituteUserId,
          date,
          startTime,
          endTime,
          signatureKey,
          note,
          requestId: request.id,
        },
        actor,
        tx,
      );
      return request;
    }),
  );
}

/**
 * Withdraws the Schulbegleiter's own request together with the entries that
 * were made from it (every version of them, however often an admin corrected
 * or restored them) and, for a Vertretung, its blocks of that day, unless
 * another of their Vertretungen for the child that day relies on them. Other
 * entries of the Schulbegleiter for that child and day stay. Refused, with
 * nothing changed, if the request's own day or any entry it would withdraw
 * lies in a month the Schulbegleiter has already handed over to the teacher.
 */
async function withdrawRequestWithEntries(
  request: PendingVertretungRequest,
  actor: AuditActor,
) {
  const userId = actor.userId;
  const requestId = request.id;
  const indirect = request.kind === PendingRequestKind.INDIRECT;
  const childId = request.resolvedChildId ?? request.matchedChildId;
  // Under the child's lock, as every change of the child's entries, and
  // then the hand-over lock, so a hand-over at the same moment either
  // counts the entries as they were, or was first, and the undo is refused
  // below (#526).
  await runInOwnEntryTransaction(userId, childId, async (tx) => {
    // The entries are found by their link to the request, so this needs no
    // child: it also finds them after the child was deleted.
    const entries = await findVertretungEntryVersions(
      {
        userId,
        requestId,
        type: indirect ? EventType.INDIRECT : EventType.WORK,
      },
      tx,
    );
    // A month handed over to the teacher is locked, as it is for a single
    // entry (TimesheetFacade.deleteEvent). The request's own day counts,
    // even when no entry to withdraw lies there any more (an admin moved it
    // to another month, or the SB withdrew it), because the undo also
    // removes that day's blocks. So does every entry the undo would
    // withdraw, also a correction an admin moved to another month.
    const months = new Map(
      [request.date, ...entries.map((e) => e.date)].map((date) => {
        const year = date.getUTCFullYear();
        const month = date.getUTCMonth() + 1;
        return [`${year}-${month}`, { year, month }];
      }),
    );
    const [handedOver] = await findHandedOverMonths(
      userId,
      [...months.values()],
      tx,
    );
    if (handedOver) {
      throw new UserError(
        `Die ${indirect ? "indirekte Leistung" : "Vertretung"} kann nicht mehr gelöscht werden: Der ${MONTHS_LONG[handedOver.month - 1]} ${handedOver.year} wurde bereits an die Lehrkraft übergeben und ist gesperrt. Bitte wenden Sie sich an die Verwaltung.`,
      );
    }
    await softDeleteVertretungWorkEvents(
      entries,
      requestId,
      actor,
      tx,
      indirect ? "indirect-request-withdrawn" : "vertretung-withdrawn",
    );
    // The day's blocks go, unless another of the Schulbegleiter's
    // Vertretungen for the child that day still relies on them: two matched
    // on submission share the blocks the first one created.
    if (childId && !indirect) {
      await deleteVertretungBlocksOfRequest(
        {
          childId,
          substituteUserId: userId,
          date: request.date,
          exceptRequestId: requestId,
        },
        tx,
      );
    }
    await deletePendingVertretungRequestById(requestId, actor, tx);
  });
}

/**
 * A request the way its Schulbegleiter sees it on their start page. One
 * matched on submission that an admin has not checked yet reads as open,
 * exactly like one whose name matched no child (decided 2026-12-23).
 */
function asSeenBySchulbegleiter(request: PendingVertretungRequest) {
  const unchecked = request.awaitingAdminCheck;
  return {
    id: request.id,
    date: request.date,
    childNameText: request.childNameText,
    startTime: request.startTime,
    endTime: request.endTime,
    note: request.note,
    status: unchecked ? PendingVertretungStatus.PENDING : request.status,
    // The child an admin assigned, or the one matched on submission once an
    // admin has checked it.
    childId: unchecked
      ? null
      : (request.resolvedChildId ?? request.matchedChildId),
  };
}

/**
 * A child as the admin's lists and the child picker of Handlungsbedarf show
 * it: the name, and what tells it apart from a child of the same name (its
 * school, cost bearer, pool and regular Schulbegleiter).
 */
function childOption(
  child: Awaited<ReturnType<typeof listChildOptions>>[number],
): ChildOption {
  return {
    id: child.id,
    firstName: child.firstName,
    lastName: child.lastName,
    schoolName: child.school?.name ?? null,
    kostentraegerName: child.kostentraeger?.name ?? null,
    poolName: child.pool?.name ?? null,
    assistantNames: child.assignments.map((a) => a.profile.name),
  };
}

/**
 * Assigns the open Vertretung request to the child, as an admin's decision
 * does: claims it (only a PENDING one), then writes the day's blocks and the
 * signed work entry, linked to the request. Refused, and the claim rolled
 * back, on a day the child's school is off (#424), at a time the
 * Schulbegleiter has an entry for the child already (#412), or in a month
 * they handed over. Run it in the transaction that holds the child's lock.
 */
async function assignVertretung(
  request: PendingVertretungRequest,
  childId: string,
  timeBlocks: { startTime: string; endTime: string }[],
  actor: AuditActor,
  tx: Db,
) {
  const { id, date } = request;
  // Resolving first claims the request (only a PENDING one), so a second,
  // concurrent decision rolls back before it writes anything.
  const resolved = await resolveRequest(id, childId, actor, tx);
  await assertRequestMonthNotHandedOver(request, tx);
  // The entry is direct work: not on a day the child's school is off
  // (#424). Nor may it give the Schulbegleiter a second one for the
  // child at that time (#412). Refusing rolls the claim back.
  await assertNoSchoolHoliday(childId, date, tx);
  await assertNoOverlappingEntry(
    {
      userId: request.substituteUserId,
      childId,
      date,
      startTime: request.startTime,
      endTime: request.endTime,
    },
    "admin",
    tx,
  );

  await deleteChildVertretungForSubstitute(
    { childId, substituteUserId: request.substituteUserId, date },
    tx,
  );
  await insertChildVertretungBlocks(
    {
      childId,
      substituteUserId: request.substituteUserId,
      date,
      blocks: timeBlocks,
    },
    tx,
  );

  // Create a signed work Event so the Einsatz appears in the child's calendar.
  // The SB already signed the request — reuse the same signatureKey.
  // The request's id links the entry to the request: undoing the
  // Vertretung (deleteOwnVertretung) finds the entry by it, so an entry
  // created without it would stay, and stay billed, after the undo.
  await insertVertretungWorkEvent(
    {
      childId,
      userId: request.substituteUserId,
      date,
      startTime: request.startTime,
      endTime: request.endTime,
      signatureKey: request.signatureKey,
      requestId: id,
    },
    actor,
    tx,
  );

  return resolved;
}

/**
 * Assigns the open indirect-service request to the child, as an admin's
 * decision does: claims it, then writes the signed indirect entry with the
 * request's times and note, linked to the request. Refused, and the claim
 * rolled back, at a time the Schulbegleiter has an entry for the child
 * already (#412), or in a month they handed over. Run it in the transaction
 * that holds the child's lock.
 */
async function assignIndirect(
  request: PendingVertretungRequest,
  childId: string,
  actor: AuditActor,
  tx: Db,
) {
  if (!request.note) throw new UserError("Antrag enthält keine Notiz.");
  const resolved = await resolveRequest(request.id, childId, actor, tx);
  await assertRequestMonthNotHandedOver(request, tx);
  // As for a Vertretung: refusing rolls the claim back (#412).
  await assertNoOverlappingEntry(
    {
      userId: request.substituteUserId,
      childId,
      date: request.date,
      startTime: request.startTime,
      endTime: request.endTime,
    },
    "admin",
    tx,
  );
  await insertIndirectWorkEvent(
    {
      childId,
      userId: request.substituteUserId,
      date: request.date,
      startTime: request.startTime,
      endTime: request.endTime,
      signatureKey: request.signatureKey,
      note: request.note,
      requestId: request.id,
    },
    actor,
    tx,
  );
  return resolved;
}

/** The refusal when a match was confirmed or taken back meanwhile. */
const MATCH_GONE =
  "Diese Zuordnung wurde bereits bestätigt, geändert oder zurückgezogen. Bitte laden Sie die Seite neu.";

/** A request matched on submission that an admin may still take back. */
async function findUncheckedMatch(id: string) {
  const request = await findRequestById(id);
  if (!request?.awaitingAdminCheck) {
    throw new UserError(MATCH_GONE);
  }
  return request;
}

// Every write records who did it (the actor, passed down from the action) in
// the audit log, in the same transaction as the change.
export const VertretungRequestsFacade = {
  // The actor is the Schulbegleiter submitting their own Vertretung.
  async create(
    actor: AuditActor,
    input: CreateVertretungRequestInput,
  ): Promise<CreateByNameResult> {
    // When the Schulbegleiter sent it, taken before anything else: every
    // path that writes a request stores it as the request's `createdAt`,
    // which orders a day's requests "in the order they were sent".
    const sentAt = new Date();
    const substituteUserId = actor.userId;
    const parsed = CreateVertretungRequestSchema.parse(input);
    assertNotFutureDate(parsed.date);
    const date = parseIsoDate(parsed.date);
    // Whether it is recorded at once or goes to the admin, the Vertretung
    // becomes the Schulbegleiter's own signed entry.
    await assertSubmissionMonthOpen(substituteUserId, date);
    // The user ID in the path puts the file into the Schulbegleiter's own
    // folder, so it is deleted with them even after the request is withdrawn
    // (school-assistants signatureFolderPrefixes).
    const signatureKey = `signatures/vertretung-requests/${substituteUserId}/${randomUUID()}.png`;

    const decision = decideFromAnswer(
      await ownChildrenNamed(parsed.childNameText, substituteUserId, date),
      parsed.ownChildAnswer,
    );
    if (decision.kind === "own") {
      // The child the Schulbegleiter confirmed, one they see anyway, gets the
      // entry right away, as it always did: not on a day the child's school
      // is off (#424), and not at a time the Schulbegleiter has for the child
      // already (#412).
      // Checked before the signature is stored, so a refused Vertretung
      // stores nothing; the overlap again under the child's lock when the
      // entry is written.
      const { childId, planned } = decision;
      const slot = {
        userId: substituteUserId,
        childId,
        date,
        startTime: parsed.startTime,
        endTime: parsed.endTime,
      };
      await assertNoSchoolHoliday(childId, date);
      await assertNoOverlappingEntry(slot, "schulbegleiter");
      const blocks = planned
        ? []
        : await vertretungBlocks(childId, date, parsed);
      await uploadSignaturePng(signatureKey, parsed.signaturePngBase64);
      // A refused write leaves no image that signs nothing (#412).
      await writeSignedOrDeleteSignature(signatureKey, "Event", () =>
        runInOwnEntryTransaction(substituteUserId, childId, async (tx) => {
          await assertSubmissionMonthOpen(substituteUserId, date, tx);
          await assertNoOverlappingEntry(slot, "schulbegleiter", tx);
          // The admin's plan stays as it is, and the entry joins it; for a
          // child of their own, without a Vertretung planned that day, the
          // day's blocks and the request come with it.
          if (planned) {
            await insertVertretungWorkEvent(
              { ...slot, signatureKey },
              actor,
              tx,
            );
          } else {
            await insertMatchedVertretung(
              actor,
              {
                substituteUserId,
                childNameText: parsed.childNameText,
                date,
                startTime: parsed.startTime,
                endTime: parsed.endTime,
                signatureKey,
                matchedChildId: null,
                matchConfidence: null,
                status: PendingVertretungStatus.PENDING,
                createdAt: sentAt,
              },
              { childId, blocks, awaitingAdminCheck: false },
              tx,
            );
          }
        }),
      );
      return { status: "CREATED" };
    }

    // Every other name, and "Nein, ein anderes Kind", takes the same steps
    // and gets the same answer, whether or not it is the name of a child:
    // the request, open for the admin's queue, or, for a name without an
    // answer, matched to the one child the name matches exactly and checked
    // by an admin later (writeMatchedVertretung). A child whose school is off
    // that day is not matched: the admin's decision refuses the day
    // (resolve), not the Schulbegleiter's form.
    const match =
      decision.kind === "byName"
        ? await exactMatchChild(parsed.childNameText)
        : null;
    const childId =
      match && !(await findHolidayOfChild(match.childId, date))
        ? match.childId
        : null;
    await uploadSignaturePng(signatureKey, parsed.signaturePngBase64);
    const open: OpenRequestData = {
      substituteUserId,
      childNameText: parsed.childNameText,
      date,
      startTime: parsed.startTime,
      endTime: parsed.endTime,
      signatureKey,
      matchedChildId: null,
      matchConfidence: null,
      status: PendingVertretungStatus.PENDING,
      createdAt: sentAt,
    };
    if (childId) await writeMatchedVertretung(actor, open, childId);
    else await writeOpenRequest(actor, open);
    return { status: "QUEUED" };
  },

  async countPending() {
    return countPendingRequests();
  },

  async resolve(
    id: string,
    actor: AuditActor,
    input: ResolveVertretungRequestInput,
  ) {
    const parsed = ResolveVertretungRequestSchema.parse(input);

    const request = await findRequestById(id);
    if (!request) throw new UserError("Antrag nicht gefunden.");
    // An indirect-service request is assigned with resolveIndirect: as a
    // Vertretung it would become direct work with Vertretung blocks, and lose
    // its note (#463).
    if (request.kind !== PendingRequestKind.VERTRETUNG) {
      throw new UserError("Antrag ist keine Vertretung.");
    }
    if (request.status !== PendingVertretungStatus.PENDING) {
      throw new UserError("Dieser Antrag wurde bereits bearbeitet.");
    }

    const date = request.date;
    const timeBlocks = await vertretungBlocks(parsed.childId, date, request);

    return runInChildTransaction(parsed.childId, (tx) =>
      assignVertretung(request, parsed.childId, timeBlocks, actor, tx),
    );
  },

  /**
   * The Schulbegleiter's own open and assigned Vertretung requests in the
   * range, as they see them (asSeenBySchulbegleiter).
   */
  async listForUser(userId: string, from: Date, to: Date) {
    return (await listRequestsForUser(userId, from, to)).map(
      asSeenBySchulbegleiter,
    );
  },

  /** Every request a user submitted, any status (data-subject export). */
  async listAllForUserDataExport(userId: string) {
    return listAllRequestsForUserDataExport(userId);
  },

  /** The requests matched to a child, any status (data-subject export). */
  async listForChildDataExport(childId: string) {
    return listRequestsForChildDataExport(childId);
  },

  /**
   * The Schulbegleiter's own indirect-service requests in the range that
   * they see as open: open ones, and those matched on submission that an
   * admin has not checked yet.
   */
  async listIndirectForUser(userId: string, from: Date, to: Date) {
    return (await listIndirectRequestsForUser(userId, from, to)).map(
      asSeenBySchulbegleiter,
    );
  },

  /**
   * The Schulbegleiter's requests matched on submission that an admin has
   * not checked yet: the entries linked to them, and a Vertretung's blocks,
   * stay out of the Schulbegleiter's own views until then.
   */
  async listUncheckedMatchesForUser(userId: string) {
    return listUncheckedMatchesForUser(userId);
  },

  /**
   * The Schulbegleiter withdraws a request they see as open. One matched on
   * submission that an admin has not checked yet looks open to them, so
   * withdrawing it works the same: its entry and, for a Vertretung, its
   * blocks go with it.
   */
  async deleteOwn(id: string, actor: AuditActor) {
    const request = await findRequestById(id);
    if (
      request?.awaitingAdminCheck &&
      request.substituteUserId === actor.userId
    ) {
      return withdrawRequestWithEntries(request, actor);
    }
    return deleteOwnRequest(id, actor);
  },

  /**
   * Fully undoes a Vertretung the SB created via free-text (assigned by an
   * admin, or matched on submission): withdraws its entries, its blocks of
   * that day and the request itself (withdrawRequestWithEntries).
   */
  async deleteOwnVertretung(requestId: string, actor: AuditActor) {
    const request = await findRequestById(requestId);
    if (!request) throw new UserError("Antrag nicht gefunden.");
    if (request.substituteUserId !== actor.userId) {
      throw new UserError("Keine Berechtigung.");
    }
    await withdrawRequestWithEntries(request, actor);
  },

  async reject(id: string, actor: AuditActor) {
    const request = await findRequestById(id);
    if (!request) throw new UserError("Antrag nicht gefunden.");
    if (request.status !== PendingVertretungStatus.PENDING) {
      throw new UserError("Dieser Antrag wurde bereits bearbeitet.");
    }
    return rejectRequest(id, actor);
  },

  /**
   * What indirect service by a typed name does (TypedNameDecision), from the
   * Schulbegleiter's answer to the form's question and `childrenOfDay`, the
   * children they see that day. The caller, createIndirectEventByName, takes
   * these from childrenSeenOnDay, the list indirect service by a child's id
   * is checked against too, so both routes save at once for the same
   * children (decided 2026-12-24). Refuses an answer for a child that isn't
   * among them under the name. create() decides a Vertretung's name itself,
   * from the same children (ownChildrenNamed).
   */
  decideTypedName(
    childrenOfDay: { id: string; firstName: string; lastName: string }[],
    nameText: string,
    answer: OwnChildAnswer | undefined,
  ): TypedNameDecision {
    return decideFromAnswer(
      childrenOfDay
        .filter((child) => isChildNamed(child, nameText))
        .map((child) => ({ childId: child.id })),
      answer,
    );
  },

  /**
   * Indirect service by a typed name that is not saved at once for a child
   * the Schulbegleiter confirmed (the caller, the use case
   * createIndirectEventByName, has decided that with decideTypedName). It
   * takes the same steps and gives the same answer whether or not the name
   * is that of a child: the request, open for the admin's queue, or, with
   * `matchByName` (a name without an answer), matched to the one child the
   * name matches exactly and checked by an admin later
   * (writeMatchedIndirect).
   */
  async createIndirectRequest(
    actor: AuditActor,
    input: CreateIndirectPendingRequestInput,
    { matchByName }: { matchByName: boolean },
  ): Promise<CreateByNameResult> {
    // When the Schulbegleiter sent it, taken before anything else, as in
    // create().
    const sentAt = new Date();
    const substituteUserId = actor.userId;
    const parsed = CreateIndirectPendingRequestSchema.parse(input);
    assertNotFutureDate(parsed.date);
    const date = parseIsoDate(parsed.date);
    await assertSubmissionMonthOpen(substituteUserId, date);

    // In the Schulbegleiter's own folder, see create().
    const signatureKey = `signatures/indirect-requests/${substituteUserId}/${randomUUID()}.png`;
    const match = matchByName
      ? await exactMatchChild(parsed.childNameText)
      : null;
    await uploadSignaturePng(signatureKey, parsed.signaturePngBase64);

    const open = {
      kind: PendingRequestKind.INDIRECT,
      substituteUserId,
      childNameText: parsed.childNameText,
      date,
      startTime: parsed.startTime,
      endTime: parsed.endTime,
      signatureKey,
      note: parsed.note,
      matchedChildId: null,
      matchConfidence: null,
      status: PendingVertretungStatus.PENDING,
      createdAt: sentAt,
    };
    if (match) await writeMatchedIndirect(actor, open, match.childId);
    else await writeOpenRequest(actor, open);
    return { status: "QUEUED" };
  },

  /**
   * The admin's list of Vertretung or indirect-service requests in
   * Handlungsbedarf, by date (decided 2026-12-23), then time, then in the
   * order they were sent (byQueueOrder): the open requests and the requests
   * matched to a child on submission that wait for the admin's confirmation
   * (QueueRow). A match comes with the child and what tells it apart from a
   * child of the same name. The shared-name notes of 2026-12-23
   * (shared_name_check) are no longer read (decided 2026-12-24).
   */
  async listQueue(kind: PendingRequestKind): Promise<QueueRow[]> {
    const requests = await listQueueRequests(kind);
    const open = requests.filter((r) => !r.awaitingAdminCheck);
    const counts = await countExactMatches(open.map((r) => r.childNameText));
    const matchingChildCount = new Map(open.map((r, i) => [r.id, counts[i]]));
    const children = new Map(
      (
        await listChildOptions(requests.flatMap((r) => r.matchedChildId ?? []))
      ).map((c) => [c.id, childOption(c)]),
    );
    const childOf = (childId: string | null) =>
      (childId && children.get(childId)) || null;
    const indirect = kind === PendingRequestKind.INDIRECT;
    return requests
      .sort((a, b) => byQueueOrder(a, b))
      .map((r) => ({
        id: r.id,
        state: r.awaitingAdminCheck ? ("match" as const) : ("open" as const),
        date: formatIsoDateUtc(r.date),
        startTime: r.startTime,
        endTime: r.endTime,
        substituteUserName: r.substituteUser.name,
        childNameText: r.childNameText,
        matchingChildCount: matchingChildCount.get(r.id) ?? null,
        note: indirect ? r.note : null,
        child: r.awaitingAdminCheck ? childOf(r.matchedChildId) : null,
      }));
  },

  /**
   * Every child for the child picker of Handlungsbedarf, with what tells it
   * apart from a child of the same name (childOption).
   */
  async listChildOptions() {
    return (await listChildOptions()).map(childOption);
  },

  /**
   * "Anderes Kind": an admin takes back the match of a request that waits
   * for their confirmation, and assigns another child, as for an open
   * request (decided 2026-12-23). In one transaction: the match's entry and
   * a Vertretung's blocks go (src/lib/unchecked-match.ts), and the request is
   * assigned to the child with the checks of every assignment (resolve,
   * resolveIndirect). A refusal changes nothing: the match stays as it was.
   * It changes the Schulbegleiter's existing entries, so it takes the locks
   * of such a change first (#587): both children, then the Schulbegleiter's
   * profile and user row.
   */
  async reassignMatch(
    id: string,
    actor: AuditActor,
    input: ResolveVertretungRequestInput,
  ) {
    const { childId } = ResolveVertretungRequestSchema.parse(input);
    const request = await findUncheckedMatch(id);
    if (childId === request.matchedChildId) {
      throw new UserError(
        "Dieses Kind ist bereits zugeordnet. Bitte wählen Sie ein anderes Kind, oder bestätigen Sie die Zuordnung.",
      );
    }
    const indirect = request.kind === PendingRequestKind.INDIRECT;
    const timeBlocks = indirect
      ? []
      : await vertretungBlocks(childId, request.date, request);
    return runInOwnEntryTransaction(
      request.substituteUserId,
      [request.matchedChildId, childId],
      async (tx) => {
        const open = await undoMatch(id, actor, "other-child", tx);
        if (!open) {
          throw new UserError(MATCH_GONE);
        }
        return indirect
          ? assignIndirect(open, childId, actor, tx)
          : assignVertretung(open, childId, timeBlocks, actor, tx);
      },
    );
  },

  /**
   * "Ablehnen" on a request matched on submission: an admin takes back the
   * match and declines the request, as an open one (decided 2026-12-23). In
   * one transaction, under the locks of a change of the Schulbegleiter's
   * entries (#587): the match's entry and a Vertretung's blocks go
   * (src/lib/unchecked-match.ts), and the request is declined.
   */
  async rejectMatch(id: string, actor: AuditActor) {
    const request = await findUncheckedMatch(id);
    return runInOwnEntryTransaction(
      request.substituteUserId,
      [request.matchedChildId],
      async (tx) => {
        const open = await undoMatch(id, actor, "rejected", tx);
        if (!open) {
          throw new UserError(MATCH_GONE);
        }
        return rejectRequest(id, actor, tx);
      },
    );
  },

  /**
   * "Bestätigen" in Handlungsbedarf: an admin confirms requests matched on
   * submission, which the Schulbegleiter then sees as assigned to the
   * child. Refused when none of them waits any more (confirmed or taken
   * back by another admin, or withdrawn by the Schulbegleiter). Returns how
   * many were confirmed.
   */
  async markChecked(actor: AuditActor, input: MarkRequestsCheckedInput) {
    const { ids } = MarkRequestsCheckedSchema.parse(input);
    const checked = await markChecked(ids, actor);
    if (checked === 0) {
      throw new UserError(
        "Diese Zuordnungen wurden bereits bestätigt, geändert oder zurückgezogen. Bitte laden Sie die Seite neu.",
      );
    }
    return { checked };
  },

  async countPendingIndirect() {
    return countPendingRequests(PendingRequestKind.INDIRECT);
  },

  /**
   * Admin ordnet einen unentschiedenen INDIRECT-Antrag einem Kind zu. Erzeugt
   * ein INDIRECT-Event (mit ursprünglicher Signatur, Zeiten, Notiz) und
   * markiert die Anfrage als RESOLVED.
   */
  async resolveIndirect(
    id: string,
    actor: AuditActor,
    input: ResolveIndirectRequestInput,
  ) {
    const parsed = ResolveIndirectRequestSchema.parse(input);

    const request = await findRequestById(id);
    if (!request) throw new UserError("Antrag nicht gefunden.");
    if (request.kind !== PendingRequestKind.INDIRECT) {
      throw new UserError("Antrag ist keine indirekte Leistung.");
    }
    if (request.status !== PendingVertretungStatus.PENDING) {
      throw new UserError("Dieser Antrag wurde bereits bearbeitet.");
    }
    if (!request.note) {
      throw new UserError("Antrag enthält keine Notiz.");
    }

    return runInChildTransaction(parsed.childId, (tx) =>
      assignIndirect(request, parsed.childId, actor, tx),
    );
  },
};
