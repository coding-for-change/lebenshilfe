/**
 * Use case: Create an INDIRECT timesheet event from a free-text child name.
 *
 * The Schulbegleiter types the child's name, prefilled with the child they
 * support that day. When the name is that of a child they already see that
 * day (ChildrenFacade.childrenSeenOnDay: one with a Zuweisung in the week of
 * the day, on any weekday of it, or with a Vertretung for them on the day
 * that they see), the form asks
 * whether that child is meant (src/lib/own-child-answer.ts, decided
 * 2026-12-24). VertretungRequestsFacade.decideTypedName reads the answer
 * against those children, the same ones indirect service by a child's id is
 * saved for (createTimesheetEvent, decided 2026-12-24):
 *  - "Ja" for one of them → the INDIRECT event is created at once for it
 *    (createTimesheetEvent), as it always was. An answer for a child they
 *    don't see under that name is refused, and nothing is stored.
 *  - "Nein, ein anderes Kind", or no answer for the name of one of them →
 *    VertretungRequestsFacade.createIndirectRequest without matching: the
 *    request goes to the admin's queue, open.
 *  - Any other name → VertretungRequestsFacade.createIndirectRequest: the
 *    request goes to the admin's queue, or, when the name matches exactly one
 *    child, the INDIRECT event is created for it at once and the request
 *    waits for an admin's confirmation in Handlungsbedarf.
 *
 * The Schulbegleiter gets "QUEUED" for every request of the admin's queue,
 * and sees it as open until an admin has dealt with it, whether or not the
 * name is that of a child (decided 2026-12-23).
 */

import { parseIsoDate } from "@/lib/dates";
import {
  CreateIndirectByNameSchema,
  type CreateIndirectByNameInput,
} from "@/features/timesheet/schemas";
import type { CreateByNameResult } from "@/features/vertretung-requests/schemas";
import { ChildrenFacade } from "@/features/children/facade";
import { VertretungRequestsFacade } from "@/features/vertretung-requests/facade";
import { createTimesheetEvent } from "./create-timesheet-event";
import type { AuditActor } from "@/lib/audit";

export type CreateIndirectByNameResult = CreateByNameResult;

export async function createIndirectEventByName(
  actor: AuditActor,
  input: CreateIndirectByNameInput,
): Promise<CreateIndirectByNameResult> {
  const parsed = CreateIndirectByNameSchema.parse(input);

  const decision = VertretungRequestsFacade.decideTypedName(
    await ChildrenFacade.childrenSeenOnDay(
      actor.userId,
      parseIsoDate(parsed.date),
    ),
    parsed.childNameText,
    parsed.ownChildAnswer,
  );

  if (decision.kind === "own") {
    await createTimesheetEvent(actor, {
      type: "INDIRECT",
      date: parsed.date,
      childIds: [decision.childId],
      startTime: parsed.startTime,
      endTime: parsed.endTime,
      note: parsed.note,
      signaturePngBase64: parsed.signaturePngBase64,
    });
    return { status: "CREATED" };
  }

  return VertretungRequestsFacade.createIndirectRequest(
    actor,
    {
      childNameText: parsed.childNameText,
      date: parsed.date,
      startTime: parsed.startTime,
      endTime: parsed.endTime,
      note: parsed.note,
      signaturePngBase64: parsed.signaturePngBase64,
    },
    { matchByName: decision.kind === "byName" },
  );
}
