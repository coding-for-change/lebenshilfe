import { requireAdmin } from "@/lib/auth-guards";
import { VertretungRequestsFacade } from "@/features/vertretung-requests/facade";
import { ChildrenFacade } from "@/features/children/facade";
import { regularPeopleOn, serializeChild } from "@/features/children";
import { todayIsoBerlin, type IsoDate } from "@/lib/dates";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { HandlungsbedarfFacade } from "@/features/handlungsbedarf/facade";
import { PendingRequestsTable } from "@/features/vertretung-requests/components/pending-requests-table";
import { PendingIndirectRequestsTable } from "@/features/vertretung-requests/components/pending-indirect-requests-table";
import { SickFlagsList } from "@/features/handlungsbedarf/components/sick-flags-list";
import { OtherFlagsList } from "@/features/handlungsbedarf/components/other-flags-list";
import { PageSection } from "@/components/page-section";

export default async function HandlungsbedarfPage() {
  await requireAdmin();

  const { from, to } = HandlungsbedarfFacade.upcomingWindow();
  const today = todayIsoBerlin() as IsoDate;

  const [
    rawRequests,
    rawIndirectRequests,
    children,
    schoolAssistants,
    krankheitFlags,
    otherFlags,
  ] = await Promise.all([
    VertretungRequestsFacade.listPending(),
    VertretungRequestsFacade.listPendingIndirect(),
    ChildrenFacade.list(),
    SchoolAssistantsFacade.list(),
    HandlungsbedarfFacade.listKrankheitFlags({ from, to }),
    HandlungsbedarfFacade.listOtherFlags({ from, to }),
  ]);

  const requests = rawRequests.map((r) => ({
    id: r.id,
    childNameText: r.childNameText,
    date: r.date.toISOString().slice(0, 10),
    startTime: r.startTime,
    endTime: r.endTime,
    substituteUser: r.substituteUser,
    matchingChildCount: r.matchingChildCount,
  }));

  const indirectRequests = rawIndirectRequests.map((r) => ({
    id: r.id,
    childNameText: r.childNameText,
    date: r.date.toISOString().slice(0, 10),
    startTime: r.startTime,
    endTime: r.endTime,
    note: r.note,
    substituteUser: r.substituteUser,
    matchingChildCount: r.matchingChildCount,
  }));

  // The picker tells children with the same name apart by their school and
  // their regular Schulbegleiter.
  const childOptions = children.map((c) => ({
    id: c.id,
    firstName: c.firstName,
    lastName: c.lastName,
    schoolName: c.school?.name ?? null,
    // Who covers the child in today's Stundenplan (#516).
    assistantNames: regularPeopleOn(serializeChild(c).plan, today),
  }));

  // Vertretung is keyed by SchoolAssistantProfile, so the substitute picker
  // offers profile ids (every assistant, incl. not-yet-accepted ones).
  const schoolAssistantOptions = schoolAssistants.map((p) => ({
    id: p.id,
    name: p.name,
  }));

  // Narrow the facade's ProblemFlag[] back to each list's expected subset.
  // The facade promises only krankheit kinds in listKrankheitFlags and only
  // weitere kinds in listOtherFlags, but the return type is the full union.
  const krankheit = krankheitFlags.filter(
    (
      f,
    ): f is Extract<
      typeof f,
      {
        kind:
          | "SB_SICK_NO_SUBSTITUTE"
          | "CHILD_ABSENT_BUT_WORK_BOOKED"
          | "CHILD_ABSENT_INFO"
          | "SUBSTITUTE_ALSO_SICK";
      }
    > =>
      f.kind === "SB_SICK_NO_SUBSTITUTE" ||
      f.kind === "CHILD_ABSENT_BUT_WORK_BOOKED" ||
      f.kind === "CHILD_ABSENT_INFO" ||
      f.kind === "SUBSTITUTE_ALSO_SICK",
  );
  const weitere = otherFlags.filter(
    (
      f,
    ): f is Extract<
      typeof f,
      {
        kind:
          | "SCHEDULE_BLOCK_UNASSIGNED"
          | "BOOKED_HOURS_OVER_SCHEDULE"
          | "MISSING_SCHWEIGEPFLICHT";
      }
    > =>
      f.kind === "SCHEDULE_BLOCK_UNASSIGNED" ||
      f.kind === "BOOKED_HOURS_OVER_SCHEDULE" ||
      f.kind === "MISSING_SCHWEIGEPFLICHT",
  );

  return (
    <div className="space-y-8 p-6">
      <div>
        <h1 className="text-2xl font-semibold">Handlungsbedarf</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Übersicht über problematische Fälle der nächsten 7 Tage.
        </p>
      </div>

      <PageSection title={`Krankheitsfälle (${krankheit.length})`}>
        <SickFlagsList
          flags={krankheit}
          schoolAssistantOptions={schoolAssistantOptions}
        />
      </PageSection>

      <PageSection title={`Weitere Fälle (${weitere.length})`}>
        <OtherFlagsList flags={weitere} />
      </PageSection>

      <PageSection title={`Vertretungs-Anträge (${requests.length})`}>
        <PendingRequestsTable
          requests={requests}
          childOptions={childOptions}
        />
      </PageSection>

      <PageSection title={`Indirekte Leistungen (${indirectRequests.length})`}>
        <PendingIndirectRequestsTable
          requests={indirectRequests}
          childOptions={childOptions}
        />
      </PageSection>
    </div>
  );
}
