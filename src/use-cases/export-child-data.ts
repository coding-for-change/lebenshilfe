import { ChildrenFacade } from "@/features/children/facade";
import { DataSubjectExportFacade } from "@/features/data-subject-export/facade";
import {
  ChildExportRequestSchema,
  type ChildExportRequest,
  type DataExportResult,
} from "@/features/data-subject-export/schemas";
import { VertretungRequestsFacade } from "@/features/vertretung-requests/facade";
import { UserError } from "@/lib/action-result";
import type { AuditActor } from "@/lib/audit";

/**
 * Data-subject access export (Art. 15/20 DSGVO) for a child: the child
 * record, its Stundenplan, absences, assignments and Vertretungen, the entries
 * recorded for it and the requests matched to it. DataSubjectExportFacade
 * packs the ZIP and records the export in the audit log.
 *
 * Only for the Hauptadmin: the action checks requireOwner() and passes the
 * actor in.
 */
export async function exportChildData(
  actor: AuditActor,
  input: ChildExportRequest,
): Promise<DataExportResult> {
  const { childId } = ChildExportRequestSchema.parse(input);

  const child = await ChildrenFacade.getChildForDataExport(childId);
  if (!child) {
    throw new UserError("Kind nicht gefunden.");
  }

  const [entries, requests, auditRecords] = await Promise.all([
    ChildrenFacade.listEntriesForDataExport(childId),
    VertretungRequestsFacade.listForChildDataExport(childId),
    DataSubjectExportFacade.listAuditRecordsForChild(childId),
  ]);

  return DataSubjectExportFacade.exportChild(actor, {
    child,
    entries,
    requests,
    auditRecords,
  });
}
