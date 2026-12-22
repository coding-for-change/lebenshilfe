"use client";
import { runAction } from "@/lib/run-action";
import { downloadFile } from "@/lib/download-file";
import type { MissingSignature, UnsignedEntry } from "../schemas";
import { MissingSignaturesWarning } from "./missing-signatures-warning";
import { UnsignedEntriesWarning } from "./unsigned-entries-warning";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldContent, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { MonthYearPicker } from "@/components/month-year-picker";
import { FlagRow } from "@/components/flag-row";
import { currentMonthInBerlin } from "@/lib/dates";
import { generateCostBearerExportAction } from "../actions";
import {
  ExportRequestSchema,
  FORMAT_OPTIONS,
  SCOPE_OPTIONS,
  type ExportFormat,
  type ExportScope,
} from "../schemas";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  childId: string;
  childName: string;
  /** Earliest year that has data for this child; widens the period picker. */
  minYear?: number;
};

type PeriodMode = "single" | "range";

export function CostBearerExportDialog({
  open,
  onOpenChange,
  childId,
  childName,
  minYear,
}: Props) {
  const [mode, setMode] = useState<PeriodMode>("single");
  // Starts on the current Berlin month, read when the dialog is mounted (not
  // when the page loaded), the month the server's check allows at most.
  const [initial] = useState(() => currentMonthInBerlin());
  const [fromMonth, setFromMonth] = useState(initial.month);
  const [fromYear, setFromYear] = useState(initial.year);
  const [toMonth, setToMonth] = useState(initial.month);
  const [toYear, setToYear] = useState(initial.year);
  const [scope, setScope] = useState<ExportScope>("combined");
  const [format, setFormat] = useState<ExportFormat>("pdf");
  // Off until the admin switches it on: it bills hours nobody recorded
  // (#410, decided 2026-12-18).
  const [fillWithIndirect, setFillWithIndirect] = useState(false);
  const [embedSignatures, setEmbedSignatures] = useState(false);
  const [busy, setBusy] = useState(false);
  // Entries still waiting for a signature; set when the server held the export back.
  const [unsigned, setUnsigned] = useState<UnsignedEntry[] | null>(null);
  // Signatures the downloaded PDF lacks; set after an export that could not
  // load them all.
  const [missingSignatures, setMissingSignatures] = useState<
    MissingSignature[] | null
  >(null);

  async function handleExport(exportWithoutUnsigned = false) {
    const from = { year: fromYear, month: fromMonth };
    const to = mode === "single" ? from : { year: toYear, month: toMonth };

    const parsed = ExportRequestSchema.safeParse({
      childId,
      format,
      scope,
      from,
      to,
      fillWithIndirect,
      embedSignatures,
      exportWithoutUnsigned,
    });
    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message ?? "Ungültige Eingabe.");
      return;
    }

    setBusy(true);
    try {
      const {
        files,
        unsigned: notSigned,
        missingSignatures: missing,
      } = await runAction(generateCostBearerExportAction(parsed.data));
      if (files.length === 0 && notSigned.length > 0) {
        setUnsigned(notSigned);
        return;
      }
      setUnsigned(null);
      if (files.length === 0) {
        toast.error("Keine Einträge im gewählten Zeitraum.");
        return;
      }
      files.forEach((file, index) => {
        window.setTimeout(() => downloadFile(file), index * 350);
      });
      if (missing.length > 0) {
        // The dialog stays open and lists them.
        setMissingSignatures(missing);
        return;
      }
      toast.success(
        files.length === 1
          ? "Einsatznachweis wurde erstellt."
          : `${files.length} Einsatznachweise wurden erstellt.`,
      );
      onOpenChange(false);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Export fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (!next) {
          setUnsigned(null);
          setMissingSignatures(null);
        }
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Einsatznachweis exportieren</DialogTitle>
          <DialogDescription>
            Abrechnung für <strong>{childName}</strong> im Format der Tabelle 7.
          </DialogDescription>
        </DialogHeader>
        {missingSignatures ? (
          <MissingSignaturesWarning
            entries={missingSignatures}
            onDone={() => {
              setMissingSignatures(null);
              onOpenChange(false);
            }}
          />
        ) : unsigned ? (
          <UnsignedEntriesWarning
            entries={unsigned}
            busy={busy}
            onBack={() => setUnsigned(null)}
            onExportWithout={() => handleExport(true)}
          />
        ) : (
          <>
            <div className="flex flex-col gap-4">
              <Field>
                <FieldLabel htmlFor="export-mode">
                  <FieldContent>
                    <span>Zeitraum</span>
                  </FieldContent>
                </FieldLabel>
                <Select
                  value={mode}
                  onValueChange={(value) => setMode(value as PeriodMode)}
                >
                  <SelectTrigger
                    id="export-mode"
                    className="w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="single">Einzelner Monat</SelectItem>
                    <SelectItem value="range">
                      Zeitraum (mehrere Monate)
                    </SelectItem>
                  </SelectContent>
                </Select>
              </Field>

              <MonthYearPicker
                id="export-from"
                label={mode === "single" ? "Monat" : "Von"}
                month={fromMonth}
                year={fromYear}
                minYear={minYear}
                onMonthChange={setFromMonth}
                onYearChange={setFromYear}
              />

              {mode === "range" && (
                <MonthYearPicker
                  id="export-to"
                  label="Bis"
                  month={toMonth}
                  year={toYear}
                  minYear={minYear}
                  onMonthChange={setToMonth}
                  onYearChange={setToYear}
                />
              )}

              <Field>
                <FieldLabel htmlFor="export-scope">
                  <FieldContent>
                    <span>Aufteilung</span>
                  </FieldContent>
                </FieldLabel>
                <Select
                  value={scope}
                  onValueChange={(value) => setScope(value as ExportScope)}
                >
                  <SelectTrigger
                    id="export-scope"
                    className="w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SCOPE_OPTIONS.map((option) => (
                      <SelectItem
                        key={option.value}
                        value={option.value}
                      >
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              <Field>
                <FieldLabel htmlFor="export-format">
                  <FieldContent>
                    <span>Format</span>
                  </FieldContent>
                </FieldLabel>
                <Select
                  value={format}
                  onValueChange={(value) => setFormat(value as ExportFormat)}
                >
                  <SelectTrigger
                    id="export-format"
                    className="w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {FORMAT_OPTIONS.map((option) => (
                      <SelectItem
                        key={option.value}
                        value={option.value}
                      >
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              <FlagRow
                id="export-fill-indirect"
                label="Stunden mit indirekter Leistung auffüllen"
                description="Sicherheitsnetz: füllt die Zeile „Indirekte Leistung“ auf die genehmigte indirekte Leistung des Kindes auf, falls die geloggten Stunden nicht reichen."
                checked={fillWithIndirect}
                onChange={setFillWithIndirect}
              />

              {format === "pdf" && (
                <FlagRow
                  id="export-embed-signatures"
                  label="Unterschriften einbetten"
                  description="Fügt je Tag die gespeicherten Unterschriften als kleine Spalte in das PDF ein."
                  checked={embedSignatures}
                  onChange={setEmbedSignatures}
                />
              )}
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={busy}
              >
                Abbrechen
              </Button>
              <Button
                type="button"
                onClick={() => handleExport()}
                disabled={busy}
              >
                {busy ? "Exportiert…" : "Exportieren"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
