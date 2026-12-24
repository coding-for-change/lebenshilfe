"use client";

import { useState, type CSSProperties, type ReactNode } from "react";
import { toast } from "sonner";
import { runAction } from "@/lib/run-action";
import { resetAssignmentDayAction } from "../../actions";
import { savePlanChange } from "../../emptied-vertretungen";

/**
 * "Wieder hinzufügen" of a ghost: the Schulbegleiter's weekly Zuweisung
 * with the child applies to the date again (its change for that day goes).
 * Asks first when that empties a Vertretung, like every plan change.
 */
export function RestoreAssignmentButton({
  childId,
  profileId,
  isoDate,
  label,
  className,
  style,
  children,
  onRestored,
}: {
  childId: string;
  profileId: string;
  isoDate: string;
  /** The accessible name and tooltip. */
  label: string;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
  onRestored: () => void;
}) {
  const [busy, setBusy] = useState(false);
  async function restore() {
    setBusy(true);
    try {
      const saved = await savePlanChange((confirmed) =>
        runAction(
          resetAssignmentDayAction(childId, profileId, isoDate, confirmed),
        ),
      );
      if (!saved) return;
      toast.success("Wöchentliche Zuweisung gilt wieder.");
      onRestored();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={className}
      style={style}
      disabled={busy}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={restore}
    >
      {children}
    </button>
  );
}
