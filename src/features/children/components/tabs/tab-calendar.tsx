"use client";

import { useRouter } from "next/navigation";
import { KinderWeekCalendar } from "../calendar/week-calendar";
import type { SerializedChild } from "../../serialize";
import type { PlanPersonOption } from "../calendar/block-dialog";

type Props = {
  child: SerializedChild;
  schoolAssistantOptions: PlanPersonOption[];
};

export function TabCalendar({ child, schoolAssistantOptions }: Props) {
  const router = useRouter();

  return (
    <KinderWeekCalendar
      childId={child.id}
      childLabel={`${child.firstName} ${child.lastName}`}
      plan={child.plan}
      absences={child.absences}
      holidays={child.school?.holidays ?? []}
      schoolAssistantOptions={schoolAssistantOptions}
      onChanged={() => router.refresh()}
    />
  );
}
