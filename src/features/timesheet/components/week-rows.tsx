"use client";

import { ChevronRight } from "lucide-react";
import {
  Badge,
  DayChip,
  DayNumber,
  FILL_CLASSES,
} from "@/components/calendar/plan-boxes";
import { TIME_UNKNOWN } from "@/lib/assignments";
import {
  WEEKDAYS_SHORT,
  addDays,
  formatMinutes,
  startOfWeekUtc,
} from "@/lib/dates";
import { cn, formatIsoDateUtc } from "@/lib/utils";
import { ownDay, type OwnDayLine, type OwnWeekPlan } from "./own-day";
import { hasTimesToCheck, ownTotals } from "./own-totals";
import { TimesToCheckBadge } from "./times-to-check-badge";

/** An empty day whose week is still loading, or could not be loaded. */
export const NOT_LOADED = "Noch nicht geladen";

const RAILS: Record<OwnDayLine["kind"], { label: string; className: string }> =
  {
    recorded: { label: "erfasst", className: FILL_CLASSES.planEntry },
    planned: { label: "Stundenplan", className: FILL_CLASSES.planAssigned },
  };

function Rail({ kind }: { kind: OwnDayLine["kind"] }) {
  return (
    <span
      aria-hidden
      data-rail={kind}
      className={cn(
        "w-2 shrink-0 self-stretch rounded-[2px]",
        RAILS[kind].className,
      )}
    />
  );
}

function Line({ line }: { line: OwnDayLine }) {
  return (
    <span className="flex min-h-9 gap-2 text-sm leading-tight">
      <Rail kind={line.kind} />
      <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
        <span
          className={cn(
            "min-w-0 break-words",
            line.kind === "recorded" ? "font-medium" : "text-muted-foreground",
          )}
        >
          {line.name ?? (line.indirect ? "Indirekte Leistung" : "Arbeitszeit")}
          <span className="sr-only">, {RAILS[line.kind].label}</span>
        </span>
        <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
          <span className="tabular-nums">
            {line.time ? `${line.time.start}–${line.time.end}` : TIME_UNKNOWN}
          </span>
          {line.name && line.indirect ? <span>indirekt</span> : null}
          {line.vertretung ? (
            <Badge
              kind="vertretung"
              labelled
            />
          ) : null}
          {line.inCheck ? <span>wird geprüft</span> : null}
          {line.entry && hasTimesToCheck(line.entry) ? (
            <TimesToCheckBadge />
          ) : null}
        </span>
      </span>
    </span>
  );
}

/**
 * The Schulbegleiter's week, one row per day (decided by the developer
 * 2026-12-25): seven columns on a phone left no width for names and times.
 * A tap on a day opens it in the day view.
 */
export function WeekRows({
  anchorDate,
  today,
  selectedChildIds,
  plan,
  isKnown = () => true,
  onSelectDay,
}: {
  anchorDate: Date;
  today: Date;
  /** The filter; none selected shows all children. */
  selectedChildIds: string[];
  plan: OwnWeekPlan;
  /** Whether the day (YYYY-MM-DD) has been loaded. */
  isKnown?: (iso: string) => boolean;
  onSelectDay: (date: Date) => void;
}) {
  const monday = startOfWeekUtc(anchorDate);
  const todayIso = formatIsoDateUtc(today);
  return (
    <>
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
        {WEEKDAYS_SHORT.map((label, i) => {
          const date = addDays(monday, i);
          const iso = formatIsoDateUtc(date);
          const day = ownDay(
            iso,
            plan,
            (id) =>
              selectedChildIds.length === 0 || selectedChildIds.includes(id),
          );
          const minutes = ownTotals(
            day.lines.flatMap((l) => (l.entry ? [l.entry] : [])),
          ).totalMinutes;
          const empty =
            !day.sick && day.holidays.length === 0 && day.lines.length === 0;
          return (
            <li key={iso}>
              <button
                type="button"
                onClick={() => onSelectDay(date)}
                className="flex w-full gap-3 px-3 py-2.5 text-left hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
              >
                <span className="flex w-8 shrink-0 flex-col items-center text-xs text-muted-foreground">
                  {label}
                  <span className="text-foreground">
                    <DayNumber
                      isoDate={iso}
                      today={iso === todayIso}
                    />
                  </span>
                </span>
                <span className="flex min-w-0 flex-1 flex-col justify-center gap-2">
                  {day.sick ? (
                    <DayChip
                      kind="sbSick"
                      text="Krank"
                      title="Krank"
                      className="w-auto self-start text-xs"
                    />
                  ) : null}
                  {day.holidays.map((name) => (
                    <DayChip
                      key={name}
                      kind="holiday"
                      text={name}
                      title={name}
                      className="w-auto max-w-full self-start text-xs"
                    />
                  ))}
                  {day.lines.map((line) => (
                    <Line
                      key={line.key}
                      line={line}
                    />
                  ))}
                  {empty ? (
                    <span className="text-sm text-muted-foreground">
                      {isKnown(iso)
                        ? "Nichts geplant oder erfasst"
                        : NOT_LOADED}
                    </span>
                  ) : null}
                </span>
                <span className="flex shrink-0 items-center gap-1 self-start pt-1 text-sm font-medium tabular-nums">
                  {minutes > 0 ? formatMinutes(minutes) : null}
                  <ChevronRight
                    aria-hidden
                    className="size-4 text-muted-foreground"
                  />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="flex h-4 items-center gap-1.5">
          <Rail kind="recorded" /> von Ihnen erfasst
        </span>
        <span className="flex h-4 items-center gap-1.5">
          <Rail kind="planned" /> Stundenplan des Kindes
        </span>
      </p>
    </>
  );
}
