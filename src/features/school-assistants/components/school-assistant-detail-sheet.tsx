"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { DetailSheet } from "@/components/detail-sheet";
import { UnsavedChangesDialog } from "@/components/unsaved-changes-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import {
  Field,
  FieldContent,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { FlagRow } from "@/components/flag-row";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { DataSubjectExportButton } from "@/features/data-subject-export";
import type { SchoolAssistantOption } from "@/features/children";
import { SchoolAssistantCalendar } from "./calendar/school-assistant-calendar";
import type { SerializedProfile } from "../serialize";
import { SchoolAssistantSickDays } from "./school-assistant-sick-days";
import { StatusBadge } from "./status-badge";
import {
  useSchoolAssistantEditor,
  type DetailFormErrors,
  type DetailFormState,
} from "./use-school-assistant-editor";
import { WorkshopAttendanceList } from "./workshop-attendance-list";
import type { WorkshopOption } from "./wizard-types";

const FORM_ID = "school-assistant-detail-form";

type DetailTab = "general" | "calendar" | "sick-days";

type Props = {
  profile: SerializedProfile | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workshops: WorkshopOption[];
  /** Show "Datenauskunft exportieren" (Hauptadmin only). */
  canExportData?: boolean;
  /** Every Schulbegleiter, for "Wer springt ein?" in the calendar. */
  schoolAssistantOptions?: SchoolAssistantOption[];
};

export function SchoolAssistantDetailSheet({
  profile,
  open,
  onOpenChange,
  workshops,
  canExportData = false,
  schoolAssistantOptions = [],
}: Props) {
  const editor = useSchoolAssistantEditor(profile, workshops);
  const [askSave, setAskSave] = useState(false);
  // The tab belongs to the open profile; another profile starts on
  // "Allgemeines".
  const [tabState, setTabState] = useState<{
    profileId: string | null;
    tab: DetailTab;
  }>({ profileId: null, tab: "general" });
  const activeTab: DetailTab =
    profile && tabState.profileId === profile.id ? tabState.tab : "general";

  // Closing with unsaved edits asks first; otherwise it just closes.
  function requestClose() {
    if (editor.dirty) setAskSave(true);
    else onOpenChange(false);
  }

  return (
    <>
      <DetailSheet
        open={open}
        wide={activeTab === "calendar"}
        onOpenChange={(next) => {
          if (!next) requestClose();
        }}
        title={profile?.name ?? ""}
        description={
          profile ? (
            <span className="flex flex-wrap items-center gap-2">
              <span>{profile.email}</span>
              <span>·</span>
              <StatusBadge status={profile.status} />
              {profile.pool ? (
                <Link
                  href={`/admin/pools?pool=${profile.pool.id}`}
                  className="rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <Badge
                    variant="secondary"
                    className="cursor-pointer gap-1 transition-colors hover:bg-secondary/70"
                  >
                    Pool: {profile.pool.name}
                    <ArrowUpRight className="size-3" />
                  </Badge>
                </Link>
              ) : null}
            </span>
          ) : null
        }
        // Inner Tabs owns its own scroll container so the TabsList stays pinned.
        bodyClassName="overflow-hidden p-4"
        // Only the "Allgemeines" tab has editable fields to save.
        footer={
          profile && activeTab === "general" ? (
            <>
              {canExportData ? (
                <DataSubjectExportButton
                  target={{ profileId: profile.id }}
                  subjectName={profile.name}
                  className="md:mr-auto"
                />
              ) : null}
              <Button
                type="submit"
                form={FORM_ID}
                disabled={!editor.dirty || editor.saving}
              >
                {editor.saving ? "Speichern…" : "Speichern"}
              </Button>
            </>
          ) : null
        }
      >
        {profile ? (
          <Tabs
            value={activeTab}
            onValueChange={(v) =>
              setTabState({ profileId: profile.id, tab: v as DetailTab })
            }
            className="flex flex-1 flex-col gap-3 overflow-hidden"
          >
            {/* Equal tabs, but none narrower than its word (phone). */}
            <TabsList className="w-full">
              <TabsTrigger value="general">Allgemeines</TabsTrigger>
              <TabsTrigger value="calendar">Kalender</TabsTrigger>
              <TabsTrigger value="sick-days">Krankheitstage</TabsTrigger>
            </TabsList>

            <div className="flex-1 overflow-y-auto pr-1">
              <TabsContent value="general">
                {editor.form ? (
                  <SchoolAssistantFields
                    key={profile.id}
                    form={editor.form}
                    errors={editor.errors}
                    update={editor.update}
                    onSubmit={editor.save}
                    workshops={workshops}
                  />
                ) : null}
              </TabsContent>
              <TabsContent value="calendar">
                <SchoolAssistantCalendar
                  key={profile.id}
                  profileId={profile.id}
                  name={profile.name}
                  schoolAssistantOptions={schoolAssistantOptions}
                />
              </TabsContent>
              {/* Its buttons save the sick days on their own, not the
                  profile. */}
              <TabsContent value="sick-days">
                <SchoolAssistantSickDays
                  key={profile.id}
                  profileId={profile.id}
                  name={profile.name}
                />
              </TabsContent>
            </div>
          </Tabs>
        ) : null}
      </DetailSheet>

      <UnsavedChangesDialog
        open={askSave}
        onOpenChange={setAskSave}
        onSave={async () => {
          if (await editor.save()) {
            setAskSave(false);
            onOpenChange(false);
          }
        }}
        onDiscard={() => {
          setAskSave(false);
          onOpenChange(false);
        }}
      />
    </>
  );
}

function SchoolAssistantFields({
  form,
  errors,
  update,
  onSubmit,
  workshops,
}: {
  form: DetailFormState;
  errors: DetailFormErrors;
  update: (patch: Partial<DetailFormState>) => void;
  onSubmit: () => void;
  workshops: WorkshopOption[];
}) {
  return (
    <form
      id={FORM_ID}
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <Field>
        <FieldLabel htmlFor="sb-det-name">
          <FieldContent>
            <span>Name</span>
          </FieldContent>
        </FieldLabel>
        <Input
          id="sb-det-name"
          value={form.name}
          onChange={(e) => update({ name: e.target.value })}
        />
      </Field>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="sb-det-hours">
            <FieldContent>
              <span>Stunden / Woche</span>
            </FieldContent>
          </FieldLabel>
          {/* A text field, as in the wizard: a number field hands over an
              empty value for text it can't read, which would clear the
              hours (#436). The editor reads the text and refuses junk. */}
          <Input
            id="sb-det-hours"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            value={form.weeklyHours}
            onChange={(e) => update({ weeklyHours: e.target.value })}
            aria-invalid={!!errors.weeklyHours}
          />
          <FieldError>{errors.weeklyHours}</FieldError>
        </Field>

        <Field>
          <FieldLabel htmlFor="sb-det-introday">
            <FieldContent>
              <span>Einführungstag</span>
            </FieldContent>
          </FieldLabel>
          <DatePicker
            id="sb-det-introday"
            value={form.introductionDay}
            onChange={(next) => update({ introductionDay: next })}
          />
        </Field>
      </div>

      <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-4">
        <FlagRow
          id="sb-det-leos"
          label="Leos One"
          description="Zugang zum Leos-One-System."
          checked={form.leosOne}
          onChange={(v) => update({ leosOne: v })}
        />
        <FlagRow
          id="sb-det-outlook"
          label="Outlook"
          description="Outlook-Konto eingerichtet."
          checked={form.outlook}
          onChange={(v) => update({ outlook: v })}
        />
        <FlagRow
          id="sb-det-zvneu"
          label="ZV neu nach Bescheid"
          description="Notiz wird sichtbar, sobald aktiviert."
          checked={form.zvNeuNachBescheid}
          onChange={(v) =>
            update({
              zvNeuNachBescheid: v,
              zvNeuNote: v ? form.zvNeuNote : "",
            })
          }
        />
        {form.zvNeuNachBescheid ? (
          <Field>
            <FieldLabel htmlFor="sb-det-zvnote">
              <FieldContent>
                <span>Notiz</span>
              </FieldContent>
            </FieldLabel>
            <Textarea
              id="sb-det-zvnote"
              value={form.zvNeuNote}
              onChange={(e) => update({ zvNeuNote: e.target.value })}
              rows={3}
              placeholder="Hinweise zum Bescheid…"
              aria-invalid={!!errors.zvNeuNote}
            />
            <FieldError>{errors.zvNeuNote}</FieldError>
          </Field>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <div className="text-sm font-medium">Workshops</div>
        <WorkshopAttendanceList
          rows={form.workshops}
          workshops={workshops}
          onChange={(rows) => update({ workshops: rows })}
        />
      </div>
    </form>
  );
}
