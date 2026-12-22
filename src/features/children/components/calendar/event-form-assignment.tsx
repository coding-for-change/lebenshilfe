"use client";
import { runAction } from "@/lib/run-action";

import { useState } from "react";
import { toast } from "sonner";
import { Field, FieldContent, FieldLabel } from "@/components/ui/field";
import { createAssignmentAction } from "../../actions";
import { hoursToTime } from "./week-utils";
import { EventFormShell, TimeRangeFields } from "./event-form-shell";
import {
  SchoolAssistantCombobox,
  type SchoolAssistantOption,
} from "./school-assistant-combobox";

type Props = {
  childId: string;
  weekday: number;
  startHour: number;
  endHour: number;
  schoolAssistantOptions: SchoolAssistantOption[];
  subtitle: string;
  onSaved: () => void;
  onCancel: () => void;
};

export function EventFormAssignment({
  childId,
  weekday,
  startHour,
  endHour,
  schoolAssistantOptions,
  subtitle,
  onSaved,
  onCancel,
}: Props) {
  // Starts empty, so nobody is assigned just for being first in the list.
  const [profileId, setProfileId] = useState("");
  const [start, setStart] = useState(hoursToTime(startHour));
  const [end, setEnd] = useState(hoursToTime(endHour));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit() {
    setError(null);
    if (!profileId) {
      setError("Bitte Schulbegleiter wählen.");
      return;
    }
    setBusy(true);
    try {
      await runAction(
        createAssignmentAction({
          childId,
          profileId,
          weekday,
          startTime: start,
          endTime: end,
        }),
      );
      toast.success("Zuweisung gespeichert.");
      onSaved();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <EventFormShell
      title="Neue Zuweisung"
      subtitle={subtitle}
      error={error}
      busy={busy}
      onSubmit={handleSubmit}
      onCancel={onCancel}
    >
      <TimeRangeFields
        start={start}
        end={end}
        onStartChange={setStart}
        onEndChange={setEnd}
      />
      <Field>
        <FieldLabel
          htmlFor="ev-sb"
          className="text-xs"
        >
          <FieldContent>
            <span>Schulbegleiter</span>
          </FieldContent>
        </FieldLabel>
        <SchoolAssistantCombobox
          id="ev-sb"
          options={schoolAssistantOptions}
          value={profileId || null}
          onChange={(id) => setProfileId(id ?? "")}
        />
      </Field>
    </EventFormShell>
  );
}
