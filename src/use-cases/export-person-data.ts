import { ConsentFacade } from "@/features/consent/facade";
import { DataSubjectExportFacade } from "@/features/data-subject-export/facade";
import { InvitationFacade } from "@/features/invitations/facade";
import {
  PersonExportRequestSchema,
  type DataExportResult,
  type PersonExportRequest,
} from "@/features/data-subject-export/schemas";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { TimesheetFacade } from "@/features/timesheet/facade";
import { UserFacade } from "@/features/users/facade";
import { VertretungRequestsFacade } from "@/features/vertretung-requests/facade";
import { UserError } from "@/lib/action-result";
import type { AuditActor } from "@/lib/audit";

/**
 * Data-subject access export (Art. 15/20 DSGVO) for a person: a Schulbegleiter
 * by profile, or an admin or Hauptadmin by account. Collects their data from
 * each feature and hands it to DataSubjectExportFacade, which packs the ZIP
 * and records the export in the audit log.
 *
 * Only for the Hauptadmin: the action checks requireOwner() and passes the
 * actor in.
 */
export async function exportPersonData(
  actor: AuditActor,
  input: PersonExportRequest,
): Promise<DataExportResult> {
  const request = PersonExportRequestSchema.parse(input);

  const profile = await SchoolAssistantsFacade.getProfileForDataExport(
    "profileId" in request
      ? { profileId: request.profileId }
      : { userId: request.userId },
  );
  let userId: string | null;
  if ("profileId" in request) {
    if (!profile) throw new UserError("Schulbegleiter nicht gefunden.");
    userId = profile.userId;
  } else {
    userId = request.userId;
  }
  const account = userId
    ? await UserFacade.getAccountForDataExport(userId)
    : null;
  if (!account && !profile) {
    throw new UserError("Person nicht gefunden.");
  }

  const emails = [account?.email, profile?.email].filter(
    (email): email is string => !!email,
  );
  const [
    consentEvents,
    entries,
    monthlyReports,
    requests,
    invitations,
    auditRecords,
  ] = await Promise.all([
    userId ? ConsentFacade.listEventsForDataExport(userId) : [],
    userId ? TimesheetFacade.listAllEntriesForDataExport(userId) : [],
    userId ? TimesheetFacade.listMonthlyReportsForDataExport(userId) : [],
    userId ? VertretungRequestsFacade.listAllForUserDataExport(userId) : [],
    InvitationFacade.listForDataExport(emails),
    DataSubjectExportFacade.listAuditRecordsForPerson({
      userId,
      profileId: profile?.id ?? null,
    }),
  ]);

  // The signature images a restore took off an entry while it was the
  // person's: the audit log says whose they are (the storage key cannot), the
  // entries hold the keys, also of entries an admin has since moved away.
  const removedSignatures = userId
    ? await TimesheetFacade.listRemovedSignaturesForDataExport(
        await DataSubjectExportFacade.listEntriesWithOwnRemovedSignature(
          userId,
          entries
            .filter((entry) => entry.previousSignatureKey !== null)
            .map((entry) => entry.id),
        ),
      )
    : [];

  return DataSubjectExportFacade.exportPerson(actor, {
    account,
    profile,
    consentEvents,
    entries,
    monthlyReports,
    requests,
    invitations,
    auditRecords,
    removedSignatures,
  });
}
