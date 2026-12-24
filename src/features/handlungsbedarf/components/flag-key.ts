import type { ProblemFlag } from "../schemas";

/**
 * What an item of /admin/handlungsbedarf is about, as a text: the records it
 * comes from (the entry, or the child, the day and the Schulbegleiter), never
 * its place in the list. The lists key their rows by it, so a row keeps its
 * state, such as an open "Vertretung eintragen" with a pick, when the page
 * loads its data again and an item comes in or goes above it. Keyed by its
 * place, the open popover would move to another child (DECISIONS.md, "A
 * refresh never costs typed input").
 */
export function flagKey(flag: ProblemFlag): string {
  switch (flag.kind) {
    case "SB_SICK_NO_SUBSTITUTE":
      return [flag.kind, flag.date, flag.childId, flag.sbUserId].join("|");
    case "SUBSTITUTE_ALSO_SICK":
      // One substitute can stand in twice that day: each item is its own
      // Vertretung.
      return [
        flag.kind,
        flag.date,
        flag.childId,
        flag.substituteUserId,
        flag.vertretungId,
      ].join("|");
    case "CHILD_ABSENT_BUT_WORK_BOOKED":
    case "WORK_OUTSIDE_SCHEDULE":
      return [flag.kind, flag.workEventId].join("|");
    case "CHILD_ABSENT_INFO":
      return [flag.kind, flag.date, flag.childId].join("|");
    case "SCHEDULE_BLOCK_UNASSIGNED":
      return [
        flag.kind,
        flag.childId,
        flag.weekday,
        flag.startTime,
        flag.endTime,
      ].join("|");
    case "TWO_SCHULBEGLEITER_AT_ONCE":
      return [
        flag.kind,
        flag.date,
        flag.childId,
        flag.schulbegleiter[0].userId,
        flag.schulbegleiter[1].userId,
      ].join("|");
    case "MISSING_SCHWEIGEPFLICHT":
      return [flag.kind, flag.childId].join("|");
  }
}

/**
 * The flags with a key each (flagKey), unique in the list. Two items about
 * the same records (a Stundenplan block entered twice, say) act on the same
 * child and day, so they are told apart by their order among themselves.
 */
export function withFlagKeys<T extends ProblemFlag>(
  flags: T[],
): Array<{ flag: T; key: string }> {
  const seen = new Map<string, number>();
  return flags.map((flag) => {
    const key = flagKey(flag);
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    return { flag, key: count === 0 ? key : `${key}#${count + 1}` };
  });
}
