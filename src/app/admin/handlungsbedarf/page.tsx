import { requireAdmin } from "@/lib/auth-guards";
import { VertretungRequestsFacade } from "@/features/vertretung-requests/facade";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { HandlungsbedarfFacade } from "@/features/handlungsbedarf/facade";
import { RequestQueue } from "@/features/vertretung-requests/components/request-queue";
import { SickFlagsList } from "@/features/handlungsbedarf/components/sick-flags-list";
import { OtherFlagsList } from "@/features/handlungsbedarf/components/other-flags-list";
import { PeriodPicker } from "@/features/handlungsbedarf/components/period-picker";
import { parsePeriodParams } from "@/features/handlungsbedarf";
import { PageSection } from "@/components/page-section";

export default async function HandlungsbedarfPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdmin();

  // The period lives in the URL (?period=… or ?from=…&to=…); anything the
  // page can't read shows the default, the last and the next 7 days.
  const period = await HandlungsbedarfFacade.resolvePeriod(
    parsePeriodParams(await searchParams),
  );

  // One list per kind: open requests, matches on submission and shared-name
  // notes (decided 2026-12-23). The child picker tells children with the
  // same name apart by their school, cost bearer, pool and regular
  // Schulbegleiter.
  const [
    vertretungen,
    indirect,
    childOptions,
    schoolAssistants,
    krankheitFlags,
    otherFlags,
  ] = await Promise.all([
    VertretungRequestsFacade.listQueue("VERTRETUNG"),
    VertretungRequestsFacade.listQueue("INDIRECT"),
    VertretungRequestsFacade.listChildOptions(),
    SchoolAssistantsFacade.list(),
    HandlungsbedarfFacade.listKrankheitFlags(period),
    HandlungsbedarfFacade.listOtherFlags(period),
  ]);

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
          | "WORK_OUTSIDE_SCHEDULE"
          | "TWO_SCHULBEGLEITER_AT_ONCE"
          | "MISSING_SCHWEIGEPFLICHT";
      }
    > =>
      f.kind === "SCHEDULE_BLOCK_UNASSIGNED" ||
      f.kind === "WORK_OUTSIDE_SCHEDULE" ||
      f.kind === "TWO_SCHULBEGLEITER_AT_ONCE" ||
      f.kind === "MISSING_SCHWEIGEPFLICHT",
  );

  return (
    <div className="space-y-8 p-4 sm:p-6">
      <div className="space-y-4">
        <div>
          <h1 className="text-2xl font-semibold">Handlungsbedarf</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Krankheitsfälle und weitere Fälle im gewählten Zeitraum. Offene
            Anträge erscheinen unabhängig vom Zeitraum.
          </p>
        </div>
        <PeriodPicker
          period={{ preset: period.preset, from: period.from, to: period.to }}
          today={period.today}
        />
      </div>

      <PageSection title={`Krankheitsfälle (${krankheit.length})`}>
        <SickFlagsList
          flags={krankheit}
          schoolAssistantOptions={schoolAssistantOptions}
          today={period.today}
        />
      </PageSection>

      <PageSection title={`Weitere Fälle (${weitere.length})`}>
        <OtherFlagsList
          flags={weitere}
          periodFrom={period.from}
          periodTo={period.to}
          today={period.today}
        />
      </PageSection>

      <PageSection title={`Vertretungs-Anträge (${vertretungen.length})`}>
        <RequestQueue
          kind="VERTRETUNG"
          rows={vertretungen}
          childOptions={childOptions}
        />
      </PageSection>

      <PageSection title={`Indirekte Leistungen (${indirect.length})`}>
        <RequestQueue
          kind="INDIRECT"
          rows={indirect}
          childOptions={childOptions}
        />
      </PageSection>
    </div>
  );
}
