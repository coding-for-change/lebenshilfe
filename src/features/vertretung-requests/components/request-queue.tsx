"use client";
import { runAction } from "@/lib/run-action";

import { useState, useTransition } from "react";
import { Check, CheckCheck, Repeat, X } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/utils";
import {
  markRequestsCheckedAction,
  reassignMatchedRequestAction,
  rejectIndirectRequestAction,
  rejectMatchedRequestAction,
  rejectVertretungRequestAction,
  resolveIndirectRequestAction,
  resolveVertretungRequestAction,
} from "../actions";
import type { ChildOption, QueueRow } from "../schemas";
import { ChildPicker, TypedChildName, childDetails } from "./child-picker";

export type { QueueRow };

type Kind = "VERTRETUNG" | "INDIRECT";

const STATE_LABEL: Record<QueueRow["state"], string> = {
  open: "Offen",
  match: "Zugeordnet",
};

function fullName(child: ChildOption | null) {
  return child ? `${child.firstName} ${child.lastName}` : "gelöschtes Kind";
}

function errorText(e: unknown, fallback = "Fehler beim Speichern.") {
  return e instanceof Error ? e.message : fallback;
}

/** What a row's buttons name, e.g. "„Lina Beispielkind“, 02.11.2026". */
function rowLabel(row: QueueRow) {
  return `„${row.childNameText}“, ${formatDate(row.date)}`;
}

function QueueItem({
  kind,
  row,
  childOptions,
  pending,
  run,
}: {
  kind: Kind;
  row: QueueRow;
  childOptions: ChildOption[];
  pending: boolean;
  run: (work: () => Promise<string>) => void;
}) {
  const [childId, setChildId] = useState("");
  const [choosing, setChoosing] = useState(false);
  const label = rowLabel(row);
  const details = row.child && childDetails(row.child);
  const others = childOptions.filter((c) => c.id !== row.child?.id);

  const assign = () =>
    run(async () => {
      if (row.state === "match") {
        await runAction(reassignMatchedRequestAction(row.id, { childId }));
        return "Anderes Kind zugeordnet.";
      }
      if (kind === "INDIRECT") {
        await runAction(resolveIndirectRequestAction(row.id, { childId }));
      } else {
        await runAction(resolveVertretungRequestAction(row.id, { childId }));
      }
      return "Zuordnung gespeichert.";
    });

  const reject = () =>
    run(async () => {
      if (row.state === "match") {
        await runAction(rejectMatchedRequestAction(row.id));
      } else if (kind === "INDIRECT") {
        await runAction(rejectIndirectRequestAction(row.id));
      } else {
        await runAction(rejectVertretungRequestAction(row.id));
      }
      return "Antrag abgelehnt.";
    });

  const confirm = () =>
    run(async () => {
      await runAction(markRequestsCheckedAction({ ids: [row.id] }));
      return "Zuordnung bestätigt.";
    });

  const picker = (
    <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
      <div className="min-w-0 sm:w-72">
        <ChildPicker
          childOptions={row.state === "match" ? others : childOptions}
          value={childId}
          onChange={setChildId}
        />
      </div>
      <Button
        size="sm"
        disabled={!childId || pending}
        onClick={assign}
        aria-label={`Zuordnen: ${label}`}
        className="h-9"
      >
        <Check className="size-4" /> Zuordnen
      </Button>
    </div>
  );

  return (
    <li className="flex flex-col gap-3 p-4 lg:flex-row lg:items-start lg:justify-between">
      <div className="min-w-0 space-y-0.5 text-sm">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
          <span className="tabular-nums">
            {formatDate(row.date)}, {row.startTime}–{row.endTime}
          </span>
          <span>· {row.substituteUserName}</span>
          <Badge variant={row.state === "open" ? "secondary" : "outline"}>
            {STATE_LABEL[row.state]}
          </Badge>
        </p>
        <p>
          Eingegebener Name:{" "}
          <TypedChildName
            childNameText={`„${row.childNameText}“`}
            matchingChildCount={row.matchingChildCount ?? 0}
          />
        </p>
        {row.state === "match" ? (
          <p>
            Zugeordnet:{" "}
            <span className="font-medium">{fullName(row.child)}</span>
            {details ? (
              <span className="text-muted-foreground"> · {details}</span>
            ) : null}
          </p>
        ) : null}
        {row.note ? (
          <p className="text-muted-foreground">Notiz: {row.note}</p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-col gap-2 lg:items-end">
        {row.state === "open" ? picker : null}
        {row.state === "match" ? (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={confirm}
              aria-label={`Bestätigen: ${label}`}
              className="h-9"
            >
              <Check className="size-4" /> Bestätigen
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => setChoosing((open) => !open)}
              aria-expanded={choosing}
              aria-label={`Anderes Kind: ${label}`}
              className="h-9"
            >
              <Repeat className="size-4" /> Anderes Kind
            </Button>
          </div>
        ) : null}
        {row.state === "match" && choosing ? picker : null}
        <Button
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={reject}
          aria-label={`Ablehnen: ${label}`}
          className="h-9 self-start text-destructive hover:text-destructive lg:self-end"
        >
          <X className="size-4" /> Ablehnen
        </Button>
      </div>
    </li>
  );
}

/**
 * The admin's list of Vertretung or indirect-service requests in
 * Handlungsbedarf, by date (decided 2026-12-23): open requests and requests
 * matched to a child on submission, in one list. An admin assigns or
 * declines an open request; confirms a match, chooses another child, or
 * declines it. "Alle Zuordnungen bestätigen" confirms every match of the
 * list.
 */
export function RequestQueue({
  kind,
  rows,
  childOptions,
}: {
  kind: Kind;
  rows: QueueRow[];
  childOptions: ChildOption[];
}) {
  const [pending, startTransition] = useTransition();
  const run = (work: () => Promise<string>) =>
    startTransition(async () => {
      try {
        toast.success(await work());
      } catch (e: unknown) {
        toast.error(errorText(e));
      }
    });

  if (rows.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        {kind === "INDIRECT"
          ? "Keine offenen indirekten Leistungen."
          : "Keine offenen Vertretungs-Anträge."}
      </p>
    );
  }

  const toConfirm = rows.filter((r) => r.state === "match");
  const confirmAll = () =>
    run(async () => {
      const { checked } = await runAction(
        markRequestsCheckedAction({ ids: toConfirm.map((r) => r.id) }),
      );
      return checked === 1
        ? "Zuordnung bestätigt."
        : `${checked} Zuordnungen bestätigt.`;
    });

  return (
    <div>
      <div className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1 text-sm text-muted-foreground">
          {rows.some((r) => r.state === "open") ? (
            <p>
              „Offen“: Der eingegebene Name passt zu keinem Kind oder zu
              mehreren, oder die Schulbegleitung meint ein anderes Kind als ihr
              eigenes mit diesem Namen. Ordnen Sie ein Kind zu, oder lehnen Sie
              den Antrag ab.
            </p>
          ) : null}
          {rows.some((r) => r.state === "match") ? (
            <p>
              „Zugeordnet“: Der Name passte genau zu einem Kind. Der Eintrag ist
              gespeichert und wird abgerechnet. Die Schulbegleitung sieht ihn
              mit dem Kind, sobald Sie die Zuordnung bestätigen oder ein anderes
              Kind wählen.
            </p>
          ) : null}
        </div>
        {toConfirm.length > 1 ? (
          <Button
            size="sm"
            disabled={pending}
            onClick={confirmAll}
            className="h-9 shrink-0"
          >
            <CheckCheck className="size-4" /> Alle Zuordnungen bestätigen
          </Button>
        ) : null}
      </div>
      <ul className="divide-y">
        {rows.map((row) => (
          <QueueItem
            key={row.id}
            kind={kind}
            row={row}
            childOptions={childOptions}
            pending={pending}
            run={run}
          />
        ))}
      </ul>
    </div>
  );
}
