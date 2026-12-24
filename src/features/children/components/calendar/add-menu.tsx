"use client";

import { User, type LucideIcon } from "lucide-react";
import {
  DAY_CHIPS,
  FILL_CLASSES,
  PLAN_FRAME,
} from "@/components/calendar/plan-boxes";
import { cn } from "@/lib/utils";

/** What the "+" of a day head adds (decided 2026-12-24). */
export type AddKind = "assignment" | "vertretung" | "sbSick" | "childSick";

/**
 * The four entries of the "+" menu, each with the icon and colour the legend
 * gives it: Zuweisung blue (the plan), Vertretung orange ⇆, Schulbegleiter
 * krank stone with a bed, Kind krank pink with a thermometer.
 */
const ENTRIES: {
  kind: AddKind;
  label: string;
  icon: LucideIcon;
  swatch: string;
}[] = [
  {
    kind: "assignment",
    label: "Zuweisung",
    icon: User,
    swatch: cn(FILL_CLASSES.planAssigned, PLAN_FRAME),
  },
  {
    kind: "vertretung",
    label: DAY_CHIPS.vertretung.label,
    icon: DAY_CHIPS.vertretung.icon,
    swatch: DAY_CHIPS.vertretung.className,
  },
  {
    kind: "sbSick",
    label: DAY_CHIPS.sbSick.label,
    icon: DAY_CHIPS.sbSick.icon,
    swatch: DAY_CHIPS.sbSick.className,
  },
  {
    kind: "childSick",
    label: DAY_CHIPS.childSick.label,
    icon: DAY_CHIPS.childSick.icon,
    swatch: DAY_CHIPS.childSick.className,
  },
];

/** The menu of a day's "+": one button per kind. */
export function AddMenu({ onPick }: { onPick: (kind: AddKind) => void }) {
  return (
    <div
      role="group"
      aria-label="Hinzufügen"
      className="flex flex-col gap-1"
    >
      {ENTRIES.map(({ kind, label, icon: Icon, swatch }) => (
        <button
          key={kind}
          type="button"
          onClick={() => onPick(kind)}
          className="flex items-center gap-2 rounded-sm px-2 py-2 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span
            aria-hidden
            className={cn(
              "grid size-5 shrink-0 place-items-center rounded-sm border text-foreground",
              swatch,
            )}
          >
            <Icon className="size-3.5" />
          </span>
          <span className="font-medium">{label}</span>
        </button>
      ))}
    </div>
  );
}
