"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/calendar/plan-boxes";
import { DAY_SHORT_DE } from "@/components/calendar/week-utils";
import { formatMinutes } from "@/lib/calendar-fill";
import { cn } from "@/lib/utils";
import type { WeekCheck, WeekCheckPlace, WeekTotals } from "../../week-check";
import { missingTimes } from "./block-panel";
import { dialogOnTop } from "./placing";

// The column beside the week on a wide screen (decided by the developer
// 2026-12-25): the clicked block's panel, so the week stays visible next to
// it, or, while no block is open, "Diese Woche" with its hours and what to
// check.

/** From this width the days keep room for names beside the column. */
export const DETAILS_COLUMN_QUERY = "(min-width: 1200px)";

const DAY_NAMES = [
  "Montag",
  "Dienstag",
  "Mittwoch",
  "Donnerstag",
  "Freitag",
  "Samstag",
  "Sonntag",
];

/** "Mittwoch, 23.12." */
const dayTitle = (weekday: number, isoDate: string) =>
  `${DAY_NAMES[weekday]}, ${isoDate.slice(8, 10)}.${isoDate.slice(5, 7)}.`;

export function DetailsColumn({
  open,
  overview,
}: {
  /** The open block: its day, its panel, and how it closes. */
  open: {
    weekday: number;
    isoDate: string;
    panel: ReactNode;
    onClose: () => void;
  } | null;
  overview: ReactNode;
}) {
  return (
    <aside
      aria-label="Details zum Kalender"
      // Beside a long week it stays in view, below the toolbar, and scrolls
      // by itself. Its height leaves room for the tip below the week, which
      // would else push its top under the toolbar.
      className="sticky top-[var(--calendar-toolbar,0px)] max-h-[calc(100dvh-14.5rem-var(--calendar-toolbar,0px))] w-80 shrink-0 self-start overflow-y-auto rounded-md border bg-card p-3"
    >
      {open ? (
        <OpenBlock
          // Another day's block starts at its heading again.
          key={open.isoDate}
          {...open}
        />
      ) : (
        overview
      )}
    </aside>
  );
}

function OpenBlock({
  weekday,
  isoDate,
  panel,
  onClose,
}: {
  weekday: number;
  isoDate: string;
  panel: ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });

  // Like the pop-over it replaces: the focus goes to the details, and back
  // to the block when they close.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const column = ref.current;
    heading.current?.focus({ preventScroll: true });
    // Before the detail sheet's own Esc handler (see PlacementBanner): the
    // first Esc closes the block, a second one the sheet.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      if (dialogOnTop(column)) return;
      e.preventDefault();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (before && document.contains(before)) {
        before.focus({ preventScroll: true });
      }
    };
  }, []);

  return (
    <div
      ref={ref}
      className="flex flex-col gap-2"
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="-ml-2 self-start text-muted-foreground"
        onClick={onClose}
      >
        <ChevronLeft />
        Diese Woche
      </Button>
      <h3
        ref={heading}
        tabIndex={-1}
        className="font-semibold outline-none"
      >
        {dayTitle(weekday, isoDate)}
      </h3>
      {panel}
    </div>
  );
}

/** What a check says below its title. */
function checkText(c: WeekCheck): string {
  const times = missingTimes(c.spans);
  switch (c.kind) {
    case "minus":
      return `Kein Eintrag: ${times}${
        c.filledBy.length > 0 ? ` – erfasst von ${c.filledBy.join(", ")}` : ""
      }${c.noAccount ? " (noch kein Konto)" : ""}`;
    case "unassigned":
      return times;
    case "sbSick":
      return `Krank, ohne Vertretung: ${times}`;
    case "sickEntry":
      return `Krank gemeldet, aber Eintrag: ${times}`;
  }
}

/** "Diese Woche": the hours, and each thing to check with its days. */
export function WeekOverview({
  totals,
  checks,
  entriesKnown,
  weekDates,
  onOpen,
}: {
  totals: WeekTotals;
  checks: WeekCheck[];
  /** The week's entries are there; until then only the plan is known. */
  entriesKnown: boolean;
  weekDates: string[];
  onOpen: (place: WeekCheckPlace & { blockId: string }) => void;
}) {
  const hours = (minutes: number) =>
    entriesKnown ? formatMinutes(minutes) : "–";
  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex flex-col gap-2">
        <h3 className="font-semibold">Diese Woche</h3>
        <dl className="grid grid-cols-3 gap-2">
          {(
            [
              ["Stundenplan", formatMinutes(totals.planned), false],
              ["Erfasst", hours(totals.recorded), false],
              [
                "Ohne Eintrag",
                hours(totals.missing),
                entriesKnown && totals.missing > 0,
              ],
            ] as const
          ).map(([label, value, check]) => (
            <div
              key={label}
              className="flex flex-col-reverse"
            >
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd
                className={cn(
                  "text-lg font-semibold tabular-nums",
                  check && "text-cal-check-text",
                )}
              >
                {value}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="flex flex-col gap-1 border-t pt-3">
        <h4 className="font-semibold">
          Zu prüfen{checks.length > 0 ? ` (${checks.length})` : ""}
        </h4>
        {checks.length === 0 ? (
          <p className="text-muted-foreground">
            {entriesKnown
              ? "In dieser Woche ist nichts offen."
              : "Die Einträge der Woche fehlen noch."}
          </p>
        ) : (
          <ul className="flex flex-col divide-y">
            {checks.map((c) => {
              const title = c.name || "Ohne Zuweisung";
              return (
                <li
                  key={c.key}
                  className="flex items-start gap-2 py-2.5"
                >
                  <Badge kind={c.kind} />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="font-medium break-words">{title}</span>
                    <span className="text-xs break-words text-muted-foreground tabular-nums">
                      {checkText(c)}
                    </span>
                    <span className="flex flex-wrap gap-1 pt-0.5">
                      {c.places.map((place, i) => {
                        const { weekday, blockId } = place;
                        const day = `${DAY_SHORT_DE[weekday]} ${Number(weekDates[weekday].slice(8, 10))}.`;
                        return blockId === null ? (
                          <span
                            key={i}
                            className="px-2 py-1 text-xs"
                          >
                            {day}
                          </span>
                        ) : (
                          <Button
                            key={i}
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 px-2 text-xs tabular-nums"
                            aria-label={`${title}, ${dayTitle(weekday, weekDates[weekday])}: Block öffnen`}
                            onClick={() => onOpen({ ...place, blockId })}
                          >
                            {day}
                          </Button>
                        );
                      })}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
