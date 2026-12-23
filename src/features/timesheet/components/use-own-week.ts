"use client";

import { useEffect, useState } from "react";
import type { ActionData } from "@/lib/action-result";
import { runAction } from "@/lib/run-action";
import { getOwnChildrenInWeekOfAction } from "../actions";

export type OwnWeek = ActionData<typeof getOwnChildrenInWeekOfAction>;

/**
 * The user's own children and their Stundenplan in the week of `date`
 * (YYYY-MM-DD), for a date the start page has not loaded. `date` null = nothing
 * to load. Undefined while it loads, null when that failed.
 */
export function useOwnWeek(date: string | null): OwnWeek | null | undefined {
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
  }, [date]);
  return date && fetched?.date === date ? fetched.week : undefined;
}
