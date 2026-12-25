"use client";

import { useId } from "react";
import { CircleHelp } from "lucide-react";
import type { OwnChildAnswer } from "@/lib/own-child-answer";
import { cn } from "@/lib/utils";

/**
 * A child of the Schulbegleiter's whose name the typed one is: one they
 * support with a Zuweisung ("assigned"), or one with a Vertretung planned for
 * them that day ("planned"). `times` are that day's times of the child as
 * their day view shows them (its Stundenplan, or the Vertretung's blocks).
 */
export type OwnChildCandidate = {
  id: string;
  name: string;
  relation: "assigned" | "planned";
  times: string | null;
};

const OTHER_CHILD = "Nein, ein anderes Kind";

function question(candidates: OwnChildCandidate[]): string {
  if (candidates.length > 1) return "Meinen Sie eines dieser Kinder?";
  const [child] = candidates;
  return child.relation === "assigned"
    ? `Meinen Sie das Kind ${child.name}, das Sie begleiten?`
    : `Meinen Sie das Kind ${child.name}, für das Sie an diesem Tag als Vertretung eingetragen sind?`;
}

/** An option for one of two or more children of the same name. */
function optionLabel(child: OwnChildCandidate): string {
  const relation =
    child.relation === "assigned"
      ? "das Sie begleiten"
      : "für das Sie an diesem Tag als Vertretung eingetragen sind";
  const times = child.times
    ? child.relation === "assigned"
      ? ` (Stundenplan ${child.times})`
      : ` (${child.times})`
    : "";
  return `${child.name}, ${relation}${times}`;
}

/**
 * The entry form's question when the name typed for a Vertretung or for
 * indirect service is that of a child the Schulbegleiter sees anyway
 * (decided 2026-12-24): "Meinen Sie das Kind Mia Beispiel, das Sie
 * begleiten?" with "Ja" and "Nein, ein anderes Kind", or, for two such
 * children, one option for each of them. It shows only what their own views
 * show about their children, and it is asked whether or not a child
 * elsewhere has the name too.
 */
export function OwnChildQuestion({
  candidates,
  answer,
  onAnswer,
}: {
  candidates: OwnChildCandidate[];
  answer: OwnChildAnswer | null;
  onAnswer: (answer: OwnChildAnswer) => void;
}) {
  const id = useId();
  const options: { key: string; label: string; answer: OwnChildAnswer }[] = [
    ...candidates.map((child) => ({
      key: child.id,
      label: candidates.length > 1 ? optionLabel(child) : "Ja",
      answer: { answer: "yes" as const, childId: child.id },
    })),
    { key: "no", label: OTHER_CHILD, answer: { answer: "no" } },
  ];
  const chosen = (option: OwnChildAnswer) =>
    option.answer === "no"
      ? answer?.answer === "no"
      : answer?.answer === "yes" && answer.childId === option.childId;

  return (
    <div
      role="radiogroup"
      aria-labelledby={`${id}-question`}
      className="space-y-2 rounded-lg border border-sky-300 bg-sky-50 px-3 py-2.5 text-sm text-sky-950 dark:border-sky-800 dark:bg-sky-950/30 dark:text-sky-100"
    >
      <p
        id={`${id}-question`}
        className="flex items-start gap-1.5 font-medium"
      >
        <CircleHelp
          aria-hidden
          className="mt-0.5 size-4 shrink-0"
        />
        <span>{question(candidates)}</span>
      </p>
      <div className="grid gap-1.5">
        {options.map((option) => (
          <label
            key={option.key}
            className={cn(
              "flex cursor-pointer items-center gap-2 rounded-md border bg-background px-3 py-2 text-foreground",
              chosen(option.answer)
                ? "border-sky-600 ring-1 ring-sky-600"
                : "border-border hover:bg-accent",
            )}
          >
            <input
              type="radio"
              name={`${id}-answer`}
              checked={chosen(option.answer)}
              onChange={() => onAnswer(option.answer)}
              className="size-4 shrink-0 accent-sky-700"
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
      {answer?.answer === "no" && (
        <p className="text-xs text-sky-900 dark:text-sky-200">
          Die Verwaltung prüft den Namen und ordnet den Eintrag dem richtigen
          Kind zu.
        </p>
      )}
    </div>
  );
}
