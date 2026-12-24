import type { Ask, ConfirmQuestion } from "@/components/use-confirm";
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
export function emptiedQuestion(emptied: EmptiedVertretung[]): ConfirmQuestion {
  const lines = emptied
    .slice(0, NAMED)
    .map(
      (v) =>
        `• ${formatDate(parseIsoDate(v.date))}: ${v.substituteName} für ${v.replacedName}`,
    );
  if (emptied.length > NAMED) {
    lines.push(`• und ${emptied.length - NAMED} weitere`);
  }
  return {
    title: "Trotzdem speichern?",
    description: [
      emptied.length === 1
        ? "Nach dieser Änderung gibt es für eine Vertretung nichts mehr zu vertreten:"
        : `Nach dieser Änderung gibt es für ${emptied.length} Vertretungen nichts mehr zu vertreten:`,
      ...lines,
      emptied.length === 1
        ? "Sie bleibt stehen, bis Sie sie löschen."
        : "Sie bleiben stehen, bis Sie sie löschen.",
    ].join("\n"),
    confirmLabel: "Trotzdem speichern",
  };
}

/**
 * Saves a plan change, and asks first when it would leave Vertretungen with
 * nothing to cover, in the app's own dialog (`ask` from `useConfirm`, in
 * the component that saves). `send` runs the Server Action; it is called
 * again with `true` once the admin says yes. Null when they say no: nothing
 * was saved.
 */
export async function savePlanChange<T extends { success: true }>(
  send: (confirmed?: true) => Promise<T | PlanChangeUnconfirmed>,
  ask: Ask,
): Promise<T | null> {
  const first = await send();
  if (first.success) return first;
  if (!(await ask(emptiedQuestion(first.emptied)))) return null;
  const second = await send(true);
  return second.success ? second : null;
}
