"use client";

import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { BlockSection } from "../../child-day";

// Choose, then tap (decided 2026-12-24): after "+" → Zuweisung or Vertretung
// and the choice of a person, a banner asks to tap a section of that day's
// Stundenplan. Only that day's sections can be tapped; the rest of the
// calendar is dimmed. "Abbrechen" or Esc ends it.

/**
 * What is being placed, on which date. `person` is the Schulbegleiter the
 * card saves: the one to assign (Zuweisung) or the one who steps in
 * (Vertretung). In the child calendar they were chosen in the "+" menu; in
 * the Schulbegleiter calendar they are the calendar's person and the child
 * was chosen.
 */
export type Placing = {
  kind: "assignment" | "vertretung";
  date: string;
  person: { id: string; name: string };
  /** Ends the placing, after a save or "Abbrechen". */
  onDone: () => void;
};

/** What "+" hands to the calendar to start placing. */
export type PlaceStart = Pick<Placing, "kind" | "person">;

/**
 * Whether a section can be tapped while placing:
 * - Zuweisung: every section with a Zuweisung or without one; not a
 *   Vertretung's (its time belongs to the person it replaces).
 * - Vertretung: the sections of the people assigned that day (sick or not),
 *   not the person stepping in, nor time without a Zuweisung (that is
 *   handled with a Zuweisung).
 */
export function isPlacingTarget(
  section: BlockSection,
  placing: Pick<Placing, "kind" | "person">,
): boolean {
  if (placing.kind === "assignment") {
    return (
      section.kind === "open" ||
      section.kind === "assigned" ||
      section.kind === "sick"
    );
  }
  return (
    (section.kind === "assigned" || section.kind === "sick") &&
    section.profileId !== placing.person.id
  );
}

/**
 * How a section looks while placing: targets stand out, time without a
 * Zuweisung most (Zuweisung) or a sick person's time (Vertretung); the rest
 * fades.
 */
export function placingClasses(
  section: BlockSection,
  placing: Pick<Placing, "kind" | "person">,
): string {
  if (!isPlacingTarget(section, placing)) return "opacity-30";
  const strong =
    placing.kind === "assignment"
      ? section.kind === "open"
      : section.kind === "sick";
  return cn(
    "ring-2 ring-inset",
    strong
      ? "bg-sky-500/25 ring-sky-700 font-semibold"
      : "bg-sky-500/10 ring-sky-600/70",
  );
}

/** The data attribute every tappable section carries (focus, tests). */
export const TARGET_ATTRIBUTE = "data-placing-target";

/** The id of the banner's instruction, which every target refers to. */
export const PLACING_INSTRUCTION_ID = "placing-instruction";

/**
 * The attributes of a tappable section: the marker, and the banner's
 * instruction as its description, so a screen reader reads what to do with
 * the section the focus lands on.
 */
export function targetProps(target: boolean) {
  return target
    ? {
        [TARGET_ATTRIBUTE]: "",
        "aria-describedby": PLACING_INSTRUCTION_ID,
      }
    : {};
}

// The instruction of the placing in progress, for the live region below. A
// live region is announced only when its content changes after it exists, so
// the region is always there and the banner only hands it the text.
let instruction = "";
const listeners = new Set<() => void>();
function announce(text: string) {
  instruction = text;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The calendars' live region for the banner's instruction (role="status"),
 * mounted with the calendar, empty while nothing is being placed. Seen by
 * screen readers only; the banner shows the same text.
 */
export function PlacingAnnouncer() {
  const text = useSyncExternalStore(
    subscribe,
    () => instruction,
    () => "",
  );
  return (
    <div
      role="status"
      aria-live="polite"
      className="sr-only"
    >
      {text}
    </div>
  );
}

/**
 * Whether a dialog is open on top of `banner`: one that doesn't contain it,
 * such as the card of a tapped section or a question. The calendars' own
 * detail sheet contains the banner, so it doesn't count, and neither does a
 * dialog already closing (Radix keeps it, data-state="closed", while it
 * fades out), such as the "+" menu right after "Weiter".
 */
function dialogOnTop(banner: HTMLElement | null): boolean {
  return [
    ...document.querySelectorAll(
      ":is([role=dialog], [role=alertdialog]):not([data-state=closed])",
    ),
  ].some((dialog) => !banner || !dialog.contains(banner));
}

/**
 * The banner above the calendar while placing: what to tap, with
 * "Abbrechen"; Esc cancels too. Its text goes to the calendar's live region
 * (PlacingAnnouncer) and describes every target. On start the focus moves to
 * the first tappable section (or the banner's own action when there is
 * none); afterwards it goes back where it was.
 *
 * Esc ends the placing before anything else: inside the detail sheet the
 * first Esc ends it and only a second one closes the sheet. An Esc in a
 * dialog open on top (the card, a question) still belongs to that dialog.
 */
export function PlacementBanner({
  text,
  hint,
  action,
  onCancel,
}: {
  text: string;
  /** A second line, for example what can't be tapped. */
  hint?: string;
  /** A button for when there is nothing to tap ("Zeit eingeben"). */
  action?: ReactNode;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const cancel = useRef(onCancel);
  useEffect(() => {
    cancel.current = onCancel;
  });

  useEffect(() => {
    announce(text);
    return () => announce("");
  }, [text]);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const banner = ref.current;
    // Only what is shown: the calendar has a desktop and a phone layout.
    const visible = (el: Element) =>
      (el as HTMLElement).offsetParent !== null ||
      el.getClientRects().length > 0;
    const targets = [
      ...document.querySelectorAll<HTMLElement>(`[${TARGET_ATTRIBUTE}]`),
    ];
    // Where layout is unknown (no box at all), the first one.
    const first = targets.find(visible) ?? targets[0];
    const own = banner?.querySelector<HTMLElement>("[data-banner-action]");
    (first ?? own ?? banner)?.focus();
    // On the window, in the capture phase: before the detail sheet's own
    // Esc handler (Radix listens on the document in the capture phase),
    // which then sees the Esc handled and stays open.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing) return;
      // A card or dialog open on top closes first.
      if (dialogOnTop(banner)) return;
      e.preventDefault();
      cancel.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (before && document.contains(before)) before.focus();
    };
  }, []);

  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-sky-600/50 bg-sky-500/10 px-3 py-2 text-sm text-sky-950 outline-none dark:text-sky-100"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span
          id={PLACING_INSTRUCTION_ID}
          className="font-medium"
        >
          {text}
        </span>
        {hint ? <span className="text-xs">{hint}</span> : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {action}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onCancel}
        >
          <X />
          Abbrechen
        </Button>
      </div>
    </div>
  );
}

/**
 * The banner's words (decided 2026-12-24). `target` names who or what the
 * placing is for in the banner: the person in the child calendar, the child
 * in the Schulbegleiter calendar. `nothing` is true when the day has nothing
 * to tap.
 */
export function bannerText(
  kind: Placing["kind"],
  target: string,
  nothing: boolean,
): { text: string; hint?: string } {
  if (kind === "assignment") {
    return nothing
      ? {
          text: `Zuweisung für ${target}: An diesem Tag gibt es keinen Abschnitt zum Antippen.`,
          hint: "Mit „Zeit eingeben“ legen Sie die Zeit selbst fest.",
        }
      : {
          text: `Zuweisung für ${target}: Tippen Sie auf den Abschnitt im Stundenplan, für den sie gilt.`,
        };
  }
  return nothing
    ? {
        text: `Vertretung durch ${target}: An diesem Tag ist niemand zugewiesen, der ausfallen könnte.`,
        hint: "Zeit ohne Zuweisung tragen Sie mit einer Zuweisung ein.",
      }
    : {
        text: `Vertretung durch ${target}: Tippen Sie auf den Abschnitt der Person, die ausfällt.`,
        hint: "Zeit ohne Zuweisung tragen Sie mit einer Zuweisung ein.",
      };
}
