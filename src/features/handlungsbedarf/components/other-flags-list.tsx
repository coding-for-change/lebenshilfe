"use client";

import Link from "next/link";
import { CalendarClock, FileWarning, ShieldAlert } from "lucide-react";
import { WEEKDAYS_LONG, type IsoDate } from "@/lib/dates";
import { cn, formatDate } from "@/lib/utils";
import { SCHEDULE_HORIZON_DAYS, scheduleHorizon } from "../period";
import type { ProblemFlag } from "../schemas";
import { FlagGroups, splitByToday } from "./flag-groups";

type OtherFlag = Extract<
  ProblemFlag,
  {
    kind:
      | "SCHEDULE_BLOCK_UNASSIGNED"
      | "BOOKED_HOURS_OVER_SCHEDULE"
      | "MISSING_SCHWEIGEPFLICHT";
  }
>;

type Props = {
  flags: OtherFlag[];
  /** The first day of the period shown. */
  periodFrom: IsoDate;
  /** The last day of the period shown. */
  periodTo: IsoDate;
  /** Today's Berlin date. */
  today: IsoDate;
};

function formatGermanDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
}

function formatMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} h`;
  return `${h} h ${m} min`;
}

/**
 * Which days a Stundenplan block without a Schulbegleiter is checked on
 * (facade): from today, never on a past day, up to SCHEDULE_HORIZON_DAYS
 * ahead. Said when the period reaches past either end; null otherwise.
 */
function scheduleCheckNote(
  periodFrom: IsoDate,
  periodTo: IsoDate,
  today: IsoDate,
): string | null {
  const horizon = scheduleHorizon(today);
  const fromToday = periodFrom < today;
  const toHorizon = periodTo >= horizon;
  const ahead = `bis zum ${formatDate(horizon)} geprüft, ${SCHEDULE_HORIZON_DAYS} Tage im Voraus`;
  if (fromToday && toHorizon) {
    return `Stundenplan-Blöcke ohne Schulbegleiter werden ab heute ${ahead}, nicht für vergangene Tage.`;
  }
  if (fromToday) {
    return "Stundenplan-Blöcke ohne Schulbegleiter werden ab heute geprüft, nicht für vergangene Tage.";
  }
  if (toHorizon) {
    return `Stundenplan-Blöcke ohne Schulbegleiter werden ${ahead}.`;
  }
  return null;
}

export function OtherFlagsList({ flags, periodFrom, periodTo, today }: Props) {
  const text = scheduleCheckNote(periodFrom, periodTo, today);
  const note = text ? (
    <p className="border-b px-3 py-2 text-xs text-muted-foreground sm:px-4">
      {text}
    </p>
  ) : null;

  if (flags.length === 0) {
    return (
      <>
        {note}
        <p className="text-sm text-muted-foreground py-6 text-center">
          Keine weiteren problematischen Fälle im gewählten Zeitraum.
        </p>
      </>
    );
  }

  // Today's and upcoming cases first: they can still be acted on.
  const { current, past } = splitByToday(flags, today);
  return (
    <>
      {note}
      <FlagGroups
        current={current}
        past={past}
        renderList={(items) => (
          <ul className="divide-y">
            {items.map((flag, i) => (
              <li key={`${flag.kind}-${i}`}>
                <FlagRowWrapper flag={flag}>
                  <FlagRow flag={flag} />
                </FlagRowWrapper>
              </li>
            ))}
          </ul>
        )}
      />
    </>
  );
}

/**
 * Wrappt die ganze Zeile in einen Link, wenn der Flag-Typ einen direkten
 * Navigationsziel hat. Sonst nur ein neutraler Container mit Padding.
 */
function FlagRowWrapper({
  flag,
  children,
}: {
  flag: OtherFlag;
  children: React.ReactNode;
}) {
  if (flag.kind === "SCHEDULE_BLOCK_UNASSIGNED") {
    return (
      <Link
        href={`/admin/children?childId=${encodeURIComponent(flag.childId)}&tab=calendar`}
        className="block p-3 transition-colors hover:bg-muted/50 sm:p-4"
      >
        {children}
      </Link>
    );
  }
  return <div className="p-3 sm:p-4">{children}</div>;
}

function FlagRow({ flag }: { flag: OtherFlag }) {
  return (
    <div className="flex min-w-0 items-start gap-3">
      <FlagIcon kind={flag.kind} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium">{flag.childName}</span>
          {flag.kind !== "MISSING_SCHWEIGEPFLICHT" ? (
            <span className="text-xs text-muted-foreground tabular-nums">
              {flag.kind === "SCHEDULE_BLOCK_UNASSIGNED" &&
              flag.dates.length > 1
                ? `ab ${formatGermanDate(flag.date)}`
                : formatGermanDate(flag.date)}
            </span>
          ) : null}
          <SeverityBadge kind={flag.kind} />
        </div>
        <p className="mt-1 text-sm text-muted-foreground">
          <FlagHint flag={flag} />
        </p>
      </div>
    </div>
  );
}

function FlagIcon({ kind }: { kind: OtherFlag["kind"] }) {
  const Icon =
    kind === "SCHEDULE_BLOCK_UNASSIGNED"
      ? CalendarClock
      : kind === "BOOKED_HOURS_OVER_SCHEDULE"
        ? FileWarning
        : ShieldAlert;
  const colorClass =
    kind === "MISSING_SCHWEIGEPFLICHT"
      ? "text-red-500"
      : kind === "BOOKED_HOURS_OVER_SCHEDULE"
        ? "text-amber-500"
        : "text-muted-foreground";
  return <Icon className={cn("mt-0.5 size-5 shrink-0", colorClass)} />;
}

function SeverityBadge({ kind }: { kind: OtherFlag["kind"] }) {
  const { label, classes } =
    kind === "SCHEDULE_BLOCK_UNASSIGNED"
      ? {
          label: "Stundenplan ohne SB",
          classes:
            "bg-muted/40 text-muted-foreground border-muted-foreground/30",
        }
      : kind === "BOOKED_HOURS_OVER_SCHEDULE"
        ? {
            label: "Über Stundenplan",
            classes:
              "bg-amber-500/15 text-amber-900 dark:text-amber-200 border-amber-500/30",
          }
        : {
            label: "Schweigepflicht fehlt",
            classes:
              "bg-red-500/15 text-red-900 dark:text-red-200 border-red-500/30",
          };
  return (
    <span
      className={cn(
        "rounded-full border px-2 py-0.5 text-[10px] font-medium",
        classes,
      )}
    >
      {label}
    </span>
  );
}

function FlagHint({ flag }: { flag: OtherFlag }) {
  switch (flag.kind) {
    case "SCHEDULE_BLOCK_UNASSIGNED":
      return (
        <>
          Stundenplan {weekdayAdverb(flag.weekday)} {flag.startTime}–
          {flag.endTime}: kein Schulbegleiter zugewiesen und keine Vertretung
          eingetragen, {openDates(flag.dates)}.
        </>
      );
    case "BOOKED_HOURS_OVER_SCHEDULE":
      return (
        <>
          {formatMinutes(flag.bookedMinutes)} gebucht, Stundenplan sieht{" "}
          {formatMinutes(flag.scheduledMinutes)} vor (Differenz{" "}
          {formatMinutes(flag.bookedMinutes - flag.scheduledMinutes)}).
        </>
      );
    case "MISSING_SCHWEIGEPFLICHT":
      return <>Schweigepflichtsentbindung liegt noch nicht vor.</>;
  }
}

/** "montags" … "sonntags" for Schedule.weekday (Monday=0). */
function weekdayAdverb(weekday: number): string {
  return `${WEEKDAYS_LONG[weekday].toLowerCase()}s`;
}

/**
 * The open dates of a block, readable at a glance: up to three are named
 * ("am 22.12.2026, 29.12.2026 und 05.01.2027"); more are counted, with the
 * first and the last ("53 Termine im Zeitraum, vom 22.12.2026 bis
 * 20.12.2027"), since a Vertretung can leave gaps in between.
 */
function openDates(dates: string[]): string {
  const shown = dates.map(formatGermanDate);
  if (shown.length === 1) return `am ${shown[0]}`;
  if (shown.length <= 3) {
    return `am ${shown.slice(0, -1).join(", ")} und ${shown[shown.length - 1]}`;
  }
  return `${shown.length} Termine im Zeitraum, vom ${shown[0]} bis ${shown[shown.length - 1]}`;
}
