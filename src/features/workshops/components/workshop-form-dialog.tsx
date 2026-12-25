"use client";
import { runAction } from "@/lib/run-action";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldContent,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { WizardDialog } from "@/components/wizard-dialog";
import { createWorkshopAction } from "../actions";
import { WorkshopSchema } from "../schemas";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/**
 * Starts empty when it mounts. Its parent gives it a new key each time it
 * opens (useFreshDialog), so every opening starts afresh.
 */
export function WorkshopFormDialog({ open, onOpenChange }: Props) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [errors, setErrors] = useState<{ name?: string; description?: string }>(
    {},
  );
  const [busy, setBusy] = useState(false);

  async function submit() {
    const parsed = WorkshopSchema.safeParse({
      name,
      description: description || null,
    });
    if (!parsed.success) {
      const next: typeof errors = {};
      for (const issue of parsed.error.issues) {
        const path = issue.path[0];
        if (path === "name" || path === "description") {
          next[path] = issue.message;
        }
      }
      setErrors(next);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      await runAction(createWorkshopAction(parsed.data));
      toast.success("Workshop angelegt.");
      onOpenChange(false);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Speichern fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <WizardDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Neuen Workshop anlegen"
      description="Name und Kurzbeschreibung des Workshops."
      busy={busy}
      onSubmit={submit}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            Abbrechen
          </Button>
          <Button
            type="submit"
            disabled={busy}
          >
            {busy ? "Wird gespeichert…" : "Anlegen"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field>
          <FieldLabel htmlFor="workshop-name">
            <FieldContent>
              <span>Name</span>
            </FieldContent>
          </FieldLabel>
          <Input
            id="workshop-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="z.B. Erste Hilfe Schulung"
            disabled={busy}
            aria-invalid={!!errors.name}
          />
          <FieldError>{errors.name}</FieldError>
        </Field>

        <Field>
          <FieldLabel htmlFor="workshop-description">
            <FieldContent>
              <span>Beschreibung</span>
              <span className="text-xs font-normal text-muted-foreground">
                Optional.
              </span>
            </FieldContent>
          </FieldLabel>
          <Textarea
            id="workshop-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={4}
            placeholder="Kurzbeschreibung…"
            disabled={busy}
            aria-invalid={!!errors.description}
          />
          <FieldError>{errors.description}</FieldError>
        </Field>
      </div>
    </WizardDialog>
  );
}
