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
import { deleteHolidayPlanAction } from "../actions";
import { holidayPlanInUseError } from "../schemas";
import type { SerializedHolidayPlan } from "../serialize";

type Props = {
  plan: SerializedHolidayPlan;
  onOpenDetails: () => void;
};

export function HolidayPlanRowActions({ plan, onOpenDetails }: Props) {
  const [confirmOpen, setConfirmOpen] = useState(false);

  async function handleDelete() {
    try {
      await runAction(deleteHolidayPlanAction(plan.id));
      toast.success("Ferienplan gelöscht.");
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

      {plan.schoolCount > 0 ? (
        // A plan that schools still use is not deleted (#424): its holidays
        // decide on which days their children can have direct work. The
        // server refuses it too, also when a school got the plan since the
        // page loaded.
        <CannotDeleteDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="Ferienplan kann nicht gelöscht werden"
          reason={holidayPlanInUseError(plan.schoolCount)}
        />
      ) : (
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="Ferienplan löschen?"
          description={`„${plan.name}“ wird mit seinen Ferien gelöscht.`}
          confirmLabel="Löschen"
          variant="destructive"
          onConfirm={handleDelete}
        />
      )}
    </>
  );
}
