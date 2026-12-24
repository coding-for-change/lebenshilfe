"use client";

import { useEffect, useState } from "react";
import { overlaps, type Span } from "@/lib/calendar-fill";
import { runAction } from "@/lib/run-action";
import {
  listBusyTimesAction,
  listSickSchoolAssistantsAction,
} from "../../actions";
import type { BusyTime } from "../../serialize";
import {
  SchoolAssistantCombobox,
  type SchoolAssistantOption,
} from "./school-assistant-combobox";

// "Wer springt ein?" (decided 2026-12-24): every Schulbegleiter, those free
// at the time first, and anyone already planned elsewhere then marked, for
// example "hat 08:00–10:00 bei Ida Winter"; last, those reported sick that
// day, listed but disabled ("an diesem Tag krank gemeldet"). The server says
// who is planned with which other child when (times only,
// listBusyTimesAction), and who is sick (profile ids only,
// listSickSchoolAssistantsAction).

export const FREE = "Frei";
export const BUSY = "Schon eingeplant";
export const SICK = "Krank gemeldet";
export const SICK_HINT = "an diesem Tag krank gemeldet";

/** "hat 08:00–10:00 bei Ida Winter, 13:00–14:00 bei Tom Test". */
export function busyHint(list: BusyTime[]): string {
  return `hat ${list
    .map((b) =>
      b.start && b.end
        ? `${b.start}–${b.end} bei ${b.childName}`
        : `eine Zuweisung bei ${b.childName} (Zeit nicht bekannt)`,
    )
    .join(", ")}`;
}

/**
 * The options in the order "Wer springt ein?" shows them: free at `at`
 * first, then those planned elsewhere at that time, then those reported sick
 * that day (`sick`, profile ids), disabled; each group by name as given. A
 * time without times (no Stundenplan) counts as planned. `at` null = any
 * time that day. Without `busy` (loading, or it failed) there are no free
 * and planned groups, only the sick ones go last.
 */
export function orderStandIns(
  options: SchoolAssistantOption[],
  busy: BusyTime[] | null,
  at: Span[] | null,
  sick: string[] | null = null,
): SchoolAssistantOption[] {
  const isSick = new Set(sick ?? []);
  const sickOnes = options
    .filter((o) => isSick.has(o.id))
    .map((o) => ({ ...o, group: SICK, hint: SICK_HINT, disabled: true }));
  const rest = options.filter((o) => !isSick.has(o.id));
  if (busy === null) {
    return sickOnes.length === 0 ? options : [...rest, ...sickOnes];
  }
  const clash = (b: BusyTime) =>
    b.start === null ||
    b.end === null ||
    at === null ||
    at.some((s) => overlaps(s, { start: b.start!, end: b.end! }));
  const marked = rest.map((o) => {
    const hits = busy.filter((b) => b.profileId === o.id && clash(b));
    return hits.length > 0
      ? { ...o, group: BUSY, hint: busyHint(hits) }
      : { ...o, group: FREE };
  });
  return [
    ...marked.filter((o) => o.group === FREE),
    ...marked.filter((o) => o.group === BUSY),
    ...sickOnes,
  ];
}

/** Who is planned with another child on the date; null while loading or on failure. */
export function useBusyTimes(childId: string, isoDate: string) {
  const [loaded, setLoaded] = useState<{
    key: string;
    busy: BusyTime[] | null;
    failed: boolean;
  } | null>(null);
  const key = `${childId}|${isoDate}`;
  useEffect(() => {
    let cancelled = false;
    runAction(listBusyTimesAction(childId, isoDate))
      .then((busy) => {
        if (!cancelled) setLoaded({ key, busy, failed: false });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ key, busy: null, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [key, childId, isoDate]);
  const current = loaded?.key === key ? loaded : null;
  return { busy: current?.busy ?? null, failed: current?.failed ?? false };
}

/** Who is reported sick on the date (profile ids); null while loading or on failure. */
export function useSickOnDate(isoDate: string) {
  const [loaded, setLoaded] = useState<{
    date: string;
    sick: string[] | null;
    failed: boolean;
  } | null>(null);
  useEffect(() => {
    let cancelled = false;
    runAction(listSickSchoolAssistantsAction(isoDate))
      .then((sick) => {
        if (!cancelled) setLoaded({ date: isoDate, sick, failed: false });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ date: isoDate, sick: null, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [isoDate]);
  const current = loaded?.date === isoDate ? loaded : null;
  return { sick: current?.sick ?? null, failed: current?.failed ?? false };
}

/** "Wer springt ein?": the ordered list, without the person who is out. */
export function StandInPicker({
  childId,
  isoDate,
  options,
  exclude,
  at,
  value,
  onChange,
}: {
  childId: string;
  isoDate: string;
  options: SchoolAssistantOption[];
  /** The person who is out: nobody stands in for themselves. */
  exclude?: string | null;
  /** The time to stand in; null = the day. */
  at: Span[] | null;
  value: string | null;
  onChange: (profileId: string | null) => void;
}) {
  const { busy, failed } = useBusyTimes(childId, isoDate);
  const { sick, failed: sickFailed } = useSickOnDate(isoDate);
  const ordered = orderStandIns(
    options.filter((o) => o.id !== exclude),
    busy,
    at,
    sick,
  );
  return (
    <div className="flex flex-col gap-1">
      <SchoolAssistantCombobox
        options={ordered}
        value={value}
        onChange={onChange}
        placeholder="Wer springt ein?"
      />
      {failed ? (
        <p className="text-[11px] text-muted-foreground">
          Wer schon eingeplant ist, konnte nicht geladen werden.
        </p>
      ) : null}
      {sickFailed ? (
        <p className="text-[11px] text-muted-foreground">
          Wer krank gemeldet ist, konnte nicht geladen werden.
        </p>
      ) : null}
    </div>
  );
}
