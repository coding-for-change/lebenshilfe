import { requireAdmin } from "@/lib/auth-guards";
import { isOwner } from "@/lib/roles";
import {
  ChildrenTable,
  DELETE_CHILD_PARAM,
  linkedDeleteChildId,
  serializeChild,
} from "@/features/children";
import { ChildrenFacade } from "@/features/children/facade";
import { CostBearersFacade } from "@/features/cost-bearers/facade";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { SchoolsFacade } from "@/features/schools/facade";

export default async function ChildrenPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Every admin page checks access itself. The admin layout's check is not
  // enough: on client navigation Next.js renders only the segments below the
  // shared layout, so a request can reach this page without the layout running.
  const user = await requireAdmin();

  // The open delete dialog (?deleteChild=<id>) gets that child's deletion
  // summary with the page (#422).
  const deletingChildId = linkedDeleteChildId(
    (await searchParams)[DELETE_CHILD_PARAM],
  );

  const [children, costBearers, schoolAssistants, schools, deletionSummary] =
    await Promise.all([
      ChildrenFacade.list(),
      CostBearersFacade.list(),
      SchoolAssistantsFacade.list(),
      SchoolsFacade.list(),
      deletingChildId
        ? ChildrenFacade.getDeletionSummary(deletingChildId)
        : null,
    ]);

  return (
    <ChildrenTable
      data={children.map(serializeChild)}
      costBearerOptions={costBearers.map((k) => ({
        id: k.id,
        name: k.name,
      }))}
      // Every Schulbegleiter by profile id, also before their invitation is
      // accepted (SchoolAssistantOption): the Zuweisung, the Vertretung and
      // the Historie's new entry send it as a profile id. Without an account
      // the server refuses a new entry, so the Historie offers them disabled.
      schoolAssistantOptions={schoolAssistants.map((p) => ({
        id: p.id,
        name: p.name,
        invitationOpen: p.userId === null,
      }))}
      schoolOptions={schools.map((s) => ({ id: s.id, name: s.name }))}
      // Data-subject export (Art. 15/20 DSGVO): Hauptadmin only.
      canExportData={isOwner(user.role)}
      deletion={
        deletingChildId
          ? { childId: deletingChildId, summary: deletionSummary }
          : null
      }
    />
  );
}
