"use client";

import { useState } from "react";
import { MoreVertical, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DeletePoolDialog } from "./delete-pool-dialog";

type Props = {
  poolId: string;
  poolName: string;
  /** Minutes of signed work on the pool, for the delete dialog. */
  signedMinutes: number;
  onOpenDetails: () => void;
};

export function PoolRowActions({
  poolId,
  poolName,
  signedMinutes,
  onOpenDetails,
}: Props) {
  const [confirmOpen, setConfirmOpen] = useState(false);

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

      <DeletePoolDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        poolId={poolId}
        poolName={poolName}
        signedMinutes={signedMinutes}
      />
    </>
  );
}
