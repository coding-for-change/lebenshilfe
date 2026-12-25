import type { IsoDate } from "@/lib/dates";
import { MONTHS_LONG } from "@/lib/dates";
import { formatDate } from "@/lib/utils";
import { isBilledEntryType } from "./billed-entries";

/**
 * Another live version of an entry that a restore withdraws (#396), as the
 * server reports it before the admin confirms the restore
 * (ChildrenFacade.previewRestoreWorkEventAsAdmin).
 */
export type RestoreWithdrawal = {
  id: string;
  /** Whose entry it is. */
  userName: string;
  date: IsoDate;
  startTime: string | null;
  endTime: string | null;
  /** Signed: confirmed by the Schulbegleiter, or signed when they made it. */
  confirmed: boolean;
  /** An admin's correction (it replaced another version). */
  isCorrection: boolean;
};

/** The entry the admin restores, as the history shows it. */
type RestoredEntry = {
  date: IsoDate;
  type: string;
  userName: string;
  signed: boolean;
};

function describe(version: RestoreWithdrawal, restored: RestoredEntry) {
  const time =
    version.startTime && version.endTime
      ? `${version.startTime}–${version.endTime}`
      : "ganzer Tag";
  // The day only when it is not the restored entry's: a correction may have
  // moved the entry to another day.
  const when =
    version.date === restored.date
      ? time
      : `${formatDate(version.date)}, ${time}`;
  const what = version.isCorrection
    ? version.confirmed
      ? `die von ${version.userName} bereits unterschriebene Korrektur`
      : `die von ${version.userName} noch nicht unterschriebene Korrektur`
    : version.confirmed
      ? `der von ${version.userName} unterschriebene Eintrag`
      : `der noch nicht unterschriebene Eintrag von ${version.userName}`;
  return `${what} (${when})`;
}

/** A month its Schulbegleiter has handed over to the teacher. */
export type HandedOverMonth = { year: number; month: number };

const capitalize = (text: string) => text[0].toUpperCase() + text.slice(1);

/** A question in the app's own dialog: its title, and the text below it. */
export type RestoreQuestion = { title: string; description: string };

const RESTORE_TITLE = "Eintrag wiederherstellen?";

/**
 * The question the admin answers before a restore, or null when there is
 * nothing to warn about. It names every other version the restore withdraws
 * (who, which times, confirmed or not) and what that means for the bill. A
 * restored work or indirect entry comes back unsigned, so its Schulbegleiter
 * must confirm it before it is billed. Without other versions it is the old
 * question: only a signed entry that loses its signature asks.
 * When the entry's month is already handed over to the teacher, the question
 * says the restored entry is not in the signed month sum (even when it would
 * not have asked otherwise). A warning only.
 * The title is "Eintrag wiederherstellen?"; the description holds the rest,
 * its paragraphs separated by a blank line.
 */
export function restoreQuestion(
  restored: RestoredEntry,
  withdrawals: RestoreWithdrawal[],
  handedOver: HandedOverMonth | null = null,
): RestoreQuestion | null {
  const billed = isBilledEntryType(restored.type);
  const losesSignature = restored.signed && billed;
  const handedOverNote = handedOver
    ? `Der ${MONTHS_LONG[handedOver.month - 1]} ${handedOver.year} ist bereits an die Lehrkraft übergeben. Der wiederhergestellte Eintrag ist in der unterschriebenen Monatssumme nicht enthalten.`
    : null;
  if (withdrawals.length === 0) {
    const parts: string[] = [];
    if (losesSignature) {
      parts.push(
        `Die Unterschrift wird dabei entfernt. Der Eintrag wird erst wieder abgerechnet, wenn ${restored.userName} ihn in der App neu bestätigt hat.`,
      );
    }
    if (handedOverNote) parts.push(handedOverNote);
    return parts.length > 0
      ? { title: RESTORE_TITLE, description: parts.join("\n\n") }
      : null;
  }
  const parts = [
    withdrawals.length === 1
      ? `${capitalize(describe(withdrawals[0], restored))} wird zurückgenommen.`
      : `Dabei werden zurückgenommen:\n${withdrawals
          .map((w) => `– ${describe(w, restored)}`)
          .join("\n")}`,
  ];
  if (losesSignature) {
    parts.push(
      "Die Unterschrift des wiederhergestellten Eintrags wird entfernt.",
    );
  }
  if (billed) {
    parts.push(
      `${restored.userName} muss den wiederhergestellten Eintrag ${
        losesSignature ? "erneut " : ""
      }bestätigen; bis dahin wird er nicht abgerechnet.`,
    );
  }
  if (handedOverNote) parts.push(handedOverNote);
  return { title: RESTORE_TITLE, description: parts.join("\n\n") };
}
