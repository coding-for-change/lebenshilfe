"use client";
import { runAction } from "@/lib/run-action";

import { useTransition } from "react";
import { Check, CheckCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/utils";
import type { IsoDate } from "@/lib/dates";
import { markRequestsCheckedAction } from "../actions";
import { childDetails, type ChildOption } from "./child-picker";

export type RequestToCheck = {
  id: string;
  kind: "VERTRETUNG" | "INDIRECT";
  // The child the typed name was matched to on submission, with its school
  // and regular Schulbegleiter to check the match against; null when the
  // child was deleted since. The typed name is the child's name.
  child: ChildOption | null;
  date: IsoDate;
  startTime: string;
  endTime: string;
  note: string | null;
  substituteUserName: string;
};

/**
 * "Zu prüfen" in Handlungsbedarf: entries whose typed name was matched to a
 * child on submission. They are saved and billed; the Schulbegleiter sees
 * them as waiting for the admin until an admin marks them as checked
 * (decided 2026-12-23). One click per entry, or one for all of them.
 */
export function RequestsToCheck({ requests }: { requests: RequestToCheck[] }) {
  const [pending, startTransition] = useTransition();

  const check = (ids: string[]) => {
    startTransition(async () => {
      try {
        const { checked } = await runAction(markRequestsCheckedAction({ ids }));
        toast.success(
          checked === 1
            ? "Eintrag als geprüft markiert."
            : `${checked} Einträge als geprüft markiert.`,
        );
      } catch (e: unknown) {
        toast.error(e instanceof Error ? e.message : "Fehler beim Speichern.");
      }
    });
  };

  if (requests.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        Keine Einträge zu prüfen.
      </p>
    );
  }

  return (
    <div>
      <div className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted-foreground">
          Der eingegebene Name passte genau zu einem Kind. Der Eintrag ist
          diesem Kind zugeordnet und wird abgerechnet. Schule und
          Schulbegleitung des Kindes helfen beim Prüfen. Die Schulbegleitung
          sieht ihn als zugeordnet, sobald Sie ihn als geprüft markieren.
        </p>
        {requests.length > 1 ? (
          <Button
            size="sm"
            disabled={pending}
            onClick={() => check(requests.map((r) => r.id))}
            className="h-9 shrink-0"
          >
            <CheckCheck className="size-4" /> Alle als geprüft markieren
          </Button>
        ) : null}
      </div>
      <ul className="divide-y">
        {requests.map((r) => {
          const childName = r.child
            ? `${r.child.firstName} ${r.child.lastName}`
            : "gelöschtes Kind";
          const details = r.child && childDetails(r.child);
          return (
            <li
              key={r.id}
              className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 space-y-0.5 text-sm">
                <p className="font-medium">
                  {r.substituteUserName} ·{" "}
                  {r.kind === "VERTRETUNG"
                    ? "Vertretung"
                    : "Indirekte Leistung"}
                </p>
                <p>
                  Zugeordnet: <span className="font-medium">{childName}</span>
                  {details ? (
                    <span className="text-muted-foreground"> · {details}</span>
                  ) : null}
                </p>
                <p className="tabular-nums text-muted-foreground">
                  {formatDate(r.date)}, {r.startTime}–{r.endTime}
                </p>
                {r.note ? (
                  <p className="text-muted-foreground">{r.note}</p>
                ) : null}
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => check([r.id])}
                aria-label={`Geprüft: ${childName}, ${formatDate(r.date)}`}
                className="h-9 shrink-0"
              >
                <Check className="size-4" /> Geprüft
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
