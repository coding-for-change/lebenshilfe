"use client";

import { useState } from "react";
import { Plus, Undo2, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { toWindow } from "@/lib/assignments";
import { overlaps, toMin, type Fill, type Span } from "@/lib/calendar-fill";
import {
  Badge,
  Badges,
  EntryList,
  VERTRETUNG_MARK,
  badgeWords,
  type BadgeKind,
} from "@/components/calendar/plan-boxes";
import { FIT_PART, useHideClipped } from "@/components/calendar/fit-content";
import { AddBackAssignmentPanel } from "./add-back-assignment";
import type {
  BlockSection,
  EntryView,
  GhostPart,
  Unrecorded,
} from "../../child-day";
import type {
  SerializedAssignment,
  SerializedVertretung,
} from "../../serialize";
import {
  AssignmentForm,
  type AssignmentNotice,
  type FormLessons,
} from "./assignment-form";
import { VertretungForm } from "./day-quick-add";
import type { SchoolAssistantOption } from "./school-assistant-combobox";
import { useDeleteEntry } from "./use-delete-entry";
import {
  targetProps,
  isPlacingTarget,
  placingClasses,
  type Placing,
} from "./placing";
import { assignedOnDay, VertretungCreateCard } from "./vertretung-card";

// The sections of a Stundenplan block in the child calendar (decided
// 2026-12-24): who is there when, each clickable. A Zuweisung opens
// "Zuweisung bearbeiten" (time, scope, "Entfernen") with the person's
// entries of the day and "Löschen"; a Vertretung its form; time without
// Zuweisung a new Zuweisung for that time. A ghost of the weekly Zuweisung
// is no section of its own (decided by the developer 2026-12-24): the
// section at its time carries it, dashed, and offers "Wieder hinzufügen",
// which adds back only the ghost's time.

/** What the forms of a day need. */
export type DayContext = {
  childId: string;
  childName: string;
  isoDate: string;
  lessons: FormLessons;
  /** Whether the date has a Stundenplan (`hasStundenplan`), and its blocks. */
  hasPlan: boolean;
  blocks: Span[];
  assignments: SerializedAssignment[];
  weeklyAssignments: SerializedAssignment[];
  vertretungen: SerializedVertretung[];
  /** Accounts reported sick that day. */
  sickUserIds?: Set<string>;
  entries: EntryView[];
  schoolAssistantOptions: SchoolAssistantOption[];
  /** "+" → Zuweisung or Vertretung waits for a tap on this day (see Placing). */
  placing?: Placing;
  /** A hint in a new Zuweisung's card, e.g. two children at once. */
  notice?: AssignmentNotice;
  onChanged: () => void;
};

/** The day's assigned people for the Vertretung's questions. */
const peopleOf = (context: DayContext) =>
  assignedOnDay({
    hasPlan: context.hasPlan,
    blocks: context.blocks,
    assignments: context.assignments,
    vertretungen: context.vertretungen,
    sickUserIds: context.sickUserIds,
  });

/**
 * A section's state while placing: not on another day (the whole column is
 * dimmed there), a target, or faded and not tappable.
 */
function placingState(section: BlockSection, context: DayContext) {
  const placing = context.placing;
  if (!placing || placing.date !== context.isoDate) return null;
  return {
    target: isPlacingTarget(section, placing),
    classes: placingClasses(section, placing),
  };
}

/** Sections shorter than this show initials; the name is in the tooltip. */
const SHORT_MINUTES = 30;

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join("")
    .slice(0, 3);

/**
 * A section's marks, side by side in its top-right corner (decided by the
 * developer 2026-12-24): Minusstunden where its time is over without an
 * entry (`fills`), or without its person's own entry while someone else's
 * fills it (`unrecorded`), then what kind of time it is.
 */
export function sectionBadges(s: BlockSection, fills: Fill[] = []) {
  const kinds: BadgeKind[] = [];
  if (
    s.unrecorded ||
    fills.some((f) => f.kind === "planMissing" && overlaps(f, s))
  ) {
    kinds.push("minus");
  }
  if (s.kind === "open") kinds.push("unassigned");
  // Where nobody covers it; behind someone's time only the dashed outline.
  if (s.kind === "open" && s.ghosts.length > 0) kinds.push("ghost");
  if (s.kind === "substitute") kinds.push("vertretung");
  if (s.kind === "sick" || s.sick) kinds.push("sbSick");
  return kinds;
}

/** "Lea Hoffmann ist hier normalerweise eingeteilt (08:00–10:00)". */
export const ghostText = (g: GhostPart) =>
  `${g.name} ist hier normalerweise eingeteilt (${g.start}–${g.end})`;

/** "ohne Zuweisung, 13:30–15:00": the gap's words, label and tooltip. */
const gapText = (s: BlockSection) => `ohne Zuweisung, ${s.start}–${s.end}`;

/**
 * "kein Eintrag – erfasst von Jonas Vogel": the person has no entry of their
 * own for (part of) the section, while Jonas's entry fills that time.
 */
export const unrecordedText = (u: Unrecorded) =>
  u.by.length > 0
    ? `kein Eintrag – erfasst von ${u.by.join(", ")}`
    : "kein Eintrag";

/**
 * What a screen reader and the tooltip say about a section, with the marks
 * its words don't name yet (", Minusstunden", or ", kein Eintrag – erfasst
 * von …" where someone else's entry fills the time) and its ghosts.
 */
export function sectionLabel(s: BlockSection, fills: Fill[] = []): string {
  const time = `${s.start}–${s.end}`;
  const overMissing = fills.some(
    (f) => f.kind === "planMissing" && overlaps(f, s),
  );
  const minus = `${overMissing ? badgeWords(["minus"]) : ""}${
    s.unrecorded ? `, ${unrecordedText(s.unrecorded)}` : ""
  }`;
  const ghosts = s.ghosts.map((g) => `, ${ghostText(g)}`).join("");
  switch (s.kind) {
    case "assigned":
      return `Zuweisung ${s.name} ${time}${minus}${ghosts}`;
    case "sick":
      return `Schulbegleiter krank: ${s.name} ${time}${ghosts}`;
    case "substitute":
      return s.sick
        ? `Vertretung ${s.name} ${time}, krank${minus}${ghosts}`
        : `Vertretung ${s.name} ${time}${minus}${ghosts}`;
    case "open":
      return `${gapText(s)}${ghosts}`;
  }
}

/**
 * The name inside a section (initials when it is short); its marks sit in
 * the corner (see SectionMarks). In a narrow section the name is cut short
 * ("Lea Hoff…"), its full form in the tooltip and the label. Time without
 * Zuweisung has no name, only its marks (decided by the developer
 * 2026-12-24: the words were cut off everywhere).
 */
function SectionText({ section: s }: { section: BlockSection }) {
  if (s.kind === "open") return null;
  const short = toMin(s.end) - toMin(s.start) < SHORT_MINUTES;
  return (
    <span
      {...FIT_PART}
      className="min-w-0 truncate rounded bg-background/85 px-0.5 font-medium"
    >
      {short ? initials(s.name) : s.name}
    </span>
  );
}

/** A section's marks, in its top-right corner (desktop) or in its row. */
function SectionMarks({
  section,
  fills,
  className,
}: {
  section: BlockSection;
  fills: Fill[];
  className?: string;
}) {
  return (
    <Badges
      kinds={sectionBadges(section, fills)}
      titles={{
        unassigned: gapText(section),
        ghost: section.ghosts.map(ghostText).join("; "),
      }}
      className={className}
    />
  );
}

/** The weekly Zuweisung at a section's time: a dashed outline inside it. */
const GHOST_OUTLINE =
  "outline-1 outline-dashed -outline-offset-2 outline-sky-700/70";

/** A section's look, by kind. */
function sectionClasses(s: BlockSection) {
  return cn(
    "flex items-start overflow-hidden text-left text-[10px] leading-tight hover:bg-sky-950/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
    s.kind === "substitute" && VERTRETUNG_MARK,
    s.ghosts.length > 0 && GHOST_OUTLINE,
    (s.kind === "sick" || s.sick) && "text-stone-900 dark:text-stone-100",
  );
}

/**
 * One section inside a block of the desktop grid, placed by time within the
 * box (`boxStart`–`boxEnd`) and by its lane. `headerSpace` keeps a section
 * that starts with the block clear of the block's time on top.
 */
export function BlockSectionButton({
  section,
  boxStart,
  boxEnd,
  headerSpace,
  fills = [],
  context,
  onPick,
}: {
  section: BlockSection;
  boxStart: string;
  boxEnd: string;
  headerSpace: number;
  /** The block's fills: where its time is over without an entry. */
  fills?: Fill[];
  context: DayContext;
  /**
   * The block's panel opens instead, with this section's card (decided by
   * the developer 2026-12-24, see BlockPanel); without it, the section
   * opens its own popover.
   */
  onPick?: (section: BlockSection) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useHideClipped<HTMLButtonElement>();
  const s0 = toMin(boxStart);
  const length = toMin(boxEnd) - s0;
  const top = ((toMin(section.start) - s0) / length) * 100;
  const height = ((toMin(section.end) - toMin(section.start)) / length) * 100;
  const label = sectionLabel(section, fills);
  const marks = sectionBadges(section, fills).length;
  const placing = placingState(section, context);
  const button = (
    <button
      ref={ref}
      type="button"
      aria-label={placing?.target ? `${label}: hier eintragen` : label}
      title={label}
      disabled={placing !== null && !placing.target}
      {...targetProps(Boolean(placing?.target))}
      className={cn(
        "absolute px-1",
        // A clear line where one person's time ends and the next's
        // begins; none on top of the block's own edge.
        section.start !== boxStart &&
          "border-t-2 border-background dark:border-background",
        sectionClasses(section),
        placing?.classes,
      )}
      style={{
        top: `${top}%`,
        height: `${height}%`,
        left: `${(section.lane / section.lanes) * 100}%`,
        width: `${100 / section.lanes}%`,
        paddingTop: section.start === boxStart ? headerSpace : 2,
        // The name keeps clear of the marks in the corner; under the
        // block's time it is below them already.
        paddingRight: section.start === boxStart ? undefined : marks * 17 + 4,
      }}
      // A click opens the section; no drag-to-create underneath.
      onPointerDown={(e) => e.stopPropagation()}
      onClick={
        onPick
          ? (e) => {
              e.stopPropagation();
              onPick(section);
            }
          : undefined
      }
    >
      <SectionText section={section} />
      <SectionMarks
        section={section}
        fills={fills}
        className="absolute top-0.5 right-0.5"
      />
    </button>
  );
  if (onPick) return button;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <PopoverTrigger asChild>{button}</PopoverTrigger>
      <PopoverContent
        className="w-80 p-3"
        align="start"
        side="right"
        collisionPadding={12}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerDownOutside={(e) => e.stopPropagation()}
      >
        {open ? (
          <SectionPanel
            section={section}
            context={context}
            onDone={() => setOpen(false)}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/**
 * A section as a row of the phone's list: the block's panel with its card
 * (`onPick`), or the same forms in a popover of its own.
 */
export function BlockSectionRow({
  section,
  fills = [],
  context,
  onPick,
}: {
  section: BlockSection;
  /** The block's fills: where its time is over without an entry. */
  fills?: Fill[];
  context: DayContext;
  onPick?: (section: BlockSection) => void;
}) {
  const [open, setOpen] = useState(false);
  const label = sectionLabel(section, fills);
  const placing = placingState(section, context);
  const button = (
    <button
      type="button"
      aria-label={placing?.target ? `${label}: hier eintragen` : label}
      disabled={placing !== null && !placing.target}
      {...targetProps(Boolean(placing?.target))}
      className={cn(
        "flex w-full items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-xs",
        sectionClasses(section),
        section.kind === "open" && "border-sky-700/40",
        (section.kind === "sick" || section.sick) &&
          "border-stone-500/50 bg-stone-400/30",
        placing?.classes,
      )}
      onClick={onPick ? () => onPick(section) : undefined}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <SectionText section={section} />
        <SectionMarks
          section={section}
          fills={fills}
        />
      </span>
      <span className="shrink-0 tabular-nums text-muted-foreground">
        {section.start}–{section.end}
      </span>
    </button>
  );
  if (onPick) return button;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <PopoverTrigger asChild>{button}</PopoverTrigger>
      <PopoverContent
        className="w-80 p-3"
        align="center"
      >
        {open ? (
          <SectionPanel
            section={section}
            context={context}
            onDone={() => setOpen(false)}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/** What a section opens: its card in the block's panel, or its popover. */
export function SectionPanel({
  section,
  context,
  onDone,
}: {
  section: BlockSection;
  context: DayContext;
  onDone: () => void;
}) {
  const done = () => {
    onDone();
    context.onChanged();
  };
  const { deleteEntry, dialog: entryDialog } = useDeleteEntry(
    context.onChanged,
  );
  const entriesOf = (userId: string | null) =>
    userId === null ? [] : context.entries.filter((e) => e.userId === userId);
  const [standIn, setStandIn] = useState(false);
  const [restoring, setRestoring] = useState<GhostPart | null>(null);
  const [creating, setCreating] = useState(false);

  const placing = context.placing;
  if (placing && placing.date === context.isoDate) {
    return (
      <PlacementCard
        section={section}
        context={context}
        placing={placing}
        onCancel={onDone}
      />
    );
  }
  if (standIn && section.profileId) {
    return (
      <VertretungCreateCard
        childId={context.childId}
        isoDate={context.isoDate}
        people={peopleOf(context)}
        replacedId={section.profileId}
        substitute={null}
        initial={{ start: section.start, end: section.end }}
        schoolAssistantOptions={context.schoolAssistantOptions}
        onSaved={done}
        onCancel={() => setStandIn(false)}
      />
    );
  }

  if (restoring) {
    return (
      <GhostPanel
        ghost={restoring}
        context={context}
        onDone={done}
      />
    );
  }
  // The weekly Zuweisung at this time, to add back where it shows (decided
  // by the developer 2026-12-24).
  const ghostButtons =
    section.ghosts.length > 0 ? (
      <div className="flex flex-col gap-1">
        {section.ghosts.map((g) => (
          <Button
            key={`${g.profileId}:${g.start}`}
            type="button"
            size="sm"
            variant="outline"
            className="justify-start"
            title={ghostText(g)}
            onClick={() => setRestoring(g)}
          >
            <Undo2 />
            Wieder hinzufügen: {g.name} {g.start}–{g.end}
          </Button>
        ))}
      </div>
    ) : null;
  if (section.kind === "substitute") {
    const vertretung = context.vertretungen.find(
      (v) => v.id === section.vertretungId,
    );
    if (!vertretung) return <Gone />;
    return (
      <VertretungForm
        childId={context.childId}
        vertretung={vertretung}
        replaced={peopleOf(context).find(
          (p) => p.profileId === vertretung.replacedProfileId,
        )}
        // A Vertretung with nothing to cover has no section (coverDay gives
        // it no time); it is a chip in the day head.
        empty={false}
        schoolAssistantOptions={context.schoolAssistantOptions}
        entries={entriesOf(section.userId)}
        onDone={done}
        onChanged={context.onChanged}
      />
    );
  }
  const form = (editing?: SerializedAssignment, initial?: Span) => (
    <AssignmentForm
      childId={context.childId}
      childName={context.childName}
      lessons={context.lessons}
      isoDate={context.isoDate}
      dayAssignments={context.assignments}
      weeklyAssignments={context.weeklyAssignments}
      schoolAssistantOptions={context.schoolAssistantOptions}
      editing={editing}
      initial={initial}
      onSaved={done}
      onCancel={onDone}
    />
  );
  if (section.kind === "open") {
    return (
      <div className="flex flex-col gap-2">
        <p className="flex items-center gap-1 text-xs font-medium text-sky-800 dark:text-sky-200">
          <Badge kind="unassigned" />
          Ohne Zuweisung: {section.start}–{section.end} Uhr
        </p>
        {/* With a ghost: both ways ready, adding back or a new Zuweisung. */}
        {ghostButtons && !creating ? (
          <>
            {ghostButtons}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="justify-start"
              onClick={() => setCreating(true)}
            >
              <Plus />
              Zuweisung anlegen
            </Button>
          </>
        ) : (
          form(undefined, { start: section.start, end: section.end })
        )}
      </div>
    );
  }
  const assignment = context.assignments.find(
    (a) => a.id === section.assignmentId,
  );
  if (!assignment) return <Gone />;
  const entries = entriesOf(section.userId);
  return (
    <div className="flex flex-col gap-2">
      {entryDialog}
      {section.kind === "sick" ? (
        <p className="rounded-md border border-stone-500/50 bg-stone-400/30 px-2 py-1 text-xs text-stone-900 dark:text-stone-100">
          {section.name} ist krank gemeldet – niemand vertritt {section.start}–
          {section.end} Uhr.
        </p>
      ) : null}
      {/* Straight from the person's time (decided 2026-12-24): only "Wer
          springt ein?" is left to ask. */}
      <Button
        type="button"
        size="sm"
        variant={section.kind === "sick" ? "default" : "outline"}
        className="self-start"
        onClick={() => setStandIn(true)}
      >
        <UserCheck />
        Vertretung eintragen
      </Button>
      {ghostButtons}
      {form(assignment)}
      {entries.length > 0 ? (
        <div className="border-t pt-2">
          <div className="mb-1 text-xs text-muted-foreground">
            Einträge an diesem Tag
          </div>
          <EntryList
            entries={entries}
            onDelete={deleteEntry}
          />
        </div>
      ) : null}
    </div>
  );
}

function Gone() {
  return (
    <p className="text-xs text-muted-foreground">
      Das wurde inzwischen geändert. Bitte die Ansicht neu laden.
    </p>
  );
}

/** "Wieder hinzufügen": the ghost's time comes back for the day. */
function GhostPanel({
  ghost,
  context,
  onDone,
}: {
  ghost: GhostPart;
  context: DayContext;
  onDone: () => void;
}) {
  const windowsOf = (list: SerializedAssignment[]) =>
    list.filter((a) => a.profileId === ghost.profileId).map(toWindow);
  return (
    <AddBackAssignmentPanel
      childId={context.childId}
      profileId={ghost.profileId}
      isoDate={context.isoDate}
      name={ghost.name}
      time={{ start: ghost.start, end: ghost.end }}
      day={windowsOf(context.assignments)}
      weekly={windowsOf(context.weeklyAssignments)}
      lessons={context.lessons.day}
      onDone={onDone}
    />
  );
}

/**
 * The card after a tap while placing (decided 2026-12-24):
 * - Zuweisung: the time of the section, editable, "Nur dieser Tag" / "Ab
 *   diesem Datum" and "Anlegen"; on someone else's Zuweisung also "ersetzen"
 *   or "zusätzlich"; on the person's own the Zuweisung to change.
 * - Vertretung: "Mira Albers vertritt Lea Hoffmann · 08:00–10:00", the time
 *   within that person's time, and "Anlegen".
 * A save ends the placing; "Zurück" only closes the card.
 */
export function PlacementCard({
  section,
  context,
  placing,
  onCancel,
}: {
  section: BlockSection;
  context: DayContext;
  placing: Placing;
  onCancel: () => void;
}) {
  const saved = () => {
    placing.onDone();
    context.onChanged();
  };
  const span = { start: section.start, end: section.end };
  if (placing.kind === "vertretung") {
    return (
      <VertretungCreateCard
        childId={context.childId}
        isoDate={context.isoDate}
        people={peopleOf(context)}
        replacedId={section.profileId ?? ""}
        substitute={placing.person}
        initial={span}
        schoolAssistantOptions={context.schoolAssistantOptions}
        onSaved={saved}
        onCancel={onCancel}
      />
    );
  }
  const own =
    section.profileId === placing.person.id
      ? context.assignments.find((a) => a.id === section.assignmentId)
      : undefined;
  const someoneElse =
    section.kind !== "open" && !own && section.profileId
      ? {
          profileId: section.profileId,
          name: section.name,
          entries: context.entries.filter((e) => e.userId === section.userId),
        }
      : undefined;
  return (
    <AssignmentForm
      childId={context.childId}
      childName={context.childName}
      lessons={context.lessons}
      isoDate={context.isoDate}
      dayAssignments={context.assignments}
      weeklyAssignments={context.weeklyAssignments}
      schoolAssistantOptions={context.schoolAssistantOptions}
      editing={own}
      person={own ? undefined : placing.person}
      initial={own ? undefined : span}
      replacing={someoneElse}
      notice={context.notice}
      onSaved={saved}
      onCancel={onCancel}
    />
  );
}
