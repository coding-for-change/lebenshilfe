import "server-only";

import { randomUUID } from "crypto";
import { uploadSignaturePng } from "@/lib/storage";
import { writeSignedOrDeleteSignature } from "@/lib/signature-cleanup";
import {
  countExactMatches,
  exactMatchChildren,
  type ChildMatchResult,
} from "@/lib/child-matching";
import {
  CreateIndirectPendingRequestSchema,
  CreateVertretungRequestSchema,
  ResolveIndirectRequestSchema,
  ResolveVertretungRequestSchema,
  VertretungPrefillLookupSchema,
  type CreateIndirectPendingRequestInput,
  type CreateVertretungRequestInput,
  type ResolveIndirectRequestInput,
  type ResolveVertretungRequestInput,
  type VertretungPrefillLookupInput,
  type VertretungPrefillResult,
} from "./schemas";
import { MONTHS_LONG, parseIsoDate, timeToMinutes } from "@/lib/dates";
import type { AuditActor } from "@/lib/audit";
import {
  countPendingRequests,
  createPendingVertretungRequest,
  deleteChildVertretungForSubstitute,
  deleteOwnRequest,
  deletePendingVertretungRequestById,
  findExistingVertretungForSubstitute,
  findHandedOverMonths,
  findHolidayOfChild,
  findOverlappingEntries,
  findRequestById,
  findVertretungEntryVersions,
  findScheduleSourceForDate,
  findAssignmentSourcesForDate,
  insertChildVertretungBlocks,
  insertIndirectWorkEvent,
  insertVertretungWorkEvent,
  listAllRequestsForUserDataExport,
  listIndirectRequestsForUser,
  listPendingRequests,
  listRequestsForChildDataExport,
  listRequestsForUser,
  rejectRequest,
  resolveRequest,
  runInChildTransaction,
  runInHandOverTransaction,
  runInTransaction,
  softDeleteVertretungWorkEvents,
  type Db,
} from "./services";
import {
  PendingRequestKind,
  PendingVertretungStatus,
} from "@/generated/prisma";
import { UserError } from "@/lib/action-result";
import { assertNotFutureDate } from "@/lib/future-date";
import { assertMonthNotLocked } from "@/lib/month-lock";
import { overlapRefusal, type EntrySlot } from "@/lib/entry-overlap";
import { hasStundenplan, resolveDay } from "@/lib/schedule";
import {
  resolveAssignmentsOn,
  vertretungSpans,
  type AssignmentSource,
} from "@/lib/assignments";
import { formatIsoDateUtc } from "@/lib/utils";

/**
 * The child's Stundenplan blocks on a date: its own Stundenplan for that day,
 * else the weekly plan version in effect (shared `@/lib/schedule`).
 */
async function scheduleDayOn(childId: string, date: Date) {
  const { plan, day } = await findScheduleSourceForDate(childId, date);
  return resolveDay(
    plan
      ? [
          {
            id: plan.id,
            validFrom: formatIsoDateUtc(plan.validFrom),
            blocks: plan.blocks,
          },
        ]
      : [],
    day ? [{ date: formatIsoDateUtc(day.date), blocks: day.blocks }] : [],
    formatIsoDateUtc(date),
  );
}

async function scheduleBlocksOn(childId: string, date: Date) {
  return (await scheduleDayOn(childId, date)).blocks.map((b) => ({
    startTime: b.startTime,
    endTime: b.endTime,
  }));
}

/**
 * The Vertretung a Schulbegleiter's request books for a child on a date.
 * When exactly one other Schulbegleiter is assigned that date, it replaces
 * them and covers their Zuweisung within the Stundenplan (as one an admin
 * books). Otherwise — nobody or several assigned, or nothing of theirs to
 * cover — it replaces no one in particular and covers the whole
 * Stundenplan, or the requested time without one.
 */
async function vertretungToBook(
  childId: string,
  date: Date,
  substituteUserId: string,
  requested: { startTime: string; endTime: string },
): Promise<{
  replacedProfileId: string | null;
  blocks: { startTime: string; endTime: string }[];
}> {
  const iso = formatIsoDateUtc(date);
  const [day, raw] = await Promise.all([
    scheduleDayOn(childId, date),
    findAssignmentSourcesForDate(childId, date),
  ]);
  const blocks = day.blocks.map((b) => ({
    startTime: b.startTime,
    endTime: b.endTime,
  }));
  const fallback = {
    replacedProfileId: null,
    blocks: blocks.length > 0 ? blocks : [requested],
  };

  const sources = new Map<string, AssignmentSource>();
  const sourceOf = (row: {
    profileId: string;
    profile: { userId: string | null };
  }) => {
    if (row.profile.userId === substituteUserId) return null;
    const source = sources.get(row.profileId) ?? {
      childId,
      profileId: row.profileId,
      versions: [],
      days: [],
    };
    sources.set(row.profileId, source);
    return source;
  };
  for (const p of raw.plans) {
    sourceOf(p)?.versions.push({
      id: p.id,
      validFrom: formatIsoDateUtc(p.validFrom),
      blocks: p.blocks,
    });
  }
  for (const d of raw.days) {
    sourceOf(d)?.days.push({ date: iso, blocks: d.blocks });
  }
  const slots = resolveAssignmentsOn([...sources.values()], iso);
  const assigned = new Set(slots.map((s) => s.profileId));
  if (assigned.size !== 1) return fallback;

  const [replacedProfileId] = assigned;
  const spans = vertretungSpans(
    slots,
    hasStundenplan(day)
      ? { blocks: blocks.map((b) => ({ start: b.startTime, end: b.endTime })) }
      : null,
  );
  if (spans.length === 0) return fallback;
  return {
    replacedProfileId,
    blocks: spans.map((s) => ({ startTime: s.start, endTime: s.end })),
  };
}
import { entryHolidayRefusal } from "@/lib/entry-holiday";

/**
 * Refuses a submission for a day in a month the Schulbegleiter has handed
 * over to the teacher, as for an own entry (TimesheetFacade.createEvent).
 * Called before the signature is uploaded, so a refusal stores nothing. A
 * request for the admin's queue is checked again where it is written, under
 * the Schulbegleiter's hand-over lock (writeOpenRequest).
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
 * Schulbegleiter when the typed name matched the child, to the admin who
 * assigns a request to it.
 */
async function assertNoSchoolHoliday(childId: string, date: Date, db?: Db) {
  const holiday = await findHolidayOfChild(childId, date, db);
  if (holiday) throw new UserError(entryHolidayRefusal(date, holiday));
}

/**
 * The child a Vertretung's typed name stands for: the one child the name
 * matches exactly. When it matches several, the one of them the
 * Schulbegleiter has a Vertretung planned for on that day, at a time that
 * overlaps the entered one when there is one, if there is exactly one such
 * child: the entry form offers a planned Vertretung by the child's name.
 * Otherwise null, and the request goes to the admin's queue (#400).
 */
async function matchVertretungChild(
  nameText: string,
  substituteUserId: string,
  date: Date,
  times?: { startTime: string; endTime: string },
): Promise<ChildMatchResult | null> {
  const matches = await exactMatchChildren(nameText);
  if (matches.length < 2) return matches[0] ?? null;
  const planned = await Promise.all(
    matches.map((m) =>
      findExistingVertretungForSubstitute({
        childId: m.childId,
        date,
        substituteUserId,
        overlapping: times,
      }),
    ),
  );
  const plannedMatches = matches.filter((_, i) => planned[i]);
  return plannedMatches.length === 1 ? plannedMatches[0] : null;
}

/**
 * Adds to each open request how many children its typed name matches
 * exactly. The admin's queue shows a hint when that is two or more (#400).
 */
async function withMatchingChildCount<T extends { childNameText: string }>(
  requests: T[],
) {
  const counts = await countExactMatches(requests.map((r) => r.childNameText));
  return requests.map((r, i) => ({ ...r, matchingChildCount: counts[i] }));
}

// Every write records who did it (the actor, passed down from the action) in
// the audit log, in the same transaction as the change.
export const VertretungRequestsFacade = {
  // The actor is the Schulbegleiter submitting their own Vertretung.
  async create(actor: AuditActor, input: CreateVertretungRequestInput) {
    const substituteUserId = actor.userId;
    const parsed = CreateVertretungRequestSchema.parse(input);
    assertNotFutureDate(parsed.date);
    const date = parseIsoDate(parsed.date);
    // Whether the name matches a child or goes to the admin's queue, the
    // Vertretung becomes the Schulbegleiter's own signed entry.
    await assertSubmissionMonthOpen(substituteUserId, date);

    const match = await matchVertretungChild(
      parsed.childNameText,
      substituteUserId,
      date,
      { startTime: parsed.startTime, endTime: parsed.endTime },
    );
    // A matched child gets the entry right away: not on a day the child's
    // school is off (#424), and not at a time the Schulbegleiter has for the
    // child already (#412). Checked before the signature is stored, so a
    // refused Vertretung stores nothing; the overlap again under the child's
    // lock when the entry is written. A name that goes to the admin's queue
    // names no child yet; the admin's decision checks the day (resolve).
    if (match) await assertNoSchoolHoliday(match.childId, date);
    const slot = match && {
      userId: substituteUserId,
      childId: match.childId,
      date,
      startTime: parsed.startTime,
      endTime: parsed.endTime,
    };
    if (slot) await assertNoOverlappingEntry(slot, "schulbegleiter");

    // The user ID in the path puts the file into the Schulbegleiter's own
    // folder, so it is deleted with them even after the request is withdrawn
    // (school-assistants signatureFolderPrefixes).
    const signatureKey = `signatures/vertretung-requests/${substituteUserId}/${randomUUID()}.png`;
    await uploadSignaturePng(signatureKey, parsed.signaturePngBase64);

    if (match && slot) {
      // If a Vertretung already exists for this SB+child+date, leave it alone —
      // it was either set up by the admin or by a prior SB submission. Just
      // create the work Event and skip the request entirely. This preserves
      // the admin's assignment intact (no overwriting, no delete button).
      const existingVertretung = await findExistingVertretungForSubstitute({
        childId: match.childId,
        date,
        substituteUserId,
      });
      if (existingVertretung) {
        await writeSignedOrDeleteSignature(signatureKey, "Event", () =>
          runInChildTransaction(match.childId, async (tx) => {
            await assertNoOverlappingEntry(slot, "schulbegleiter", tx);
            await insertVertretungWorkEvent(
              {
                childId: match.childId,
                userId: substituteUserId,
                date,
                startTime: parsed.startTime,
                endTime: parsed.endTime,
                signatureKey,
              },
              actor,
              tx,
            );
          }),
        );
        return null;
      }

      // Exact name match, no prior assignment — create ChildVertretung + Event
      // and store the request as RESOLVED so the SB can later undo from the
      // dashboard if it was a mistake.
      const vertretung = await vertretungToBook(
        match.childId,
        date,
        substituteUserId,
        { startTime: parsed.startTime, endTime: parsed.endTime },
      );

      // A refused write leaves no image that signs nothing (#412).
      return writeSignedOrDeleteSignature(signatureKey, "Event", () =>
        runInChildTransaction(match.childId, async (tx) => {
          await assertNoOverlappingEntry(slot, "schulbegleiter", tx);
          await insertChildVertretungBlocks(
            {
              childId: match.childId,
              substituteUserId,
              replacedProfileId: vertretung.replacedProfileId,
              date,
              blocks: vertretung.blocks,
            },
            tx,
          );

          const request = await createPendingVertretungRequest(
            {
              substituteUserId,
              childNameText: parsed.childNameText,
              date,
              startTime: parsed.startTime,
              endTime: parsed.endTime,
              signatureKey,
              matchedChildId: match.childId,
              matchConfidence: null,
              status: PendingVertretungStatus.RESOLVED,
            },
            actor,
            tx,
          );

          await insertVertretungWorkEvent(
            {
              childId: match.childId,
              userId: substituteUserId,
              date,
              startTime: parsed.startTime,
              endTime: parsed.endTime,
              signatureKey,
              requestId: request.id,
            },
            actor,
            tx,
          );

          return request;
        }),
      );
    }

    // No child, or more than one, matches the name — goes to admin queue.
    return writeOpenRequest(actor, {
      substituteUserId,
      childNameText: parsed.childNameText,
      date,
      startTime: parsed.startTime,
      endTime: parsed.endTime,
      signatureKey,
      matchedChildId: null,
      matchConfidence: null,
      status: PendingVertretungStatus.PENDING,
    });
  },

  // Reuses the same exact-match rule that auto-assigns on submit, so prefill and
  // submission never diverge. `matched: false` leaks nothing about the roster.
  async lookupPrefill(
    substituteUserId: string,
    input: VertretungPrefillLookupInput,
  ): Promise<VertretungPrefillResult> {
    const parsed = VertretungPrefillLookupSchema.parse(input);
    const name = parsed.name.trim();
    if (name.length < 2) return { matched: false };

    const date = parseIsoDate(parsed.date);
    const match = await matchVertretungChild(name, substituteUserId, date);
    if (!match) return { matched: false };

    const blocks = await scheduleBlocksOn(match.childId, date);

    let startTime: string | null = null;
    let endTime: string | null = null;
    if (blocks.length > 0) {
      startTime = blocks.reduce(
        (acc, b) =>
          timeToMinutes(b.startTime) < timeToMinutes(acc) ? b.startTime : acc,
        blocks[0].startTime,
      );
      endTime = blocks.reduce(
        (acc, b) =>
          timeToMinutes(b.endTime) > timeToMinutes(acc) ? b.endTime : acc,
        blocks[0].endTime,
      );
    }

    // The form shows the day as off before anything is signed (#424).
    const holiday = await findHolidayOfChild(match.childId, date);
    return {
      matched: true,
      startTime,
      endTime,
      vorviertelstunde: match.vorviertelstunde,
      nachviertelstunde: match.nachviertelstunde,
      ...(holiday && { schoolOff: entryHolidayRefusal(date, holiday) }),
    };
  },

  async listPending() {
    return withMatchingChildCount(await listPendingRequests());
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
    if (request.status !== PendingVertretungStatus.PENDING) {
      throw new UserError("Dieser Antrag wurde bereits bearbeitet.");
    }

    const date = request.date;
    const vertretung = await vertretungToBook(
      parsed.childId,
      date,
      request.substituteUserId,
      { startTime: request.startTime, endTime: request.endTime },
    );

    return runInChildTransaction(parsed.childId, async (tx) => {
      // Resolving first claims the request (only a PENDING one), so a second,
      // concurrent decision rolls back before it writes anything.
      const resolved = await resolveRequest(id, parsed.childId, actor, tx);
      await assertRequestMonthNotHandedOver(request, tx);
      // The entry is direct work: not on a day the child's school is off
      // (#424). Nor may it give the Schulbegleiter a second one for the
      // child at that time (#412). Refusing rolls the claim back.
      await assertNoSchoolHoliday(parsed.childId, date, tx);
      await assertNoOverlappingEntry(
        {
          userId: request.substituteUserId,
          childId: parsed.childId,
          date,
          startTime: request.startTime,
          endTime: request.endTime,
        },
        "admin",
        tx,
      );

      await deleteChildVertretungForSubstitute(
        {
          childId: parsed.childId,
          substituteUserId: request.substituteUserId,
          date,
        },
        tx,
      );
      await insertChildVertretungBlocks(
        {
          childId: parsed.childId,
          substituteUserId: request.substituteUserId,
          replacedProfileId: vertretung.replacedProfileId,
          date,
          blocks: vertretung.blocks,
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
          childId: parsed.childId,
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
    });
  },

  async listForUser(userId: string, from: Date, to: Date) {
    return listRequestsForUser(userId, from, to);
  },

  /** Every request a user submitted, any status (data-subject export). */
  async listAllForUserDataExport(userId: string) {
    return listAllRequestsForUserDataExport(userId);
  },

  /** The requests matched to a child, any status (data-subject export). */
  async listForChildDataExport(childId: string) {
    return listRequestsForChildDataExport(childId);
  },

  async listIndirectForUser(userId: string, from: Date, to: Date) {
    return listIndirectRequestsForUser(userId, from, to);
  },

  async deleteOwn(id: string, actor: AuditActor) {
    return deleteOwnRequest(id, actor);
  },

  /**
   * Fully undoes a Vertretung the SB created via free-text (auto-matched or
   * admin-resolved): withdraws the Vertretung's own work Event (every version
   * of it linked to the request, however often an admin corrected or
   * restored it), removes the ChildVertretung block(s) and the
   * PendingVertretungRequest record itself. Other entries of the SB for that
   * child and day stay.
   * Refused, with nothing changed, if the Vertretung's own day or any entry
   * it would withdraw lies in a month the SB has already handed over to the
   * teacher.
   */
  async deleteOwnVertretung(requestId: string, actor: AuditActor) {
    const userId = actor.userId;
    const request = await findRequestById(requestId);
    if (!request) throw new UserError("Antrag nicht gefunden.");
    if (request.substituteUserId !== userId) {
      throw new UserError("Keine Berechtigung.");
    }

    const childId = request.resolvedChildId ?? request.matchedChildId;
    await runInTransaction(async (tx) => {
      // The entries are found by their link to the request, so this needs no
      // child: it also finds them after the child was deleted.
      const entries = await findVertretungEntryVersions(
        { userId, requestId },
        tx,
      );
      // A month handed over to the teacher is locked, as it is for a single
      // entry (TimesheetFacade.deleteEvent). The Vertretung's own day counts,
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
          `Die Vertretung kann nicht mehr gelöscht werden: Der ${MONTHS_LONG[handedOver.month - 1]} ${handedOver.year} wurde bereits an die Lehrkraft übergeben und ist gesperrt. Bitte wenden Sie sich an die Verwaltung.`,
        );
      }
      await softDeleteVertretungWorkEvents(entries, requestId, actor, tx);
      if (childId) {
        await deleteChildVertretungForSubstitute(
          { childId, substituteUserId: userId, date: request.date },
          tx,
        );
      }
      await deletePendingVertretungRequestById(requestId, actor, tx);
    });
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
   * INDIRECT-Antrag, dessen Name nicht eindeutig einem Kind zugeordnet werden
   * konnte: Signatur hochladen, Anfrage in die Admin-Queue stellen (PENDING).
   * Caller (Use Case) hat den exactMatchChild-Check schon gemacht.
   */
  async createIndirectPending(
    actor: AuditActor,
    input: CreateIndirectPendingRequestInput,
  ) {
    const substituteUserId = actor.userId;
    const parsed = CreateIndirectPendingRequestSchema.parse(input);
    assertNotFutureDate(parsed.date);
    const date = parseIsoDate(parsed.date);
    await assertSubmissionMonthOpen(substituteUserId, date);

    // In the Schulbegleiter's own folder, see create().
    const signatureKey = `signatures/indirect-requests/${substituteUserId}/${randomUUID()}.png`;
    await uploadSignaturePng(signatureKey, parsed.signaturePngBase64);

    return writeOpenRequest(actor, {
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
    });
  },

  async listPendingIndirect() {
    return withMatchingChildCount(
      await listPendingRequests(PendingRequestKind.INDIRECT),
    );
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

    const note = request.note;
    return runInChildTransaction(parsed.childId, async (tx) => {
      const resolved = await resolveRequest(id, parsed.childId, actor, tx);
      await assertRequestMonthNotHandedOver(request, tx);
      // As in resolve(): refusing rolls the claim back (#412).
      await assertNoOverlappingEntry(
        {
          userId: request.substituteUserId,
          childId: parsed.childId,
          date: request.date,
          startTime: request.startTime,
          endTime: request.endTime,
        },
        "admin",
        tx,
      );
      await insertIndirectWorkEvent(
        {
          childId: parsed.childId,
          userId: request.substituteUserId,
          date: request.date,
          startTime: request.startTime,
          endTime: request.endTime,
          signatureKey: request.signatureKey,
          note,
          requestId: id,
        },
        actor,
        tx,
      );
      return resolved;
    });
  },
};
