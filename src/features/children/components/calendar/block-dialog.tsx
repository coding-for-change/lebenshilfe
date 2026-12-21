"use client";
import { runAction } from "@/lib/run-action";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MobileSheet } from "@/components/mobile-sheet";
import {
  earliestChangeDate,
  involvedProfiles,
  isoWeekday,
  type ChangeScope,
  type DayBlock,
  type PlanBlock,
} from "@/lib/block-plan";
import { todayIsoBerlin, type IsoDate } from "@/lib/dates";
import { formatDate } from "@/lib/utils";
import {
  createBlockAction,
  removeBlockAction,
  setDayCoverAction,
  updateBlockAction,
} from "../../actions";
import type { SerializedPlan } from "../../serialize";
import { TimeRangeFields } from "./event-form-shell";
import { ScopeChoice } from "./scope-choice";
import { SchoolAssistantCombobox } from "./school-assistant-combobox";
import { DAY_LABELS_DE } from "./week-utils";

// Changing a child's Stundenplan block (#516): its times and who covers it,
// with the question from when the change applies. The same dialog serves the
// desktop grid and the phone's day list.

export type PlanPersonOption = {
  id: string;
  name: string;
  /** Last day of the person's latest handed-over month, if any. */
  handedOverUntil?: IsoDate | null;
};

/** What a block shows about its people on a date (#516). */
export function blockPeopleLabel(day: DayBlock, plan: SerializedPlan) {
  const names = (ids: string[]) =>
    ids.map((id) => plan.people[id]?.name ?? "Unbekannt").join(", ");
  if (day.cancelled) return "fällt aus";
  if (day.isVertretung) {
    return `Vertretung: ${names(day.profileIds) || "niemand"}`;
  }
  return names(day.profileIds) || "nicht besetzt";
}

const VERTRETUNG_HINT =
  "Eine andere Person nur an diesem Tag ist eine Vertretung: eine Person pro Block.";

function defaultScope(): ChangeScope {
  return { kind: "from", date: todayIsoBerlin() as IsoDate };
}

function handedOverMap(options: PlanPersonOption[]) {
  const map = new Map<string, IsoDate>();
  for (const o of options) {
    if (o.handedOverUntil) map.set(o.id, o.handedOverUntil);
  }
  return map;
}

/** The people of a block: who covers it, with a field to add someone. */
export function PeoplePicker({
  value,
  onChange,
  options,
  names,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  options: PlanPersonOption[];
  /** Names of people who are no option any more (e.g. deleted later). */
  names: Record<string, { name: string }>;
}) {
  const nameOf = (id: string) =>
    options.find((o) => o.id === id)?.name ?? names[id]?.name ?? "Unbekannt";
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-medium">Schulbegleitung</span>
      {value.length === 0 ? (
        <p className="text-sm text-muted-foreground">nicht besetzt</p>
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {value.map((id) => (
            <li
              key={id}
              className="flex items-center gap-1 rounded-md border bg-primary/10 px-2 py-0.5 text-sm"
            >
              {nameOf(id)}
              <button
                type="button"
                aria-label={`${nameOf(id)} entfernen`}
                onClick={() => onChange(value.filter((x) => x !== id))}
              >
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <SchoolAssistantCombobox
        options={options.filter((o) => !value.includes(o.id))}
        value={null}
        onChange={(id) => {
          if (id) onChange([...value, id]);
        }}
        placeholder="Schulbegleitung hinzufügen…"
      />
    </div>
  );
}

type BlockDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The calendar date the dialog was opened from. */
  date: IsoDate;
  options: PlanPersonOption[];
  plan: SerializedPlan;
  onChanged: () => void;
} & (
  | {
      mode: "create";
      childId: string;
      startTime: string;
      endTime: string;
    }
  | {
      mode: "edit";
      /** The block as planned on `date`. */
      day: DayBlock;
      /** Times to start from instead of the day's (a block moved by drag). */
      startTime?: string;
      endTime?: string;
    }
);

/**
 * "Neuer Block" / "Block bearbeiten": times, people and from when the change
 * applies. Saving sends only what changed; "Block entfernen" removes it with
 * the same choice.
 */
export function BlockDialog(props: BlockDialogProps) {
  const { open, onOpenChange, date, options, plan, onChanged } = props;
  const isEdit = props.mode === "edit";
  const day = isEdit ? props.day : null;
  const block: PlanBlock | null = useMemo(
    () =>
      day ? (plan.blocks.find((b) => b.id === day.blockId) ?? null) : null,
    [day, plan.blocks],
  );
  const [start, setStart] = useState(
    props.startTime ?? day?.startTime ?? "08:00",
  );
  const [end, setEnd] = useState(props.endTime ?? day?.endTime ?? "12:00");
  const [people, setPeople] = useState<string[]>(day?.profileIds ?? []);
  const [scope, setScope] = useState<ChangeScope>(defaultScope);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const timesChanged = !day || start !== day.startTime || end !== day.endTime;
  const peopleChanged =
    !day ||
    people.length !== day.profileIds.length ||
    people.some((id) => !day.profileIds.includes(id));

  const earliest = useMemo(() => {
    const involved = block ? involvedProfiles(block, scope, people) : people;
    return earliestChangeDate(involved, handedOverMap(options))?.date ?? null;
  }, [block, scope, people, options]);

  const weekdayLabel = DAY_LABELS_DE[isoWeekday(date)];

  async function run(what: () => Promise<unknown>, done: string) {
    setError(null);
    setBusy(true);
    try {
      await what();
      toast.success(done);
      onChanged();
      onOpenChange(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  function handleSave() {
    if (props.mode === "create") {
      return run(
        () =>
          runAction(
            createBlockAction({
              childId: props.childId,
              weekday: isoWeekday(date),
              startTime: start,
              endTime: end,
              profileIds: people,
              scope,
            }),
          ),
        "Block gespeichert.",
      );
    }
    if (!timesChanged && !peopleChanged) {
      onOpenChange(false);
      return;
    }
    return run(
      () =>
        runAction(
          updateBlockAction(props.day.blockId, {
            ...(timesChanged && { times: { startTime: start, endTime: end } }),
            ...(peopleChanged && { profileIds: people }),
            scope,
          }),
        ),
      "Block gespeichert.",
    );
  }

  function handleRemove() {
    if (props.mode !== "edit") return;
    return run(
      () => runAction(removeBlockAction(props.day.blockId, scope)),
      "Block entfernt.",
    );
  }

  return (
    <MobileSheet
      open={open}
      onOpenChange={onOpenChange}
      title={isEdit ? "Block bearbeiten" : "Neuer Block"}
      description={`${weekdayLabel}, ${formatDate(date)}${
        day?.isVertretung ? " · Vertretung an diesem Tag" : ""
      }${day?.cancelled ? " · fällt an diesem Tag aus" : ""}`}
      footer={
        <>
          {isEdit ? (
            <Button
              type="button"
              variant="destructive"
              onClick={handleRemove}
              disabled={busy}
              className="mr-auto"
            >
              <Trash2 /> Block entfernen
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            Abbrechen
          </Button>
          <Button
            type="button"
            onClick={handleSave}
            disabled={busy}
          >
            {busy ? "Speichert…" : "Speichern"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <TimeRangeFields
          start={start}
          end={end}
          onStartChange={setStart}
          onEndChange={setEnd}
        />
        <PeoplePicker
          value={people}
          onChange={setPeople}
          options={options}
          names={plan.people}
        />
        {day?.isVertretung ? (
          <p className="text-xs text-muted-foreground">
            Im regelmäßigen Plan:{" "}
            {day.regularProfileIds
              .map((id) => plan.people[id]?.name ?? "Unbekannt")
              .join(", ") || "nicht besetzt"}
          </p>
        ) : null}
        <ScopeChoice
          value={scope}
          onChange={setScope}
          day={date}
          dayLabel={weekdayLabel}
          earliest={earliest}
          dayHint={VERTRETUNG_HINT}
        />
        {error ? (
          <p
            role="alert"
            className="text-sm text-destructive"
          >
            {error}
          </p>
        ) : null}
      </div>
    </MobileSheet>
  );
}

/**
 * "Schulbegleitung für den Tag": one person (or more) for every block of the
 * child on that date, so a simple week takes one action per day. "Nur an
 * diesem Tag" makes it a Vertretung.
 */
export function DayCoverDialog({
  open,
  onOpenChange,
  childId,
  date,
  dayBlocks,
  options,
  plan,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  childId: string;
  date: IsoDate;
  /** The child's blocks on `date`. */
  dayBlocks: DayBlock[];
  options: PlanPersonOption[];
  plan: SerializedPlan;
  onChanged: () => void;
}) {
  const [people, setPeople] = useState<string[]>(() => [
    ...new Set(dayBlocks.flatMap((b) => b.profileIds)),
  ]);
  const [scope, setScope] = useState<ChangeScope>(defaultScope);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const weekdayLabel = DAY_LABELS_DE[isoWeekday(date)];

  const earliest = useMemo(() => {
    const involved = new Set(people);
    for (const d of dayBlocks) {
      const block = plan.blocks.find((b) => b.id === d.blockId);
      if (!block) continue;
      for (const id of involvedProfiles(block, scope)) involved.add(id);
    }
    return (
      earliestChangeDate([...involved], handedOverMap(options))?.date ?? null
    );
  }, [people, dayBlocks, plan.blocks, scope, options]);

  async function handleSave() {
    setError(null);
    setBusy(true);
    try {
      await runAction(
        setDayCoverAction({ childId, date, profileIds: people, scope }),
      );
      toast.success("Schulbegleitung gespeichert.");
      onChanged();
      onOpenChange(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <MobileSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Schulbegleitung für den Tag"
      description={`${weekdayLabel}, ${formatDate(date)} · ${
        dayBlocks.length === 1 ? "1 Block" : `${dayBlocks.length} Blöcke`
      }`}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            Abbrechen
          </Button>
          <Button
            type="button"
            onClick={handleSave}
            disabled={busy || dayBlocks.length === 0}
          >
            {busy ? "Speichert…" : "Speichern"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {dayBlocks.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Für diesen Tag ist im Stundenplan kein Block geplant. Bitte zuerst
            einen Block anlegen.
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            Gilt für jeden Block des Tages:{" "}
            {dayBlocks.map((b) => `${b.startTime}–${b.endTime}`).join(", ")}.
          </p>
        )}
        <PeoplePicker
          value={people}
          onChange={setPeople}
          options={options}
          names={plan.people}
        />
        <ScopeChoice
          value={scope}
          onChange={setScope}
          day={date}
          dayLabel={weekdayLabel}
          earliest={earliest}
          dayHint={VERTRETUNG_HINT}
        />
        {error ? (
          <p
            role="alert"
            className="text-sm text-destructive"
          >
            {error}
          </p>
        ) : null}
      </div>
    </MobileSheet>
  );
}
