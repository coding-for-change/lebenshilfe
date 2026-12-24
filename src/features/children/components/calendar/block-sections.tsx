"use client";

import { useState } from "react";
import { ArrowLeftRight, Bed, Undo2 } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { toWindow } from "@/lib/assignments";
import { toMin, type Span } from "@/lib/calendar-fill";
import {
  EntryList,
  GHOST_FRAME,
  OutlinedMark,
  PARTLY_OUTSIDE,
  PartlyOutsideLines,
  VERTRETUNG_MARK,
} from "@/components/calendar/plan-boxes";
import { FIT_PART, useHideClipped } from "@/components/calendar/fit-content";
import { AddBackAssignmentPanel } from "./add-back-assignment";
import type { BlockSection, EntryView } from "../../child-day";
import type {
  SerializedAssignment,
  SerializedVertretung,
} from "../../serialize";
import { AssignmentForm, type FormLessons } from "./assignment-form";
import { VertretungForm } from "./day-quick-add";
import type { SchoolAssistantOption } from "./school-assistant-combobox";
import { useDeleteEntry } from "./use-delete-entry";

// The sections of a Stundenplan block in the child calendar (decided
// 2026-12-24): who is there when, each clickable. A Zuweisung opens
// "Zuweisung bearbeiten" (time, scope, "Entfernen") with the person's
// entries of the day and "Löschen"; a Vertretung its form; time without
// Zuweisung a new Zuweisung for that time; a ghost "Wieder hinzufügen",
// which adds back only the ghost's time.

/** What the forms of a day need. */
export type DayContext = {
  childId: string;
  childName: string;
  isoDate: string;
  lessons: FormLessons;
  assignments: SerializedAssignment[];
  weeklyAssignments: SerializedAssignment[];
  vertretungen: SerializedVertretung[];
  entries: EntryView[];
  schoolAssistantOptions: SchoolAssistantOption[];
  onChanged: () => void;
};

/** Sections shorter than this show initials; the name is in the tooltip. */
const SHORT_MINUTES = 30;

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join("")
    .slice(0, 3);

/** What a screen reader and the tooltip say about a section. */
export function sectionLabel(s: BlockSection): string {
  const time = `${s.start}–${s.end}`;
  const outside = s.partlyOutside.length > 0 ? `, ${PARTLY_OUTSIDE}` : "";
  switch (s.kind) {
    case "assigned":
      return `Zuweisung ${s.name} ${time}${outside}`;
    case "sick":
      return `Schulbegleiter krank: ${s.name} ${time}${outside}`;
    case "substitute":
      return s.sick
        ? `Vertretung ${s.name} ${time}, krank`
        : `Vertretung ${s.name} ${time}`;
    case "open":
      return `Ohne Zuweisung ${time}`;
    case "ghost":
      return `Wochenplan ${s.name} ${time}: wieder hinzufügen`;
  }
}

/** The text inside a section: name (or initials), and its mark. */
function SectionText({ section: s }: { section: BlockSection }) {
  const short = toMin(s.end) - toMin(s.start) < SHORT_MINUTES;
  if (s.kind === "open") {
    return (
      <span
        {...FIT_PART}
        className="flex min-w-0 items-center gap-1"
      >
        {/* The legend's mark: the red "!" is the block's Abweichung. */}
        <OutlinedMark />
        <span className="min-w-0 truncate rounded bg-background/85 px-0.5 font-medium">
          ohne Zuweisung
        </span>
      </span>
    );
  }
  const Icon =
    s.kind === "sick" || s.sick
      ? Bed
      : s.kind === "substitute"
        ? ArrowLeftRight
        : s.kind === "ghost"
          ? Undo2
          : null;
  // The pair hides only when the section is too low for a line; in a
  // narrow one the name is cut short ("Lea Hoff…"), its full form in the
  // tooltip and the label.
  return (
    <span
      {...FIT_PART}
      className="flex min-w-0 items-center gap-0.5"
    >
      {/* A Zuweisung partly outside the Stundenplan: nothing is cut
          without a mark (its words are in the label). */}
      {s.partlyOutside.length > 0 ? <OutlinedMark /> : null}
      {Icon ? (
        <Icon
          aria-hidden
          className="size-3 shrink-0"
        />
      ) : null}
      <span
        className={cn(
          "min-w-0 truncate rounded bg-background/85 px-0.5 font-medium",
          s.kind === "ghost" && "text-muted-foreground",
        )}
      >
        {short ? initials(s.name) : s.name}
      </span>
    </span>
  );
}

/** A section's look, by kind. */
function sectionClasses(s: BlockSection) {
  return cn(
    "flex items-start overflow-hidden text-left text-[10px] leading-tight hover:bg-sky-950/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
    s.kind === "substitute" && VERTRETUNG_MARK,
    s.kind === "ghost" && GHOST_FRAME,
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
  context,
}: {
  section: BlockSection;
  boxStart: string;
  boxEnd: string;
  headerSpace: number;
  context: DayContext;
}) {
  const [open, setOpen] = useState(false);
  const ref = useHideClipped<HTMLButtonElement>();
  const s0 = toMin(boxStart);
  const length = toMin(boxEnd) - s0;
  const top = ((toMin(section.start) - s0) / length) * 100;
  const height = ((toMin(section.end) - toMin(section.start)) / length) * 100;
  const label = sectionLabel(section);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <PopoverTrigger asChild>
        <button
          ref={ref}
          type="button"
          aria-label={label}
          title={label}
          className={cn(
            "absolute px-1",
            // A clear line where one person's time ends and the next's
            // begins; none on top of the block's own edge.
            section.start !== boxStart &&
              "border-t-2 border-background dark:border-background",
            sectionClasses(section),
          )}
          style={{
            top: `${top}%`,
            height: `${height}%`,
            left: `${(section.lane / section.lanes) * 100}%`,
            width: `${100 / section.lanes}%`,
            paddingTop: section.start === boxStart ? headerSpace : 2,
          }}
          // A click opens the section; no drag-to-create underneath.
          onPointerDown={(e) => e.stopPropagation()}
        >
          <SectionText section={section} />
        </button>
      </PopoverTrigger>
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
 * A section as a row of the phone's list: the same forms in a popover.
 */
export function BlockSectionRow({
  section,
  context,
}: {
  section: BlockSection;
  context: DayContext;
}) {
  const [open, setOpen] = useState(false);
  const label = sectionLabel(section);
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          className={cn(
            "flex w-full items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-xs",
            sectionClasses(section),
            section.kind === "open" && "border-red-500/40",
            (section.kind === "sick" || section.sick) &&
              "border-stone-500/50 bg-stone-400/30",
          )}
        >
          <SectionText section={section} />
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {section.start}–{section.end}
          </span>
        </button>
      </PopoverTrigger>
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

/** What a section opens. */
function SectionPanel({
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

  if (section.kind === "ghost") {
    return (
      <GhostPanel
        section={section}
        context={context}
        onDone={done}
      />
    );
  }
  if (section.kind === "substitute") {
    const vertretung = context.vertretungen.find(
      (v) => v.id === section.vertretungId,
    );
    if (!vertretung) return <Gone />;
    return (
      <VertretungForm
        vertretung={vertretung}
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
        <p className="text-xs font-medium text-red-700 dark:text-red-300">
          Ohne Zuweisung: {section.start}–{section.end} Uhr
        </p>
        {form(undefined, { start: section.start, end: section.end })}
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
          {section.end} Uhr. Eine Vertretung tragen Sie über „+“ im Tageskopf
          ein.
        </p>
      ) : null}
      <PartlyOutsideLines list={section.partlyOutside} />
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
  section,
  context,
  onDone,
}: {
  section: BlockSection;
  context: DayContext;
  onDone: () => void;
}) {
  const windowsOf = (list: SerializedAssignment[]) =>
    list.filter((a) => a.profileId === section.profileId).map(toWindow);
  return (
    <AddBackAssignmentPanel
      childId={context.childId}
      profileId={section.profileId!}
      isoDate={context.isoDate}
      name={section.name}
      time={{ start: section.start, end: section.end }}
      day={windowsOf(context.assignments)}
      weekly={windowsOf(context.weeklyAssignments)}
      lessons={context.lessons.day}
      onDone={onDone}
    />
  );
}
