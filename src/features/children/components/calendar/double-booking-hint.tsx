import { doubleBookings, type PlannedWith } from "../../double-booking";

/** Tells the admin about two children at the same time; saving stays possible. */
export function DoubleBookingHint({ planned }: { planned: PlannedWith[] }) {
  const found = doubleBookings(planned);
  if (found.length === 0) return null;
  return (
    <div
      role="status"
      className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-900 dark:text-amber-200"
    >
      {found.map(({ names, spans }) => (
        <p key={names.join()}>
          Gleichzeitig bei {names[0]} und {names[1]}:{" "}
          <span className="tabular-nums">
            {spans.map((s) => `${s.start}–${s.end}`).join(", ")}
          </span>
        </p>
      ))}
    </div>
  );
}
