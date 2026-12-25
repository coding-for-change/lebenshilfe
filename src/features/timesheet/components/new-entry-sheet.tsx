"use client";
import { runAction } from "@/lib/run-action";

import { useEffect, useMemo, useRef, useState } from "react";
import { match } from "ts-pattern";
import {
  ArrowRight,
  Baby,
  Briefcase,
  FileText,
  Info,
  Stethoscope,
  TriangleAlert,
  User,
  UserPlus,
} from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import { EventType, type Event } from "@/generated/prisma";
import type { DatedBlock } from "@/lib/schedule";
import { SignaturePadDialog } from "./signature-pad-dialog";
import {
  createEventAction,
  createIndirectEventByNameAction,
  createPoolWorkEventAction,
} from "../actions";
import { useOwnWeek, type OwnWeek } from "./use-own-week";
import { reportChildSickAction } from "@/features/children/actions";
import { createVertretungRequestAction } from "@/features/vertretung-requests/actions";
import {
  formatDuration,
  isValidIsoDate,
  isWeekend,
  parseIsoDate,
  timeToMinutes,
} from "@/lib/dates";
import { FUTURE_DATE_ERROR } from "@/lib/future-date";
import { INVALID_DATE_ERROR } from "@/lib/iso-date";
import type { ChildOption } from "./children-filter";
import { NAME_CHECKED_BY_ADMIN } from "../name-check";
import {
  childIdsForDate,
  childIdsForWeekOf,
  type AssignedChildIdsByDate,
} from "../weekday";
import {
  quarterHourHint,
  quarterHoursOfBlock,
  type QuarterHours,
} from "../quarter-hour";
import { cn, formatIsoDateUtc } from "@/lib/utils";
import { isChildNamed } from "@/lib/child-name";
import {
  holidayOn,
  holidayRefusal,
  schoolOffLabel,
} from "@/lib/school-holiday";
import type {
  ChildSchoolHolidayItem,
  PoolSchoolHolidayItem,
  VertretungDay,
} from "./timesheet-shell";
import { hasKnownTime } from "../vertretung-day";
import { SHORT_TEXT_MAX_LENGTH } from "@/lib/text-limits";
import type { OwnChildAnswer } from "@/lib/own-child-answer";
import { OwnChildQuestion, type OwnChildCandidate } from "./own-child-question";

type EventLike = Pick<
  Event,
  "id" | "type" | "date" | "childId" | "startTime" | "endTime"
> &
  Partial<Pick<Event, "deleted">>;
type WorkVariant = "OWN" | "VERTRETUNG" | "INDIRECT";
type TimeBlock = { startTime: string; endTime: string };

/**
 * Whether an entry takes the time of a planned Vertretung's block: its time
 * overlaps the block, as the server's check counts it (#478,
 * findOverlappingEntries). Touching ends don't overlap (an entry 10:00–11:00
 * leaves the blocks 08:00–10:00 and 11:00–13:00 open); an entry without times
 * takes the whole day. An entry that covers only part of a block takes all of
 * it: the server would refuse the block at that time anyway, and an entry
 * whose times differ a little from the plan (08:10–09:50 for 08:00–10:00) is
 * that block's entry.
 */
function entryTakesBlock(entry: EventLike, block: TimeBlock): boolean {
  if (!entry.startTime || !entry.endTime) return true;
  return (
    timeToMinutes(entry.startTime) < timeToMinutes(block.endTime) &&
    timeToMinutes(block.startTime) < timeToMinutes(entry.endTime)
  );
}

/**
 * The quarter hours of one block of a child's planned Vertretung (#465): by
 * the block's place among every block of that Vertretung on the date, also
 * those that already have an entry, as the export adds them once per day.
 */
function plannedBlockQuarterHours(
  substituteOn: VertretungDay[],
  date: string,
  child: Pick<
    VertretungDay,
    "childId" | "vorviertelstunde" | "nachviertelstunde"
  >,
  block: TimeBlock,
): QuarterHours {
  return quarterHoursOfBlock(
    { before: child.vorviertelstunde, after: child.nachviertelstunde },
    substituteOn
      .filter((v) => v.date === date && v.childId === child.childId)
      .filter(hasKnownTime),
    block,
  );
}

const NO_QUARTER_HOURS: QuarterHours = { before: false, after: false };

// Empty lists for every render, so the memos that depend on them stay put,
// and with them what the form adjusts while rendering (the Stundenplan seed).
const NO_HOLIDAYS: ChildSchoolHolidayItem[] = [];
const NO_POOL_HOLIDAYS: PoolSchoolHolidayItem[] = [];
const NO_VERTRETUNGEN: VertretungDay[] = [];
const NO_EVENTS: EventLike[] = [];

/**
 * The hint for a date that was today when the form opened, now that `todayIso`
 * (both YYYY-MM-DD) is a later day.
 */
function staleDateHint(date: string, todayIso: string): string {
  const days = Math.round(
    (parseIsoDate(todayIso).getTime() - parseIsoDate(date).getTime()) /
      86_400_000,
  );
  const when = days === 1 ? "ist gestern" : `liegt ${days} Tage zurück`;
  return `Inzwischen ist ein neuer Tag: Das Datum ${when}. Bitte prüfen.`;
}

/** The warning for work on a day the user is reported sick themselves. */
const OWN_SICK_DAY_WARNING =
  "Sie sind an diesem Tag krank gemeldet. Bitte prüfen Sie das Datum. Haben Sie trotzdem gearbeitet, können Sie den Eintrag speichern.";

/** The warning for an own sick report on a day the user has recorded work. */
function workOnSickDayWarning(work: EventLike[]): string {
  // The same time with several children is named once.
  const times = [
    ...new Set(
      work.flatMap((e) =>
        e.startTime && e.endTime ? [`${e.startTime}–${e.endTime}`] : [],
      ),
    ),
  ].sort();
  const named = times.length > 0 ? ` (${times.join(", ")} Uhr)` : "";
  return `Sie haben an diesem Tag schon Arbeit eingetragen${named}. Bitte prüfen Sie das Datum. Stimmt beides, können Sie die Krankmeldung speichern.`;
}

/** No children known (yet) for the date. */
const NOBODY: OwnWeek = {
  children: [],
  assignedChildIdsByDate: {},
  schedules: [],
  holidays: [],
};

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Today's Berlin date (YYYY-MM-DD); it moves on at midnight on a page left open. */
  todayIso: string;
  defaultDate: Date;
  /** The first and last day the page has loaded; none = every day. */
  loaded?: { from: string; until: string };
  assignedChildren: ChildOption[];
  assignedChildIdsByDate: AssignedChildIdsByDate;
  currentUserName: string;
  schedules: DatedBlock[];
  /** Vertretung days for the current user — listed in the Vertretung tab. */
  substituteOn?: VertretungDay[];
  /**
   * The user's own live entries. A planned Vertretung's block is offered only
   * while none of them for its child takes it (entryTakesBlock), so the list
   * must hold no one else's entries.
   */
  events?: EventLike[];
  /** Pool SB: only Direkt work + own sick, no child selection. */
  inPool?: boolean;
  /**
   * The holidays of the assigned children's schools. On such a day a child
   * gets no direct work (#424): the form shows the child as off.
   */
  childSchoolHolidays?: ChildSchoolHolidayItem[];
  /**
   * The holidays of the school of the pool (with `inPool`). On such a day
   * the form takes no pool work, as for a child (decided 2026-12-21).
   */
  poolSchoolHolidays?: PoolSchoolHolidayItem[];
};

/**
 * A child's name in the form: the text in the field, and the child the form
 * filled it in for on that date, if it did (a planned Vertretung tapped or
 * filled in, the day's child pre-filled for indirect service). Typing or
 * changing the name by hand clears the child.
 */
type ChildNameField = {
  text: string;
  picked: { childId: string; date: string } | null;
};
const NO_CHILD_NAME: ChildNameField = { text: "", picked: null };

export function NewEntrySheet({
  open,
  onOpenChange,
  todayIso,
  defaultDate,
  loaded,
  assignedChildren: loadedChildren,
  assignedChildIdsByDate: loadedChildIdsByDate,
  currentUserName,
  schedules: loadedSchedules,
  substituteOn = NO_VERTRETUNGEN,
  events = NO_EVENTS,
  inPool = false,
  childSchoolHolidays: loadedHolidays = NO_HOLIDAYS,
  poolSchoolHolidays = NO_POOL_HOLIDAYS,
}: Props) {
  const [type, setType] = useState<EventType>(EventType.WORK);
  const [workVariant, setWorkVariant] = useState<WorkVariant>("OWN");
  const [sickTarget, setSickTarget] = useState<"self" | "child" | null>(null);
  const [sickChildId, setSickChildId] = useState<string | null>(null);
  const [date, setDate] = useState<string>(formatIsoDateUtc(defaultDate));
  const [startTime, setStartTime] = useState("08:00");
  const [endTime, setEndTime] = useState("17:00");
  const [note, setNote] = useState("");
  // The child's name for a Vertretung and for indirect service, each with
  // the child the form filled it in for, if it did (ChildNameField).
  const [vertretungName, setVertretungName] =
    useState<ChildNameField>(NO_CHILD_NAME);
  const [indirectName, setIndirectName] =
    useState<ChildNameField>(NO_CHILD_NAME);
  const vertretungChildName = vertretungName.text;
  const indirectChildName = indirectName.text;
  // The planned Vertretung block that the fill-in or a quick-pick put into
  // the time fields, with its own quarter hours (#465). They count while the
  // date and the name are still the block's. A name typed by hand fills in
  // nothing: the form looks a name up only among the Vertretungen planned
  // for the user (decided 2026-12-23).
  const [plannedBlock, setPlannedBlock] = useState<{
    date: string;
    childName: string;
    quarterHours: QuarterHours;
  } | null>(null);
  // The day/child context we last auto-filled the Vertretung fields for, so the
  // fill happens once per context and never fights the SB's own edits.
  const [vertretungFilledKey, setVertretungFilledKey] = useState<string | null>(
    null,
  );
  // The times on "Vertretung" when the SB switched to another kind of work,
  // with the date and the name: coming back brings them back (chooseWorkVariant).
  const vertretungTimesRef = useRef<{
    date: string;
    name: string;
    startTime: string;
    endTime: string;
  } | null>(null);

  // For a date outside what the page loaded, the children of its week come
  // from the server. Until they are there, and when that fails, the form says
  // so instead of claiming that nobody is assigned.
  const isLoadedDate =
    !loaded ||
    !isValidIsoDate(date) ||
    (date >= loaded.from && date <= loaded.until);
  const fetchedWeek = useOwnWeek(
    open && !inPool && !isLoadedDate ? date : null,
  );
  const own = isLoadedDate ? null : (fetchedWeek ?? NOBODY);
  const assignedChildren = own?.children ?? loadedChildren;
  const assignedChildIdsByDate =
    own?.assignedChildIdsByDate ?? loadedChildIdsByDate;
  const schedules = own?.schedules ?? loadedSchedules;
  const childSchoolHolidays = own?.holidays ?? loadedHolidays;
  const nobodyAssigned =
    isLoadedDate || fetchedWeek
      ? "An diesem Tag ist Ihnen kein Kind zugewiesen."
      : fetchedWeek === null
        ? "Die Kinder dieses Tages konnten nicht geladen werden. Bitte wählen Sie das Datum noch einmal."
        : "Kinder dieses Tages werden geladen…";

  // The SB's live work and indirect entries on this date, by child: the
  // entries that take a planned Vertretung's blocks (entryTakesBlock). The
  // same entries the server checks for an overlap; a withdrawn one doesn't
  // count.
  const dayEntriesByChild = useMemo(() => {
    const out = new Map<string, EventLike[]>();
    for (const e of events) {
      if (e.deleted || !e.childId) continue;
      if (e.type !== "WORK" && e.type !== "INDIRECT") continue;
      if (formatIsoDateUtc(e.date) !== date) continue;
      out.set(e.childId, [...(out.get(e.childId) ?? []), e]);
    }
    return out;
  }, [events, date]);

  // Regular weekday-based assignments (Vertretungen live on the Vertretung tab now)
  const dayAssignedChildren = useMemo(() => {
    const regularIds = new Set(
      childIdsForDate(assignedChildIdsByDate, parseIsoDate(date)),
    );
    if (regularIds.size === 0) return [] as ChildOption[];
    return assignedChildren.filter((c) => regularIds.has(c.id));
  }, [date, assignedChildIdsByDate, assignedChildren]);

  // The day's children whose school is off on the date (a public or school
  // holiday of its plan), with the holiday's name. They get no direct work
  // that day (#424), so the form shows them as off and lets nobody pick
  // them; the server refuses such an entry too.
  const schoolOffByChild = useMemo(() => {
    const out = new Map<string, string | null>();
    for (const c of dayAssignedChildren) {
      const holiday = holidayOn(
        childSchoolHolidays.filter((h) => h.childId === c.id),
        date,
      );
      if (holiday) out.set(c.id, holiday.name);
    }
    return out;
  }, [dayAssignedChildren, childSchoolHolidays, date]);

  const workableChildren = useMemo(
    () => dayAssignedChildren.filter((c) => !schoolOffByChild.has(c.id)),
    [dayAssignedChildren, schoolOffByChild],
  );

  // The refusal for pool work on the date when the pool's school is off, as
  // for a child's (decided 2026-12-21); the server refuses such an entry too.
  const poolSchoolOff = useMemo(() => {
    if (!inPool) return null;
    const holiday = holidayOn(poolSchoolHolidays, date);
    return holiday ? holidayRefusal(date, holiday.name) : null;
  }, [inPool, poolSchoolHolidays, date]);

  // The day's planned Vertretungen, grouped by child, with the blocks that
  // have no entry yet. A Vertretung with several blocks is recorded as one
  // entry per block (#469), so each block is offered until an entry takes it,
  // and a Vertretung whose blocks all have one is no longer offered.
  const availableVertretungen = useMemo(() => {
    const blocks = substituteOn.filter(
      (v) =>
        v.date === date &&
        !(dayEntriesByChild.get(v.childId) ?? []).some((e) =>
          // One without a known time is recorded with any entry.
          hasKnownTime(v) ? entryTakesBlock(e, v) : true,
        ),
    );
    const map = new Map<
      string,
      {
        childId: string;
        childName: string;
        vorviertelstunde: boolean;
        nachviertelstunde: boolean;
        timeBlocks: TimeBlock[];
      }
    >();
    for (const v of blocks) {
      if (!map.has(v.childId)) {
        map.set(v.childId, {
          childId: v.childId,
          childName: v.childName,
          vorviertelstunde: v.vorviertelstunde,
          nachviertelstunde: v.nachviertelstunde,
          timeBlocks: [],
        });
      }
      if (hasKnownTime(v)) {
        map
          .get(v.childId)!
          .timeBlocks.push({ startTime: v.startTime, endTime: v.endTime });
      }
    }
    for (const entry of map.values()) {
      entry.timeBlocks.sort((a, b) => a.startTime.localeCompare(b.startTime));
    }
    return Array.from(map.values());
  }, [substituteOn, date, dayEntriesByChild]);

  // The children the user sees anyway on the date: those of their
  // Zuweisungen in the week of the date (on any weekday of it) and those
  // with a Vertretung for them that day (planned, or reported by themselves
  // and checked), the children the server counts too. A typed name of one
  // of them gets the question "Meinen Sie …?" before anything is saved
  // (decided 2026-12-24). The page holds nothing about any other child, so
  // the question never depends on whether another child has the name.
  const dayKnownChildren = useMemo(() => {
    const planned = new Set(
      substituteOn.filter((v) => v.date === date).map((v) => v.childId),
    );
    const assigned = new Set(
      childIdsForWeekOf(assignedChildIdsByDate, parseIsoDate(date)),
    );
    return assignedChildren
      .filter((c) => planned.has(c.id) || assigned.has(c.id))
      .map((child) => ({ child, assigned: assigned.has(child.id) }));
  }, [substituteOn, assignedChildIdsByDate, assignedChildren, date]);

  // The name typed for a Vertretung or for indirect service, and the
  // children of the date it names, with their times that day as the day
  // view shows them: the Stundenplan of a child of a Zuweisung, the blocks
  // of a planned Vertretung.
  const typedField =
    type !== EventType.WORK
      ? null
      : workVariant === "VERTRETUNG"
        ? vertretungName
        : workVariant === "INDIRECT"
          ? indirectName
          : null;
  const typedName = typedField?.text ?? "";
  const namedOwnChildren = useMemo<OwnChildCandidate[]>(() => {
    if (typedName.trim().length < 2) return [];
    const timesOf = (blocks: TimeBlock[]) =>
      blocks.length === 0
        ? null
        : [...blocks]
            .sort((a, b) => a.startTime.localeCompare(b.startTime))
            .map((b) => `${b.startTime}–${b.endTime}`)
            .join(", ");
    return dayKnownChildren
      .filter(({ child }) => isChildNamed(child, typedName))
      .map(({ child, assigned }) => ({
        id: child.id,
        name: `${child.firstName} ${child.lastName}`,
        relation: assigned ? ("assigned" as const) : ("planned" as const),
        times: timesOf(
          assigned
            ? schedules.filter((s) => s.childId === child.id && s.date === date)
            : substituteOn
                .filter((v) => v.date === date && v.childId === child.id)
                .filter(hasKnownTime),
        ),
      }));
  }, [typedName, dayKnownChildren, date, schedules, substituteOn]);

  // A child the form filled in itself (a planned Vertretung tapped or filled
  // in, the day's child pre-filled for indirect service) is the answer: the
  // user picked it from their own list, so the form doesn't ask (decided
  // 2026-12-24). It counts on its date while the name still names it; a
  // name changed by hand is asked about as any typed name.
  const picked = typedField?.picked ?? null;
  const pickedAnswer = useMemo<OwnChildAnswer | null>(
    () =>
      picked &&
      picked.date === date &&
      namedOwnChildren.some((c) => c.id === picked.childId)
        ? { answer: "yes", childId: picked.childId }
        : null,
    [picked, date, namedOwnChildren],
  );
  const askOwnChild = namedOwnChildren.length > 0 && pickedAnswer === null;

  // The user's answer, for the question it was given to: the same kind of
  // work, date and children. Any other question starts unanswered.
  const [ownAnswer, setOwnAnswer] = useState<{
    key: string;
    answer: OwnChildAnswer;
  } | null>(null);
  const questionKey =
    namedOwnChildren.length > 0
      ? `${workVariant}|${date}|${namedOwnChildren.map((c) => c.id).join(",")}`
      : null;
  const currentAnswer =
    pickedAnswer ??
    (questionKey !== null && ownAnswer?.key === questionKey
      ? ownAnswer.answer
      : null);
  const answerOwnChild = (answer: OwnChildAnswer) => {
    if (questionKey !== null) setOwnAnswer({ key: questionKey, answer });
  };
  // A name of one of those children is saved only with an answer.
  const ownChildUnanswered =
    namedOwnChildren.length > 0 && currentAnswer === null;

  // The refusal for a Vertretung for a child the user sees anyway, when the
  // child's school is off (#424): saving it would be refused, so the form
  // says so first. The child is the one the user confirmed, or, before they
  // answer, the only child the name names. Only these children count, as on
  // the server; any other name, and "Nein, ein anderes Kind", goes to the
  // admin, whose decision checks the day (decided 2026-12-23).
  const vertretungSchoolOff = useMemo(() => {
    if (workVariant !== "VERTRETUNG" || currentAnswer?.answer === "no") {
      return null;
    }
    const childId =
      currentAnswer?.childId ??
      (namedOwnChildren.length === 1 ? namedOwnChildren[0].id : null);
    if (!childId) return null;
    const holiday = holidayOn(
      childSchoolHolidays.filter((h) => h.childId === childId),
      date,
    );
    return holiday ? holidayRefusal(date, holiday.name) : null;
  }, [workVariant, currentAnswer, namedOwnChildren, childSchoolHolidays, date]);

  const [childIds, setChildIds] = useState<string[]>(
    dayAssignedChildren.length === 1 && workableChildren.length === 1
      ? [workableChildren[0].id]
      : [],
  );
  const [sigOpen, setSigOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // The Berlin date when the form opened. On a page left open overnight
  // `todayIso` moves on, but the form keeps its date so nothing typed is lost.
  // While that date is still the day the form opened on, a hint at the field
  // says it is no longer today. Another day the user picked gets no hint.
  const [openedOn, setOpenedOn] = useState(todayIso);
  // Whether the user changed a field since the form opened (the form's change
  // events). What the form fills in itself doesn't count.
  const [edited, setEdited] = useState(false);
  // Each opening starts afresh, on `defaultDate`, and so does a new
  // `defaultDate` while the form is open. Adjusted while rendering, when
  // `open` or `defaultDate` changes (React's pattern for adjusting state when
  // a prop changes), so the fill-ins below, which also run while rendering,
  // see the fresh form; clearing `vertretungFilledKey` here lets the
  // Vertretung fill-in run again. Start/End are owned by the Stundenplan seed
  // below and the child selection by the day's children, not reset here; the
  // Vertretung times kept for a switch back (`vertretungTimesRef`) are reset
  // in an effect below, as rendering must not write refs.
  const [openedWith, setOpenedWith] = useState({ open, defaultDate });
  if (openedWith.open !== open || openedWith.defaultDate !== defaultDate) {
    setOpenedWith({ open, defaultDate });
    if (open && !openedWith.open) setOpenedOn(todayIso);
    if (open) {
      setEdited(false);
      setDate(formatIsoDateUtc(defaultDate));
      setType(EventType.WORK);
      setWorkVariant("OWN");
      setSickTarget(null);
      setSickChildId(null);
      setNote("");
      setVertretungName(NO_CHILD_NAME);
      setIndirectName(NO_CHILD_NAME);
      setVertretungFilledKey(null);
      setPlannedBlock(null);
    }
  }
  const dateHint =
    date === openedOn && todayIso > openedOn
      ? staleDateHint(date, todayIso)
      : null;

  // Each opening starts afresh (above), so closing the form loses what was
  // entered. While there is something, a tap outside the sheet doesn't close
  // it, also on iPhones, where such a tap closes it since Radix Dialog 1.3
  // (#619). The close button, "Abbrechen" and Escape still close it.
  const hasInput = edited || type !== EventType.WORK || workVariant !== "OWN";

  // Whenever the day's assigned children change (open, date change, or
  // the underlying data updates), preselect the only one if applicable
  // and otherwise clear any selections that are no longer valid for the day.
  // A child whose school is off that day is never selected. Adjusted while
  // rendering, when the day's children change.
  const [childrenChecked, setChildrenChecked] = useState({
    dayAssignedChildren,
    workableChildren,
  });
  if (
    childrenChecked.dayAssignedChildren !== dayAssignedChildren ||
    childrenChecked.workableChildren !== workableChildren
  ) {
    setChildrenChecked({ dayAssignedChildren, workableChildren });
    setChildIds((prev) => {
      const allowed = new Set(workableChildren.map((c) => c.id));
      const filtered = prev.filter((id) => allowed.has(id));
      if (
        filtered.length === 0 &&
        dayAssignedChildren.length === 1 &&
        workableChildren.length === 1
      ) {
        return [workableChildren[0].id];
      }
      // The same selection keeps its state.
      return filtered.length === prev.length ? prev : filtered;
    });
  }

  // The Vertretung times kept for a switch back start afresh with the form
  // (see `openedWith` above). A ref, so reset in an effect rather than while
  // rendering; only chooseWorkVariant reads it, on a later tap.
  useEffect(() => {
    if (!open) return;
    vertretungTimesRef.current = null;
  }, [open, defaultDate]);

  // For an indirect service, pre-fill the free-text name with the day's
  // assigned child so the SB usually only has to confirm it. Only a value we
  // auto-filled ourselves is replaced — a name the user typed stays untouched.
  // The pre-filled child counts as picked: no question (decided 2026-12-24).
  // Adjusted while rendering, when the form opens, the kind of entry, the
  // date or the day's children change.
  const indirectPrefill = {
    open,
    type,
    workVariant,
    date,
    dayAssignedChildren,
  };
  const [indirectPrefilledFor, setIndirectPrefilledFor] = useState<
    typeof indirectPrefill | null
  >(null);
  if (
    indirectPrefilledFor === null ||
    indirectPrefilledFor.open !== open ||
    indirectPrefilledFor.type !== type ||
    indirectPrefilledFor.workVariant !== workVariant ||
    indirectPrefilledFor.date !== date ||
    indirectPrefilledFor.dayAssignedChildren !== dayAssignedChildren
  ) {
    setIndirectPrefilledFor(indirectPrefill);
    if (open && type === EventType.WORK && workVariant === "INDIRECT") {
      const child =
        dayAssignedChildren.length === 1 ? dayAssignedChildren[0] : null;
      setIndirectName((prev) => {
        if (prev.text !== "" && prev.picked === null) return prev;
        return child
          ? {
              text: `${child.firstName} ${child.lastName}`,
              picked: { childId: child.id, date },
            }
          : NO_CHILD_NAME;
      });
    }
  }

  // When the admin (or a prior submission) has set up exactly one Vertretung for
  // the day, pre-fill its name, the times of its first block without an entry
  // and that block's quarter hours so the SB usually only has to confirm —
  // mirroring the indirect prefill and the Vertretung quick-picks.
  // Filling once per (date, child) context means we never fight an edit the SB
  // makes afterwards. A name the SB typed stays, with their times, as for the
  // indirect prefill: the planned Vertretung is still offered below, and the
  // typed name is asked about like any typed name (decided 2026-12-24).
  // Adjusted while rendering, once the opening's fresh start (`openedWith`)
  // has applied, when the day's only planned Vertretung changes. One whose
  // time is not known (all of the replaced person's time, on a day without
  // their Stundenplan) fills in only the name.
  const onlyPlanned =
    availableVertretungen.length === 1 ? availableVertretungen[0] : null;
  const onlyPlannedBlock = onlyPlanned?.timeBlocks[0] ?? null;
  const vertretungFillKey =
    open &&
    // Not before the opening reset above has applied: until then the form
    // still holds the last opening's kind, date and name.
    openedWith.open === open &&
    openedWith.defaultDate === defaultDate &&
    type === EventType.WORK &&
    workVariant === "VERTRETUNG" &&
    onlyPlanned
      ? `${date}·${onlyPlanned.childId}`
      : null;
  if (
    vertretungFillKey !== null &&
    vertretungFillKey !== vertretungFilledKey &&
    onlyPlanned
  ) {
    setVertretungFilledKey(vertretungFillKey);
    if (vertretungName.text.trim() === "" || vertretungName.picked !== null) {
      setVertretungName({
        text: onlyPlanned.childName,
        picked: { childId: onlyPlanned.childId, date },
      });
      // Its time is not known: only the name is filled in.
      if (onlyPlannedBlock) {
        setStartTime(onlyPlannedBlock.startTime);
        setEndTime(onlyPlannedBlock.endTime);
        setPlannedBlock({
          date,
          childName: onlyPlanned.childName,
          quarterHours: plannedBlockQuarterHours(
            substituteOn,
            date,
            onlyPlanned,
            onlyPlannedBlock,
          ),
        });
      }
    }
  }

  const duration = useMemo(() => {
    if (!startTime || !endTime) return null;
    if (timeToMinutes(endTime) <= timeToMinutes(startTime)) return null;
    return formatDuration(startTime, endTime);
  }, [startTime, endTime]);

  const dateIsWeekend = isWeekend(parseIsoDate(date));

  // Work is recorded once it has happened, but a Krankmeldung (own or a
  // child's) is announced ahead. Any other entry for a future day is refused
  // when it is saved; the date itself is never changed behind the user's
  // back, so it always shows the day picked in the main view. "Today" is the
  // page's today (`todayIso`), as for the field's `max`: the later of the
  // server's and the device's Berlin date, so a device clock that is behind
  // does not make today a future day. At midnight the check moves on with it.
  const allowFutureDate = type === EventType.SICK;
  // A cleared or half-typed date leaves the field's value empty. The form has
  // `noValidate`, so the browser no longer stops it: the form does, before
  // the signature, instead of the server after it.
  const dateInvalid = !isValidIsoDate(date);
  const futureDateBlocked = !allowFutureDate && !dateInvalid && date > todayIso;

  // Work and an own sick report on the same day: one of the two is wrong, so
  // the form says so before the user signs, whichever comes second. It only
  // warns, both can be saved (decided 2026-12-25). It knows the days the page
  // has loaded.
  const ownDayEntries = events.filter(
    (e) => !e.deleted && formatIsoDateUtc(e.date) === date,
  );
  const sickOrWorkWarning = match({ type, sickTarget })
    .with({ type: EventType.WORK }, () =>
      !futureDateBlocked && ownDayEntries.some((e) => e.type === "SICK")
        ? OWN_SICK_DAY_WARNING
        : null,
    )
    .with({ type: EventType.SICK, sickTarget: "self" }, () => {
      const work = ownDayEntries.filter((e) => e.type !== "SICK");
      return work.length > 0 ? workOnSickDayWarning(work) : null;
    })
    .otherwise(() => null);

  const canProceed = useMemo(() => {
    if (type === EventType.SICK) {
      // A child sick report submits via its own button, not the form.
      if (sickTarget === "child") return false;
      return sickTarget === "self";
    }
    if (workVariant === "VERTRETUNG") {
      return (
        vertretungChildName.trim().length >= 2 &&
        !ownChildUnanswered &&
        !vertretungSchoolOff &&
        Boolean(duration)
      );
    }
    if (workVariant === "OWN") {
      if (dateIsWeekend) return false;
      if (inPool) return !poolSchoolOff && Boolean(duration);
      return (
        childIds.some((id) => !schoolOffByChild.has(id)) && Boolean(duration)
      );
    }
    // INDIRECT
    return (
      indirectChildName.trim().length >= 2 &&
      !ownChildUnanswered &&
      note.trim().length >= 1 &&
      Boolean(duration)
    );
  }, [
    type,
    sickTarget,
    workVariant,
    vertretungChildName,
    ownChildUnanswered,
    vertretungSchoolOff,
    dateIsWeekend,
    childIds,
    schoolOffByChild,
    duration,
    indirectChildName,
    note,
    inPool,
    poolSchoolOff,
  ]);

  // Start and End are shared by every kind of work, and "Direkt" fills in its
  // own times. Leaving "Vertretung" keeps its times; coming back on the same
  // day, with a name entered, brings them back (a filled-in or picked block,
  // or typed times). Otherwise the child's name came back with Direkt's times
  // (08:00–17:00 without a Stundenplan): the fill-in runs only once per day
  // and child.
  const chooseWorkVariant = (next: WorkVariant) => {
    if (workVariant === "VERTRETUNG") {
      vertretungTimesRef.current = {
        date,
        name: vertretungChildName,
        startTime,
        endTime,
      };
    } else if (next === "VERTRETUNG") {
      const kept = vertretungTimesRef.current;
      if (
        kept &&
        kept.date === date &&
        kept.name === vertretungChildName &&
        kept.name.trim().length >= 2
      ) {
        setStartTime(kept.startTime);
        setEndTime(kept.endTime);
      }
    }
    setWorkVariant(next);
  };

  const toggleChild = (id: string) => {
    setChildIds((cur) =>
      cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id],
    );
  };

  const childFlags = useMemo(
    () =>
      new Map(
        assignedChildren.map((c) => [
          c.id,
          { before: c.vorviertelstunde, after: c.nachviertelstunde },
        ]),
      ),
    [assignedChildren],
  );

  // Prefill a single schedule block: the first (by start) for which no entry
  // exists yet. So a split day (e.g. 08:00–11:00 + 13:00–18:00) prefills the
  // morning block first, then the afternoon block once the morning is entered.
  // ±15 mirrors the export — before only when the block is the child's earliest
  // of the day, after only when it is the latest.
  const dayScheduleTimes = useMemo<{
    start: string;
    end: string;
    before: boolean;
    after: boolean;
  } | null>(() => {
    const relevantChildIds =
      childIds.length > 0 ? childIds : dayAssignedChildren.map((c) => c.id);
    const daySchedules = schedules
      .filter((s) => s.date === date && relevantChildIds.includes(s.childId))
      .sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
    if (daySchedules.length === 0) return null;

    const dayWorkEvents = events.filter(
      (e) =>
        e.type === "WORK" &&
        e.childId &&
        e.startTime &&
        e.endTime &&
        formatIsoDateUtc(e.date) === date,
    );
    const isCovered = (s: DatedBlock) =>
      dayWorkEvents.some(
        (e) =>
          e.childId === s.childId &&
          timeToMinutes(e.startTime!) < timeToMinutes(s.endTime) &&
          timeToMinutes(s.startTime) < timeToMinutes(e.endTime!),
      );

    const chosen = daySchedules.find((s) => !isCovered(s)) ?? daySchedules[0];

    // By the block's place among the child's blocks of the day (the export
    // widens only the earliest start and the latest end, once per day).
    return {
      start: chosen.startTime,
      end: chosen.endTime,
      ...quarterHoursOfBlock(
        childFlags.get(chosen.childId) ?? NO_QUARTER_HOURS,
        daySchedules.filter((s) => s.childId === chosen.childId),
        chosen,
      ),
    };
  }, [date, schedules, dayAssignedChildren, childIds, childFlags, events]);

  // Display-only billed span for the time inputs — the saved Start/End stay raw.
  const quarterHint = useMemo(() => {
    const flags = match(workVariant)
      .with("OWN", () =>
        dayScheduleTimes
          ? { before: dayScheduleTimes.before, after: dayScheduleTimes.after }
          : null,
      )
      .with("VERTRETUNG", () =>
        plannedBlock?.date === date &&
        plannedBlock.childName === vertretungChildName
          ? plannedBlock.quarterHours
          : null,
      )
      .otherwise(() => null);
    if (!flags || !startTime || !endTime) return null;
    const hint = quarterHourHint(flags.before, flags.after, startTime, endTime);
    return hint && { ...flags, ...hint };
  }, [
    workVariant,
    dayScheduleTimes,
    plannedBlock,
    date,
    vertretungChildName,
    startTime,
    endTime,
  ]);

  // Seed raw Start/End from the Stundenplan on "Direkt", whenever the form
  // opens, the kind of entry changes or the day's block changes. Depends on
  // `open` so reopening the same day re-applies the schedule instead of
  // keeping the previous fallback. Adjusted while rendering, when one of these
  // changes, and on the first render (`null`). The block counts by its times,
  // not as an object: when the page loads its data again (AutoRefresh, every
  // minute and on coming back), the same block arrives as a new object, and
  // the times the user typed stay.
  const scheduleSeed = {
    open,
    type,
    workVariant,
    start: dayScheduleTimes?.start,
    end: dayScheduleTimes?.end,
  };
  const [seededFor, setSeededFor] = useState<typeof scheduleSeed | null>(null);
  if (
    seededFor === null ||
    seededFor.open !== open ||
    seededFor.type !== type ||
    seededFor.workVariant !== workVariant ||
    seededFor.start !== scheduleSeed.start ||
    seededFor.end !== scheduleSeed.end
  ) {
    setSeededFor(scheduleSeed);
    if (open && type === EventType.WORK && workVariant === "OWN") {
      setStartTime(dayScheduleTimes?.start ?? "08:00");
      setEndTime(dayScheduleTimes?.end ?? "17:00");
    }
  }

  // The answer to the question about a child of the user's own, sent with
  // the entry; nothing for any other name.
  const ownChildAnswer = currentAnswer ? { ownChildAnswer: currentAnswer } : {};

  const submitWithSignature = async (pngBase64: string) => {
    setSubmitting(true);
    try {
      if (type === EventType.WORK && workVariant === "VERTRETUNG") {
        const result = await runAction(
          createVertretungRequestAction({
            childNameText: vertretungChildName.trim(),
            date,
            startTime,
            endTime,
            signaturePngBase64: pngBase64,
            ...ownChildAnswer,
          }),
        );
        toast.success(
          result.status === "CREATED"
            ? "Vertretung gespeichert."
            : `${NAME_CHECKED_BY_ADMIN}.`,
        );
      } else if (type === EventType.SICK) {
        await runAction(
          createEventAction({
            type: EventType.SICK,
            date,
            childIds: [],
            note: note.trim() || undefined,
            signaturePngBase64: pngBase64,
          }),
        );
        toast.success("Krankheit gespeichert");
      } else if (workVariant === "OWN" && inPool) {
        await runAction(
          createPoolWorkEventAction({
            date,
            startTime,
            endTime,
            note: note.trim() || undefined,
            signaturePngBase64: pngBase64,
          }),
        );
        toast.success("Eintrag gespeichert");
      } else if (workVariant === "OWN") {
        await runAction(
          createEventAction({
            type: EventType.WORK,
            date,
            childIds: childIds.filter((id) => !schoolOffByChild.has(id)),
            startTime,
            endTime,
            note: note.trim() || undefined,
            signaturePngBase64: pngBase64,
          }),
        );
        toast.success(
          `Eintrag gespeichert (${childIds.length} Kind${
            childIds.length === 1 ? "" : "er"
          })`,
        );
      } else {
        const result = await runAction(
          createIndirectEventByNameAction({
            childNameText: indirectChildName.trim(),
            date,
            startTime,
            endTime,
            note: note.trim(),
            signaturePngBase64: pngBase64,
            ...ownChildAnswer,
          }),
        );
        toast.success(
          result.status === "CREATED"
            ? "Indirekte Leistung gespeichert"
            : `${NAME_CHECKED_BY_ADMIN}.`,
        );
      }
      setSigOpen(false);
      onOpenChange(false);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Speichern fehlgeschlagen.");
    } finally {
      setSubmitting(false);
    }
  };

  const signerSubtitle =
    type === EventType.WORK && workVariant === "VERTRETUNG"
      ? `${date} · Vertretung · ${startTime}–${endTime}${
          duration ? ` · ${duration}` : ""
        }`
      : type === EventType.SICK
        ? `${date} · Krank · ganztägig`
        : `${date} · ${startTime}–${endTime}${duration ? ` · ${duration}` : ""}`;

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={onOpenChange}
      >
        <SheetContent
          side="bottom"
          className="max-h-[92dvh] overflow-x-hidden overflow-y-auto rounded-t-2xl sm:inset-y-0 sm:my-auto sm:h-fit sm:mx-auto sm:max-h-[85dvh] sm:max-w-lg sm:rounded-2xl"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            if (hasInput) e.preventDefault();
          }}
        >
          <SheetHeader>
            <SheetTitle>Neuer Eintrag</SheetTitle>
            <SheetDescription>
              Ein Eintrag wird nach der Unterschrift gespeichert.
            </SheetDescription>
          </SheetHeader>

          <form
            // The date's `max` only limits the picker; a future or
            // incomplete date is refused with our own message instead of the
            // browser's.
            noValidate
            onChange={() => setEdited(true)}
            onSubmit={(e) => {
              e.preventDefault();
              if (!canProceed || submitting) return;
              if (dateInvalid) {
                toast.error(INVALID_DATE_ERROR);
                return;
              }
              if (futureDateBlocked) {
                toast.error(FUTURE_DATE_ERROR);
                return;
              }
              setSigOpen(true);
            }}
            className="min-w-0 overflow-x-hidden px-4 pb-6 space-y-4"
          >
            <div className="space-y-1.5">
              <Label htmlFor="date">Datum</Label>
              <Input
                id="date"
                type="date"
                value={date}
                max={allowFutureDate ? undefined : todayIso}
                aria-invalid={dateInvalid || futureDateBlocked || undefined}
                aria-describedby={
                  dateInvalid
                    ? "date-invalid"
                    : futureDateBlocked
                      ? "date-future"
                      : cn(
                          dateHint && "date-hint",
                          sickOrWorkWarning && "date-sick",
                        ) || undefined
                }
                onChange={(e) => setDate(e.target.value)}
              />
              {dateInvalid && (
                <p
                  id="date-invalid"
                  className="text-xs text-muted-foreground"
                >
                  {INVALID_DATE_ERROR}
                </p>
              )}
              {futureDateBlocked && (
                <p
                  id="date-future"
                  className="text-xs text-muted-foreground"
                >
                  {FUTURE_DATE_ERROR}
                </p>
              )}
              {dateHint && (
                <p
                  id="date-hint"
                  className="flex items-start gap-1.5 rounded-lg border border-amber-400/50 bg-amber-50/50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200"
                >
                  <TriangleAlert
                    aria-hidden
                    className="mt-0.5 size-4 shrink-0"
                  />
                  <span>{dateHint}</span>
                </p>
              )}
              {sickOrWorkWarning && (
                <p
                  id="date-sick"
                  role="status"
                  className="flex items-start gap-1.5 rounded-lg border border-amber-400/50 bg-amber-50/50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200"
                >
                  <TriangleAlert
                    aria-hidden
                    className="mt-0.5 size-4 shrink-0"
                  />
                  <span>{sickOrWorkWarning}</span>
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                variant={type === EventType.WORK ? "default" : "outline"}
                onClick={() => {
                  setType(EventType.WORK);
                  setSickTarget(null);
                  setSickChildId(null);
                }}
                className="h-12"
              >
                <Briefcase className="size-4" /> Arbeit
              </Button>
              <Button
                type="button"
                variant={type === EventType.SICK ? "default" : "outline"}
                onClick={() => {
                  setType(EventType.SICK);
                  setSickTarget(null);
                  setSickChildId(null);
                }}
                className={cn(
                  "h-12",
                  type === EventType.SICK &&
                    "bg-rose-600 hover:bg-rose-700 text-white",
                )}
              >
                <Stethoscope className="size-4" /> Krank
              </Button>
            </div>

            {type === EventType.SICK && (
              <>
                {sickTarget === null && (
                  <div className="space-y-2">
                    <p className="text-sm font-medium">Wer ist krank?</p>
                    <div className="grid gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        className="h-12 justify-start gap-3"
                        onClick={() => setSickTarget("self")}
                      >
                        <div className="grid place-items-center size-8 rounded-full bg-rose-500/10 text-rose-600">
                          <User className="size-4" />
                        </div>
                        <span>Ich (eigene Krankmeldung)</span>
                      </Button>
                      {dayAssignedChildren.map((c) => (
                        <Button
                          key={c.id}
                          type="button"
                          variant="outline"
                          className="h-12 justify-start gap-3"
                          onClick={() => {
                            setSickTarget("child");
                            setSickChildId(c.id);
                          }}
                        >
                          <div className="grid place-items-center size-8 rounded-full bg-amber-500/10 text-amber-600">
                            <Baby className="size-4" />
                          </div>
                          <span>
                            {c.firstName} {c.lastName}
                          </span>
                        </Button>
                      ))}
                      {dayAssignedChildren.length === 0 && (
                        <p className="rounded-lg border border-border bg-muted px-3 py-2 text-sm text-muted-foreground">
                          {nobodyAssigned}
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {sickTarget === "child" &&
                  sickChildId &&
                  (() => {
                    const child = dayAssignedChildren.find(
                      (c) => c.id === sickChildId,
                    );
                    if (!child) return null;
                    return (
                      <div className="space-y-3">
                        <div className="rounded-lg border border-amber-200 bg-amber-500/5 px-3 py-2.5">
                          <p className="text-sm font-medium">
                            Kind krank melden
                          </p>
                          <p className="text-sm text-muted-foreground">
                            {child.firstName} {child.lastName} · {date}
                          </p>
                        </div>

                        <div className="space-y-1.5">
                          <Label htmlFor="child-sick-note">
                            Notiz (optional)
                          </Label>
                          <Textarea
                            id="child-sick-note"
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            placeholder="z.B. Eltern haben angerufen"
                            rows={2}
                          />
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-1">
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => {
                              setSickTarget(null);
                              setSickChildId(null);
                              setNote("");
                            }}
                          >
                            Zurück
                          </Button>
                          <Button
                            type="button"
                            disabled={submitting}
                            className="bg-rose-600 hover:bg-rose-700 text-white"
                            onClick={async () => {
                              setSubmitting(true);
                              try {
                                await runAction(
                                  reportChildSickAction({
                                    childId: sickChildId,
                                    date,
                                    note: note.trim() || undefined,
                                  }),
                                );
                                toast.success(
                                  `${child.firstName} wurde krank gemeldet.`,
                                );
                                onOpenChange(false);
                              } catch (e: unknown) {
                                toast.error(
                                  e instanceof Error
                                    ? e.message
                                    : "Speichern fehlgeschlagen.",
                                );
                              } finally {
                                setSubmitting(false);
                              }
                            }}
                          >
                            Krank melden
                          </Button>
                        </div>
                      </div>
                    );
                  })()}
              </>
            )}

            {type === EventType.WORK && (
              <>
                {!inPool && (
                  <div className="grid grid-cols-3 gap-1.5">
                    <Button
                      type="button"
                      variant={workVariant === "OWN" ? "default" : "outline"}
                      onClick={() => chooseWorkVariant("OWN")}
                      className="h-10 text-xs sm:text-sm"
                    >
                      <Briefcase className="size-3.5" /> Direkt
                    </Button>
                    <Button
                      type="button"
                      variant={
                        workVariant === "VERTRETUNG" ? "default" : "outline"
                      }
                      onClick={() => chooseWorkVariant("VERTRETUNG")}
                      className={cn(
                        "h-10 text-xs sm:text-sm",
                        workVariant === "VERTRETUNG" &&
                          "bg-amber-600 hover:bg-amber-700 text-white",
                      )}
                    >
                      <UserPlus className="size-3.5" /> Vertretung
                    </Button>
                    <Button
                      type="button"
                      variant={
                        workVariant === "INDIRECT" ? "default" : "outline"
                      }
                      onClick={() => chooseWorkVariant("INDIRECT")}
                      className="h-10 text-xs sm:text-sm"
                    >
                      <FileText className="size-3.5" /> Indirekt
                    </Button>
                  </div>
                )}

                {inPool && workVariant === "OWN" && poolSchoolOff && (
                  <SchoolOffHint text={poolSchoolOff} />
                )}

                {!inPool &&
                  workVariant === "OWN" &&
                  (dayAssignedChildren.length === 0 ? (
                    <p className="rounded-lg border border-border bg-muted px-3 py-2 text-sm text-muted-foreground">
                      {nobodyAssigned}
                    </p>
                  ) : dayAssignedChildren.length === 1 ? (
                    <div className="space-y-1.5">
                      <div className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm flex items-center gap-2">
                        <span className="text-muted-foreground">Kind: </span>
                        <span>
                          {dayAssignedChildren[0].firstName}{" "}
                          {dayAssignedChildren[0].lastName}
                        </span>
                      </div>
                      {schoolOffByChild.has(dayAssignedChildren[0].id) && (
                        <SchoolOffHint
                          text={holidayRefusal(
                            date,
                            schoolOffByChild.get(dayAssignedChildren[0].id) ??
                              null,
                          )}
                        />
                      )}
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <Label>Kinder</Label>
                      <div className="space-y-1 rounded-lg border border-border p-2">
                        {dayAssignedChildren.map((c) => {
                          const off = schoolOffByChild.has(c.id);
                          return (
                            <label
                              key={c.id}
                              htmlFor={`child-${c.id}`}
                              className={cn(
                                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm",
                                off
                                  ? "cursor-not-allowed text-muted-foreground"
                                  : "cursor-pointer hover:bg-accent",
                              )}
                            >
                              <Checkbox
                                id={`child-${c.id}`}
                                checked={!off && childIds.includes(c.id)}
                                disabled={off}
                                onCheckedChange={() => toggleChild(c.id)}
                              />
                              <span className="flex-1">
                                {c.firstName} {c.lastName}
                              </span>
                              {off && (
                                <span className="text-xs">
                                  {schoolOffLabel(
                                    schoolOffByChild.get(c.id) ?? null,
                                  )}
                                </span>
                              )}
                            </label>
                          );
                        })}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Der Eintrag wird für jedes ausgewählte Kind separat
                        gespeichert — mit derselben Unterschrift.
                      </p>
                    </div>
                  ))}

                {workVariant === "VERTRETUNG" && (
                  <div className="space-y-1.5">
                    <Label htmlFor="vertretung-child">Name des Kindes</Label>
                    <Input
                      id="vertretung-child"
                      maxLength={SHORT_TEXT_MAX_LENGTH}
                      value={vertretungChildName}
                      onChange={(e) =>
                        setVertretungName({
                          text: e.target.value,
                          picked: null,
                        })
                      }
                      placeholder="Vor- und Nachname"
                      autoComplete="off"
                    />
                    {askOwnChild && (
                      <OwnChildQuestion
                        candidates={namedOwnChildren}
                        answer={currentAnswer}
                        onAnswer={answerOwnChild}
                      />
                    )}
                    {vertretungSchoolOff && (
                      <SchoolOffHint text={vertretungSchoolOff} />
                    )}
                  </div>
                )}

                {workVariant === "INDIRECT" && (
                  <div className="space-y-1.5">
                    <Label htmlFor="indirect-child">Name des Kindes</Label>
                    <Input
                      id="indirect-child"
                      maxLength={SHORT_TEXT_MAX_LENGTH}
                      value={indirectChildName}
                      onChange={(e) =>
                        setIndirectName({ text: e.target.value, picked: null })
                      }
                      placeholder="Vor- und Nachname"
                      autoComplete="off"
                    />
                    {askOwnChild && (
                      <OwnChildQuestion
                        candidates={namedOwnChildren}
                        answer={currentAnswer}
                        onAnswer={answerOwnChild}
                      />
                    )}
                    <p className="text-xs text-muted-foreground">
                      Eine indirekte Leistung muss einem Kind zugeordnet werden.
                      Für ein Kind, das Sie an diesem Tag nicht betreuen, prüft
                      die Verwaltung den Namen und ordnet den Eintrag zu.
                    </p>
                  </div>
                )}

                {workVariant === "OWN" && dateIsWeekend && (
                  <p className="rounded-lg border border-amber-400/50 bg-amber-50/50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                    Diese Tätigkeit ist nur an Werktagen möglich. Für
                    Wochenend-Tätigkeiten bitte &bdquo;Indirekt&ldquo; wählen.
                  </p>
                )}

                <div className="flex items-end gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="start">
                      Start
                      {quarterHint?.before && (
                        <span className="ml-1 font-normal text-muted-foreground">
                          (ohne ¼-Std.)
                        </span>
                      )}
                    </Label>
                    <div className="flex h-12 w-28 items-center overflow-hidden rounded-md border border-input bg-transparent px-3 shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30">
                      <input
                        id="start"
                        type="time"
                        value={startTime}
                        onChange={(e) => setStartTime(e.target.value)}
                        className="w-full appearance-none bg-transparent text-base font-mono tabular-nums text-foreground outline-none [-webkit-appearance:none]"
                      />
                    </div>
                  </div>
                  <div
                    aria-hidden
                    className="flex h-12 items-center justify-center text-muted-foreground"
                  >
                    <ArrowRight className="size-4" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="end">
                      Ende
                      {quarterHint?.after && (
                        <span className="ml-1 font-normal text-muted-foreground">
                          (ohne ¼-Std.)
                        </span>
                      )}
                    </Label>
                    <div className="flex h-12 w-28 items-center overflow-hidden rounded-md border border-input bg-transparent px-3 shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30">
                      <input
                        id="end"
                        type="time"
                        value={endTime}
                        onChange={(e) => setEndTime(e.target.value)}
                        className="w-full appearance-none bg-transparent text-base font-mono tabular-nums text-foreground outline-none [-webkit-appearance:none]"
                      />
                    </div>
                  </div>
                </div>

                <p className="text-sm text-muted-foreground">
                  {duration
                    ? `Dauer: ${duration}`
                    : "Ende muss nach Start liegen"}
                </p>

                {quarterHint && (
                  <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                    <Info className="mt-0.5 size-3.5 shrink-0" />
                    <span>
                      {quarterHint.label} genehmigt · Abrechnung{" "}
                      <span className="font-medium tabular-nums">
                        {quarterHint.billed}
                      </span>
                      . Bitte die Zeit <strong>ohne</strong> ¼-Stunden
                      eintragen.
                    </span>
                  </p>
                )}

                {workVariant === "VERTRETUNG" && (
                  <>
                    {availableVertretungen.length > 0 && (
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                        {availableVertretungen.flatMap((v) =>
                          v.timeBlocks.map((b, i) => {
                            const active =
                              vertretungChildName === v.childName &&
                              startTime === b.startTime &&
                              endTime === b.endTime;
                            return (
                              <button
                                key={`${v.childId}-${i}`}
                                type="button"
                                onClick={() => {
                                  setVertretungName({
                                    text: v.childName,
                                    picked: { childId: v.childId, date },
                                  });
                                  setStartTime(b.startTime);
                                  setEndTime(b.endTime);
                                  setPlannedBlock({
                                    date,
                                    childName: v.childName,
                                    quarterHours: plannedBlockQuarterHours(
                                      substituteOn,
                                      date,
                                      v,
                                      b,
                                    ),
                                  });
                                }}
                                className={cn(
                                  "flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors",
                                  active
                                    ? "border-amber-400 bg-amber-400/10 text-foreground"
                                    : "border-border bg-muted/40 hover:bg-accent",
                                )}
                              >
                                <div className="flex flex-col">
                                  <span className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">
                                    Vertretung
                                  </span>
                                  <span className="font-medium">
                                    {v.childName}
                                  </span>
                                </div>
                                <span className="font-mono tabular-nums text-muted-foreground">
                                  {b.startTime}–{b.endTime}
                                </span>
                              </button>
                            );
                          }),
                        )}
                      </div>
                    )}

                    <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                      Meinen Sie ein Kind, das Sie begleiten oder für das eine
                      Vertretung für Sie geplant ist, wird die Vertretung sofort
                      gespeichert. Jeden anderen Namen prüft die Verwaltung und
                      ordnet den Eintrag dem Kind zu.
                    </div>
                  </>
                )}
              </>
            )}

            {!(type === EventType.SICK && sickTarget !== "self") && (
              <>
                {!(type === EventType.WORK && workVariant === "VERTRETUNG") &&
                  (() => {
                    const indirect =
                      type === EventType.WORK && workVariant === "INDIRECT";
                    // Only the own sick report (the child's has its own
                    // form): admins see its note in the Schulbegleiter's
                    // sick days (decided 2026-12-21).
                    const ownSick = type === EventType.SICK;
                    return (
                      <div className="space-y-1.5">
                        <Label htmlFor="note">
                          {indirect ? "Notiz (Pflicht)" : "Notiz (optional)"}
                        </Label>
                        <Textarea
                          id="note"
                          maxLength={SHORT_TEXT_MAX_LENGTH}
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                          placeholder={
                            indirect
                              ? "z.B. Lehrergespräch, Workshop, Vorbereitung"
                              : ownSick
                                ? "z.B. Arzttermin"
                                : "z.B. besondere Vorkommnisse"
                          }
                          aria-describedby={
                            ownSick ? "own-sick-note-hint" : undefined
                          }
                          rows={3}
                        />
                        {ownSick && (
                          <p
                            id="own-sick-note-hint"
                            className="text-xs text-muted-foreground"
                          >
                            Die Verwaltung kann diese Notiz sehen.
                          </p>
                        )}
                      </div>
                    );
                  })()}

                <div className="flex items-center justify-between gap-2 pt-2">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => onOpenChange(false)}
                  >
                    Abbrechen
                  </Button>
                  <Button
                    type="submit"
                    disabled={!canProceed}
                  >
                    Speichern & signieren
                  </Button>
                </div>
              </>
            )}
          </form>
        </SheetContent>
      </Sheet>

      <SignaturePadDialog
        open={sigOpen}
        onOpenChange={setSigOpen}
        title={match({ type, workVariant })
          .with({ type: EventType.SICK }, () => "Krankheit bestätigen")
          .with(
            { type: EventType.WORK, workVariant: "VERTRETUNG" },
            () => "Vertretung bestätigen",
          )
          .with(
            { type: EventType.WORK, workVariant: "INDIRECT" },
            () => "Indirekte Leistung bestätigen",
          )
          .otherwise(() => "Arbeitszeit bestätigen")}
        subtitle={signerSubtitle}
        signerLabel={`${currentUserName} (Mitarbeiter)`}
        onConfirm={submitWithSignature}
        submitting={submitting}
      />
    </>
  );
}

/**
 * The hint that the child's school is off on the chosen day, so the form
 * takes no direct work for the child (#424).
 */
function SchoolOffHint({ text }: { text: string }) {
  return (
    <p className="flex items-start gap-1.5 rounded-lg border border-amber-400/50 bg-amber-50/50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
      <TriangleAlert
        aria-hidden
        className="mt-0.5 size-4 shrink-0"
      />
      <span>{text}</span>
    </p>
  );
}
