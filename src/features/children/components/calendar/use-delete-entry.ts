"use client";

import { toast } from "sonner";
import { runAction } from "@/lib/run-action";
import { deleteWorkEventAsAdminAction } from "../../actions";

/**
 * Deletes an entry from a calendar, as the child's history does: the
 * admin's soft delete (restorable there, recorded in the audit log), after
 * a question. No new way to delete: the same action and its rules.
 */
export function useDeleteEntry(onDeleted: () => void) {
  return async (entry: {
    id: string;
    start: string;
    end: string;
    userName?: string;
  }) => {
    const who = entry.userName ? ` von ${entry.userName}` : "";
    if (
      !confirm(
        `Eintrag ${entry.start}–${entry.end}${who} löschen? Er lässt sich im Verlauf des Kindes wiederherstellen.`,
      )
    ) {
      return;
    }
    try {
      await runAction(deleteWorkEventAsAdminAction(entry.id));
      toast.success("Eintrag gelöscht.");
      onDeleted();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Löschen fehlgeschlagen.",
      );
    }
  };
}
