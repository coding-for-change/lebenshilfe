"use client";

import type { ReactNode } from "react";
import { toast } from "sonner";
import { useConfirm } from "@/components/use-confirm";
import { runAction } from "@/lib/run-action";
import { deleteWorkEventAsAdminAction } from "../../actions";

/**
 * Deletes an entry from a calendar, as the child's history does: the
 * admin's soft delete (restorable there, recorded in the audit log), after
 * a question in the app's own dialog. Render `dialog` inside the component
 * that lists the entries (`useConfirm`). No new way to delete: the same
 * action and its rules.
 */
export function useDeleteEntry(onDeleted: () => void): {
  deleteEntry: (entry: {
    id: string;
    start: string;
    end: string;
    userName?: string;
  }) => Promise<void>;
  dialog: ReactNode;
} {
  const { ask, dialog } = useConfirm();
  const deleteEntry = async (entry: {
    id: string;
    start: string;
    end: string;
    userName?: string;
  }) => {
    const who = entry.userName ? ` von ${entry.userName}` : "";
    const yes = await ask({
      title: `Eintrag ${entry.start}–${entry.end}${who} löschen?`,
      description: "Er lässt sich in der Historie des Kindes wiederherstellen.",
      confirmLabel: "Löschen",
      variant: "destructive",
    });
    if (!yes) return;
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
  return { deleteEntry, dialog };
}
