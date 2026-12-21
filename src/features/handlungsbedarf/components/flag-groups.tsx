import type { ReactNode } from "react";

/**
 * Splits a list of items at today (Berlin date, YYYY-MM-DD): `current` holds
 * the items of today and later, and those without a date (a missing
 * Schweigepflichtsentbindung), in the facade's order: by kind, then soonest
 * first. `past` holds the items of earlier days, kind by kind as well, but
 * the most recent day first.
 */
export function splitByToday<T extends { kind: string }>(
  flags: T[],
  today: string,
): { current: T[]; past: T[] } {
  const dateOf = (flag: T): string | null =>
    "date" in flag && typeof flag.date === "string" ? flag.date : null;
  // The facade lists the kinds in a fixed order; keep it.
  const kindRank = new Map<string, number>();
  for (const flag of flags) {
    if (!kindRank.has(flag.kind)) kindRank.set(flag.kind, kindRank.size);
  }
  const current: T[] = [];
  const past: T[] = [];
  for (const flag of flags) {
    const date = dateOf(flag);
    if (date !== null && date < today) past.push(flag);
    else current.push(flag);
  }
  // A stable sort: items of the same kind and day keep the facade's order
  // (by child name).
  past.sort(
    (a, b) =>
      (kindRank.get(a.kind) ?? 0) - (kindRank.get(b.kind) ?? 0) ||
      (dateOf(b) ?? "").localeCompare(dateOf(a) ?? ""),
  );
  return { current, past };
}

function GroupHeading({ children }: { children: ReactNode }) {
  return (
    <h3 className="border-b bg-muted/40 px-3 py-2 text-xs font-medium text-muted-foreground sm:px-4">
      {children}
    </h3>
  );
}

/**
 * The items of a section, today's and upcoming ones above the past ones.
 * Without past items it is the plain list, as before the page showed past
 * days; with them, each group gets a heading with its count.
 */
export function FlagGroups<T>({
  current,
  past,
  renderList,
}: {
  current: T[];
  past: T[];
  renderList: (items: T[]) => ReactNode;
}) {
  if (past.length === 0) return <>{renderList(current)}</>;
  return (
    <>
      {current.length > 0 ? (
        <div className="border-b">
          <GroupHeading>Heute und demnächst ({current.length})</GroupHeading>
          {renderList(current)}
        </div>
      ) : null}
      <div>
        <GroupHeading>Vergangene Tage ({past.length})</GroupHeading>
        {renderList(past)}
      </div>
    </>
  );
}
