"use client";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type CannotDeleteDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** For example "Schule kann nicht gelöscht werden". */
  title: string;
  /** Why, and what to do first: the message the server refuses with. */
  reason: string;
};

/**
 * Shown instead of the delete confirmation when something that is still in
 * use can't be deleted, such as a holiday plan that schools use (#424) or a
 * school that children attend (#417). It offers no delete, only "Schließen".
 * The server refuses the delete too, also when the use began after the page
 * loaded.
 */
export function CannotDeleteDialog({
  open,
  onOpenChange,
  title,
  reason,
}: CannotDeleteDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{reason}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Schließen
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
