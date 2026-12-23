import { formatDate } from "@/lib/utils";
import { parseIsoDate } from "@/lib/dates";

/** A Vertretung a plan change would leave with nothing to cover. */
export type EmptiedVertretung = {
  date: string; // YYYY-MM-DD
  replacedName: string;
  substituteName: string;
};

/**
 * What a change of the Stundenplan or a Zuweisung answers when it would empty
 * Vertretungen and nobody confirmed that yet: nothing is saved.
 */
export type PlanChangeUnconfirmed = {
  success: false;
  emptied: EmptiedVertretung[];
};

/** How many Vertretungen the question names. */
const NAMED = 5;

/** The question before a plan change that empties Vertretungen. */
export function emptiedQuestion(emptied: EmptiedVertretung[]): string {
  const lines = emptied
    .slice(0, NAMED)
    .map(
      (v) =>
        `• ${formatDate(parseIsoDate(v.date))}: ${v.substituteName} für ${v.replacedName}`,
    );
  if (emptied.length > NAMED) {
    lines.push(`• und ${emptied.length - NAMED} weitere`);
  }
  return [
    emptied.length === 1
      ? "Nach dieser Änderung gibt es für eine Vertretung nichts mehr zu vertreten:"
      : `Nach dieser Änderung gibt es für ${emptied.length} Vertretungen nichts mehr zu vertreten:`,
    ...lines,
    emptied.length === 1
      ? "Sie bleibt stehen, bis Sie sie löschen. Trotzdem speichern?"
      : "Sie bleiben stehen, bis Sie sie löschen. Trotzdem speichern?",
  ].join("\n");
}

/**
 * Saves a plan change, and asks first when it would leave Vertretungen with
 * nothing to cover. `send` runs the Server Action; it is called again with
 * `true` once the admin says yes. Null when they say no: nothing was saved.
 */
export async function savePlanChange<T extends { success: true }>(
  send: (confirmed?: true) => Promise<T | PlanChangeUnconfirmed>,
): Promise<T | null> {
  const first = await send();
  if (first.success) return first;
  if (!confirm(emptiedQuestion(first.emptied))) return null;
  const second = await send(true);
  return second.success ? second : null;
}
