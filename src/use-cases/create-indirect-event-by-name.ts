/**
 * Use case: Create an INDIRECT timesheet event from a free-text child name.
 *
 * The Schulbegleiter types the child's name, prefilled with the child they
 * support that day:
 *  - The name is that of exactly one child they already see that day: one
 *    with a Zuweisung, or with a Vertretung planned for them on the day
 *    (getAssignedChildrenForUser) → the INDIRECT event is created at once
 *    (createTimesheetEvent), as it always was. When another child has the
 *    name too, the admins get a note on the entry in Handlungsbedarf
 *    (VertretungRequestsFacade.isNameShared); the Schulbegleiter gets the
 *    same answer and sees the same entry either way.
 *  - Any other name → VertretungRequestsFacade.createIndirectRequest: the
 *    request goes to the admin's queue, or, when the name matches exactly one
 *    child, the INDIRECT event is created for it at once and the request
 *    waits for an admin's confirmation in Handlungsbedarf.
 *
 * The Schulbegleiter gets "QUEUED" for every name of the second kind, and
 * sees the request as open until an admin has dealt with it, whether or not
 * the name is that of a child (decided 2026-12-23).
 */

import { isChildNamed } from "@/lib/child-name";
import { addDays, parseIsoDate } from "@/lib/dates";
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

/**
 * The one child the Schulbegleiter supports (a Zuweisung) or covers by a
 * Vertretung on the day whose name the typed one is, or null. A Vertretung
 * matched on submission that an admin has not checked yet doesn't count:
 * the Schulbegleiter doesn't see it yet.
 */
async function ownChildNamed(userId: string, isoDate: string, name: string) {
  const day = parseIsoDate(isoDate);
  const { children } = await ChildrenFacade.getAssignedChildrenForUser(
    userId,
    day,
    addDays(day, 1),
  );
  const named = children.filter((child) => isChildNamed(child, name));
  return named.length === 1 ? named[0] : null;
}

export async function createIndirectEventByName(
  actor: AuditActor,
  input: CreateIndirectByNameInput,
): Promise<CreateIndirectByNameResult> {
  const parsed = CreateIndirectByNameSchema.parse(input);

  const child = await ownChildNamed(
    actor.userId,
    parsed.date,
    parsed.childNameText,
  );

  if (child) {
    const sharedName = await VertretungRequestsFacade.isNameShared(
      parsed.childNameText,
      child.id,
    );
    await createTimesheetEvent(
      actor,
      {
        type: "INDIRECT",
        date: parsed.date,
        childIds: [child.id],
        startTime: parsed.startTime,
        endTime: parsed.endTime,
        note: parsed.note,
        signaturePngBase64: parsed.signaturePngBase64,
      },
      { sharedName },
    );
    return { status: "CREATED" };
  }

  return VertretungRequestsFacade.createIndirectRequest(actor, {
    childNameText: parsed.childNameText,
    date: parsed.date,
    startTime: parsed.startTime,
    endTime: parsed.endTime,
    note: parsed.note,
    signaturePngBase64: parsed.signaturePngBase64,
  });
}
