import "server-only";

import { createHash } from "crypto";
import {
  ExportRequestSchema,
  PoolExportRequestSchema,
  type DaySignature,
  type ExportDay,
  type ExportDocument,
  type ExportFile,
  type ExportMonth,
  type ExportRequest,
  type PoolExportRequest,
  type UnsignedEntry,
} from "./schemas";
import {
  findChildForExport,
  findPoolForExport,
  insertExportAuditRecord,
  listEventsForChildInRange,
  listEventsForPoolInRange,
  listUnsignedEventsForChildInRange,
  listUnsignedEventsForPoolInRange,
  type ExportEvent,
} from "./services";
import type { AuditActor } from "@/lib/audit";
import {
  dateLabelShort,
  daysInMonth,
  monthLabel,
  weekdayShort,
} from "./format";
import { UserError } from "@/lib/action-result";
import {
  addQuarterHours,
  billedMinutes,
  blocksOf,
  mergeOwnOverlaps,
  type QuarterHours,
} from "@/lib/billed-minutes";
import { isWeekend, spanMinutes } from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";
import { splitInHundredths } from "./shares";

function utcDate(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month - 1, day));
}

/** Inclusive list of `{ year, month }` markers between two months. */
function monthsInRange(
  from: { year: number; month: number },
  to: { year: number; month: number },
): { year: number; month: number }[] {
  const result: { year: number; month: number }[] = [];
  let year = from.year;
  let month = from.month;
  while (year < to.year || (year === to.year && month <= to.month)) {
    result.push({ year, month });
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return result;
}

/**
 * Total minutes of events of a given type that fall in a given calendar
 * month, each Schulbegleiter's overlapping entries of a day counted once
 * (#412). The export adds up minutes and turns them into hours once, at the
 * end (#411): rounding each block or day made one hour bill 0,99 h.
 */
function sumMinutesInMonth(
  events: ExportEvent[],
  year: number,
  month: number,
  type: "WORK" | "INDIRECT",
): number {
  return billedMinutes(
    events.filter(
      (event) =>
        event.type === type &&
        event.date.getUTCFullYear() === year &&
        event.date.getUTCMonth() + 1 === month,
    ),
  );
}

/**
 * Whole hundredths of an hour in `hours`. The approved hours are stored with
 * two decimals (Decimal(6, 2)), so this is exact: 3.34 h is 334.
 */
function toHundredths(hours: number): number {
  return Math.round(hours * 100);
}

/**
 * Whether `hundredths` of an hour are more than `minutes`, counted in whole
 * numbers: k hundredths are k × 60 / 100 minutes.
 */
function isMoreThan(hundredths: number, minutes: number): boolean {
  return hundredths * 60 > minutes * 100;
}

/**
 * Per-month, per-Schulbegleiter share of the auffüllen target, in whole
 * hundredths of an hour, as `fillTarget` is. Weighted by each assistant's
 * logged INDIRECT minutes; falls back to logged WORK minutes; finally an
 * equal split. `assistants` come in sheet order (bySheetOrder).
 *
 * The shares are whole hundredths, split by the largest remainder with ties
 * in sheet order (decided 2026-12-21; exact before, #410), so what the sheets
 * print adds up to what the combined export prints (but for the rare case
 * below): 10 h between three is 3,34 + 3,33 + 3,33 = 10,00, not 3,33 three
 * times. What the sheets bill
 * (buildMonth bills the share, or what was logged when that is more):
 * - Approved hours no more than was logged in the month: nothing is topped
 *   up, every share is 0 and each sheet bills what its Schulbegleiter
 *   logged, together exactly what the combined export bills. (A share
 *   rounded up could otherwise bill up to a hundredth more than was logged.)
 * - Approved hours more than was logged (always so when nobody logged
 *   indirect time): each sheet bills its share, and the shares add up to
 *   the approved hours, which the combined export bills. A rare
 *   consequence of this simple rule (the hundredths left over go by
 *   remainder only, not to whoever would fall below what they logged): a
 *   share can round down below what its Schulbegleiter logged, only when
 *   their part of the top-up is under a hundredth of an hour. That sheet
 *   then prints and bills what was logged, less than a hundredth more than
 *   its share, so the sheets bill up to 0,01 h per such Schulbegleiter more
 *   than the combined export. With four or more sheets their printed values
 *   can then also add up to 0,01 more (22,58 against 22,57).
 */
function monthlyFillTargets(
  fillTarget: number | null,
  year: number,
  month: number,
  assistants: { events: ExportEvent[] }[],
): (number | null)[] {
  if (fillTarget == null || fillTarget <= 0) {
    return assistants.map(() => fillTarget);
  }

  const indirect = assistants.map((a) =>
    sumMinutesInMonth(a.events, year, month, "INDIRECT"),
  );
  const totalIndirect = indirect.reduce((sum, minutes) => sum + minutes, 0);

  if (!isMoreThan(fillTarget, totalIndirect)) {
    return assistants.map(() => 0);
  }

  let weights: number[];
  if (totalIndirect > 0) {
    weights = indirect;
  } else {
    const direct = assistants.map((a) =>
      sumMinutesInMonth(a.events, year, month, "WORK"),
    );
    const totalDirect = direct.reduce((sum, minutes) => sum + minutes, 0);
    weights = totalDirect > 0 ? direct : assistants.map(() => 1);
  }

  return splitInHundredths(fillTarget, weights);
}

/**
 * Builds one month sheet, listing every calendar day.
 *
 * The "Indirekte Leistung" row combines real logged INDIRECT hours with the
 * optional "auffüllen" safety net: it never reports less than what was logged,
 * and (when `fillTarget` is set) tops up to the approved indirect-service
 * hours from the Bescheid, or to this sheet's share of them. `fillTarget` is
 * in whole hundredths of an hour.
 */
function buildMonth(
  year: number,
  month: number,
  events: ExportEvent[],
  fillTarget: number | null,
  quarterHour: QuarterHours,
  sheetUserId?: string,
): ExportMonth {
  const days: ExportDay[] = [];
  let directMinutes = 0;
  // The sheet of one Schulbegleiter ("Pro Schulbegleiter") lists only their
  // entries, but is built from the entries of every Schulbegleiter: the
  // quarter hours go to the child's first start and last end of the day,
  // whoever worked then, so the sheets bill what the combined export bills
  // (#395, decided 2026-12-19: once per child and day).
  const onSheet = (event: ExportEvent) =>
    sheetUserId === undefined || event.userId === sheetUserId;

  // INDIRECT minutes across the whole month; they don't appear in day rows,
  // only in the "Indirekte Leistung" summary line.
  const loggedIndirectMinutes = sumMinutesInMonth(
    events.filter(onSheet),
    year,
    month,
    "INDIRECT",
  );

  for (let day = 1; day <= daysInMonth(year, month); day += 1) {
    const date = utcDate(year, month, day);
    const dayEvents = events.filter(
      (event) =>
        event.type === "WORK" &&
        event.date.getUTCFullYear() === year &&
        event.date.getUTCMonth() + 1 === month &&
        event.date.getUTCDate() === day,
    );

    const blocks = mergeOwnOverlaps(blocksOf(dayEvents));

    // Vor-/Nachviertelstunde: once per child and day, to the earliest start
    // and the latest end of all its blocks, whoever worked then.
    addQuarterHours(blocks, quarterHour);

    const sheetEvents = dayEvents.filter(onSheet);
    const sheetBlocks = blocks.filter((block) => onSheet(block.event));
    const assistantNames = new Set<string>();
    const notes: string[] = [];
    // One signature per Schulbegleiter, that of their first entry of the day:
    // a shared day shows each one's (#413).
    const signatures = new Map<string, DaySignature>();
    for (const event of sheetEvents) {
      if (event.user?.name) assistantNames.add(event.user.name);
      const note = event.note?.trim();
      if (note) notes.push(note);
      if (event.signatureKey && !signatures.has(event.userId)) {
        signatures.set(event.userId, {
          key: event.signatureKey,
          schulbegleiterName: event.user.name,
        });
      }
    }

    const ranges = sheetBlocks.map((block) => `${block.start} - ${block.end}`);
    const minutes = sheetBlocks.reduce(
      (sum, block) => sum + spanMinutes(block.start, block.end),
      0,
    );
    directMinutes += minutes;

    days.push({
      iso: formatIsoDateUtc(date),
      dateLabel: dateLabelShort(date),
      weekday: weekdayShort(date),
      isWeekend: isWeekend(date),
      uhrzeit: ranges.join(", "),
      // The exact sum of the day's blocks (#411); the files show it with two
      // decimals, the Excel cell holds it as it is.
      hours: minutes / 60,
      schulbegleiter: [...assistantNames].join(", "),
      bemerkungen: notes.join(" | "),
      signatures: [...signatures.values()],
    });
  }

  // A topped-up line bills the very hundredths it prints: 3.34 h, not
  // 200.4 minutes turned back into 3.3399… h. Otherwise it bills the logged
  // minutes, never less.
  const fill = fillTarget ?? 0;
  const topUp = isMoreThan(fill, loggedIndirectMinutes);

  // Exact totals (#411): the month's minutes (and the hundredths of a top-up)
  // turned into hours once. A minute is 5 and a hundredth of an hour 3 of the
  // unit 1/300 h, so the sum is a whole number until that one division. The
  // day rows add up to directHours, up to floating-point noise far below a
  // hundredth.
  return {
    year,
    month,
    label: monthLabel(year, month),
    days,
    directHours: directMinutes / 60,
    indirectHours: topUp ? fill / 100 : loggedIndirectMinutes / 60,
    totalHours: topUp
      ? (directMinutes * 5 + fill * 3) / 300
      : (directMinutes + loggedIndirectMinutes) / 60,
  };
}

/**
 * The order of the "Pro Schulbegleiter" sheets: by name, and namesakes by
 * their account id. So the same namesake comes first, and keeps the file name
 * without "_2" (#413), in every export, whoever works first in the period.
 */
function bySheetOrder(
  a: { userId: string; name: string },
  b: { userId: string; name: string },
): number {
  return (
    a.name.localeCompare(b.name, "de") ||
    // The ids in plain character order, the same on every server.
    Number(a.userId > b.userId) - Number(a.userId < b.userId)
  );
}

function exportRange(request: {
  from: { year: number; month: number };
  to: { year: number; month: number };
}) {
  return {
    start: utcDate(request.from.year, request.from.month, 1),
    end: utcDate(
      request.to.month === 12 ? request.to.year + 1 : request.to.year,
      request.to.month === 12 ? 1 : request.to.month + 1,
      1,
    ),
  };
}

/**
 * The documents of an export, and what the audit record needs to know about
 * the entries in them.
 */
export type ExportBuild = {
  documents: ExportDocument[];
  /** Signed entries the documents were built from. */
  entryCount: number;
  /** The Schulbegleiter whose entries are in the export. */
  schulbegleiterUserIds: string[];
};

function exportBuild(
  documents: ExportDocument[],
  events: ExportEvent[],
): ExportBuild {
  return {
    documents,
    entryCount: events.length,
    schulbegleiterUserIds: [...new Set(events.map((e) => e.userId))].sort(),
  };
}

function monthMarker(marker: { year: number; month: number }): string {
  return `${marker.year}-${String(marker.month).padStart(2, "0")}`;
}

/** SHA-256 and size of each generated file, as the admin downloads it. */
function fileChecksums(files: ExportFile[]) {
  return files.map((file) => {
    const bytes = Buffer.from(file.base64, "base64");
    return {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      sizeBytes: bytes.length,
    };
  });
}

function toUnsignedEntries(
  events: Awaited<ReturnType<typeof listUnsignedEventsForChildInRange>>,
): UnsignedEntry[] {
  return events.map((e) => ({
    date: formatIsoDateUtc(e.date),
    schulbegleiterName: e.user.name,
    startTime: e.startTime,
    endTime: e.endTime,
    type: e.type === "INDIRECT" ? "INDIRECT" : "WORK",
    isCorrection: e.replacesEventId !== null,
  }));
}

export const CostBearerExportFacade = {
  /**
   * Entries in the export period that the Schulbegleiter has not signed yet.
   * They are never billed; the admin is told which ones still need a signature.
   */
  async findUnsignedForChild(input: ExportRequest): Promise<UnsignedEntry[]> {
    const request = ExportRequestSchema.parse(input);
    const { start, end } = exportRange(request);
    return toUnsignedEntries(
      await listUnsignedEventsForChildInRange(request.childId, start, end),
    );
  },

  async findUnsignedForPool(
    input: PoolExportRequest,
  ): Promise<UnsignedEntry[]> {
    const request = PoolExportRequestSchema.parse(input);
    const { start, end } = exportRange(request);
    return toUnsignedEntries(
      await listUnsignedEventsForPoolInRange(request.poolId, start, end),
    );
  },
  /**
   * Builds the Einsatznachweis document(s) for a child and period. Returns a
   * single document for `combined` scope, or one document per Schulbegleiter
   * for `per-assistant` scope.
   *
   * Free of HTTP/session context so it can be reused from scripts or CRON.
   */
  async build(input: ExportRequest): Promise<ExportBuild> {
    const request = ExportRequestSchema.parse(input);

    const child = await findChildForExport(request.childId);
    if (!child) {
      throw new UserError("Kind nicht gefunden.");
    }
    const childName = `${child.firstName} ${child.lastName}`.trim();

    // When "auffüllen" is on, ensure the "Indirekte Leistung" row reaches the
    // child's approved indirect-service hours from the Bescheid, in whole
    // hundredths of an hour.
    const fillTarget = request.fillWithIndirect
      ? toHundredths(child.approvedIndirectHours ?? 0)
      : null;

    // Per-child billing convention, applied to every month sheet below.
    const quarterHour = {
      before: child.vorviertelstunde,
      after: child.nachviertelstunde,
    };

    const months = monthsInRange(request.from, request.to);
    const rangeStart = utcDate(request.from.year, request.from.month, 1);
    const rangeEnd = utcDate(
      request.to.month === 12 ? request.to.year + 1 : request.to.year,
      request.to.month === 12 ? 1 : request.to.month + 1,
      1,
    );

    const events = await listEventsForChildInRange(
      request.childId,
      rangeStart,
      rangeEnd,
    );

    if (request.scope === "combined") {
      return exportBuild(
        [
          {
            subjectName: childName,
            schulbegleiterName: null,
            months: months.map((marker) =>
              buildMonth(
                marker.year,
                marker.month,
                events,
                fillTarget,
                quarterHour,
              ),
            ),
          },
        ],
        events,
      );
    }

    // per-assistant: group entries by the Schulbegleiter who logged them.
    const byAssistant = new Map<
      string,
      { userId: string; name: string; events: ExportEvent[] }
    >();
    for (const event of events) {
      const entry = byAssistant.get(event.userId) ?? {
        userId: event.userId,
        name: event.user?.name ?? "Unbekannt",
        events: [],
      };
      entry.events.push(event);
      byAssistant.set(event.userId, entry);
    }

    if (byAssistant.size === 0) {
      throw new UserError(
        "Im gewählten Zeitraum gibt es keine Einträge für dieses Kind.",
      );
    }

    const sortedAssistants = [...byAssistant.values()].sort(bySheetOrder);

    // Distribute the auffüllen budget across all assistants per month once,
    // in sheet order, so the per-sheet shares add up to the approved target.
    const targetsByMonth = months.map((marker) =>
      monthlyFillTargets(
        fillTarget,
        marker.year,
        marker.month,
        sortedAssistants,
      ),
    );

    return exportBuild(
      sortedAssistants.map((assistant, assistantIndex) => ({
        subjectName: childName,
        schulbegleiterName: assistant.name,
        months: months.map((marker, monthIndex) =>
          buildMonth(
            marker.year,
            marker.month,
            events,
            targetsByMonth[monthIndex][assistantIndex],
            quarterHour,
            assistant.userId,
          ),
        ),
      })),
      events,
    );
  },

  async buildForPool(input: PoolExportRequest): Promise<ExportBuild> {
    const request = PoolExportRequestSchema.parse(input);

    const pool = await findPoolForExport(request.poolId);
    if (!pool) {
      throw new UserError("Pool nicht gefunden.");
    }

    const noQuarterHour = { before: false, after: false };
    const months = monthsInRange(request.from, request.to);
    const rangeStart = utcDate(request.from.year, request.from.month, 1);
    const rangeEnd = utcDate(
      request.to.month === 12 ? request.to.year + 1 : request.to.year,
      request.to.month === 12 ? 1 : request.to.month + 1,
      1,
    );

    const events = await listEventsForPoolInRange(
      request.poolId,
      rangeStart,
      rangeEnd,
    );

    if (request.scope === "combined") {
      return exportBuild(
        [
          {
            subjectName: pool.name,
            schulbegleiterName: null,
            months: months.map((marker) =>
              buildMonth(
                marker.year,
                marker.month,
                events,
                null,
                noQuarterHour,
              ),
            ),
          },
        ],
        events,
      );
    }

    const byAssistant = new Map<
      string,
      { userId: string; name: string; events: ExportEvent[] }
    >();
    for (const event of events) {
      const entry = byAssistant.get(event.userId) ?? {
        userId: event.userId,
        name: event.user?.name ?? "Unbekannt",
        events: [],
      };
      entry.events.push(event);
      byAssistant.set(event.userId, entry);
    }

    if (byAssistant.size === 0) {
      throw new UserError(
        "Im gewählten Zeitraum gibt es keine Einträge für diesen Pool.",
      );
    }

    return exportBuild(
      [...byAssistant.values()].sort(bySheetOrder).map((assistant) => ({
        subjectName: pool.name,
        schulbegleiterName: assistant.name,
        months: months.map((marker) =>
          buildMonth(
            marker.year,
            marker.month,
            assistant.events,
            null,
            noQuarterHour,
          ),
        ),
      })),
      events,
    );
  },

  /**
   * Records a generated export in the audit log: its parameters, how many
   * entries went into it, and the SHA-256 checksum of each file, so a file a
   * cost bearer received can later be matched to this export. Call it after
   * the files are rendered and before they are handed out.
   */
  async recordExport(
    actor: AuditActor,
    args:
      | { request: ExportRequest; build: ExportBuild; files: ExportFile[] }
      | {
          request: PoolExportRequest;
          build: ExportBuild;
          files: ExportFile[];
        },
  ) {
    const { request, build, files } = args;
    const common = {
      format: request.format,
      scope: request.scope,
      from: monthMarker(request.from),
      to: monthMarker(request.to),
      embedSignatures: request.embedSignatures,
      exportWithoutUnsigned: request.exportWithoutUnsigned,
      entryCount: build.entryCount,
      schulbegleiterUserIds: build.schulbegleiterUserIds,
      files: fileChecksums(files),
    };
    if ("childId" in request) {
      await insertExportAuditRecord({
        actor,
        action: "COST_BEARER_EXPORT_GENERATED",
        objectType: "Child",
        objectId: request.childId,
        childId: request.childId,
        details: { ...common, fillWithIndirect: request.fillWithIndirect },
      });
    } else {
      await insertExportAuditRecord({
        actor,
        action: "POOL_EXPORT_GENERATED",
        objectType: "Pool",
        objectId: request.poolId,
        details: common,
      });
    }
  },
};
