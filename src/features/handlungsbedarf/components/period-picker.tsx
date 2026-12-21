"use client";

import { useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { CalendarRange, ChevronDown, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useIsMobile } from "@/hooks/use-mobile";
import { EARLIEST_YEAR, parseIsoDate, type IsoDate } from "@/lib/dates";
import { cn, formatDate, formatIsoDateUtc } from "@/lib/utils";
import {
  PERIOD_PRESETS,
  PERIOD_PRESET_LABELS,
  periodSearch,
  type Period,
  type PeriodChoice,
} from "../period";

type Props = {
  /** The period the page shows. */
  period: Period;
  /** Today's Berlin date, for the calendar's "today". */
  today: IsoDate;
};

/** The first of the month of a calendar date, as a UTC-midnight Date. */
function monthOf(day: IsoDate): Date {
  const date = parseIsoDate(day);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

/**
 * The first month the calendar shows: the month of today, or of the nearer
 * end when the period lies wholly before or after today; with two months
 * side by side, the month before it if the period starts there.
 */
function firstMonthShown(
  period: { from: IsoDate; to: IsoDate },
  today: IsoDate,
  months: number,
): Date {
  const anchor =
    today < period.from ? period.from : today > period.to ? period.to : today;
  const month = monthOf(anchor);
  const before = new Date(
    Date.UTC(month.getUTCFullYear(), month.getUTCMonth() - (months - 1), 1),
  );
  const start = monthOf(period.from);
  return before.getTime() < start.getTime() ? start : before;
}

/**
 * The years the calendar's year dropdown offers: five before and after the
 * period and today, but no more than 50 years from today (and not before
 * EARLIEST_YEAR), so a hand-written "?from=1900-01-01&to=9999-12-31" does not
 * build lists of thousands of years.
 */
export function calendarYears(
  period: { from: IsoDate; to: IsoDate },
  today: IsoDate,
): { first: number; last: number } {
  const year = (day: IsoDate) => parseIsoDate(day).getUTCFullYear();
  const todayYear = year(today);
  return {
    first: Math.max(
      EARLIEST_YEAR,
      todayYear - 50,
      Math.min(year(period.from), todayYear) - 5,
    ),
    last: Math.min(todayYear + 50, Math.max(year(period.to), todayYear) + 5),
  };
}

/**
 * Chooses the period of /admin/handlungsbedarf: a preset with one tap, or any
 * start and end day in the calendar. The choice goes into the URL
 * (period.ts), and the page loads the items for it.
 */
export function PeriodPicker({ period, today }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  // True while the page loads the new period: the old lists stay until then.
  const [pending, startTransition] = useTransition();
  // The days picked in the calendar, not applied yet. `to` is null while the
  // end day is still to be picked.
  const [draft, setDraft] = useState<{ from: IsoDate; to: IsoDate | null }>({
    from: period.from,
    to: period.to,
  });

  const months = isMobile ? 1 : 2;
  const label =
    period.preset === null
      ? "Eigener Zeitraum"
      : PERIOD_PRESET_LABELS[period.preset];
  const years = calendarYears(period, today);

  const go = (choice: PeriodChoice) => {
    setOpen(false);
    startTransition(() => {
      router.push(`${pathname}${periodSearch(choice)}`, { scroll: false });
    });
  };

  // The first tap starts a new period, the second ends it; a second day
  // before the first becomes the start.
  const pickDay = (day: Date) => {
    const picked = formatIsoDateUtc(day);
    setDraft((current) => {
      if (current.to !== null) return { from: picked, to: null };
      return picked < current.from
        ? { from: picked, to: current.from }
        : { from: current.from, to: picked };
    });
  };

  return (
    <div className="flex flex-col gap-3 rounded-xl border bg-card p-3 sm:flex-row sm:items-center sm:justify-between sm:p-4">
      <p className="text-sm">
        <span className="text-muted-foreground">Zeitraum: </span>
        <span className="font-medium tabular-nums">
          {formatDate(period.from)} – {formatDate(period.to)}
        </span>
      </p>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (next) setDraft({ from: period.from, to: period.to });
        }}
      >
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            className="w-full justify-between sm:w-auto"
            aria-label={`Zeitraum ändern: ${label}`}
            aria-busy={pending}
          >
            <span className="flex min-w-0 items-center gap-2">
              {pending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <CalendarRange className="size-4" />
              )}
              <span className="truncate">{pending ? "Lädt…" : label}</span>
            </span>
            <ChevronDown className="size-4 opacity-60" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="w-auto max-w-[calc(100vw-1rem)] p-0"
        >
          <div className="flex max-h-[calc(100dvh-8rem)] flex-col overflow-y-auto sm:flex-row">
            <div
              role="group"
              aria-label="Vorauswahl"
              className="grid grid-cols-2 gap-1 border-b p-2 sm:flex sm:flex-col sm:border-r sm:border-b-0"
            >
              {PERIOD_PRESETS.map((preset) => (
                <Button
                  key={preset}
                  type="button"
                  size="sm"
                  variant={preset === period.preset ? "secondary" : "ghost"}
                  aria-pressed={preset === period.preset}
                  className="h-auto min-h-9 justify-start text-left whitespace-normal"
                  onClick={() => go({ preset })}
                >
                  {PERIOD_PRESET_LABELS[preset]}
                </Button>
              ))}
            </div>
            <div className="flex flex-col">
              <Calendar
                mode="range"
                numberOfMonths={months}
                captionLayout="dropdown"
                startMonth={new Date(Date.UTC(years.first, 0, 1))}
                endMonth={new Date(Date.UTC(years.last, 11, 1))}
                defaultMonth={firstMonthShown(period, today, months)}
                today={parseIsoDate(today)}
                selected={{
                  from: parseIsoDate(draft.from),
                  to: draft.to === null ? undefined : parseIsoDate(draft.to),
                }}
                onSelect={(_range, day) => pickDay(day)}
              />
              <div className="flex flex-col gap-2 border-t p-3 sm:flex-row sm:items-center sm:justify-between">
                <p
                  className={cn(
                    "text-sm tabular-nums",
                    draft.to === null && "text-muted-foreground",
                  )}
                  aria-live="polite"
                >
                  {draft.to === null
                    ? `Ab ${formatDate(draft.from)}: Enddatum wählen`
                    : `${formatDate(draft.from)} – ${formatDate(draft.to)}`}
                </p>
                <Button
                  type="button"
                  size="sm"
                  disabled={draft.to === null}
                  onClick={() => {
                    if (draft.to === null) return;
                    go({ preset: null, from: draft.from, to: draft.to });
                  }}
                >
                  Übernehmen
                </Button>
              </div>
            </div>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
