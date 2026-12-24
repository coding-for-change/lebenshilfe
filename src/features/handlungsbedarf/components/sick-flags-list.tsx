"use client";
import { runAction } from "@/lib/run-action";

import { useState, useTransition } from "react";
import {
  AlertTriangle,
  CalendarOff,
  Info,
  Stethoscope,
  UserCheck,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  createVertretungAction,
  updateVertretungAction,
  deleteWorkEventAsAdminAction,
} from "@/features/children/actions";
import {
  SchoolAssistantCombobox,
  type SchoolAssistantOption,
} from "@/features/children";
import type { ChildAbsentWorkBookedFlag, ProblemFlag } from "../schemas";
import { formatDay, formatDayWithWeekday } from "./flag-dates";
import { FlagGroups, splitByToday } from "./flag-groups";
import { withFlagKeys } from "./flag-key";

/**
 * Krankheit-related subset of ProblemFlag — all four kinds carry a `date` and a
 * `childName`, which the row layout relies on.
 */
type KrankheitFlag = Extract<
  ProblemFlag,
  {
    kind:
      | "SB_SICK_NO_SUBSTITUTE"
      | "CHILD_ABSENT_BUT_WORK_BOOKED"
      | "CHILD_ABSENT_INFO"
      | "SUBSTITUTE_ALSO_SICK";
  }
>;

type Props = {
  flags: KrankheitFlag[];
  schoolAssistantOptions: SchoolAssistantOption[];
  /** Today's Berlin date (YYYY-MM-DD): a flag before it is told in the past. */
  today: string;
};

export function SickFlagsList({ flags, schoolAssistantOptions, today }: Props) {
  if (flags.length === 0) {
    return (
      <p className="text-sm text-muted-foreground py-6 text-center">
        Keine Krankheitsfälle im gewählten Zeitraum.
      </p>
    );
  }

  // Today's and upcoming cases first: they can still be acted on.
  const { current, past } = splitByToday(flags, today);
  return (
    <FlagGroups
      current={current}
      past={past}
      renderList={(items) => (
        <ul className="divide-y">
          {withFlagKeys(items).map(({ flag, key }) => (
            <li
              key={key}
              className="p-3 sm:p-4"
            >
              <FlagRow
                flag={flag}
                schoolAssistantOptions={schoolAssistantOptions}
                past={flag.date < today}
              />
            </li>
          ))}
        </ul>
      )}
    />
  );
}

function FlagRow({
  flag,
  schoolAssistantOptions,
  past,
}: {
  flag: KrankheitFlag;
  schoolAssistantOptions: SchoolAssistantOption[];
  past: boolean;
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <div className="flex min-w-0 items-start gap-3">
        <FlagIcon kind={flag.kind} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-medium">{flag.childName}</span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {formatDay(flag.date)}
            </span>
            <SeverityBadge kind={flag.kind} />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            <FlagHint
              flag={flag}
              past={past}
            />
          </p>
        </div>
      </div>
      <div className="sm:shrink-0">
        <QuickAction
          flag={flag}
          schoolAssistantOptions={schoolAssistantOptions}
        />
      </div>
    </div>
  );
}

function FlagIcon({ kind }: { kind: KrankheitFlag["kind"] }) {
  const Icon =
    kind === "SB_SICK_NO_SUBSTITUTE" || kind === "SUBSTITUTE_ALSO_SICK"
      ? AlertTriangle
      : kind === "CHILD_ABSENT_BUT_WORK_BOOKED"
        ? CalendarOff
        : Info;
  const colorClass =
    kind === "SB_SICK_NO_SUBSTITUTE" || kind === "SUBSTITUTE_ALSO_SICK"
      ? "text-red-500"
      : kind === "CHILD_ABSENT_BUT_WORK_BOOKED"
        ? "text-amber-500"
        : "text-muted-foreground";
  return <Icon className={cn("mt-0.5 size-5 shrink-0", colorClass)} />;
}

function SeverityBadge({ kind }: { kind: KrankheitFlag["kind"] }) {
  const { label, classes } =
    kind === "SB_SICK_NO_SUBSTITUTE"
      ? {
          label: "Vertretung fehlt",
          classes:
            "bg-red-500/15 text-red-900 dark:text-red-200 border-red-500/30",
        }
      : kind === "SUBSTITUTE_ALSO_SICK"
        ? {
            label: "Vertreter krank",
            classes:
              "bg-red-500/15 text-red-900 dark:text-red-200 border-red-500/30",
          }
        : kind === "CHILD_ABSENT_BUT_WORK_BOOKED"
          ? {
              label: "Arbeitszeit trotz Krankheit",
              classes:
                "bg-amber-500/15 text-amber-900 dark:text-amber-200 border-amber-500/30",
            }
          : {
              label: "Info",
              classes:
                "bg-muted/40 text-muted-foreground border-muted-foreground/30",
            };
  return (
    <span
      className={cn(
        "rounded-full border px-2 py-0.5 text-[10px] font-medium",
        classes,
      )}
    >
      {label}
    </span>
  );
}

/**
 * What happened, in the past tense for a day before today (`past`): the page
 * also shows earlier days, where "ist krank" would read wrong.
 */
function FlagHint({ flag, past }: { flag: KrankheitFlag; past: boolean }) {
  switch (flag.kind) {
    case "SB_SICK_NO_SUBSTITUTE":
      // A Vertretung covers a part already: say what is still open.
      if (flag.open) {
        return (
          <>
            Schulbegleiter <strong>{flag.sbName}</strong> {past ? "war" : "ist"}{" "}
            krank — nur teilweise vertreten, {past ? "offen" : "noch offen"}:{" "}
            {flag.open.map((s) => `${s.start}–${s.end}`).join(", ")} Uhr.
          </>
        );
      }
      return past ? (
        <>
          Schulbegleiter <strong>{flag.sbName}</strong> war krank — keine
          Vertretung eingetragen.
        </>
      ) : (
        <>
          Schulbegleiter <strong>{flag.sbName}</strong> ist krank — noch keine
          Vertretung eingetragen.
        </>
      );
    case "SUBSTITUTE_ALSO_SICK":
      return (
        <>
          Vertretung für <strong>{flag.replacedName}</strong> durch{" "}
          <strong>{flag.substituteName}</strong>, der/die selbst am gleichen Tag
          krank {past ? "war" : "ist"}.
        </>
      );
    case "CHILD_ABSENT_BUT_WORK_BOOKED":
      return (
        <>
          {past ? "Kind war krank gemeldet" : "Kind ist als krank markiert"},
          aber <strong>{flag.workUserName}</strong> hat{" "}
          {flag.workStart && flag.workEnd
            ? `${flag.workStart}–${flag.workEnd}`
            : "Arbeitszeit"}{" "}
          gebucht.
          {flag.absenceNote ? (
            <> Notiz: &bdquo;{flag.absenceNote}&ldquo;.</>
          ) : null}
        </>
      );
    case "CHILD_ABSENT_INFO":
      return (
        <>
          Kind {past ? "war" : "ist"} krank gemeldet.
          {flag.absenceNote ? (
            <> Notiz: &bdquo;{flag.absenceNote}&ldquo;.</>
          ) : null}
        </>
      );
  }
}

function QuickAction({
  flag,
  schoolAssistantOptions,
}: {
  flag: KrankheitFlag;
  schoolAssistantOptions: SchoolAssistantOption[];
}) {
  if (flag.kind === "SB_SICK_NO_SUBSTITUTE") {
    const { open } = flag;
    // Partly covered already: only the times still open, one Vertretung each.
    const times = open
      ? open.map((s) => ({ startTime: s.start, endTime: s.end }))
      : [{}];
    return (
      <VertretungQuickAction
        title="Vertretung eintragen"
        childName={flag.childName}
        date={flag.date}
        hint={
          open
            ? `Für die noch offene Zeit von ${flag.sbName}: ${open
                .map((s) => `${s.start}–${s.end}`)
                .join(", ")} Uhr.`
            : `Für die ganze Zeit von ${flag.sbName}.`
        }
        success="Vertretung eingetragen."
        schoolAssistantOptions={schoolAssistantOptions.filter(
          (o) => o.id !== flag.sbProfileId,
        )}
        save={async (substituteProfileId) => {
          for (const time of times) {
            await runAction(
              createVertretungAction({
                childId: flag.childId,
                date: flag.date,
                replacedProfileId: flag.sbProfileId,
                substituteProfileId,
                ...time,
              }),
            );
          }
        }}
      />
    );
  }
  if (flag.kind === "SUBSTITUTE_ALSO_SICK") {
    // The Vertretung exists already: someone else takes it over.
    const { vertretungId, startTime, endTime } = flag;
    return (
      <VertretungQuickAction
        title="Vertretung ändern"
        childName={flag.childName}
        date={flag.date}
        hint={`Statt ${flag.substituteName} für ${flag.replacedName}.`}
        success="Vertretung geändert."
        schoolAssistantOptions={schoolAssistantOptions.filter(
          (o) => o.id !== flag.replacedProfileId,
        )}
        save={(substituteProfileId) =>
          runAction(
            updateVertretungAction(vertretungId, {
              substituteProfileId,
              startTime,
              endTime,
            }),
          )
        }
      />
    );
  }
  if (flag.kind === "CHILD_ABSENT_BUT_WORK_BOOKED") {
    return <DeleteWorkQuickAction flag={flag} />;
  }
  return null;
}

function VertretungQuickAction({
  title,
  hint,
  success,
  childName,
  date,
  schoolAssistantOptions,
  save,
}: {
  title: string;
  hint: string;
  success: string;
  childName: string;
  date: string;
  schoolAssistantOptions: SchoolAssistantOption[];
  save: (substituteProfileId: string) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [substituteProfileId, setSubstituteProfileId] = useState<string | null>(
    null,
  );
  const [pending, startTransition] = useTransition();

  const handleSave = () => {
    if (!substituteProfileId) return;
    startTransition(async () => {
      try {
        await save(substituteProfileId);
        toast.success(success);
        setOpen(false);
        setSubstituteProfileId(null);
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
        );
      }
    });
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSubstituteProfileId(null);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          size="sm"
          className="w-full sm:w-auto"
        >
          <UserCheck className="size-3.5" /> {title}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-72 p-3"
      >
        <div className="flex flex-col gap-2 text-sm">
          <div>
            <div className="text-xs font-medium">{title}</div>
            {/* Whom and which day "Anlegen" books, as the row may have moved
                when the page loaded its data again. */}
            <div className="text-xs text-muted-foreground">
              {childName}, {formatDayWithWeekday(date)}
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <Label className="text-xs text-muted-foreground">Vertreter</Label>
            <SchoolAssistantCombobox
              options={schoolAssistantOptions}
              value={substituteProfileId}
              onChange={setSubstituteProfileId}
              placeholder="Wer springt ein?"
            />
          </div>
          <p className="text-[11px] text-muted-foreground">{hint}</p>
          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              onClick={handleSave}
              disabled={!substituteProfileId || pending}
            >
              {pending ? "Speichert…" : "Speichern"}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * "Arbeitszeit von Anna Schmidt bei Mia Beispiel am Mo 14.12.2026,
 * 08:00–12:00 wirklich löschen?": whose entry, the child, the day and the
 * time, so an admin sees which of two similar items they delete. Without both
 * times it names none, as the item then says "Arbeitszeit".
 */
function deleteQuestion(flag: ChildAbsentWorkBookedFlag): string {
  const time =
    flag.workStart && flag.workEnd ? `, ${flag.workStart}–${flag.workEnd}` : "";
  return `Arbeitszeit von ${flag.workUserName} bei ${flag.childName} am ${formatDayWithWeekday(flag.date)}${time} wirklich löschen?`;
}

function DeleteWorkQuickAction({ flag }: { flag: ChildAbsentWorkBookedFlag }) {
  const [pending, startTransition] = useTransition();

  const handleDelete = () => {
    if (!confirm(deleteQuestion(flag))) return;
    startTransition(async () => {
      try {
        await runAction(deleteWorkEventAsAdminAction(flag.workEventId));
        toast.success("Arbeitszeit gelöscht.");
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "Löschen fehlgeschlagen.",
        );
      }
    });
  };

  return (
    <Button
      size="sm"
      variant="destructive"
      className="w-full sm:w-auto"
      onClick={handleDelete}
      disabled={pending}
    >
      <Stethoscope className="size-3.5" /> Arbeitszeit löschen
    </Button>
  );
}
