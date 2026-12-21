"use client";
import { runAction } from "@/lib/run-action";
import { downloadFile } from "@/lib/download-file";

import { useState } from "react";
import { FileArchive } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { exportChildDataAction, exportPersonDataAction } from "../actions";
import type { DataExportResult } from "../schemas";

type Target = { profileId: string } | { userId: string } | { childId: string };

type Props = {
  /** Whose data: a Schulbegleiter profile, an account, or a child. */
  target: Target;
  /** Shown in the confirmation, e.g. the person's or the child's name. */
  subjectName: string;
  className?: string;
};

/**
 * "Datenauskunft exportieren" (Art. 15/20 DSGVO), for the Hauptadmin only:
 * render it only for an owner; the action checks again. Asks once, then
 * downloads the ZIP the same way as the Kostenträger export.
 */
export function DataSubjectExportButton({
  target,
  subjectName,
  className,
}: Props) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const isChild = "childId" in target;

  async function handleExport() {
    try {
      const result: DataExportResult =
        "childId" in target
          ? await runAction(exportChildDataAction({ childId: target.childId }))
          : await runAction(exportPersonDataAction(target));
      downloadFile(result.file);
      toast.success("Datenauskunft wurde erstellt.");
      if (result.missingSignatures > 0) {
        toast.warning(
          result.missingSignatures === 1
            ? "1 Unterschrift konnte nicht geladen werden und fehlt in der ZIP-Datei."
            : `${result.missingSignatures} Unterschriften konnten nicht geladen werden und fehlen in der ZIP-Datei.`,
        );
      }
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Datenauskunft konnte nicht erstellt werden.",
      );
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        className={className}
        onClick={() => setConfirmOpen(true)}
      >
        <FileArchive />
        Datenauskunft exportieren
      </Button>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Datenauskunft exportieren?"
        description={
          <div className="flex flex-col gap-2">
            <p>
              Erstellt eine ZIP-Datei mit allen gespeicherten Daten{" "}
              {isChild ? "des Kindes" : "von"} <strong>{subjectName}</strong>{" "}
              (Auskunft nach Art. 15 und 20 DSGVO), maschinenlesbar mit
              Beschreibung.
            </p>
            <p>
              Geben Sie die Datei nur an die betroffene Person
              {isChild ? " bzw. die Sorgeberechtigten" : ""} heraus. Der Export
              wird im Protokoll vermerkt.
            </p>
          </div>
        }
        confirmLabel="Exportieren"
        onConfirm={handleExport}
      />
    </>
  );
}
