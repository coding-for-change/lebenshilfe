"use client";

import { useEffect, useId, useState } from "react";
import { parseIsoDate } from "@/lib/dates";
import {
  scheduleCovering,
  timeBeyond,
  type TimeWindow,
} from "@/lib/assignments";
import { intersectSpans, type Span } from "@/lib/calendar-fill";
import { runAction } from "@/lib/run-action";
import { formatDate } from "@/lib/utils";
import {
  listAssignmentVersionsFromAction,
  listPlanVersionsFromAction,
} from "../../actions";

// A Zuweisung that reaches beyond the child's Stundenplan is not cut
// silently any more (decided 2026-12-24). The form asks whether the
// Stundenplan changes with it, in the same scope; "no" keeps the Zuweisung
// within the Stundenplan, and the form says what is saved then.

/** The admin's answer; null = not asked yet or not answered. */
export type ExtendAnswer = "extend" | "keep" | null;

const spanText = (spans: Span[]) =>
  spans.map((s) => `${s.start}–${s.end}`).join(", ");

const windowText = (windows: TimeWindow[]) =>
  windows
    .map((w) =>
      w.start === null || w.end === null ? "Ganzer Tag" : `${w.start}–${w.end}`,
    )
    .join(", ");

export type ScheduleExtension = {
  /** The time of the windows beyond the Stundenplan. */
  beyond: Span[];
  /** The Stundenplan with it ("ja"). */
  extended: Span[];
  /** The windows cut to the Stundenplan ("nein"); may be none. */
  kept: TimeWindow[];
};

/**
 * What saving `windows` asks about the Stundenplan `lessons` (the date's, or
 * the weekly one of the weekday). Null when there is nothing to ask: the
 * windows fit, or the child has no Stundenplan at all (the server says so).
 */
export function scheduleExtension(
  windows: TimeWindow[],
  lessons: Span[] | null,
): ScheduleExtension | null {
  if (!lessons) return null;
  const beyond = timeBeyond(windows, lessons);
  if (beyond.length === 0) return null;
  return {
    beyond,
    extended: scheduleCovering(lessons, windows),
    kept: windows.flatMap((w) =>
      w.start === null || w.end === null
        ? [w]
        : intersectSpans([{ start: w.start, end: w.end }], lessons),
    ),
  };
}

/**
 * What an answer holds for: everything that gives the question its meaning
 * (`scope`: where and from when, the Stundenplan, the time beyond it, and
 * what "ja" and "nein" save). Another key is another question, so an earlier
 * answer is forgotten: an earlier "ja" never applies to new times or to more
 * days than it was given for.
 */
export function extensionKey(
  extension: ScheduleExtension,
  lessons: Span[],
  scope: string,
): string {
  return [
    scope,
    spanText(lessons),
    spanText(extension.beyond),
    spanText(extension.extended),
    windowText(extension.kept),
  ].join("|");
}

/** The answer to the question, forgotten when it changes (`extensionKey`). */
export function useExtendAnswer(
  extension: ScheduleExtension | null,
  lessons: Span[] | null,
  scope: string,
) {
  const key =
    extension && lessons ? extensionKey(extension, lessons, scope) : "";
  const [stored, setStored] = useState<{ key: string; answer: ExtendAnswer }>({
    key: "",
    answer: null,
  });
  const answer = stored.key === key ? stored.answer : null;
  return [
    answer,
    (next: ExtendAnswer) => setStored({ key, answer: next }),
  ] as const;
}

/**
 * What a change "Ab diesem Datum" from `date` replaces, by the start dates
 * of the later versions (after `date`):
 * - `weekday`: the child's Stundenplan versions of that weekday;
 * - `profileId`: that Schulbegleiter's Zuweisung versions with the child, of
 *   the date's weekday.
 */
export type LaterVersionsOf = { childId: string; date: string } & (
  { weekday: number } | { profileId: string }
);

/**
 * Start dates of the later versions a change replaces (LaterVersionsOf),
 * loaded for `of`; none while `of` is null, or until they are loaded.
 */
export function useLaterVersions(of: LaterVersionsOf | null): string[] {
  const childId = of?.childId ?? "";
  const date = of?.date ?? "";
  const weekday = of && "weekday" in of ? of.weekday : null;
  const profileId = of && "profileId" in of ? of.profileId : null;
  const key = of ? [childId, date, weekday, profileId].join("|") : "";
  const [loaded, setLoaded] = useState<{ key: string; dates: string[] }>({
    key: "",
    dates: [],
  });
  useEffect(() => {
    if (!childId || !date) return;
    let cancelled = false;
    const dates =
      profileId !== null
        ? runAction(listAssignmentVersionsFromAction(childId, profileId, date))
        : runAction(listPlanVersionsFromAction(childId, date)).then((rows) =>
            rows.filter((r) => r.weekday === weekday).map((r) => r.validFrom),
          );
    dates
      .then((list) => list.filter((d) => d > date))
      .catch(() => [])
      .then((list) => {
        if (!cancelled) setLoaded({ key, dates: list });
      });
    return () => {
      cancelled = true;
    };
  }, [key, childId, date, weekday, profileId]);
  return of && loaded.key === key ? loaded.dates : [];
}

/**
 * The question: "Der Stundenplan von Paul Koch an diesem Tag: 08:00–13:00.
 * Die Zuweisung reicht darüber hinaus (13:00–14:00 Uhr)." with "ja" (the
 * Stundenplan with it, `scopeLabel` "für diesen Tag" / "ab diesem Datum")
 * and "nein" (what stays within it).
 */
export function ScheduleExtensionQuestion({
  childName,
  where,
  scopeLabel,
  lessons,
  extension,
  answer,
  onAnswer,
  laterVersions = [],
  dayToo = null,
  locked = null,
}: {
  childName: string;
  /** "an diesem Tag", "montags ab 23.11.2026". */
  where: string;
  scopeLabel: string;
  lessons: Span[];
  extension: ScheduleExtension;
  answer: ExtendAnswer;
  onAnswer: (answer: ExtendAnswer) => void;
  /** Later Stundenplan versions "ja" replaces (YYYY-MM-DD). */
  laterVersions?: string[];
  /**
   * "Ab diesem Datum" from a date with a Stundenplan of its own: what "ja"
   * makes of that one too, so the date gets the time as well.
   */
  dayToo?: Span[] | null;
  /** Why the Stundenplan can't change here (no "ja"), e.g. a sick day. */
  locked?: string | null;
}) {
  const name = useId();
  const { beyond, extended, kept } = extension;
  return (
    <fieldset className="flex flex-col gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-xs text-amber-950 dark:text-amber-100">
      <legend className="sr-only">Stundenplan mit ändern?</legend>
      <p>
        {lessons.length > 0
          ? `Der Stundenplan von ${childName} ${where}: ${spanText(lessons)}.`
          : `${childName} hat ${where} laut Stundenplan keinen Unterricht.`}{" "}
        Die Zuweisung reicht darüber hinaus ({spanText(beyond)} Uhr).
      </p>
      {locked ? (
        <p className="font-medium">{locked}</p>
      ) : (
        <label className="flex cursor-pointer items-start gap-2">
          <input
            type="radio"
            name={name}
            checked={answer === "extend"}
            onChange={() => onAnswer("extend")}
            className="mt-0.5"
          />
          <span>
            Ja, Stundenplan {scopeLabel} auch auf {spanText(extended)} ändern
          </span>
        </label>
      )}
      <label className="flex cursor-pointer items-start gap-2">
        <input
          type="radio"
          name={name}
          checked={answer === "keep"}
          onChange={() => onAnswer("keep")}
          className="mt-0.5"
        />
        <span>
          {kept.length > 0
            ? `Nein, nur innerhalb des Stundenplans zuweisen: ${windowText(kept)}`
            : "Nein – dann bleibt keine Zeit zum Zuweisen"}
        </span>
      </label>
      {answer === "extend" && dayToo ? (
        <p>
          An diesem Tag gilt ein eigener Stundenplan; er wird auch auf{" "}
          {spanText(dayToo)} geändert.
        </p>
      ) : null}
      {answer === "extend" && laterVersions.length > 0 ? (
        <p className="font-medium">
          Ersetzt auch die geplante Stundenplan-Änderung ab{" "}
          {laterVersions.map((d) => formatDate(parseIsoDate(d))).join(", ")}.
        </p>
      ) : null}
    </fieldset>
  );
}

/** Why "ja" is not offered on the child's sick day ("Nur dieser Tag"). */
export const SICK_DAY_LOCKED =
  "Kind krank – an diesem Tag kann der Stundenplan nicht geändert werden.";

/** What the form says when the question is not answered. */
export const ANSWER_MISSING =
  "Bitte wählen, ob der Stundenplan mit geändert wird.";
/** What the form says when "nein" leaves nothing to save. */
export const NOTHING_KEPT =
  "Innerhalb des Stundenplans bleibt keine Zeit. Bitte die Zeit ändern.";
