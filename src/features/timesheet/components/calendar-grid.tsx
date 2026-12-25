"use client";

import {
  DAY_CHIPS,
  DayNumber,
  FILL_CLASSES,
  TINT_HEADER,
} from "@/components/calendar/plan-boxes";
import { TIME_UNKNOWN } from "@/lib/assignments";
import { WEEKDAYS_SHORT, addDays, startOfWeekUtc } from "@/lib/dates";
import { cn, formatIsoDateUtc } from "@/lib/utils";
import { ownDay, type OwnDay, type OwnDayEntry } from "./own-day";
import type { ChildSchoolHolidayItem, VertretungDay } from "./timesheet-shell";

type Props = {
  year: number;
  month: number;
  today: Date;
  selectedDate: Date;
  events: OwnDayEntry[];
  onSelectDay: (date: Date) => void;
  /** School-holiday ranges of assigned children (their school is closed). */
  holidays?: ChildSchoolHolidayItem[];
  /** Days this user is stepping in as substitute. */
  substituteOn?: VertretungDay[];
};

/** What a day has, in words: its tooltip, and what screen readers add. */
function dayWords(day: OwnDay): string {
  const vertretungen = day.lines
    .filter((l) => l.vertretung)
    .map((l) =>
      [
        "Vertretung",
        l.name,
        l.time ? `${l.time.start}–${l.time.end}` : TIME_UNKNOWN,
      ]
        .filter(Boolean)
        .join(" · "),
    );
  return [
    ...(day.sick ? ["Krank"] : []),
    ...(day.lines.some((l) => l.kind === "recorded") ? ["erfasst"] : []),
    ...vertretungen,
    ...day.holidays.map((name) => `Schulferien · ${name}`),
  ].join("; ");
}

function LegendIcon({ kind }: { kind: keyof typeof DAY_CHIPS }) {
  const { icon: Icon } = DAY_CHIPS[kind];
  return (
    <Icon
      aria-hidden
      className="size-3.5 shrink-0"
    />
  );
}

/**
 * The month of the "Lehrer Ansicht", its days drawn like the week strip
 * (decided by the developer 2026-12-25): a rail for what was recorded, and
 * an icon for a Vertretung, a sick day and the holidays. It doesn't show the
 * children's Stundenplan: that is loaded only for the weeks around today.
 */
export function CalendarGrid({
  year,
  month,
  today,
  selectedDate,
  events,
  onSelectDay,
  holidays = [],
  substituteOn = [],
}: Props) {
  const gridStart = startOfWeekUtc(new Date(Date.UTC(year, month - 1, 1)));
  const lastOfMonth = new Date(Date.UTC(year, month, 0));
  const todayIso = formatIsoDateUtc(today);
  const selectedIso = formatIsoDateUtc(selectedDate);
  // Whole weeks, and none that lies outside the month.
  const dates = Array.from({ length: 6 }, (_, week) =>
    addDays(gridStart, week * 7),
  )
    .filter((monday) => monday <= lastOfMonth)
    .flatMap((monday) =>
      Array.from({ length: 7 }, (_, i) => addDays(monday, i)),
    );
  const days = dates.map((date) => ({
    date,
    inMonth: date.getUTCMonth() === month - 1,
    day: ownDay(formatIsoDateUtc(date), {
      assignedChildren: [],
      events,
      schedules: [],
      childSchoolHolidays: holidays,
      assignedChildIdsByDate: {},
      substituteOn,
    }),
  }));
  const holidayNames = [
    ...new Set(days.flatMap((d) => (d.inMonth ? d.day.holidays : []))),
  ];

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <div className="grid grid-cols-7 gap-1 text-center text-xs text-muted-foreground">
          {WEEKDAYS_SHORT.map((d) => (
            <div key={d}>{d}</div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {days.map(({ date, inMonth, day }) => {
            const recorded = day.lines.some((l) => l.kind === "recorded");
            const icons = [
              ...(day.sick ? (["sbSick"] as const) : []),
              ...(day.lines.some((l) => l.vertretung)
                ? (["vertretung"] as const)
                : []),
              ...(day.holidays.length > 0 ? (["holiday"] as const) : []),
            ];
            const words = dayWords(day);
            return (
              <button
                key={day.iso}
                type="button"
                onClick={() => onSelectDay(date)}
                title={words || undefined}
                className={cn(
                  "flex min-h-16 flex-col items-center gap-1 rounded-lg border py-1.5 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  day.iso === selectedIso
                    ? "border-primary bg-primary/10"
                    : "border-transparent hover:bg-accent",
                  day.sick
                    ? TINT_HEADER.sbSick
                    : day.holidays.length > 0 && TINT_HEADER.holiday,
                  !inMonth && "opacity-40",
                )}
              >
                <DayNumber
                  isoDate={day.iso}
                  today={day.iso === todayIso}
                />
                <span
                  aria-hidden
                  data-rail={
                    recorded
                      ? "recorded"
                      : day.lines.length > 0
                        ? "planned"
                        : undefined
                  }
                  className={cn(
                    "h-1.5 w-6 rounded-[2px]",
                    recorded
                      ? FILL_CLASSES.planEntry
                      : day.lines.length > 0 && FILL_CLASSES.planAssigned,
                  )}
                />
                <span className="flex h-3.5 items-center gap-0.5 text-muted-foreground">
                  {icons.map((kind) => (
                    <LegendIcon
                      key={kind}
                      kind={kind}
                    />
                  ))}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span
            aria-hidden
            className={cn("h-1.5 w-5 rounded-[2px]", FILL_CLASSES.planEntry)}
          />
          erfasst
        </span>
        <span className="flex items-center gap-1.5">
          <LegendIcon kind="vertretung" /> Vertretung
        </span>
        <span className="flex items-center gap-1.5">
          <LegendIcon kind="sbSick" /> Krank
        </span>
        {/* By name here: there is no room for it in a day. */}
        <span className="flex items-center gap-1.5">
          <LegendIcon kind="holiday" />
          {holidayNames.length > 0 ? holidayNames.join(", ") : "Ferien"}
        </span>
      </p>
    </div>
  );
}
