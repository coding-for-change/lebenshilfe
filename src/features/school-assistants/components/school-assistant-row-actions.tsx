"use client";
import { runAction } from "@/lib/run-action";

import { useState } from "react";
import { MoreVertical, Pencil, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SchulbegleiterStatus } from "@/generated/prisma/browser";
import { resendSchoolAssistantInvitationAction } from "../actions";
import { DeleteSchoolAssistantDialog } from "./delete-school-assistant-dialog";

type Props = {
  profileId: string;
  name: string;
  status: SchulbegleiterStatus;
  onOpenDetails: () => void;
};

export function SchoolAssistantRowActions({
  profileId,
  name,
  status,
  onOpenDetails,
}: Props) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [resending, setResending] = useState(false);
  const canResend = status === SchulbegleiterStatus.INVITATION_PENDING;

  async function handleResend() {
    setResending(true);
    try {
      await runAction(resendSchoolAssistantInvitationAction(profileId));
      toast.success("Einladung erneut gesendet.");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Einladung konnte nicht gesendet werden.",
      );
    } finally {
      setResending(false);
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
          <DropdownMenuItem
            disabled={!canResend || resending}
            onSelect={(e) => {
              e.preventDefault();
              handleResend();
            }}
          >
            <Send />
            Einladung erneut senden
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

      <DeleteSchoolAssistantDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        profileId={profileId}
        name={name}
      />
    </>
  );
}
