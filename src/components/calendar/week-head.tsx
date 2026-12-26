"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useBrowserPref } from "@/lib/browser-prefs";
import { CalendarLegend, DayNumber } from "./plan-boxes";
import { DAY_SHORT_DE, weekTitle } from "./week-utils";

// What stands around the week grid in both admin calendars (child and
// Schulbegleiter): the line with the week, the legend and the day heads.

const parseOpen = (stored: unknown) =>
  typeof stored === "boolean" ? stored : null;

/**
 * Tells what sticks below the toolbar how high it is (`--calendar-toolbar` on
 * the calendar): it grows with the legend and when its buttons wrap.
 */
function shareHeight(toolbar: HTMLDivElement) {
  const observer = new ResizeObserver(() =>
    toolbar.parentElement?.style.setProperty(
      "--calendar-toolbar",
      `${toolbar.offsetHeight}px`,
    ),
  );
  observer.observe(toolbar);
  return () => observer.disconnect();
}

/**
 * The week's arrows and title on the left, "Legende" and the calendar's own
 * button (`children`) on the right. The legend is closed until asked for,
 * and this browser remembers it for the signed-in user. On a wide screen all
 * of it stays in view while the week scrolls (decided by the developer
 * 2026-12-26); on a phone it would take too much of the screen.
 */
export function CalendarToolbar({
  weekStart,
  onPrev,
  onToday,
  onNext,
  childMarks,
  children,
}: {
  weekStart: Date;
  onPrev: () => void;
  onToday: () => void;
  onNext: () => void;
  /** See CalendarLegend. */
  childMarks?: boolean;
  children: React.ReactNode;
}) {
  const [legend, setLegend] = useBrowserPref(
    "calendar-legend",
    false,
    parseOpen,
  );
  return (
    <div
      ref={shareHeight}
      data-calendar-toolbar=""
      // Above the blocks; the padding keeps them from showing right below it.
      className="flex flex-col gap-3 bg-background md:sticky md:top-0 md:z-40 md:-mb-3 md:pb-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={onPrev}
          aria-label="Vorherige Woche"
        >
          <ChevronLeft />
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={onToday}
        >
          Heute
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={onNext}
          aria-label="Nächste Woche"
        >
          <ChevronRight />
        </Button>
        <span className="text-lg font-semibold tracking-tight max-md:order-first max-md:w-full md:ml-2">
          {weekTitle(weekStart)}
        </span>
        <span className="flex flex-wrap items-center gap-2 md:ml-auto">
          <Button
            variant="outline"
            size="sm"
            aria-expanded={legend}
            onClick={() => setLegend(!legend)}
          >
            Legende
          </Button>
          {children}
        </span>
      </div>
      {legend ? <CalendarLegend childMarks={childMarks} /> : null}
    </div>
  );
}

/**
 * The columns of the week grid: the hours, then Mo … So. A weekend day with
 * nothing on it (`narrow`) leaves its width to the others.
 */
export const weekColumns = (narrow: boolean[]): React.CSSProperties => ({
  gridTemplateColumns: `52px ${narrow.map((n) => (n ? "44px" : "minmax(0, 1fr)")).join(" ")}`,
});

/**
 * The head of a day: "Mo 21" and, in the corner, the "+" that `children`
 * bring along (ADD_IN_CORNER); below, the day's chips.
 */
export function DayHead({
  weekday,
  isoDate,
  today,
  narrow,
  className,
  children,
  ...props
}: {
  weekday: number;
  isoDate: string;
  today: boolean;
  narrow: boolean;
} & React.ComponentProps<"div">) {
  return (
    <div
      data-day-head=""
      className={cn(
        "relative flex min-w-0 flex-col gap-1 border-l py-2",
        narrow ? "items-center px-0.5" : "px-2",
        className,
      )}
      {...props}
    >
      <div className={cn("flex items-center", narrow ? "flex-col" : "gap-1.5")}>
        <span className="text-sm text-muted-foreground">
          {DAY_SHORT_DE[weekday]}
        </span>
        <DayNumber
          isoDate={isoDate}
          today={today}
        />
      </div>
      {children}
    </div>
  );
}

/** The "+" on the phone: at the right of the open day's date. */
export const ADD_BESIDE_DATE =
  "absolute top-0 right-0 h-10 w-11 border-solid border-border text-foreground";

/** The "+" of a day head: beside the date, or under it in a narrow day. */
export const addInCorner = (narrow: boolean) =>
  cn(
    "size-7 border-transparent",
    narrow ? "self-center" : "absolute top-2 right-1",
  );
