"use client";
import { runAction } from "@/lib/run-action";

import { useState, useTransition } from "react";
import { Check, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  rejectIndirectRequestAction,
  resolveIndirectRequestAction,
} from "../actions";
import { ChildPicker, TypedChildName, type ChildOption } from "./child-picker";

type Request = {
  id: string;
  childNameText: string;
  date: string;
  startTime: string;
  endTime: string;
  note: string | null;
  substituteUser: { id: string; name: string; email: string };
  // How many children the typed name matches exactly.
  matchingChildCount: number;
};

type Props = {
  requests: Request[];
  childOptions: ChildOption[];
};

function RequestRow({
  request,
  childOptions,
}: {
  request: Request;
  childOptions: ChildOption[];
}) {
  const [selectedChildId, setSelectedChildId] = useState("");
  const [pending, startTransition] = useTransition();

  const handleResolve = () => {
    if (!selectedChildId) return;
    startTransition(async () => {
      try {
        await runAction(
          resolveIndirectRequestAction(request.id, {
            childId: selectedChildId,
          }),
        );
        toast.success("Zuordnung gespeichert.");
      } catch (e: unknown) {
        toast.error(e instanceof Error ? e.message : "Fehler beim Speichern.");
      }
    });
  };

  const handleReject = () => {
    startTransition(async () => {
      try {
        await runAction(rejectIndirectRequestAction(request.id));
        toast.success("Antrag abgelehnt.");
      } catch (e: unknown) {
        toast.error(e instanceof Error ? e.message : "Fehler.");
      }
    });
  };

  return (
    <TableRow>
      <TableCell className="font-medium">
        {request.substituteUser.name}
      </TableCell>
      <TableCell>
        <TypedChildName
          childNameText={request.childNameText}
          matchingChildCount={request.matchingChildCount}
        />
      </TableCell>
      <TableCell className="tabular-nums">{request.date}</TableCell>
      <TableCell className="tabular-nums">
        {request.startTime}–{request.endTime}
      </TableCell>
      <TableCell className="max-w-xs text-sm text-muted-foreground">
        {request.note ?? "—"}
      </TableCell>
      <TableCell className="min-w-48">
        <ChildPicker
          childOptions={childOptions}
          value={selectedChildId}
          onChange={setSelectedChildId}
        />
      </TableCell>
      <TableCell>
        <div className="flex gap-1">
          <Button
            size="sm"
            disabled={!selectedChildId || pending}
            onClick={handleResolve}
            className="h-8"
          >
            <Check className="size-3.5" /> Zuordnen
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={handleReject}
            className="h-8 text-destructive hover:text-destructive"
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}

export function PendingIndirectRequestsTable({
  requests,
  childOptions,
}: Props) {
  if (requests.length === 0) {
    return (
      <p className="text-sm text-muted-foreground py-6 text-center">
        Keine offenen indirekten Leistungen.
      </p>
    );
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Schulbegleiter</TableHead>
          <TableHead>Eingegebener Name</TableHead>
          <TableHead>Datum</TableHead>
          <TableHead>Zeiten</TableHead>
          <TableHead>Notiz</TableHead>
          <TableHead>Kind zuordnen</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {requests.map((r) => (
          <RequestRow
            key={r.id}
            request={r}
            childOptions={childOptions}
          />
        ))}
      </TableBody>
    </Table>
  );
}
