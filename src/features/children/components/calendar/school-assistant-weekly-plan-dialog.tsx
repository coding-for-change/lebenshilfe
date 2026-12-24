"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DatePicker } from "@/components/ui/date-picker";
import { Field, FieldContent, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MobileSheet } from "@/components/mobile-sheet";
import { DAY_LABELS_DE } from "@/components/calendar/week-utils";
import { parseIsoDate, todayIsoBerlin } from "@/lib/dates";
import { runAction } from "@/lib/run-action";
import { formatDate } from "@/lib/utils";
import {
  getPlanningChildrenAction,
  saveSchoolAssistantWeeklyPlanAction,
} from "../../actions";
import { savePlanChange } from "../../emptied-vertretungen";
import { useConfirm } from "@/components/use-confirm";
import {
  NEEDS_STUNDENPLAN,
  NO_STUNDENPLAN_ON_WEEKDAY,
  type SchoolAssistantWeeklyPlanInput,
} from "../../schemas";
import type { PlanningChild, PlanningChildren } from "../../serialize";
import { DoubleBookingHint } from "./double-booking-hint";
import { PAST_START_HINT } from "./past-start-hint";
import { SchoolAssistantCombobox } from "./school-assistant-combobox";
import {
  ANSWER_MISSING,
  NOTHING_KEPT,
  ScheduleExtensionQuestion,
  extensionKey,
  scheduleExtension,
  useLaterVersions,
  type ExtendAnswer,
  type ScheduleExtension,
} from "./schedule-extension";

/** One Zuweisung window of a weekday; `childId` "" = not picked yet. */
type Row = {
  key: string;
  weekday: number;
  childId: string;
  whole: boolean;
  start: string;
  end: string;
};

let keySeq = 0;
const nextKey = () => `r${++keySeq}`;

const cellOf = (r: { childId: string; weekday: number }) =>
  `${r.childId}|${r.weekday}`;

function storedRows(children: PlanningChild[]): Row[] {
  return children.flatMap((child) =>
    child.week.flatMap(({ windows }, weekday) =>
      windows.map((w) => ({
        key: nextKey(),
        weekday,
        childId: child.id,
        whole: w.start === null || w.end === null,
        start: w.start ?? "08:00",
        end: w.end ?? "12:00",
      })),
    ),
  );
}

const toWindow = (r: Row) =>
  r.whole ? { start: null, end: null } : { start: r.start, end: r.end };

/** "Kein Stundenplan an diesem Wochentag". */
const NO_STUNDENPLAN_SENTENCE =
  NO_STUNDENPLAN_ON_WEEKDAY[0].toUpperCase() +
  NO_STUNDENPLAN_ON_WEEKDAY.slice(1);

/** The same windows, in any order. */
function sameWindows(
  a: { start: string | null; end: string | null }[],
  b: { start: string | null; end: string | null }[],
) {
  const key = (list: typeof a) =>
    list
      .map((w) => `${w.start}-${w.end}`)
      .sort()
      .join();
  return key(a) === key(b);
}

/**
 * The weekly schedule of one Schulbegleiter: with which child on which
 * weekday and when, for every week from "Gültig ab" on. Only the children and
 * weekdays edited here are saved; the rest follows the plan in effect on
 * "Gültig ab", so moving the date never copies another version over it.
 */
export function SchoolAssistantWeeklyPlanDialog({
  profileId,
  name,
  onClose,
  onSaved,
}: {
  profileId: string;
  name: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const today = todayIsoBerlin();
  const [validFrom, setValidFrom] = useState(today);
  const [loaded, setLoaded] = useState<
    (PlanningChildren & { date: string }) | null
  >(null);
  const [rows, setRows] = useState<Row[]>([]);
  /** Child and weekday (`cellOf`) of every row touched here. */
  const [edited, setEdited] = useState<ReadonlySet<string>>(new Set());
  const [weekend, setWeekend] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { ask, dialog: confirmDialog } = useConfirm();
  /** Per child and weekday: the answer, for the question it was given to. */
  const [answers, setAnswers] = useState<
    Record<string, { key: string; answer: ExtendAnswer }>
  >({});

  useEffect(() => {
    if (!validFrom) return;
    let cancelled = false;
    runAction(getPlanningChildrenAction(profileId, validFrom))
      .then((data) => {
        if (cancelled) return;
        setLoaded({ ...data, date: validFrom });
        setError(null);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Laden fehlgeschlagen.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [profileId, validFrom]);

  // The plan in effect on the date loaded, with the edits made here.
  const [shownDate, setShownDate] = useState<string | null>(null);
  if (loaded && loaded.date !== shownDate) {
    setShownDate(loaded.date);
    setRows((prev) => [
      ...storedRows(loaded.children).filter((r) => !edited.has(cellOf(r))),
      ...prev.filter((r) => !r.childId || edited.has(cellOf(r))),
    ]);
  }

  const children = loaded?.children ?? [];
  const ready = loaded !== null && loaded.date === validFrom;

  function edit(next: Row[], ...cells: { childId: string; weekday: number }[]) {
    setRows(next);
    setEdited(
      (prev) =>
        new Set([...prev, ...cells.filter((c) => c.childId).map(cellOf)]),
    );
  }

  const set = (row: Row, patch: Partial<Row>) =>
    edit(
      rows.map((r) => (r.key === row.key ? { ...r, ...patch } : r)),
      row,
      { ...row, ...patch },
    );

  const changes: SchoolAssistantWeeklyPlanInput["changes"] = [
    ...edited,
  ].flatMap((cell) => {
    const [childId, day] = cell.split("|");
    const weekday = Number(day);
    const windows = rows.filter((r) => cellOf(r) === cell).map(toWindow);
    const stored =
      children.find((c) => c.id === childId)?.week[weekday].windows ?? [];
    if (sameWindows(windows, stored)) return [];
    return [
      {
        childId,
        weekday,
        blocks: windows.map((w) =>
          w.start !== null && w.end !== null
            ? { startTime: w.start, endTime: w.end }
            : { startTime: null, endTime: null },
        ),
      },
    ];
  });
  const replaced = [
    ...new Set(
      (loaded?.later ?? [])
        .filter((v) => changes.some((c) => cellOf(c) === cellOf(v)))
        .map((v) => v.validFrom),
    ),
  ];

  // A Zuweisung needs a Stundenplan (decided by the developer 2026-12-24):
  // on a weekday the child has no lessons, a window it doesn't have yet is
  // refused here, with the row's hint, before the server would refuse it.
  const withoutLessons = changes.filter((c) => {
    const day = children.find((x) => x.id === c.childId)?.week[c.weekday];
    if (!day || day.lessons.length > 0) return false;
    return c.blocks.some(
      (b) =>
        !day.windows.some(
          (w) => w.start === b.startTime && w.end === b.endTime,
        ),
    );
  });

  // A change reaching beyond the child's weekly Stundenplan asks whether
  // the Stundenplan changes too, from "Gültig ab" (decided 2026-12-24); not
  // on a weekday without lessons, which needs a Stundenplan first.
  const questions: Question[] = changes.flatMap((c) => {
    const child = children.find((x) => x.id === c.childId);
    if (!child?.hasSchedule) return [];
    const lessons = child.week[c.weekday].lessons;
    if (lessons.length === 0) return [];
    const extension = scheduleExtension(
      c.blocks.map((b) => ({ start: b.startTime, end: b.endTime })),
      lessons,
    );
    if (!extension) return [];
    const cell = cellOf(c);
    // "Gültig ab" is part of the question: a "ja" for one date never
    // extends the Stundenplan from another.
    const key = `${cell}|${extensionKey(extension, lessons, validFrom)}`;
    return [{ cell, key, child, weekday: c.weekday, lessons, extension }];
  });
  const answerOf = (q: Question): ExtendAnswer =>
    answers[q.cell]?.key === q.key ? answers[q.cell].answer : null;
  const questionsOf = (weekday: number) =>
    questions
      .filter((q) => q.weekday === weekday)
      .map((q) => (
        <WeeklyExtensionQuestion
          key={q.cell}
          question={q}
          validFrom={validFrom}
          answer={answerOf(q)}
          onAnswer={(answer) =>
            setAnswers((prev) => ({
              ...prev,
              [q.cell]: { key: q.key, answer },
            }))
          }
        />
      ));

  async function handleSave() {
    setError(null);
    if (rows.some((r) => !r.childId)) {
      setError("Bitte in jeder Zeile ein Kind wählen.");
      return;
    }
    if (changes.length === 0) {
      onClose();
      return;
    }
    const blocked = withoutLessons[0];
    if (blocked) {
      const child = children.find((c) => c.id === blocked.childId)!;
      setError(
        `${child.name}, ${DAY_LABELS_DE[blocked.weekday]}: ${NO_STUNDENPLAN_SENTENCE}. ${NEEDS_STUNDENPLAN}`,
      );
      return;
    }
    const where = (q: Question) =>
      `${q.child.name}, ${DAY_LABELS_DE[q.weekday]}: `;
    const unanswered = questions.find((q) => answerOf(q) === null);
    if (unanswered) {
      setError(where(unanswered) + ANSWER_MISSING);
      return;
    }
    const nothingKept = questions.find(
      (q) => answerOf(q) === "keep" && q.extension.kept.length === 0,
    );
    if (nothingKept) {
      setError(where(nothingKept) + NOTHING_KEPT);
      return;
    }
    // "Ja": with the Stundenplan; "nein": only the time within it.
    const answered = changes.map((c) => {
      const q = questions.find((x) => x.cell === cellOf(c));
      if (!q) return c;
      return answerOf(q) === "extend"
        ? { ...c, extendSchedule: true as const }
        : {
            ...c,
            blocks: q.extension.kept.map((w) =>
              w.start !== null && w.end !== null
                ? { startTime: w.start, endTime: w.end }
                : { startTime: null, endTime: null },
            ),
          };
    });
    setBusy(true);
    try {
      const saved = await savePlanChange(
        (confirmed) =>
          runAction(
            saveSchoolAssistantWeeklyPlanAction({
              confirmed,
              profileId,
              validFrom,
              changes: answered,
            }),
          ),
        ask,
      );
      if (!saved) return;
      toast.success("Wöchentliche Zuweisungen gespeichert.", {
        description: [
          `Gilt ab ${formatDate(parseIsoDate(validFrom))} für alle Wochen.`,
          answered.some((c) => c.extendSchedule)
            ? "Der Stundenplan wurde mit geändert."
            : null,
        ]
          .filter(Boolean)
          .join(" "),
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Speichern fehlgeschlagen.",
      );
    } finally {
      setBusy(false);
    }
  }

  const showWeekend = weekend || rows.some((r) => r.weekday > 4);
  return (
    <MobileSheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Wöchentliche Zuweisungen"
      description={`${name} · gilt für alle Wochen ab dem gewählten Datum`}
      className="md:max-w-2xl"
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={busy}
          >
            Abbrechen
          </Button>
          <Button
            type="button"
            onClick={handleSave}
            disabled={busy || !ready}
          >
            {busy ? "Speichert…" : "Speichern"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {confirmDialog}
        <Field>
          <FieldLabel htmlFor="sb-plan-valid-from">
            <FieldContent>
              <span>Gültig ab</span>
            </FieldContent>
          </FieldLabel>
          <DatePicker
            id="sb-plan-valid-from"
            value={validFrom}
            onChange={setValidFrom}
          />
          <p className="text-xs text-muted-foreground">
            Wochen davor und Tage, die im Kalender einzeln geändert wurden,
            bleiben, wie sie sind. Reicht eine Zuweisung über den Stundenplan
            des Kindes hinaus, fragt das Formular, ob der Stundenplan mit
            geändert wird.
          </p>
          {validFrom && validFrom < today ? (
            <p className="text-xs text-muted-foreground">{PAST_START_HINT}</p>
          ) : null}
          {replaced.length > 0 ? (
            <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs text-amber-900 dark:text-amber-200">
              Ersetzt bereits geplante Änderungen ab{" "}
              {replaced.map((d) => formatDate(parseIsoDate(d))).join(", ")}.
            </p>
          ) : null}
        </Field>

        {loaded ? (
          <div className="flex flex-col gap-3">
            {(showWeekend ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2, 3, 4]).map(
              (weekday) => (
                <WeekdayRows
                  key={weekday}
                  weekday={weekday}
                  questions={questionsOf(weekday)}
                  items={children}
                  rows={rows.filter((r) => r.weekday === weekday)}
                  onAdd={() =>
                    edit([
                      ...rows,
                      {
                        key: nextKey(),
                        weekday,
                        childId: "",
                        whole: true,
                        start: "08:00",
                        end: "12:00",
                      },
                    ])
                  }
                  onChange={set}
                  onRemove={(row) =>
                    edit(
                      rows.filter((r) => r.key !== row.key),
                      row,
                    )
                  }
                />
              ),
            )}
            {showWeekend ? null : (
              <button
                type="button"
                className="self-start text-xs text-muted-foreground underline-offset-2 hover:underline"
                onClick={() => setWeekend(true)}
              >
                Samstag und Sonntag anzeigen
              </button>
            )}
          </div>
        ) : error ? null : (
          <p className="text-sm text-muted-foreground">Lädt…</p>
        )}

        {error ? (
          <p
            role="alert"
            className="text-sm text-destructive"
          >
            {error}
          </p>
        ) : null}
      </div>
    </MobileSheet>
  );
}

/**
 * "Stundenplan mit ändern?" for one child and weekday from "Gültig ab". Once
 * "ja" is picked it names the Stundenplan changes already planned for later
 * dates of that weekday, which "ja" replaces, as the child calendar's form
 * does.
 */
function WeeklyExtensionQuestion({
  question: q,
  validFrom,
  answer,
  onAnswer,
}: {
  question: Question;
  validFrom: string;
  answer: ExtendAnswer;
  onAnswer: (answer: ExtendAnswer) => void;
}) {
  const laterVersions = useLaterVersions(
    answer === "extend"
      ? { childId: q.child.id, date: validFrom, weekday: q.weekday }
      : null,
  );
  const from = formatDate(parseIsoDate(validFrom));
  return (
    <ScheduleExtensionQuestion
      childName={q.child.name}
      where={`${DAY_LABELS_DE[q.weekday].toLowerCase()}s ab ${from}`}
      scopeLabel={`ab ${from}`}
      lessons={q.lessons}
      extension={q.extension}
      answer={answer}
      onAnswer={onAnswer}
      laterVersions={laterVersions}
    />
  );
}

/** A change of one child and weekday that reaches beyond its Stundenplan. */
type Question = {
  cell: string;
  /** Changes with the times: an answer holds only for these. */
  key: string;
  child: PlanningChild;
  weekday: number;
  lessons: { start: string; end: string }[];
  extension: ScheduleExtension;
};

function WeekdayRows({
  weekday,
  questions,
  items,
  rows,
  onAdd,
  onChange,
  onRemove,
}: {
  weekday: number;
  /** "Stundenplan mit ändern?" of the weekday's changes. */
  questions: ReactNode[];
  /** The children to pick from. */
  items: PlanningChild[];
  rows: Row[];
  onAdd: () => void;
  onChange: (row: Row, patch: Partial<Row>) => void;
  onRemove: (row: Row) => void;
}) {
  const label = DAY_LABELS_DE[weekday];
  const lessonsOf = (childId: string) =>
    items.find((c) => c.id === childId)?.week[weekday].lessons ?? [];
  /** From the first lesson to the last: where a window's times start. */
  const lessonTime = (childId: string) => {
    const lessons = lessonsOf(childId);
    return lessons.length > 0
      ? { start: lessons[0].start, end: lessons[lessons.length - 1].end }
      : {};
  };
  const withLessons = items.filter((c) => c.week[weekday].lessons.length > 0);
  return (
    <section
      aria-label={label}
      className="flex flex-col gap-2 rounded-lg border p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{label}</span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={onAdd}
          disabled={withLessons.length === 0}
        >
          <Plus />
          Kind
        </Button>
      </div>
      {rows.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {withLessons.length === 0
            ? `${NO_STUNDENPLAN_SENTENCE}: Kein Kind hat dann Unterricht.`
            : "Kein Einsatz."}
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((row) => (
            <li
              key={row.key}
              className="flex flex-col gap-1.5"
            >
              <div className="flex items-center gap-2">
                <Label
                  htmlFor={`${row.key}-child`}
                  className="sr-only"
                >
                  {label} Kind
                </Label>
                <div className="min-w-0 flex-1">
                  <SchoolAssistantCombobox
                    id={`${row.key}-child`}
                    // A child without lessons then stays shown, not offered.
                    options={items.filter(
                      (c) => c.id === row.childId || withLessons.includes(c),
                    )}
                    value={row.childId || null}
                    onChange={(id) => onChange(row, { childId: id ?? "" })}
                    placeholder="Kind…"
                    required
                    modal
                  />
                </div>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={`${label}: Einsatz entfernen`}
                  onClick={() => onRemove(row)}
                >
                  <Trash2 />
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <label className="flex cursor-pointer items-center gap-2 text-xs">
                  <Checkbox
                    checked={row.whole}
                    onCheckedChange={(v) =>
                      onChange(
                        row,
                        v === true
                          ? { whole: true }
                          : { whole: false, ...lessonTime(row.childId) },
                      )
                    }
                  />
                  Ganzer Tag
                </label>
                {row.whole ? null : (
                  <span className="flex items-center gap-2">
                    <Input
                      type="time"
                      step={900}
                      value={row.start}
                      onChange={(e) => onChange(row, { start: e.target.value })}
                      className="h-8 w-28"
                      aria-label={`${label} Beginn`}
                    />
                    <span className="text-muted-foreground">–</span>
                    <Input
                      type="time"
                      step={900}
                      value={row.end}
                      onChange={(e) => onChange(row, { end: e.target.value })}
                      className="h-8 w-28"
                      aria-label={`${label} Ende`}
                    />
                  </span>
                )}
              </div>
              {row.childId && lessonsOf(row.childId).length === 0 ? (
                <p className="text-xs text-amber-900 dark:text-amber-200">
                  {items.find((c) => c.id === row.childId)?.name}:{" "}
                  {NO_STUNDENPLAN_ON_WEEKDAY}. {NEEDS_STUNDENPLAN}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {questions}
      <DoubleBookingHint
        planned={items.map((c) => ({
          id: c.id,
          name: c.name,
          lessons: c.week[weekday].lessons,
          windows: rows.filter((r) => r.childId === c.id).map(toWindow),
        }))}
      />
    </section>
  );
}
