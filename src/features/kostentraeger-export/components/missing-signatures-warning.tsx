"use client";

import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { formatShortDateWithWeekday } from "@/lib/utils";
import type { MissingSignature } from "../schemas";

/**
 * Shown after a PDF export with embedded signatures when some of them could
 * not be loaded (decided for #94: a warning, not a refusal). The files are
 * downloaded all the same; these days have an empty signature field, and the
 * admin can export again once the storage is reachable.
 */
export function MissingSignaturesWarning({
  entries,
  onDone,
}: {
  entries: MissingSignature[];
  onDone: () => void;
}) {
  return (
    <>
      <div className="flex flex-col gap-3">
        <div
          role="alert"
          className="flex gap-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
        >
          <AlertTriangle
            className="mt-0.5 size-4 shrink-0"
            aria-hidden
          />
          <p>
            Der Einsatznachweis wurde erstellt, aber{" "}
            {entries.length === 1
              ? "1 Unterschrift konnte nicht geladen werden. Ihr Feld bleibt"
              : `${entries.length} Unterschriften konnten nicht geladen werden. Ihre Felder bleiben`}{" "}
            im PDF leer. Exportieren Sie später erneut, damit alle
            Unterschriften enthalten sind.
          </p>
        </div>
        <ul className="max-h-64 divide-y overflow-y-auto rounded-md border text-sm">
          {entries.map((e, i) => (
            <li
              key={`${e.date}-${e.schulbegleiterName}-${i}`}
              className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-3 py-2"
            >
              <span className="font-medium">
                {formatShortDateWithWeekday(e.date)}
              </span>
              <span className="text-muted-foreground">
                {e.schulbegleiterName}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <DialogFooter>
        <Button
          type="button"
          onClick={onDone}
        >
          Schließen
        </Button>
      </DialogFooter>
    </>
  );
}
