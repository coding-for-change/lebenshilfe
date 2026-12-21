"use client";

import { useId } from "react";
import { Input } from "@/components/ui/input";
import type { ChangeScope } from "@/lib/block-plan";
import { addIsoDays } from "@/lib/block-plan";
import { isValidIsoDate, todayIsoBerlin, type IsoDate } from "@/lib/dates";
import { formatDate, formatMonthYearLong } from "@/lib/utils";

type Props = {
  value: ChangeScope;
  onChange: (scope: ChangeScope) => void;
  /** The calendar date the change was started from ("Nur an diesem Tag"). */
  day: IsoDate;
  /** The weekday label of `day`, e.g. "Montag". */
  dayLabel: string;
  /**
   * The first date the change may reach, when someone it touches has
   * already handed over a month (null: no limit). "Für alle Wochen" then
   * applies from that date; an earlier date is refused by the server.
   */
  earliest: IsoDate | null;
  /** Whether "Nur an diesem Tag" is offered. */
  allowDay?: boolean;
  /** Says what a change of only that day is, e.g. a Vertretung. */
  dayHint?: string;
};

/**
 * "Ab wann gilt die Änderung?" (#516): from a date on (today by default,
 * any date can be picked), for all weeks, or only on the day the change was
 * started from.
 */
export function ScopeChoice({
  value,
  onChange,
  day,
  dayLabel,
  earliest,
  allowDay = true,
  dayHint,
}: Props) {
  const name = useId();
  const fromDate = value.kind === "from" ? value.date : null;
  const handedOver =
    earliest &&
    `${formatMonthYearLong(addIsoDays(earliest, -1))} ist bereits an die Lehrkraft übergeben`;

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">
        Ab wann gilt die Änderung?
      </legend>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="radio"
          name={name}
          checked={value.kind === "from"}
          onChange={() =>
            onChange({
              kind: "from",
              date: fromDate ?? (todayIsoBerlin() as IsoDate),
            })
          }
        />
        Ab
        <Input
          type="date"
          aria-label="Ab Datum"
          className="h-8 w-40"
          value={fromDate ?? ""}
          onFocus={() => {
            if (value.kind !== "from") {
              onChange({ kind: "from", date: todayIsoBerlin() as IsoDate });
            }
          }}
          onChange={(e) => {
            const date = e.target.value;
            if (isValidIsoDate(date)) {
              onChange({ kind: "from", date: date as IsoDate });
            }
          }}
        />
      </label>
      {value.kind === "from" && earliest && value.date < earliest ? (
        <p
          role="alert"
          className="ml-6 text-xs text-destructive"
        >
          Frühestens ab dem {formatDate(earliest)}: {handedOver}.
        </p>
      ) : null}
      <label className="flex items-center gap-2 text-sm">
        <input
          type="radio"
          name={name}
          checked={value.kind === "always"}
          onChange={() => onChange({ kind: "always" })}
        />
        Für alle Wochen
      </label>
      {value.kind === "always" && earliest ? (
        <p className="ml-6 text-xs text-muted-foreground">
          Gilt ab dem {formatDate(earliest)}: {handedOver}.
        </p>
      ) : null}
      {allowDay ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="radio"
            name={name}
            checked={value.kind === "day"}
            onChange={() => onChange({ kind: "day", date: day })}
          />
          Nur an diesem Tag ({dayLabel}, {formatDate(day)})
        </label>
      ) : null}
      {value.kind === "day" && earliest && day < earliest ? (
        <p
          role="alert"
          className="ml-6 text-xs text-destructive"
        >
          Nicht mehr möglich: {handedOver}.
        </p>
      ) : value.kind === "day" && dayHint ? (
        <p className="ml-6 text-xs text-muted-foreground">{dayHint}</p>
      ) : null}
    </fieldset>
  );
}
