"use client";
import { runAction } from "@/lib/run-action";

import { useState } from "react";
import { MoreVertical, Pencil, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CannotDeleteDialog } from "@/components/cannot-delete-dialog";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { deletionInUseError } from "@/lib/deletion-in-use";
import { deleteSchoolAction } from "../actions";
import type { SerializedSchool } from "../serialize";

type Props = {
  school: SerializedSchool;
  onOpenDetails: () => void;
};

export function SchoolRowActions({ school, onOpenDetails }: Props) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const inUse = deletionInUseError(
    "school",
    school.childrenCount,
    school.poolNames,
  );

  async function handleDelete() {
    try {
      await runAction(deleteSchoolAction(school.id));
      toast.success("Schule gelöscht.");
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Löschen fehlgeschlagen.",
      );
      throw err;
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Aktionen"
          >
            <MoreVertical />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={onOpenDetails}>
            <Pencil />
            Details bearbeiten
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelect={(e) => {
              e.preventDefault();
              setConfirmOpen(true);
            }}
          >
            <Trash2 />
            Löschen
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {inUse ? (
        // A school that children attend or a pool uses is not deleted
        // (#417): the children would lose their holiday plan, and a pool
        // can't be without a school. The server refuses it too, also when a
        // child or pool got the school since the page loaded.
        <CannotDeleteDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="Schule kann nicht gelöscht werden"
          reason={inUse}
        />
      ) : (
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="Schule löschen?"
          description={`„${school.name}“ wird gelöscht.`}
          confirmLabel="Löschen"
          variant="destructive"
          onConfirm={handleDelete}
        />
      )}
    </>
  );
}
