import { TriangleAlert } from "lucide-react";

export const NO_HOLIDAY_PLAN_WARNING =
  "Für diese Schule ist kein Ferienplan hinterlegt.";

/**
 * The warning for a school without a holiday plan (#424). Direct work is
 * refused on the public and school holidays of the plan of the child's
 * school; the app knows no holidays of its own, so for the children of a
 * school without a plan nothing is refused.
 */
export function NoHolidayPlanWarning({
  compact = false,
}: {
  /** One line for a table cell: the explanation goes into the tooltip. */
  compact?: boolean;
}) {
  const consequence =
    "Für ihre Kinder kann dann auch an Ferien- und Feiertagen direkte Arbeit erfasst werden.";
  if (compact) {
    return (
      <span
        className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300"
        title={`${NO_HOLIDAY_PLAN_WARNING} ${consequence}`}
      >
        <TriangleAlert
          aria-hidden
          className="size-3.5 shrink-0"
        />
        <span aria-hidden>Kein Ferienplan</span>
        <span className="sr-only">{NO_HOLIDAY_PLAN_WARNING}</span>
      </span>
    );
  }
  return (
    <div className="flex items-start gap-2 rounded-md border border-amber-400/50 bg-amber-50/50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
      <TriangleAlert
        aria-hidden
        className="mt-0.5 size-4 shrink-0"
      />
      <div>
        <p className="font-medium">{NO_HOLIDAY_PLAN_WARNING}</p>
        <p>{consequence}</p>
      </div>
    </div>
  );
}
