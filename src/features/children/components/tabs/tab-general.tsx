"use client";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldContent, FieldLabel } from "@/components/ui/field";
import { FlagRow } from "@/components/flag-row";
import {
  CostBearerCombobox,
  type CostBearerOption,
} from "@/features/cost-bearers";
import { SchoolSelect, type SchoolOption } from "@/features/schools";
import type { GeneralFormState } from "./use-general-editor";

type Props = {
  form: GeneralFormState;
  update: (patch: Partial<GeneralFormState>) => void;
  onSubmit: () => void;
  formId: string;
  costBearerOptions: CostBearerOption[];
  onCostBearerCreated: (created: CostBearerOption) => void;
  schoolOptions: SchoolOption[];
  onSchoolCreated: (created: SchoolOption) => void;
  billingDisabled?: boolean;
};

export function TabGeneral({
  form,
  update,
  onSubmit,
  formId,
  costBearerOptions,
  onCostBearerCreated,
  schoolOptions,
  onSchoolCreated,
  billingDisabled = false,
}: Props) {
  return (
    <form
      id={formId}
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="det-first">
            <FieldContent>
              <span>Vorname</span>
            </FieldContent>
          </FieldLabel>
          <Input
            id="det-first"
            value={form.firstName}
            onChange={(e) => update({ firstName: e.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="det-last">
            <FieldContent>
              <span>Nachname</span>
            </FieldContent>
          </FieldLabel>
          <Input
            id="det-last"
            value={form.lastName}
            onChange={(e) => update({ lastName: e.target.value })}
          />
        </Field>
      </div>

      <Field>
        <FieldLabel htmlFor="det-school">
          <FieldContent>
            <span>Schule</span>
          </FieldContent>
        </FieldLabel>
        <SchoolSelect
          id="det-school"
          options={schoolOptions}
          value={form.schoolId}
          onChange={(id) => update({ schoolId: id })}
          onCreated={onSchoolCreated}
        />
      </Field>

      <Field>
        <FieldLabel htmlFor="det-kostentraeger">
          <FieldContent>
            <span>Kostenträger</span>
          </FieldContent>
        </FieldLabel>
        <CostBearerCombobox
          id="det-kostentraeger"
          options={costBearerOptions}
          value={form.kostentraegerId}
          onChange={(id) => update({ kostentraegerId: id })}
          onCreated={onCostBearerCreated}
        />
      </Field>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="det-sbib">
            <FieldContent>
              <span>SB / IB</span>
            </FieldContent>
          </FieldLabel>
          <Input
            id="det-sbib"
            value={form.sbIb}
            onChange={(e) => update({ sbIb: e.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="det-bescheid">
            <FieldContent>
              <span>Bescheid</span>
            </FieldContent>
          </FieldLabel>
          <Textarea
            id="det-bescheid"
            value={form.bescheid}
            onChange={(e) => update({ bescheid: e.target.value })}
            rows={2}
          />
        </Field>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="det-approved-direct">
            <FieldContent>
              <span>Genehmigte direkte Leistung</span>
              <span className="text-xs font-normal text-muted-foreground">
                Std. pro Monat (laut Bescheid).
              </span>
            </FieldContent>
          </FieldLabel>
          {/* A text field, as for a Schulbegleiter's weekly hours: a number
              field hands over an empty value for text it can't read, which
              was saved as "no hours" (#577). The form reads the text and
              refuses what it can't read. */}
          <Input
            id="det-approved-direct"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={form.approvedDirectHours}
            disabled={billingDisabled}
            onChange={(e) => update({ approvedDirectHours: e.target.value })}
          />
        </Field>

        <Field>
          <FieldLabel htmlFor="det-approved-indirect">
            <FieldContent>
              <span>Genehmigte indirekte Leistung</span>
              <span className="text-xs font-normal text-muted-foreground">
                Std. pro Monat (laut Bescheid).
              </span>
            </FieldContent>
          </FieldLabel>
          <Input
            id="det-approved-indirect"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={form.approvedIndirectHours}
            disabled={billingDisabled}
            onChange={(e) => update({ approvedIndirectHours: e.target.value })}
          />
        </Field>
      </div>

      <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-4">
        <FlagRow
          id="det-leos"
          label="Leos One"
          description="In das Kostenkalkulationstool aufnehmen."
          checked={form.leosOne}
          onChange={(v) => update({ leosOne: v })}
        />
        <FlagRow
          id="det-schweige"
          label="Schweigepflichtsentbindung"
          description="Liegt unterschrieben vor."
          checked={form.schweigepflichtsentbindung}
          onChange={(v) => update({ schweigepflichtsentbindung: v })}
        />
        <FlagRow
          id="det-vorviertelstunde"
          label="Vorviertelstunde"
          description="+15 Min. vor der direkten Leistung im Export."
          checked={form.vorviertelstunde}
          onChange={(v) => update({ vorviertelstunde: v })}
          disabled={billingDisabled}
        />
        <FlagRow
          id="det-nachviertelstunde"
          label="Nachviertelstunde"
          description="+15 Min. nach der direkten Leistung im Export."
          checked={form.nachviertelstunde}
          onChange={(v) => update({ nachviertelstunde: v })}
          disabled={billingDisabled}
        />
        <FlagRow
          id="det-ausflug"
          label="Ausflüge & Schullandheim"
          description="Nur Kennzeichnung, keine Auswirkung auf die Stunden."
          checked={form.ausflugSchullandheim}
          onChange={(v) => update({ ausflugSchullandheim: v })}
        />
      </div>

      <Field>
        <FieldLabel htmlFor="det-bemerkung">
          <FieldContent>
            <span>Bemerkung</span>
          </FieldContent>
        </FieldLabel>
        <Textarea
          id="det-bemerkung"
          value={form.bemerkung}
          onChange={(e) => update({ bemerkung: e.target.value })}
          rows={4}
        />
      </Field>
    </form>
  );
}
