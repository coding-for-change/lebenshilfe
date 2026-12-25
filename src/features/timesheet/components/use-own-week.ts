"use client";

import { useEffect, useState } from "react";
import type { ActionData } from "@/lib/action-result";
import { runAction } from "@/lib/run-action";
import { getOwnChildrenInWeekOfAction } from "../actions";

export type OwnWeek = ActionData<typeof getOwnChildrenInWeekOfAction>;

/**
 * The user's own week of `date` (YYYY-MM-DD), for a date the start page has
 * not loaded: their children with the Stundenplan, and what they recorded.
 * `date` null = nothing to load. Undefined while it loads, null when that
 * failed. A new `refresh` loads it again (the old one shows meanwhile): the
 * page's own entries, which are new after everything saved here.
 */
export function useOwnWeek(
  date: string | null,
  refresh?: unknown,
): OwnWeek | null | undefined {
  const [fetched, setFetched] = useState<{
    date: string;
    week: OwnWeek | null;
  } | null>(null);
  useEffect(() => {
    if (!date) return;
    let cancelled = false;
    const show = (week: OwnWeek | null) => {
      if (!cancelled) setFetched({ date, week });
    };
    runAction(getOwnChildrenInWeekOfAction(date))
      .then(show)
      .catch(() => show(null));
    return () => {
      cancelled = true;
    };
  }, [date, refresh]);
  return date && fetched?.date === date ? fetched.week : undefined;
}
