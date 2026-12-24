"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { runAction } from "@/lib/run-action";
import {
  createSickDayAsAdminAction,
  listSickDaysForSchoolAssistantAction,
  saveAbsenceAction,
} from "../../actions";
import {
  handedOverWarning,
  type HandedOverMonth,
} from "../../sick-day-warning";
import {
  SchoolAssistantCombobox,
  type SchoolAssistantOption,
} from "./school-assistant-combobox";

// The two sick entries of the "+" menu (decided 2026-12-24): "Schulbegleiter
// krank" and "Kind krank", each for the day of the "+". They reuse the sick
// days that exist: the Schulbegleiter's sick day as the admin enters it on
// their page (createSickDayAsAdminAction, it counts once they confirm it),
// and the child's sick day (saveAbsenceAction).

const SAVE_FAILED = "Speichern fehlgeschlagen.";

/** "An diesem Tag zugewiesen" first, then everyone else. */
export const ASSIGNED_GROUP = "An diesem Tag zugewiesen";
export const OTHERS_GROUP = "Weitere";

function Buttons({
  busy,
  onBack,
  onSave,
  disabled,
}: {
  busy: boolean;
  onBack: () => void;
  onSave: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex justify-end gap-2 pt-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onBack}
        disabled={busy}
      >
        Zurück
      </Button>
      <Button
        type="button"
        size="sm"
        onClick={onSave}
        disabled={busy || disabled}
      >
        {busy ? "Speichert…" : "Anlegen"}
      </Button>
    </div>
  );
}

/**
 * The months a Schulbegleiter handed over, for the warning; `null` while
 * loading or for a profile whose invitation is open (`invited`).
 */
function useHandedOver(profileId: string | null, year: number) {
  const [loaded, setLoaded] = useState<{
    key: string;
    months: HandedOverMonth[] | null;
    invited: boolean;
  } | null>(null);
  const key = `${profileId}|${year}`;
  useEffect(() => {
    if (!profileId) return;
    let cancelled = false;
    runAction(listSickDaysForSchoolAssistantAction(profileId, year))
      .then((listed) => {
        if (cancelled) return;
        setLoaded({
          key,
          months: listed?.handedOverMonths ?? null,
          invited: listed === null,
        });
      })
      // Without the months the save stays allowed; the warning is a hint.
      .catch(() => {
        if (!cancelled) setLoaded({ key, months: null, invited: false });
      });
    return () => {
      cancelled = true;
    };
  }, [key, profileId, year]);
  return loaded?.key === key ? loaded : null;
}

/**
 * "Schulbegleiter krank" for the day of the "+". In the child calendar it
 * asks who, with the people assigned that day first and the only one of them
 * preselected; in the Schulbegleiter calendar the person is given.
 */
export function SbSickForm({
  isoDate,
  options,
  assignedIds,
  given,
  onSaved,
  onBack,
}: {
  isoDate: string;
  /** Everyone to choose from (child calendar). */
  options: SchoolAssistantOption[];
  /** The people assigned to the child that day: listed first. */
  assignedIds: string[];
  /** The Schulbegleiter of the calendar: nothing to choose. */
  given?: SchoolAssistantOption;
  onSaved: () => void;
  onBack: () => void;
}) {
  const assigned = new Set(assignedIds);
  const ordered = [
    ...options
      .filter((o) => assigned.has(o.id))
      .map((o) => ({ ...o, group: ASSIGNED_GROUP })),
    ...options
      .filter((o) => !assigned.has(o.id))
      .map((o) => ({ ...o, group: OTHERS_GROUP })),
  ];
  const only = assignedIds.length === 1 ? assignedIds[0] : null;
  const [profileId, setProfileId] = useState<string | null>(given?.id ?? only);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handedOver = useHandedOver(profileId, Number(isoDate.slice(0, 4)));
  const name =
    given?.name ?? options.find((o) => o.id === profileId)?.name ?? "";
  const warning = handedOver?.months
    ? handedOverWarning(isoDate, handedOver.months)
    : null;

  async function handleSave() {
    if (!profileId) {
      setError("Bitte wählen, wer krank ist.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await runAction(
        createSickDayAsAdminAction({
          profileId,
          date: isoDate,
          note: note.trim() || null,
        }),
      );
      toast.success(
        "Krankheitstag eingetragen. Er zählt, sobald die Schulbegleitung ihn bestätigt hat.",
      );
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : SAVE_FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="text-xs font-medium">
        {given ? `${given.name} krank` : "Schulbegleiter krank"}
      </div>
      {given ? null : (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">Wer ist krank?</span>
          <SchoolAssistantCombobox
            options={ordered}
            value={profileId}
            onChange={setProfileId}
            placeholder="Schulbegleiter wählen"
            disableInvited
          />
        </div>
      )}
      <Textarea
        rows={2}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Notiz (optional)…"
        aria-label="Notiz"
      />
      {handedOver?.invited ? (
        <p className="text-[11px] text-muted-foreground">
          Krankheitstage lassen sich eintragen, sobald {name} die Einladung
          angenommen hat.
        </p>
      ) : (
        <p className="text-[11px] text-muted-foreground">
          Der Krankheitstag zählt, sobald {name || "die Schulbegleitung"} ihn
          bestätigt hat.
        </p>
      )}
      {warning ? (
        <p
          role="status"
          className="rounded-md border border-amber-500/50 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-950 dark:text-amber-100"
        >
          {warning}
        </p>
      ) : null}
      {error ? <div className="text-xs text-destructive">{error}</div> : null}
      <Buttons
        busy={busy}
        onBack={onBack}
        onSave={handleSave}
        disabled={handedOver?.invited}
      />
    </div>
  );
}

/**
 * "Kind krank" for the day of the "+". In the child calendar the child is
 * given; in the Schulbegleiter calendar it asks which child, with the
 * children of that day first.
 */
export function ChildSickForm({
  isoDate,
  childId,
  choices,
  onSaved,
  onBack,
}: {
  isoDate: string;
  /** The child of the calendar: nothing to choose. */
  childId?: string;
  /**
   * The children to choose from (Schulbegleiter calendar), those of the day
   * first (`group`).
   */
  choices?: { id: string; name: string; group?: string }[];
  onSaved: () => void;
  onBack: () => void;
}) {
  const [chosen, setChosen] = useState<string | null>(
    childId ??
      (choices?.filter((c) => c.group === ASSIGNED_GROUP).length === 1
        ? choices.find((c) => c.group === ASSIGNED_GROUP)!.id
        : null),
  );
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSave() {
    if (!chosen) {
      setError("Bitte ein Kind wählen.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await runAction(
        saveAbsenceAction({
          childId: chosen,
          date: isoDate,
          note: note.trim() || null,
        }),
      );
      toast.success("Krankheitstag gespeichert.");
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : SAVE_FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="text-xs font-medium">Kind krank</div>
      {childId || !choices ? null : (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">Welches Kind?</span>
          <SchoolAssistantCombobox
            options={choices}
            value={chosen}
            onChange={setChosen}
            placeholder="Kind wählen"
            searchPlaceholder="Kind suchen…"
            emptyText="Kein Kind gefunden."
          />
        </div>
      )}
      <Textarea
        rows={2}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Notiz (optional)…"
        aria-label="Notiz"
      />
      {error ? <div className="text-xs text-destructive">{error}</div> : null}
      <Buttons
        busy={busy}
        onBack={onBack}
        onSave={handleSave}
      />
    </div>
  );
}
