"use client";
import { runAction } from "@/lib/run-action";

import { useMemo, useState } from "react";
import { match } from "ts-pattern";
import {
  Clock,
  Lock,
  Palmtree,
  Plus,
  Stethoscope,
  UserCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { toast } from "sonner";
import {
  formatDateLong,
  formatDuration,
  formatMinutes,
  isSameUtcDay,
  parseIsoDate,
  relativeLabel,
  timeToMinutes,
  type IsoDate,
} from "@/lib/dates";
import {
  formatDate,
  formatDateWithWeekday,
  formatEntryDayAndTime,
} from "@/lib/utils";
import { WeekStrip } from "./week-strip";
import { deleteEventAction } from "../actions";
import { cancelChildSickAction } from "@/features/children/actions";
import {
  deleteOwnVertretungAction,
  deleteOwnVertretungRequestAction,
} from "@/features/vertretung-requests/actions";
import type { Event } from "@/generated/prisma";
import type { DatedBlock } from "@/lib/schedule";
import type { ChildOption } from "./children-filter";
import type {
  ChildAbsenceItem,
  ChildSchoolHolidayItem,
  PendingIndirectRequestItem,
  PendingVertretungRequestItem,
  VertretungDay,
} from "./timesheet-shell";
import { TIME_UNKNOWN } from "@/lib/assignments";
import { hasKnownTime } from "../vertretung-day";
import { childIdsForDate } from "../weekday";
import { NAME_CHECKED_BY_ADMIN } from "../name-check";
import type { AssignedChildIdsByDate } from "../weekday";
import { quarterHourHint } from "../quarter-hour";
import { SIGNATURE_PENDING_LABEL, SIGNED_LABEL } from "@/lib/signature-status";
import { isOpenCorrection } from "@/lib/open-correction";
import { RejectCorrectionDialog } from "./reject-correction-dialog";
import { entryMinutes, hasTimesToCheck, ownTotals } from "./own-totals";
import { TimesToCheckBadge } from "./times-to-check-badge";

type EventWithChild = Event & {
  child: { firstName: string; lastName: string } | null;
};

/**
 * The question before a delete or a take-back: what goes, the red button
 * that names the action, and the change itself.
 */
type Question = {
  title: string;
  description: string;
  confirmLabel: "Löschen" | "Zurücknehmen";
  run: () => Promise<void>;
};

type Props = {
  currentUserId: string;
  selectedDate: Date;
  today: Date;
  onSelectDate: (d: Date) => void;
  onRequestNewEntry: () => void;
  events: EventWithChild[];
  lockedMonths: Set<string>;
  assignedChildren: ChildOption[];
  childAbsences: ChildAbsenceItem[];
  schedules: DatedBlock[];
  childSchoolHolidays: ChildSchoolHolidayItem[];
  assignedChildIdsByDate: AssignedChildIdsByDate;
  substituteOn?: VertretungDay[];
  pendingVertretungRequests?: PendingVertretungRequestItem[];
  pendingIndirectRequests?: PendingIndirectRequestItem[];
};

// Shown on an entry by a typed name until an admin has dealt with it. It
// reads the same for every typed name, whether or not it is the name of a
// child (decided 2026-12-23).
function AdminCheckNotice() {
  return (
    <div className="mt-3 flex gap-2 rounded-md border border-amber-300 bg-amber-100/60 p-2.5 text-xs text-amber-900">
      <Clock className="mt-0.5 size-4 shrink-0" />
      <div>
        <p className="font-medium">{NAME_CHECKED_BY_ADMIN}</p>
        <p className="mt-0.5">
          Die Verwaltung prüft den eingegebenen Namen und ordnet den Eintrag
          einem Kind zu. Bis dahin lässt sich der Monat nicht an die Lehrkraft
          übergeben. Haben Sie sich beim Namen vertippt, löschen Sie den Eintrag
          und erfassen Sie ihn neu.
        </p>
      </div>
    </div>
  );
}

export function TabDay({
  currentUserId,
  selectedDate,
  today,
  onSelectDate,
  onRequestNewEntry,
  events,
  lockedMonths,
  assignedChildren,
  childAbsences,
  schedules,
  childSchoolHolidays,
  assignedChildIdsByDate,
  substituteOn = [],
  pendingVertretungRequests = [],
  pendingIndirectRequests = [],
}: Props) {
  const [busyId, setBusyId] = useState<string | null>(null);
  // The correction whose "Ablehnen" asks first (RejectCorrectionDialog).
  const [askingRejectId, setAskingRejectId] = useState<string | null>(null);
  // Every "Löschen", and "Zurücknehmen" on a child's sick report, asks
  // first. The question stays set while the dialog closes, so its text does
  // not vanish during the fade.
  const [question, setQuestion] = useState<Question | null>(null);
  const [asking, setAsking] = useState(false);
  const ask = (next: Question) => {
    setQuestion(next);
    setAsking(true);
  };

  const dayEvents = useMemo(
    () => events.filter((e) => isSameUtcDay(e.date, selectedDate)),
    [events, selectedDate],
  );

  const selectedDateIso = useMemo(() => {
    const y = selectedDate.getUTCFullYear();
    const m = String(selectedDate.getUTCMonth() + 1).padStart(2, "0");
    const d = String(selectedDate.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }, [selectedDate]);

  const childById = useMemo(
    () => new Map(assignedChildren.map((c) => [c.id, c])),
    [assignedChildren],
  );

  const dayAbsences = useMemo(() => {
    return childAbsences
      .filter((a) => a.date === selectedDateIso)
      .map((a) => ({ ...a, child: childById.get(a.childId) }))
      .filter((a): a is ChildAbsenceItem & { child: ChildOption } => !!a.child);
  }, [childAbsences, selectedDateIso, childById]);

  // Children whose school is closed on the selected day, with the latest end
  // date among any overlapping holiday ranges (for the "bis …" hint).
  const dayHolidays = useMemo(() => {
    const byChild = new Map<
      string,
      { child: ChildOption; endDate: IsoDate; name: string | null }
    >();
    for (const h of childSchoolHolidays) {
      if (selectedDateIso < h.startDate || selectedDateIso > h.endDate)
        continue;
      const child = childById.get(h.childId);
      if (!child) continue;
      const existing = byChild.get(h.childId);
      if (!existing || h.endDate > existing.endDate) {
        byChild.set(h.childId, {
          child,
          endDate: h.endDate,
          name: h.name,
        });
      }
    }
    return Array.from(byChild.values()).sort((a, b) =>
      `${a.child.lastName} ${a.child.firstName}`.localeCompare(
        `${b.child.lastName} ${b.child.firstName}`,
        "de",
      ),
    );
  }, [childSchoolHolidays, selectedDateIso, childById]);

  const holidayChildIds = useMemo(
    () => new Set(dayHolidays.map((h) => h.child.id)),
    [dayHolidays],
  );

  const daySchedules = useMemo(() => {
    const assignedToday = new Set(
      childIdsForDate(assignedChildIdsByDate, selectedDate),
    );
    const todaySubstituteChildIds = new Set(
      substituteOn
        .filter((v) => v.date === selectedDateIso)
        .map((v) => v.childId),
    );
    return (
      schedules
        .filter((s) => {
          // The Stundenplan of this exact date (weekly plan or changed day).
          if (s.date !== selectedDateIso) return false;
          // Only show a child's Stundenplan on days this user actually covers
          // them — through a regular weekday assignment or by stepping in as
          // today's substitute. Without this gate every assigned child would
          // appear on every weekday, regardless of who is on duty.
          return (
            assignedToday.has(s.childId) ||
            todaySubstituteChildIds.has(s.childId)
          );
        })
        .map((s) => ({ ...s, child: childById.get(s.childId) }))
        .filter((s): s is DatedBlock & { child: ChildOption } => !!s.child)
        // A school holiday replaces that child's normal schedule for the day.
        .filter((s) => !holidayChildIds.has(s.child.id))
        .sort((a, b) => a.startTime.localeCompare(b.startTime))
    );
  }, [
    schedules,
    selectedDate,
    selectedDateIso,
    childById,
    holidayChildIds,
    assignedChildIdsByDate,
    substituteOn,
  ]);

  // One card per child with a planned Vertretung, and one per Vertretung the
  // Schulbegleiter reported: each is undone on its own.
  const dayVertretungenGrouped = useMemo(() => {
    const blocks = substituteOn.filter((v) => v.date === selectedDateIso);
    const map = new Map<
      string,
      {
        childId: string;
        childName: string;
        vorviertelstunde: boolean;
        nachviertelstunde: boolean;
        timeBlocks: { startTime: string; endTime: string }[];
        sbRequestId: string | null;
      }
    >();
    for (const v of blocks) {
      const key = `${v.childId}|${v.sbRequestId ?? ""}`;
      if (!map.has(key)) {
        map.set(key, {
          childId: v.childId,
          childName: v.childName,
          vorviertelstunde: v.vorviertelstunde,
          nachviertelstunde: v.nachviertelstunde,
          timeBlocks: [],
          sbRequestId: v.sbRequestId ?? null,
        });
      }
      const entry = map.get(key)!;
      if (hasKnownTime(v)) {
        entry.timeBlocks.push({ startTime: v.startTime, endTime: v.endTime });
      }
    }
    for (const entry of map.values()) {
      entry.timeBlocks.sort((a, b) => a.startTime.localeCompare(b.startTime));
    }
    return Array.from(map.values());
  }, [substituteOn, selectedDateIso]);

  const dayPendingRequests = useMemo(
    () => pendingVertretungRequests.filter((r) => r.date === selectedDateIso),
    [pendingVertretungRequests, selectedDateIso],
  );

  const dayPendingIndirectRequests = useMemo(
    () => pendingIndirectRequests.filter((r) => r.date === selectedDateIso),
    [pendingIndirectRequests, selectedDateIso],
  );

  // A change the Schulbegleiter has confirmed. A refusal shows its message
  // and throws, so the question stays open (ConfirmDialog).
  const runConfirmed = async (
    id: string,
    change: () => Promise<unknown>,
    done: string,
    failed = "Löschen fehlgeschlagen.",
  ) => {
    setBusyId(id);
    try {
      await change();
      toast.success(done);
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : failed);
      throw e;
    } finally {
      setBusyId(null);
    }
  };

  // Only the Schulbegleiter's own report (see canCancel below). It goes with
  // its note, so the question names the child and the day first.
  const handleCancelChildSick = (
    a: ChildAbsenceItem & { child: ChildOption },
  ) =>
    ask({
      title: "Krankmeldung zurücknehmen?",
      description: `${a.child.firstName} ${a.child.lastName}, ${formatDateWithWeekday(parseIsoDate(a.date))}`,
      confirmLabel: "Zurücknehmen",
      run: () =>
        runConfirmed(
          a.id,
          () => runAction(cancelChildSickAction(a.id)),
          "Krankmeldung zurückgenommen.",
          "Rücknahme fehlgeschlagen.",
        ),
    });

  // "Mo 14.12.2026, 08:00–12:00": the selected day, and the times if given.
  const dayAndTime = (startTime?: string | null, endTime?: string | null) =>
    formatEntryDayAndTime(parseIsoDate(selectedDateIso), startTime, endTime);

  // A request by a typed name, Vertretung or indirect: the question names
  // the name as typed, in quotes.
  const handleDeleteRequest = (
    req: PendingVertretungRequestItem | PendingIndirectRequestItem,
    what: "Vertretung" | "Indirekte Leistung",
  ) =>
    ask({
      title: `${what} löschen?`,
      description: `${what} bei „${req.childNameText}“ am ${dayAndTime(req.startTime, req.endTime)} löschen?`,
      confirmLabel: "Löschen",
      run: () =>
        runConfirmed(
          req.id,
          () => runAction(deleteOwnVertretungRequestAction(req.id)),
          "Antrag gelöscht.",
        ),
    });

  const handleDeleteVertretung = (g: {
    sbRequestId: string;
    childName: string;
    timeBlocks: { startTime: string; endTime: string }[];
  }) =>
    ask({
      title: "Vertretung löschen?",
      description: `Vertretung bei ${g.childName} am ${formatDateWithWeekday(
        parseIsoDate(selectedDateIso),
      )}, ${g.timeBlocks
        .map((b) => `${b.startTime}–${b.endTime}`)
        .join(", ")} löschen?`,
      confirmLabel: "Löschen",
      run: () =>
        runConfirmed(
          g.sbRequestId,
          () => runAction(deleteOwnVertretungAction(g.sbRequestId)),
          "Vertretung gelöscht.",
        ),
    });

  const sickEvent = dayEvents.find((e) => e.type === "SICK");
  const workEvents = dayEvents.filter(
    (e) => e.type === "WORK" || e.type === "INDIRECT",
  );

  // Per child, the earliest start / latest end across the day's WORK entries —
  // the ±15 hint applies only to those boundaries (mirrors the export). An
  // entry whose times are not a real span gets no quarter hour, as in the
  // export.
  const workBoundsByChild = new Map<
    string,
    { minStart: number; maxEnd: number }
  >();
  for (const e of workEvents) {
    if (e.type !== "WORK" || !e.childId || !e.startTime || !e.endTime) continue;
    if (entryMinutes(e) === 0) continue;
    const start = timeToMinutes(e.startTime);
    const end = timeToMinutes(e.endTime);
    const b = workBoundsByChild.get(e.childId);
    if (!b) {
      workBoundsByChild.set(e.childId, { minStart: start, maxEnd: end });
      continue;
    }
    if (start < b.minStart) b.minStart = start;
    if (end > b.maxEnd) b.maxEnd = end;
  }
  const monthKey = `${selectedDate.getUTCFullYear()}-${
    selectedDate.getUTCMonth() + 1
  }`;
  const locked = lockedMonths.has(monthKey);

  // The Schulbegleiter's own day: time with two children at once counts once,
  // and an entry with impossible times counts 0 (#483).
  const totalMinutes = ownTotals(workEvents).totalMinutes;
  const totalDuration = totalMinutes > 0 ? formatMinutes(totalMinutes) : null;

  // The Schulbegleiter's own entry: a sick day, work or indirect work. The
  // question names the child, the day and the time.
  const handleDelete = (ev: EventWithChild) => {
    const childName = ev.child
      ? `${ev.child.firstName} ${ev.child.lastName}`
      : null;
    const [title, description] = match(ev.type)
      .with("SICK", () => [
        "Krankheitstag löschen?",
        `Krankheitstag am ${dayAndTime()} löschen?`,
      ])
      .with("INDIRECT", () => [
        "Indirekte Leistung löschen?",
        `Indirekte Leistung${childName ? ` bei ${childName}` : ""} am ${dayAndTime(ev.startTime, ev.endTime)} löschen?`,
      ])
      .otherwise(() => [
        "Eintrag löschen?",
        `Eintrag${childName ? ` bei ${childName}` : ""} am ${dayAndTime(ev.startTime, ev.endTime)} löschen?`,
      ]);
    ask({
      title,
      description,
      confirmLabel: "Löschen",
      run: () =>
        runConfirmed(
          ev.id,
          () => runAction(deleteEventAction(ev.id)),
          "Eintrag gelöscht.",
        ),
    });
  };

  // "Ablehnen" (#414): an admin's correction is not deleted but rejected, so
  // the Schulbegleiter's signed entry counts again. Also in a handed-over
  // month, like confirming. It asks first; a refusal loads the day again, as
  // the correction may be gone or confirmed meanwhile.
  const handleReject = (id: string) => setAskingRejectId(id);

  return (
    <div className="space-y-4">
      <WeekStrip
        selectedDate={selectedDate}
        onSelectDate={onSelectDate}
        today={today}
        events={events}
      />

      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {formatDateLong(selectedDate)}
          </h1>
          <p className="text-sm text-muted-foreground">
            {relativeLabel(selectedDate, today)}
            {locked && (
              <>
                {" · "}
                <Lock className="inline size-3.5" /> gesperrt
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2 text-right">
          {totalDuration && (
            <Badge
              variant="secondary"
              className="font-mono tabular-nums"
            >
              {totalDuration}
            </Badge>
          )}
        </div>
      </div>

      {dayAbsences.length > 0 && (
        <Card className="border-rose-200 bg-rose-500/5 p-4">
          <div className="flex items-start gap-3">
            <div className="grid place-items-center size-10 shrink-0 rounded-full bg-rose-500/15 text-rose-700">
              <Stethoscope className="size-5" />
            </div>
            <div className="flex-1 space-y-1">
              <p className="font-semibold text-rose-900">
                {dayAbsences.length === 1
                  ? `${dayAbsences[0].child.firstName} ${dayAbsences[0].child.lastName} ist krank gemeldet`
                  : `${dayAbsences.length} zugewiesene Kinder sind krank gemeldet`}
              </p>
              {dayAbsences.map((a) => {
                // Only the Schulbegleiter's own reports. The server decides
                // whether it may still be taken back (up to the day of the
                // absence, or on the day of the report, by the Berlin date)
                // and refuses otherwise.
                const canCancel = a.createdByUserId === currentUserId;
                return (
                  <div
                    key={a.childId}
                    className="flex items-center justify-between gap-2"
                  >
                    <span className="text-sm text-rose-900/80">
                      {dayAbsences.length > 1 &&
                        `${a.child.firstName} ${a.child.lastName}`}
                      {a.note
                        ? `${dayAbsences.length > 1 ? " — " : ""}${a.note}`
                        : ""}
                    </span>
                    {canCancel && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="shrink-0 text-rose-700 hover:text-rose-900 hover:bg-rose-500/10"
                        disabled={busyId === a.id}
                        onClick={() => handleCancelChildSick(a)}
                      >
                        Zurücknehmen
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </Card>
      )}

      {dayHolidays.length > 0 && (
        <Card className="border-emerald-300 bg-emerald-700/10 p-4">
          <div className="flex items-start gap-3">
            <div className="grid place-items-center size-10 shrink-0 rounded-full bg-emerald-700/20 text-emerald-800">
              <Palmtree className="size-5" />
            </div>
            <div className="flex-1 space-y-1">
              <p className="font-semibold text-emerald-900">
                Heute sind Schulferien
              </p>
              {dayHolidays.length === 1 ? (
                <p className="text-sm text-emerald-900/80">
                  {dayHolidays[0].child.firstName}{" "}
                  {dayHolidays[0].child.lastName}
                  {dayHolidays[0].name ? ` · ${dayHolidays[0].name}` : ""} · bis{" "}
                  {formatDate(dayHolidays[0].endDate)}
                </p>
              ) : (
                <ul className="text-sm text-emerald-900/80">
                  {dayHolidays.map((h) => (
                    <li key={h.child.id}>
                      {h.child.firstName} {h.child.lastName}
                      {h.name ? ` · ${h.name}` : ""} · bis{" "}
                      {formatDate(h.endDate)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </Card>
      )}

      {daySchedules.length > 0 && (
        <Card className="border-muted bg-muted/30 p-4">
          <div className="flex items-start gap-3">
            <div className="grid place-items-center size-10 shrink-0 rounded-full bg-muted text-muted-foreground">
              <Clock className="size-5" />
            </div>
            <div className="flex-1 space-y-1">
              <p className="text-sm font-semibold">Stundenplan der Kinder</p>
              <ul className="text-sm text-muted-foreground">
                {daySchedules.map((s) => {
                  // Display-only billed span — the schedule time itself stays
                  // raw. On a split day the ±15 applies only to the child's
                  // earliest start / latest end (mirrors the export).
                  const sameChild = daySchedules.filter(
                    (x) => x.childId === s.childId,
                  );
                  const isEarliest = sameChild.every(
                    (x) =>
                      timeToMinutes(s.startTime) <= timeToMinutes(x.startTime),
                  );
                  const isLatest = sameChild.every(
                    (x) => timeToMinutes(s.endTime) >= timeToMinutes(x.endTime),
                  );
                  const hint = quarterHourHint(
                    s.child.vorviertelstunde && isEarliest,
                    s.child.nachviertelstunde && isLatest,
                    s.startTime,
                    s.endTime,
                  );
                  return (
                    <li
                      key={s.id}
                      className="flex justify-between gap-3 tabular-nums"
                    >
                      <span>
                        {s.child.firstName} {s.child.lastName}
                      </span>
                      <span className="flex flex-col items-end">
                        <span>
                          {s.startTime}–{s.endTime}
                        </span>
                        {hint && (
                          <span className="mt-0.5 text-right text-xs font-medium text-amber-700">
                            inkl. {hint.label} · {hint.billed}
                          </span>
                        )}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </Card>
      )}

      {dayVertretungenGrouped.map((g) => {
        // Display-only billed span (±15 once per day); block times stay raw.
        // The blocks are sorted by start and don't overlap.
        const hint =
          g.timeBlocks.length > 0
            ? quarterHourHint(
                g.vorviertelstunde,
                g.nachviertelstunde,
                g.timeBlocks[0].startTime,
                g.timeBlocks[g.timeBlocks.length - 1].endTime,
              )
            : null;
        return (
          <Card
            key={`${g.childId}|${g.sbRequestId ?? ""}`}
            className="border-amber-200 bg-amber-500/5 p-4"
          >
            <div className="flex items-start gap-3">
              <div className="grid place-items-center size-10 shrink-0 rounded-full bg-amber-500/15 text-amber-700">
                <UserCheck className="size-5" />
              </div>
              <div className="flex-1 space-y-0.5">
                <p className="font-semibold text-amber-900">Vertretung</p>
                <p className="text-sm text-amber-900/80">{g.childName}</p>
                <p className="font-mono text-xs text-amber-700">
                  {g.timeBlocks.length > 0
                    ? g.timeBlocks
                        .map((b) => `${b.startTime}–${b.endTime}`)
                        .join(", ")
                    : TIME_UNKNOWN}
                </p>
                {hint && (
                  <p className="text-xs font-medium text-amber-700">
                    inkl. {hint.label} · {hint.billed}
                  </p>
                )}
              </div>
              {g.sbRequestId && !locked && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    handleDeleteVertretung({
                      ...g,
                      sbRequestId: g.sbRequestId!,
                    })
                  }
                  disabled={busyId === g.sbRequestId}
                  className="text-muted-foreground"
                >
                  Löschen
                </Button>
              )}
            </div>
          </Card>
        );
      })}

      {dayPendingRequests
        .filter((r) => r.status === "PENDING")
        .map((req) => (
          <Card
            key={req.id}
            className="border-amber-200 bg-amber-500/5 p-4"
          >
            <div className="flex items-start gap-3">
              <div className="grid place-items-center size-10 shrink-0 rounded-full bg-amber-500/15 text-amber-700">
                <UserCheck className="size-5" />
              </div>
              <div className="flex-1 space-y-0.5">
                <p className="font-semibold text-amber-900">Vertretung</p>
                <p className="text-sm text-amber-900/80">{req.childNameText}</p>
                <p className="font-mono text-xs text-amber-700">
                  {req.startTime}–{req.endTime}
                </p>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => handleDeleteRequest(req, "Vertretung")}
                disabled={busyId === req.id}
                className="text-muted-foreground"
              >
                Löschen
              </Button>
            </div>
            <AdminCheckNotice />
          </Card>
        ))}

      {dayPendingIndirectRequests.map((req) => (
        <Card
          key={req.id}
          className="border-amber-200 bg-amber-500/5 p-4"
        >
          <div className="flex items-start gap-3">
            <div className="grid place-items-center size-10 shrink-0 rounded-full bg-amber-500/15 text-amber-700">
              <Clock className="size-5" />
            </div>
            <div className="flex-1 space-y-0.5">
              <p className="font-semibold text-amber-900">Indirekte Leistung</p>
              <p className="text-sm text-amber-900/80">{req.childNameText}</p>
              <p className="font-mono text-xs text-amber-700">
                {req.startTime}–{req.endTime}
              </p>
              {req.note && (
                <p className="text-sm text-amber-900/70">{req.note}</p>
              )}
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => handleDeleteRequest(req, "Indirekte Leistung")}
              disabled={busyId === req.id}
              className="text-muted-foreground"
            >
              Löschen
            </Button>
          </div>
          <AdminCheckNotice />
        </Card>
      ))}

      {sickEvent && (
        <Card className="border-rose-200 bg-rose-500/10 p-4">
          <div className="flex items-center gap-3">
            <div className="grid place-items-center size-10 rounded-full bg-rose-500/20 text-rose-700">
              <Stethoscope className="size-5" />
            </div>
            <div className="flex-1">
              <p className="font-semibold text-rose-900">Krank · ganztägig</p>
              {/* A sick day an admin entered or changed counts once the
                  Schulbegleiter signs it in "Änderungen bestätigen". */}
              {!sickEvent.signatureKey && (
                <Badge
                  variant="outline"
                  className="mt-1 border-amber-200 text-amber-700"
                >
                  {SIGNATURE_PENDING_LABEL}
                </Badge>
              )}
              {sickEvent.note && (
                <p className="text-sm text-rose-900/80">{sickEvent.note}</p>
              )}
            </div>
            {/* An admin's correction of a signed sick day is rejected, not
                deleted, as for work: the signed sick day comes back. */}
            {isOpenCorrection(sickEvent) ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => handleReject(sickEvent.id)}
                disabled={busyId === sickEvent.id}
              >
                Ablehnen
              </Button>
            ) : (
              !locked && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => handleDelete(sickEvent)}
                  disabled={busyId === sickEvent.id}
                >
                  Löschen
                </Button>
              )
            )}
          </div>
        </Card>
      )}

      {workEvents.length > 0 && (
        // Only the work and indirect entries: a sick day, Vertretungen and
        // pending requests have cards of their own above.
        <div
          className="space-y-2"
          role="list"
          aria-label="Arbeitseinträge"
        >
          {workEvents.map((ev) => {
            const child = ev.child;
            // Times that are not a real span (stored before #399) count 0 h:
            // no length and no quarter hour, but a hint to check them.
            const timesToCheck = hasTimesToCheck(ev);
            const dur =
              ev.startTime && ev.endTime
                ? formatDuration(ev.startTime, ev.endTime)
                : "";
            const childName = child
              ? `${child.firstName} ${child.lastName}`
              : null;
            // Display-only billed span on direct WORK entries; entry time stays
            // raw. On a split day the ±15 applies only to the child's earliest
            // start / latest end across the day's entries (mirrors the export).
            const flagChild = ev.childId
              ? childById.get(ev.childId)
              : undefined;
            const bounds = ev.childId
              ? workBoundsByChild.get(ev.childId)
              : undefined;
            const before =
              ev.type === "WORK" &&
              (flagChild?.vorviertelstunde ?? false) &&
              !!bounds &&
              !!ev.startTime &&
              timeToMinutes(ev.startTime) === bounds.minStart;
            const after =
              ev.type === "WORK" &&
              (flagChild?.nachviertelstunde ?? false) &&
              !!bounds &&
              !!ev.endTime &&
              timeToMinutes(ev.endTime) === bounds.maxEnd;
            const hint =
              ev.startTime && ev.endTime && !timesToCheck
                ? quarterHourHint(before, after, ev.startTime, ev.endTime)
                : null;
            const title = match(ev.type)
              .with("INDIRECT", () =>
                childName ? `Indirekt — ${childName}` : "Indirekte Leistung",
              )
              .otherwise(() => childName ?? "Arbeit");
            return (
              <Card
                key={ev.id}
                role="listitem"
                className="p-4"
              >
                <div>
                  {/* Title owns the full top line so long names never wrap
                      into the time/action; the meta row sits below it. */}
                  <p className="font-medium break-words">{title}</p>
                  <div className="mt-2 flex items-center gap-3">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span className="font-mono tabular-nums">
                        {ev.startTime}–{ev.endTime}
                      </span>
                      {timesToCheck ? (
                        <TimesToCheckBadge />
                      ) : (
                        <Badge
                          variant="secondary"
                          className="font-mono"
                        >
                          {dur}
                        </Badge>
                      )}
                      {ev.signatureKey ? (
                        <Badge
                          variant="outline"
                          className="border-emerald-200 text-emerald-700"
                        >
                          {SIGNED_LABEL}
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="border-amber-200 text-amber-700"
                        >
                          {SIGNATURE_PENDING_LABEL}
                        </Badge>
                      )}
                      {ev.signatureKey &&
                        assignedChildren.length > 1 &&
                        workEvents.filter(
                          (w) =>
                            w.signatureKey === ev.signatureKey &&
                            w.id !== ev.id,
                        ).length > 0 && (
                          <Badge variant="outline">Mehrere Kinder</Badge>
                        )}
                    </div>
                    {isOpenCorrection(ev) ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => handleReject(ev.id)}
                        disabled={busyId === ev.id}
                        className="shrink-0"
                      >
                        Ablehnen
                      </Button>
                    ) : (
                      !locked && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => handleDelete(ev)}
                          disabled={busyId === ev.id}
                          className="shrink-0"
                        >
                          Löschen
                        </Button>
                      )
                    )}
                  </div>
                  {hint && (
                    <p className="mt-1 text-xs font-medium text-amber-700">
                      inkl. {hint.label} · {hint.billed}
                    </p>
                  )}
                  {ev.note && (
                    <p className="mt-1 text-sm text-muted-foreground">
                      {ev.note}
                    </p>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {dayEvents.length === 0 &&
        dayVertretungenGrouped.length === 0 &&
        !dayPendingRequests.some((r) => r.status === "PENDING") &&
        dayPendingIndirectRequests.length === 0 && (
          <Card className="flex flex-col items-center gap-3 border-dashed py-10 text-center">
            <p className="text-sm text-muted-foreground">Keine Einträge</p>
            {!locked && (
              <Button onClick={onRequestNewEntry}>
                <Plus className="size-4" /> Eintrag hinzufügen
              </Button>
            )}
          </Card>
        )}

      {!locked && (
        <Button
          onClick={onRequestNewEntry}
          className="fixed bottom-24 right-4 size-14 rounded-full shadow-lg sm:bottom-6"
          aria-label="Neuer Eintrag"
        >
          <Plus className="size-6" />
        </Button>
      )}

      <RejectCorrectionDialog
        correctionId={askingRejectId}
        onClose={() => setAskingRejectId(null)}
        onBusyChange={setBusyId}
      />
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={question?.title ?? ""}
        description={question?.description}
        confirmLabel={question?.confirmLabel}
        variant="destructive"
        onConfirm={async () => {
          await question?.run();
        }}
      />
    </div>
  );
}
