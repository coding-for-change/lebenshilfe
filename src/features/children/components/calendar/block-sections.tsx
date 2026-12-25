"use client";

import { useState } from "react";
import { ChevronLeft, Pencil, Plus, Undo2, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { toWindow } from "@/lib/assignments";
import {
  formatMinutes,
  minutesOf,
  overlaps,
  toMin,
  type Fill,
  type Span,
} from "@/lib/calendar-fill";
import {
  BLOCK_TEXT,
  Badge,
  Badges,
  EntryList,
  FillLayer,
  GREYED_OUT_FRAME,
  Notes,
  OPEN_FRAME,
  PLAN_FRAME,
  badgeWords,
  fitsNotes,
  type BadgeKind,
  type Note,
} from "@/components/calendar/plan-boxes";
import {
  FIT_NAME,
  FIT_PART,
  useHideClipped,
} from "@/components/calendar/fit-content";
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

const isSick = (s: BlockSection) => s.kind === "sick" || s.sick;

/**
 * A section's marks, side by side in its top-right corner (decided by the
 * developer 2026-12-24): Minusstunden where its time is over without an
 * entry (`fills`), or without its person's own entry while someone else's
 * fills it (`unrecorded`), then what kind of time it is (⇆ also where
 * someone reported a Vertretung for its person), and an entry recorded at
 * its time while sick.
 */
export function sectionBadges(s: BlockSection, fills: Fill[] = []) {
  const kinds: BadgeKind[] = [];
  // Nobody waits for the entry of someone sick: what is missing at their
  // time is another person's.
  if (
    s.unrecorded ||
    (!isSick(s) &&
      fills.some((f) => f.kind === "planMissing" && overlaps(f, s)))
  ) {
    kinds.push("minus");
  }
  if (s.kind === "open") kinds.push("unassigned");
  // Where nobody covers it; behind someone's time only the dashed outline.
  if (s.kind === "open" && s.ghosts.length > 0) kinds.push("ghost");
  if (s.kind === "substitute" || s.standIn) kinds.push("vertretung");
  if (isSick(s)) kinds.push("sbSick");
  if (s.sickEntryOf) kinds.push("sickEntry");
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
  `kein Eintrag${u.noAccount ? " (noch kein Konto)" : ""}${
    u.by.length > 0 ? ` – erfasst von ${u.by.join(", ")}` : ""
  }`;

/** "vertreten von Anna Schmidt": a Vertretung they reported themselves. */
const standInText = (names: string[]) => `vertreten von ${names.join(", ")}`;

/**
 * What a screen reader and the tooltip say about a section, with the marks
 * its words don't name yet (", Minusstunden", or ", kein Eintrag – erfasst
 * von …" where someone else's entry fills the time) and its ghosts.
 */
export function sectionLabel(s: BlockSection, fills: Fill[] = []): string {
  const time = `${s.start}–${s.end}`;
  const overMissing =
    !isSick(s) && fills.some((f) => f.kind === "planMissing" && overlaps(f, s));
  const minus = `${overMissing ? badgeWords(["minus"]) : ""}${
    s.unrecorded ? `, ${unrecordedText(s.unrecorded)}` : ""
  }`;
  const more = [
    ...(s.standIn ? [`, ${standInText(s.standIn)}`] : []),
    ...s.ghosts.map((g) => `, ${ghostText(g)}`),
    ...(s.sickEntryOf
      ? [`, Eintrag trotz Krankmeldung: ${s.sickEntryOf.join(", ")}`]
      : []),
  ].join("");
  switch (s.kind) {
    case "assigned":
      return `Zuweisung ${s.name} ${time}${minus}${more}`;
    case "sick":
      return `Schulbegleiter krank: ${s.name} ${time}${more}`;
    case "substitute":
      return s.sick
        ? `Vertretung ${s.name} ${time}, krank${minus}${more}`
        : `Vertretung ${s.name} ${time}${minus}${more}`;
    case "open":
      return `${gapText(s)}${more}`;
  }
}

/**
 * The rail of a section: the block's fills within its time. Where its person
 * has no entry of their own while someone else's fills the time, its rail
 * says "no entry"; a sick person's is grey. Time without Zuweisung has a
 * rail only where someone recorded it.
 */
export function sectionFills(s: BlockSection, fills: Fill[]): Fill[] {
  const within = (x: Span): Span => ({
    start: x.start > s.start ? x.start : s.start,
    end: x.end < s.end ? x.end : s.end,
  });
  const missing = (s.unrecorded?.spans ?? []).map(within);
  const own = fills.filter((f) => overlaps(f, s));
  const cuts = [
    ...new Set([
      s.start,
      s.end,
      ...own.map(within).flatMap((f) => [f.start, f.end]),
      ...missing.flatMap((m) => [m.start, m.end]),
    ]),
  ].sort();
  const out: Fill[] = [];
  cuts.slice(1).forEach((end, i) => {
    const part = { start: cuts[i], end };
    const drawn = own.find((f) => overlaps(f, part))?.kind;
    const kind = missing.some((m) => overlaps(m, part))
      ? "planMissing"
      : isSick(s) && drawn !== "planEntry"
        ? "greyedOut"
        : drawn;
    if (!kind || kind === "planUnassigned") return;
    const last = out.at(-1);
    if (last?.kind === kind && last.end === part.start) last.end = end;
    else out.push({ ...part, kind });
  });
  return out;
}

/** A section's marks in words (see Notes): "− 0:45 ohne Eintrag". */
function sectionNotes(
  s: BlockSection,
  fills: Fill[],
  vertretungen: SerializedVertretung[],
): Note[] {
  const replaced = vertretungen.find(
    (v) => v.id === s.vertretungId,
  )?.replacedUserName;
  const words: Record<BadgeKind, string> = {
    minus: `${formatMinutes(minutesOf(sectionFills(s, fills), "planMissing"))} fehlt`,
    plus: "",
    unassigned: "ohne Zuweisung",
    ghost: `sonst ${s.ghosts.map((g) => shortName(g.name)).join(", ")}`,
    vertretung: s.standIn
      ? standInText(s.standIn.map(shortName))
      : replaced
        ? `vertritt ${shortName(replaced)}`
        : "Vertretung",
    sbSick: s.kind === "sick" && !s.standIn ? "krank, offen" : "krank",
    sickEntry: "Eintrag trotz Krankmeldung",
  };
  return sectionBadges(s, fills).map((kind) => ({ kind, text: words[kind] }));
}

/** "Lea H." for the narrow sections side by side. */
const shortName = (name: string) => {
  const parts = name.split(/\s+/).filter(Boolean);
  return parts.length > 1 ? `${parts[0]} ${parts.at(-1)![0]}.` : name;
};

/**
 * The name in a row of the phone's list (initials when its time is short);
 * time without Zuweisung has no name, only its marks.
 */
function SectionText({ section: s }: { section: BlockSection }) {
  if (s.kind === "open") return null;
  const short = toMin(s.end) - toMin(s.start) < SHORT_MINUTES;
  return (
    <span className="min-w-0 truncate font-medium">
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
  "outline-1 outline-dashed -outline-offset-2 outline-cal-plan/70";

/** A section's look, by kind: pale, dashed where nobody is assigned. */
function sectionClasses(s: BlockSection) {
  return cn(
    "hover:brightness-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
    s.kind === "open"
      ? OPEN_FRAME
      : s.kind === "sick" || s.sick
        ? GREYED_OUT_FRAME
        : PLAN_FRAME,
    s.ghosts.length > 0 && s.kind !== "open" && GHOST_OUTLINE,
  );
}

/**
 * One section inside a block of the desktop grid, placed by time within the
 * box (`boxStart`–`boxEnd`) and by its lane: name, time and its marks in
 * words, or the marks alone where it is too short or shares the width.
 */
export function BlockSectionButton({
  section,
  boxStart,
  boxEnd,
  fills = [],
  context,
  onPick,
}: {
  section: BlockSection;
  boxStart: string;
  boxEnd: string;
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
  const isOpen = section.kind === "open";
  const shared = section.lanes > 1;
  const minutes = toMin(section.end) - toMin(section.start);
  const notes = sectionNotes(section, fills, context.vertretungen);
  // Side by side there is room for the missing hours, not for words.
  const inWords =
    fitsNotes(section, marks, isOpen ? 0 : 40) &&
    (!shared || notes.every((n) => n.kind === "minus"));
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
        BLOCK_TEXT,
        "z-10",
        shared && "pl-3",
        // A short section: one line, close to its edges.
        minutes < 40 && "py-0",
        sectionClasses(section),
        placing?.classes,
      )}
      style={{
        // A clear line where one person's time ends and the next's begins.
        top: section.start === boxStart ? `${top}%` : `calc(${top}% + 1px)`,
        height:
          section.end === boxEnd ? `${height}%` : `calc(${height}% - 1px)`,
        left: `${(section.lane / section.lanes) * 100}%`,
        width:
          section.lane === section.lanes - 1
            ? `${100 / section.lanes}%`
            : `calc(${100 / section.lanes}% - 2px)`,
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
      <FillLayer
        start={section.start}
        end={section.end}
        fills={sectionFills(section, fills)}
      />
      {isOpen ? null : (
        <span className="flex w-full shrink-0 items-center gap-1">
          <span
            {...FIT_NAME}
            className={cn(
              "min-w-0 flex-1 truncate font-semibold",
              shared ? "text-xs" : "text-[13px]",
              minutes < 40 && "leading-4",
            )}
          >
            {minutes < SHORT_MINUTES
              ? initials(section.name)
              : shared
                ? shortName(section.name)
                : section.name}
          </span>
          {/* Beside the name, where the mark is never cut off. */}
          {!inWords ? (
            <SectionMarks
              section={section}
              fills={fills}
            />
          ) : null}
        </span>
      )}
      {isOpen ? null : (
        <span
          {...FIT_PART}
          className="shrink-0 whitespace-nowrap tabular-nums"
        >
          {shared ? `bis ${section.end}` : `${section.start}–${section.end}`}
        </span>
      )}
      {inWords ? (
        <Notes
          whole={shared}
          notes={
            shared
              ? notes.map((n) => ({ ...n, text: n.text.split(" ")[0] }))
              : notes
          }
        />
      ) : isOpen ? (
        <SectionMarks
          section={section}
          fills={fills}
          className="shrink-0"
        />
      ) : null}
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
        "relative flex w-full items-center justify-between gap-2 overflow-hidden rounded-md border py-2 pr-2 pl-4 text-left text-xs",
        sectionClasses(section),
        placing?.classes,
      )}
      onClick={onPick ? () => onPick(section) : undefined}
    >
      <FillLayer
        start={section.start}
        end={section.end}
        fills={sectionFills(section, fills)}
      />
      <span className="flex min-w-0 items-center gap-1.5">
        <SectionText section={section} />
        {/* What the lines below the rows say isn't marked here as well. */}
        <Badges
          kinds={sectionBadges(section, fills).filter(
            (k) => k !== "minus" && k !== "sickEntry",
          )}
        />
        {section.kind === "open" ? (
          <span className="font-medium text-cal-check-text">
            ohne Zuweisung
          </span>
        ) : null}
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
  // First what is there, then "Bearbeiten" (decided by the developer
  // 2026-12-25).
  const [editing, setEditing] = useState(false);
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
            // A long name goes to a second line, not out of the button.
            className="h-auto min-h-8 justify-start py-1.5 text-left whitespace-normal"
            title={ghostText(g)}
            onClick={() => setRestoring(g)}
          >
            <Undo2 />
            <span className="min-w-0 break-words">
              Wieder hinzufügen: {g.name} {g.start}–{g.end}
            </span>
          </Button>
        ))}
      </div>
    ) : null;
  if (section.kind === "substitute") {
    const vertretung = context.vertretungen.find(
      (v) => v.id === section.vertretungId,
    );
    if (!vertretung) return <Gone />;
    if (!editing) {
      return (
        <div className="flex flex-col gap-2">
          {entryDialog}
          <p className="text-xs">
            Vertritt{" "}
            <span className="font-medium">{vertretung.replacedUserName}</span>
          </p>
          <PersonEntries
            entries={entriesOf(section.userId)}
            onDelete={deleteEntry}
          />
          <EditButton onClick={() => setEditing(true)} />
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-2">
        <BackButton onClick={() => setEditing(false)} />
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
      </div>
    );
  }
  const form = (existing?: SerializedAssignment, initial?: Span) => (
    <AssignmentForm
      childId={context.childId}
      childName={context.childName}
      lessons={context.lessons}
      isoDate={context.isoDate}
      dayAssignments={context.assignments}
      weeklyAssignments={context.weeklyAssignments}
      schoolAssistantOptions={context.schoolAssistantOptions}
      editing={existing}
      initial={initial}
      onSaved={done}
      onCancel={onDone}
    />
  );
  if (section.kind === "open") {
    return (
      <div className="flex flex-col gap-2">
        <p className="flex items-center gap-1 text-xs font-medium text-cal-check-text">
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
  if (editing) {
    return (
      <div className="flex flex-col gap-2">
        <BackButton onClick={() => setEditing(false)} />
        {form(assignment)}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {entryDialog}
      {section.kind === "sick" ? (
        <p className="rounded-md border border-stone-500/50 bg-stone-400/30 px-2 py-1 text-xs text-stone-900 dark:text-stone-100">
          {section.name} ist krank gemeldet – niemand vertritt {section.start}–
          {section.end} Uhr.
        </p>
      ) : null}
      <PersonEntries
        entries={entries}
        onDelete={deleteEntry}
      />
      <div className="flex flex-wrap gap-2">
        {/* Straight from the person's time (decided 2026-12-24): only "Wer
            springt ein?" is left to ask. */}
        <Button
          type="button"
          size="sm"
          variant={section.kind === "sick" ? "default" : "outline"}
          onClick={() => setStandIn(true)}
        >
          <UserCheck />
          Vertretung eintragen
        </Button>
        <EditButton onClick={() => setEditing(true)} />
      </div>
      {ghostButtons}
    </div>
  );
}

/** The person's entries for the child that day, each with "Löschen". */
function PersonEntries({
  entries,
  onDelete,
}: {
  entries: EntryView[];
  onDelete: Parameters<typeof EntryList>[0]["onDelete"];
}) {
  if (entries.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        Kein Eintrag an diesem Tag.
      </p>
    );
  }
  return (
    <div>
      <div className="mb-1 text-xs text-muted-foreground">
        Einträge an diesem Tag
      </div>
      <EntryList
        entries={entries}
        onDelete={onDelete}
      />
    </div>
  );
}

function EditButton({ onClick }: { onClick: () => void }) {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="self-start"
      onClick={onClick}
    >
      <Pencil />
      Bearbeiten
    </Button>
  );
}

/** From the form back to what is there, without saving. */
function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      className="-ml-2 self-start text-muted-foreground"
      onClick={onClick}
    >
      <ChevronLeft />
      Zurück
    </Button>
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
