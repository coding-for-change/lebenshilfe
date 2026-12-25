"use client";

import { useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  coverDay,
  TIME_UNKNOWN,
  toCoverVertretung,
  toWindow,
} from "@/lib/assignments";
import { toMin, type Span } from "@/lib/calendar-fill";
import { runAction } from "@/lib/run-action";
import { cn } from "@/lib/utils";
import { createVertretungAction } from "../../actions";
import { SUBSTITUTE_REQUIRED } from "../../schemas";
import type {
  SerializedAssignment,
  SerializedVertretung,
} from "../../serialize";
import type { SchoolAssistantOption } from "./school-assistant-combobox";
import { StandInPicker } from "./stand-in-picker";
import { TimeWindowFields, useTimeWindow } from "./time-window-fields";

// The Vertretung's questions (decided 2026-12-24): "Wer fällt aus?" with
// each person's time and status, the sick person preselected, one line when
// only one person is meant; "Wer springt ein?" with the ordered list.

/** A Schulbegleiter assigned that day, as the Vertretung's questions list them. */
export type AssignedOnDay = {
  profileId: string;
  userName: string;
  sick: boolean;
  /** All of their time is already taken over by Vertretungen that day. */
  replaced: boolean;
  /** Their time not taken over yet. */
  left: Span[];
  /** They are there, but no Stundenplan says when. */
  timeUnknown: boolean;
  /** Some of it is taken over. */
  partly: boolean;
};

/** Who is assigned that day and when, by the rules every screen shares. */
export function assignedOnDay({
  hasPlan,
  blocks,
  assignments,
  vertretungen,
  sickUserIds,
}: {
  hasPlan: boolean;
  /** The date's Stundenplan. */
  blocks: Span[];
  assignments: SerializedAssignment[];
  vertretungen: SerializedVertretung[];
  sickUserIds?: Set<string>;
}): AssignedOnDay[] {
  const { coverers } = coverDay({
    schedule: hasPlan ? { blocks } : null,
    slots: assignments.map((a) => ({ profileId: a.profileId, ...toWindow(a) })),
    vertretungen: vertretungen.map(toCoverVertretung),
  });
  const cover = (profileId: string) =>
    coverers.find((c) => c.role === "assigned" && c.profileId === profileId)!;
  const sick = (userId: string | null) =>
    userId !== null && (sickUserIds?.has(userId) ?? false);
  return [
    ...new Map(
      assignments.map((a) => [
        a.profileId,
        {
          profileId: a.profileId,
          userName: a.userName,
          sick: sick(a.userId),
          replaced: cover(a.profileId).replaced,
          left: cover(a.profileId).spans,
          timeUnknown: cover(a.profileId).timeUnknown,
          partly: vertretungen.some((v) => v.replacedProfileId === a.profileId),
        },
      ]),
    ).values(),
  ];
}

const timesLabel = (spans: Span[]) =>
  spans.map((s) => `${s.start}–${s.end}`).join(", ");

/** "08:00–10:00", "Zeit nicht bekannt" or "nichts laut Stundenplan". */
export function personTime(p: AssignedOnDay): string {
  if (p.left.length > 0) return timesLabel(p.left);
  return p.timeUnknown ? TIME_UNKNOWN : "nichts laut Stundenplan";
}

/** "Lea Hoffmann · 08:00–10:00 · krank". */
const optionText = (p: AssignedOnDay) =>
  [
    p.userName,
    personTime(p),
    p.replaced ? "schon vertreten" : p.sick ? "krank" : null,
  ]
    .filter(Boolean)
    .join(" · ");

/**
 * "Wer fällt aus?": one line for the person chosen ("Lea Hoffmann (krank)
 * · 08:00–10:00"), with "ändern" when someone else could be meant;
 * the list of everyone assigned that day once it is opened. Without
 * `onChange` the line is all (a saved Vertretung keeps whom it replaces).
 */
export function ReplacedPicker({
  people,
  value,
  onChange,
}: {
  people: AssignedOnDay[];
  value: string;
  onChange?: (profileId: string) => void;
}) {
  const ids = useId();
  const chosen = people.find((p) => p.profileId === value);
  const [listing, setListing] = useState(!chosen);
  const others = people.filter((p) => p.profileId !== value && !p.replaced);
  if (!listing && chosen) {
    return (
      <div className="flex flex-col gap-0.5">
        <span className="text-xs text-muted-foreground">Wer fällt aus?</span>
        <p className="text-xs">
          <span className="font-medium">
            {chosen.userName}
            {chosen.sick ? " (krank)" : ""}
          </span>{" "}
          · <span className="tabular-nums">{personTime(chosen)}</span>
          {onChange && others.length > 0 ? (
            <>
              {" · "}
              <button
                type="button"
                className="font-medium text-primary underline-offset-2 hover:underline"
                aria-label={`Wer fällt aus? ${chosen.userName} ändern`}
                onClick={() => setListing(true)}
              >
                ändern
              </button>
            </>
          ) : null}
        </p>
      </div>
    );
  }
  return (
    <fieldset className="flex flex-col gap-0.5">
      <legend className="mb-1 text-xs text-muted-foreground">
        Wer fällt aus?
      </legend>
      {people.map((p) => (
        <label
          key={p.profileId}
          className={cn(
            "flex cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-xs hover:bg-accent",
            p.replaced && "cursor-not-allowed opacity-50 hover:bg-transparent",
          )}
        >
          <input
            type="radio"
            name={`${ids}-out`}
            checked={value === p.profileId}
            disabled={p.replaced || !onChange}
            onChange={() => {
              onChange?.(p.profileId);
              setListing(false);
            }}
          />
          <span className="min-w-0 flex-1">{optionText(p)}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** A time lies within someone's time (from their first start to last end). */
function withinTime(time: Span, left: Span[]): boolean {
  if (left.length === 0) return true;
  return (
    toMin(time.start) >= toMin(left[0].start) &&
    toMin(time.end) <= toMin(left[left.length - 1].end) &&
    toMin(time.start) < toMin(time.end)
  );
}

/**
 * The card of a new Vertretung: "Mira Albers vertritt Lea Hoffmann ·
 * 08:00–10:00", "Wer fällt aus?", "Wer springt ein?" (one line when chosen
 * already, with "ändern"), the time within the absent person's time, and
 * "Anlegen". Used after a tap on a section, and by "Vertretung eintragen"
 * from a person's section or block.
 */
export function VertretungCreateCard({
  childId,
  isoDate,
  people,
  replacedId,
  substitute,
  initial,
  schoolAssistantOptions,
  onSaved,
  onCancel,
}: {
  childId: string;
  isoDate: string;
  /** Everyone assigned that day (see assignedOnDay). */
  people: AssignedOnDay[];
  /** Who is out, as tapped or preselected. */
  replacedId: string;
  /** Who steps in, if chosen already. */
  substitute: { id: string; name: string } | null;
  /** The time it starts with; null = all of their time. */
  initial: Span | null;
  schoolAssistantOptions: SchoolAssistantOption[];
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [replacedProfileId, setReplacedProfileId] = useState(replacedId);
  const [substituteProfileId, setSubstituteProfileId] = useState(
    substitute?.id ?? "",
  );
  const [pickingSubstitute, setPickingSubstitute] = useState(!substitute);
  const time = useTimeWindow(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const replaced = people.find((p) => p.profileId === replacedProfileId);
  const left = replaced?.left ?? [];
  const substituteName =
    schoolAssistantOptions.find((o) => o.id === substituteProfileId)?.name ??
    (substitute?.id === substituteProfileId ? substitute.name : null);
  const timeText = time.whole
    ? replaced
      ? personTime(replaced)
      : ""
    : `${time.start}–${time.end}`;
  const at = time.whole
    ? left.length > 0
      ? left
      : null
    : [{ start: time.start, end: time.end }];

  async function handleSave() {
    if (!replaced) {
      setError("Bitte wählen, wer ausfällt.");
      return;
    }
    if (!substituteProfileId || substituteProfileId === replacedProfileId) {
      setError(SUBSTITUTE_REQUIRED);
      return;
    }
    if (
      !time.whole &&
      !withinTime({ start: time.start, end: time.end }, left)
    ) {
      setError(
        `Die Zeit liegt außerhalb der Zeit von ${replaced.userName} (${timesLabel(left)}).`,
      );
      return;
    }
    // All of their time, when someone covers a part already: one Vertretung
    // for each time still open, as one over the whole day would overlap the
    // part covered (the server refuses that). Saved in one call, together
    // or not at all.
    const when =
      time.whole && replaced.partly && left.length > 0
        ? {
            times: left.map((s) => ({ startTime: s.start, endTime: s.end })),
          }
        : time.value;
    setBusy(true);
    setError(null);
    try {
      await runAction(
        createVertretungAction({
          childId,
          substituteProfileId,
          replacedProfileId,
          date: isoDate,
          ...when,
        }),
      );
      toast.success("Vertretung gespeichert.");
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
    <div className="flex flex-col gap-2 text-sm">
      <div className="text-xs font-medium">
        {substituteName && replaced
          ? `${substituteName} vertritt ${replaced.userName} · ${timeText}`
          : "Vertretung eintragen"}
      </div>

      <ReplacedPicker
        people={people}
        value={replacedProfileId}
        onChange={(id) => {
          setReplacedProfileId(id);
          time.reset(null, people.find((p) => p.profileId === id)?.left[0]);
          // Nobody stands in for themselves: asked again, never filled in.
          if (substituteProfileId === id) {
            setSubstituteProfileId("");
            setPickingSubstitute(true);
          }
        }}
      />

      {pickingSubstitute ? (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">
            Wer springt ein?
          </span>
          <StandInPicker
            childId={childId}
            isoDate={isoDate}
            options={schoolAssistantOptions}
            exclude={replacedProfileId}
            at={at}
            value={substituteProfileId || null}
            onChange={(id) => setSubstituteProfileId(id ?? "")}
          />
        </div>
      ) : (
        <div className="flex flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">
            Wer springt ein?
          </span>
          <p className="text-xs">
            <span className="font-medium">{substituteName}</span>
            {" · "}
            <button
              type="button"
              className="font-medium text-primary underline-offset-2 hover:underline"
              aria-label={`Wer springt ein? ${substituteName} ändern`}
              onClick={() => setPickingSubstitute(true)}
            >
              ändern
            </button>
          </p>
        </div>
      )}

      <TimeWindowFields
        label={`Die ganze Zeit von ${replaced?.userName ?? "der Person"}`}
        time={time}
      />

      {error ? <div className="text-xs text-destructive">{error}</div> : null}
      <div className="flex justify-end gap-2 pt-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onCancel}
          disabled={busy}
        >
          Zurück
        </Button>
        <Button
          type="button"
          size="sm"
          onClick={handleSave}
          disabled={busy}
        >
          {busy ? "Speichert…" : "Anlegen"}
        </Button>
      </div>
    </div>
  );
}
