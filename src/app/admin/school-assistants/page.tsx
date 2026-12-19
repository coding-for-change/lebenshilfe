import { requireAdmin } from "@/lib/auth-guards";
import { isOwner } from "@/lib/roles";
import {
  SchoolAssistantsTable,
  serializeProfile,
} from "@/features/school-assistants";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { WorkshopsFacade } from "@/features/workshops/facade";

export default async function SchulbegleiterPage() {
  // Every admin page checks access itself. The admin layout's check is not
  // enough: on client navigation Next.js renders only the segments below the
  // shared layout, so a request can reach this page without the layout running.
  const user = await requireAdmin();

  const [profiles, workshops] = await Promise.all([
    SchoolAssistantsFacade.list(),
    WorkshopsFacade.list(),
  ]);

  return (
    <SchoolAssistantsTable
      profiles={profiles.map(serializeProfile)}
      // Data-subject export (Art. 15/20 DSGVO): Hauptadmin only.
      canExportData={isOwner(user.role)}
      workshops={workshops.map((w) => ({
        id: w.id,
        name: w.name,
        description: w.description,
      }))}
    />
  );
}
