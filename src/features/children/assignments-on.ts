import { resolveDay, weekdayOfIso } from "@/lib/schedule";
import type {
  SerializedAssignment,
  SerializedAssignmentSource,
} from "./serialize";

/**
 * The Zuweisung windows of a child on a date, one per window with its
 * Schulbegleiter: the version in effect that date, or the date's own change
 * for that Schulbegleiter. `id` is the window's (a block of the version or
 * of the changed date).
 */
export function assignmentsOn(
  sources: SerializedAssignmentSource[],
  dateIso: string,
): SerializedAssignment[] {
  const weekday = weekdayOfIso(dateIso);
  return sources.flatMap((source) =>
    resolveDay(source.versions, source.days, dateIso).blocks.map((b) => ({
      id: b.id,
      profileId: source.profileId,
      userId: source.userId,
      userName: source.userName,
      weekday,
      startTime: b.startTime,
      endTime: b.endTime,
      tandem: false,
    })),
  );
}
