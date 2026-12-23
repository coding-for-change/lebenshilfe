/**
 * Whether the app knows when a Vertretung is. It doesn't when the child has
 * no Stundenplan and the replaced person no times, or when the plan has no
 * time left for it.
 */
export const hasKnownTime = <
  V extends { startTime: string | null; endTime: string | null },
>(
  v: V,
): v is V & { startTime: string; endTime: string } =>
  v.startTime !== null && v.endTime !== null;
