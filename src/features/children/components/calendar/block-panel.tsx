"use client";

import { useId, useState } from "react";
import { ChevronDown, Pencil, Trash2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { overlaps, type Fill, type Span } from "@/lib/calendar-fill";
import {
  Badge,
  Badges,
  EntryList,
  EntryRemarks,
  FillDeviationLines,
  type BadgeKind,
  type EntryLike,
} from "@/components/calendar/plan-boxes";
import type { BlockPerson, BlockSection, MissingSpan } from "../../child-day";
import {
  PlacementCard,
  SectionPanel,
  sectionBadges,
  type DayContext,
} from "./block-sections";
import { useDeleteEntry } from "./use-delete-entry";

// One panel per Stundenplan block (decided by the developer 2026-12-24):
// wherever the block is clicked, the same panel opens. On top the block's
// overview – the Stundenplan, who is there when, what is off –, below one card
// per person, with "Zuweisung bearbeiten", their entries and "Löschen", and at
// the bottom what changes the block itself: "Stundenplan bearbeiten" and
// "Block an diesem Tag entfernen" (2026-12-26). Where the click was only
// decides which card is open; the others are collapsed.

/** The card a section belongs to: one per person, one per gap. */
export function cardKey(s: BlockSection): string {
  if (s.kind === "open") return `o:${s.key}`;
  if (s.kind === "substitute") return `v:${s.vertretungId}`;
  return `p:${s.profileId}`;
}

type Card = {
  key: string;
  title: string;
  sections: BlockSection[];
  badges: BadgeKind[];
};

/** The block's cards in the order of their first section. */
function cardsOf(sections: BlockSection[], fills: Fill[]): Card[] {
  const cards = new Map<string, Card>();
  const sorted = [...sections].sort((a, b) => a.start.localeCompare(b.start));
  for (const s of sorted) {
    const key = cardKey(s);
    const card = cards.get(key) ?? {
      key,
      title:
        s.kind === "open"
          ? "Ohne Zuweisung"
          : s.kind === "substitute"
            ? `${s.name} (Vertretung)`
            : s.kind === "sick"
              ? `${s.name} (krank)`
              : s.name,
      sections: [],
      badges: [],
    };
    card.sections.push(s);
    for (const b of sectionBadges(s, fills)) {
      if (!card.badges.includes(b)) card.badges.push(b);
    }
    cards.set(key, card);
  }
  return [...cards.values()];
}

/** What a block shows in its panel. */
export type PanelBlock = {
  /** The Stundenplan block. */
  block: Span;
  fills: Fill[];
  sections: BlockSection[];
  people: BlockPerson[];
  unassigned: Span[];
  sickOpen: Span[];
  entries: (EntryLike & { userId?: string; userName: string })[];
};

/**
 * The panel of a block: its overview and a card per person (see the
 * comment on top). `focus` is the card opened first (see cardKey); null
 * keeps them all collapsed. While placing, `placing` is the section tapped:
 * the panel is that section's card for the new Zuweisung or Vertretung.
 */
export function BlockPanel({
  box,
  dayChanged,
  onResetDay,
  onEditSchedule,
  onDelete,
  context,
  focus,
  placing,
  onClose,
}: {
  box: PanelBlock;
  /** The date has its own Stundenplan (changed for this day only). */
  dayChanged: boolean;
  /** Back to the weekly Stundenplan for this date. */
  onResetDay: () => void;
  /** The block's times in a form (also the keyboard's way to move it). */
  onEditSchedule?: () => void;
  onDelete: () => void;
  context: DayContext;
  focus: string | null;
  placing?: BlockSection | null;
  onClose: () => void;
}) {
  const resetHintId = useId();
  const ids = useId();
  const [open, setOpen] = useState<string | null>(focus);
  const { deleteEntry, dialog: entryDialog } = useDeleteEntry(
    context.onChanged,
  );

  if (placing && context.placing) {
    return (
      <PlacementCard
        section={placing}
        context={context}
        placing={context.placing}
        onCancel={onClose}
      />
    );
  }

  const cards = cardsOf(box.sections, box.fills);
  // The cards list each person's entries; the overview lists the rest
  // (someone without a card, such as a reported Vertretung).
  const withCard = new Set(
    box.sections.flatMap((s) => (s.userId ? [s.userId] : [])),
  );
  const otherEntries = box.entries.filter(
    (e) => !e.userId || !withCard.has(e.userId),
  );

  return (
    <div className="flex flex-col gap-2 text-sm">
      {entryDialog}
      <div className="flex flex-col gap-2">
        <div>
          <div className="text-xs text-muted-foreground">Stundenplan</div>
          <div className="font-medium tabular-nums">
            {box.block.start}–{box.block.end}
          </div>
          {dayChanged ? (
            <p className="text-[11px] text-muted-foreground">
              Nur für diesen Tag geändert.
            </p>
          ) : null}
        </div>
        <BlockPeople people={box.people} />
        <FillDeviationLines fills={box.fills} />
        <PersonMissingLines people={box.people} />
        <UnassignedLine spans={box.unassigned} />
        <SickOpenLine spans={box.sickOpen} />
        <EntryRemarks
          entries={context.entries.filter((e) => overlaps(e, box.block))}
        />
        {otherEntries.length > 0 ? (
          <div className="border-t pt-2">
            <EntryList
              entries={otherEntries}
              onDelete={deleteEntry}
            />
          </div>
        ) : null}
      </div>
      {cards.length > 0 ? (
        <ul className="flex flex-col gap-1.5 border-t pt-2">
          {cards.map((card) => {
            const expanded = open === card.key;
            const bodyId = `${ids}-${card.key}`;
            return (
              <li
                key={card.key}
                className="rounded-md border"
              >
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={bodyId}
                  className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-xs font-medium hover:bg-muted/60"
                  onClick={() => setOpen(expanded ? null : card.key)}
                >
                  <span className="min-w-0 flex-1 break-words">
                    {`${card.title} · ${card.sections.map((s) => `${s.start}–${s.end}`).join(", ")}`}
                  </span>
                  <Badges kinds={card.badges} />
                  <ChevronDown
                    aria-hidden
                    className={cn(
                      "size-4 shrink-0 transition-transform",
                      expanded && "rotate-180",
                    )}
                  />
                </button>
                {expanded ? (
                  <div
                    id={bodyId}
                    className="flex flex-col gap-3 border-t p-2"
                  >
                    {card.sections.map((s) => (
                      <SectionPanel
                        key={s.key}
                        section={s}
                        context={context}
                        onDone={onClose}
                      />
                    ))}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="flex flex-col gap-2 border-t pt-2">
        {onEditSchedule ? (
          <Button
            variant="outline"
            size="sm"
            className="justify-start"
            onClick={() => {
              onClose();
              onEditSchedule();
            }}
          >
            <Pencil />
            Stundenplan bearbeiten
          </Button>
        ) : null}
        {dayChanged ? (
          <div className="flex flex-col gap-1">
            <Button
              variant="outline"
              size="sm"
              // Two lines where the panel is narrow (phone).
              className="h-auto min-h-8 justify-start py-1.5 text-left whitespace-normal"
              aria-describedby={resetHintId}
              onClick={() => {
                onClose();
                onResetDay();
              }}
            >
              <Undo2 />
              Wieder den Wochenstundenplan verwenden
            </Button>
            <p
              id={resetHintId}
              className="text-[11px] text-muted-foreground"
            >
              Setzt den ganzen Tag zurück: Alle Änderungen am Stundenplan dieses
              Tages gehen verloren.
            </p>
          </div>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          className="justify-start text-destructive hover:text-destructive"
          onClick={(e) => {
            e.preventDefault();
            onClose();
            onDelete();
          }}
        >
          <Trash2 />
          Block an diesem Tag entfernen
        </Button>
      </div>
    </div>
  );
}

/** "Schulbegleiter krank, ohne Vertretung: 08:00–10:00 Uhr". */
export function SickOpenLine({ spans }: { spans: Span[] }) {
  if (spans.length === 0) return null;
  return (
    <div className="flex items-start gap-1 text-xs font-medium text-stone-800 dark:text-stone-200">
      <Badge kind="sbSick" />
      <span>
        Schulbegleiter krank, ohne Vertretung:{" "}
        <span className="tabular-nums">
          {spans.map((s) => `${s.start}–${s.end}`).join(", ")} Uhr
        </span>
      </span>
    </div>
  );
}

/** Who has time in the block: name, times, and why they are not there. */
export function BlockPeople({ people }: { people: BlockPerson[] }) {
  if (people.length === 0) {
    return <div className="text-xs text-muted-foreground">Keine Zuweisung</div>;
  }
  return (
    <ul className="flex flex-col gap-0.5 text-xs">
      {people.map((p) => (
        <li
          key={`${p.vertretung}|${p.name}`}
          className="flex flex-wrap items-baseline gap-x-1.5"
        >
          <span
            className={cn(
              "font-medium",
              p.vertretung && "text-cal-standin",
              p.out && "text-muted-foreground line-through",
            )}
          >
            {p.name}
          </span>
          <span className="tabular-nums text-muted-foreground">
            {p.spans.map((s) => `${s.start}–${s.end}`).join(", ")}
          </span>
          {p.vertretung ? (
            <span className="text-muted-foreground">Vertretung</span>
          ) : null}
          {p.out ? (
            <span className="text-muted-foreground">{p.out}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * "08:00–09:00, 10:00–10:59 (bis jetzt)": a span that ends now, today, while
 * the planned time goes on says so (decided by the developer 2026-12-24);
 * otherwise the times end with "Uhr".
 */
export function missingTimes(list: MissingSpan[]): string {
  const times = list
    .map((s) => `${s.start}–${s.end}${s.running ? " (bis jetzt)" : ""}`)
    .join(", ");
  return list.at(-1)?.running ? times : `${times} Uhr`;
}

/**
 * "Ohne Eintrag von Anna: 08:00–10:00 Uhr" for each Schulbegleiter whose
 * time is over without an entry of their own, also when someone else's
 * entry fills the block (then "– erfasst von Ben"): amber with the "−",
 * like the calendar (decided by the developer 2026-12-24).
 */
export function PersonMissingLines({ people }: { people: BlockPerson[] }) {
  const missing = people.filter((p) => p.missing.length > 0);
  if (missing.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5">
      {missing.map((p) => (
        <div
          key={`${p.vertretung}|${p.name}`}
          className="flex items-start gap-1 text-xs font-medium text-cal-check-text"
        >
          <Badge kind="minus" />
          <span>
            Ohne Eintrag von {p.name}
            {p.noAccount ? " (hat noch kein Konto)" : ""}:{" "}
            <span className="tabular-nums">{missingTimes(p.missing)}</span>
            {p.filledBy ? ` – erfasst von ${p.filledBy.join(", ")}` : null}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * "Ohne Zuweisung: 10:00–12:00 Uhr" for the block's time nobody is
 * assigned to (and no entry fills), past or still to come.
 */
export function UnassignedLine({ spans }: { spans: Span[] }) {
  if (spans.length === 0) return null;
  return (
    <div className="flex items-start gap-1 text-xs font-medium text-cal-check-text">
      <Badge kind="unassigned" />
      <span>
        Ohne Zuweisung:{" "}
        <span className="tabular-nums">
          {spans.map((s) => `${s.start}–${s.end}`).join(", ")} Uhr
        </span>
      </span>
    </div>
  );
}
