"use client";
import { runAction } from "@/lib/run-action";

import { useTransition } from "react";
import { Check, CheckCheck } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/utils";
import type { IsoDate } from "@/lib/dates";
import { markRequestsCheckedAction } from "../actions";
import { childDetails, type ChildOption } from "./child-picker";

export type RequestToCheck = {
  id: string;
  // "match": the typed name matched this child on submission; the
  // Schulbegleiter sees the entry as waiting for the admin until the check.
  // "sharedName": the Schulbegleiter saved the entry at once on a child they
  // support or cover, and another child has the same name; a note only, the
  // Schulbegleiter sees the entry already.
  reason: "match" | "sharedName";
  kind: "VERTRETUNG" | "INDIRECT";
  // The child the entry is saved on, with its school and regular
  // Schulbegleiter to check it against; null when the child was deleted
  // since. The typed name is the child's name.
  child: ChildOption | null;
  date: IsoDate;
  startTime: string;
  endTime: string;
  note: string | null;
  substituteUserName: string;
};

/**
 * "Zu prüfen" in Handlungsbedarf (decided 2026-12-23): entries whose typed
 * name was matched to a child on submission, and entries saved on a child
 * whose name another child has too ("Gleicher Name"). They are saved and
 * billed. An admin marks them as checked, one click per entry or one for
 * all of them; a matched entry then shows to the Schulbegleiter as assigned.
 */
export function RequestsToCheck({ requests }: { requests: RequestToCheck[] }) {
  const [pending, startTransition] = useTransition();

  const check = (entries: RequestToCheck[]) => {
    const ids = (reason: RequestToCheck["reason"]) =>
      entries.filter((r) => r.reason === reason).map((r) => r.id);
    startTransition(async () => {
      try {
        const { checked } = await runAction(
          markRequestsCheckedAction({
            ids: ids("match"),
            sharedNameIds: ids("sharedName"),
          }),
        );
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
        <div className="space-y-1 text-sm text-muted-foreground">
          {requests.some((r) => r.reason === "match") ? (
            <p>
              Der eingegebene Name passte genau zu einem Kind. Der Eintrag ist
              diesem Kind zugeordnet und wird abgerechnet. Schule und
              Schulbegleitung des Kindes helfen beim Prüfen. Die Schulbegleitung
              sieht ihn als zugeordnet, sobald Sie ihn als geprüft markieren.
            </p>
          ) : null}
          {requests.some((r) => r.reason === "sharedName") ? (
            <p>
              „Gleicher Name“: Die Schulbegleitung hat den Eintrag bei einem
              Kind gespeichert, das sie begleitet oder vertritt, und ein
              weiteres Kind heißt genauso. Sie sieht den Eintrag schon, und die
              Übergabe ihres Monats wartet nicht darauf.
            </p>
          ) : null}
        </div>
        {requests.length > 1 ? (
          <Button
            size="sm"
            disabled={pending}
            onClick={() => check(requests)}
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
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
                  <span>
                    {r.substituteUserName} ·{" "}
                    {r.kind === "VERTRETUNG"
                      ? "Vertretung"
                      : "Indirekte Leistung"}
                  </span>
                  {r.reason === "sharedName" ? (
                    <Badge variant="outline">Gleicher Name</Badge>
                  ) : null}
                </p>
                <p>
                  {r.reason === "match" ? "Zugeordnet" : "Gespeichert bei"}:{" "}
                  <span className="font-medium">{childName}</span>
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
                onClick={() => check([r])}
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
