import { effectiveTime, type TimeWindow } from "@/lib/assignments";
import { intersectSpans, type Span } from "@/lib/calendar-fill";

/** A child's lessons on a day, and the Schulbegleiter's windows with it. */
export type PlannedWith = {
  id: string;
  name: string;
  lessons: Span[];
  windows: TimeWindow[];
};

/**
 * Where a Schulbegleiter is planned with two children at once: per pair, the
 * time both have lessons and a Zuweisung. Allowed (a hand-over can overlap on
 * purpose), but the admin is told.
 */
export function doubleBookings(
  children: PlannedWith[],
): { names: [string, string]; spans: Span[] }[] {
  const planned = children.map((c) => ({
    name: c.name,
    spans: effectiveTime(c.windows, { blocks: c.lessons }).spans,
  }));
  return planned.flatMap((a, i) =>
    planned.slice(i + 1).flatMap((b) => {
      const spans = intersectSpans(a.spans, b.spans);
      return spans.length > 0
        ? [{ names: [a.name, b.name] as [string, string], spans }]
        : [];
    }),
  );
}
