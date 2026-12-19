import "server-only";

import { createHash } from "crypto";
import {
  ExportRequestSchema,
  PoolExportRequestSchema,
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
import { isWeekend, shiftTime, spanMinutes, timeToMinutes } from "@/lib/dates";
import { formatIsoDateUtc } from "@/lib/utils";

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
 * An entry's minutes; 0 without times, or for a span that is not a real one
 * (#399). The export adds up minutes and turns them into hours once, at the
 * end (#411): rounding each block or day made one hour bill 0,99 h.
 */
function eventMinutes(event: ExportEvent): number {
  if (!event.startTime || !event.endTime) return 0;
  return spanMinutes(event.startTime, event.endTime);
}

/** Total minutes of events of a given type that fall in a given calendar month. */
function sumMinutesInMonth(
  events: ExportEvent[],
  year: number,
  month: number,
  type: "WORK" | "INDIRECT",
): number {
  let total = 0;
  for (const event of events) {
    if (
      event.type === type &&
      event.date.getUTCFullYear() === year &&
      event.date.getUTCMonth() + 1 === month
    ) {
      total += eventMinutes(event);
    }
  }
  return total;
}

/**
 * Distributes `total` across slots in proportion to `weights`, with each
 * share rounded to a multiple of 0.5. Uses the largest-remainder method so
 * the rounded shares still sum to `total` (when `total` lies on the 0.5
 * grid; otherwise the sum lands on the nearest 0.5).
 */
function distributeToHalfPreserveSum(
  total: number,
  weights: number[],
): number[] {
  if (weights.length === 0) return [];

  const sumWeights = weights.reduce((sum, w) => sum + w, 0);
  const raw =
    sumWeights > 0
      ? weights.map((w) => total * (w / sumWeights))
      : weights.map(() => total / weights.length);

  const floors = raw.map((share) => Math.floor(share * 2) / 2);
  const sumFloors = floors.reduce((sum, value) => sum + value, 0);
  const gridded = Math.round(total * 2) / 2;
  const extras = Math.max(0, Math.round((gridded - sumFloors) * 2));
  if (extras === 0) return floors;

  const order = raw
    .map((share, index) => ({ index, remainder: share - floors[index] }))
    .sort((a, b) => b.remainder - a.remainder);

  const result = [...floors];
  for (let k = 0; k < extras && k < order.length; k += 1) {
    result[order[k].index] += 0.5;
  }
  return result;
}

/**
 * Per-month, per-Schulbegleiter share of the auffüllen budget. Weighted by
 * each assistant's logged INDIRECT hours; falls back to logged WORK hours;
 * finally an equal split. Rounded to 0.5 via largest-remainder so the shares
 * still sum to the approved indirect target.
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
  const totalIndirect = indirect.reduce((sum, hours) => sum + hours, 0);

  let weights: number[];
  if (totalIndirect > 0) {
    weights = indirect;
  } else {
    const direct = assistants.map((a) =>
      sumMinutesInMonth(a.events, year, month, "WORK"),
    );
    const totalDirect = direct.reduce((sum, hours) => sum + hours, 0);
    weights = totalDirect > 0 ? direct : assistants.map(() => 1);
  }

  return distributeToHalfPreserveSum(fillTarget, weights);
}

/**
 * Builds one month sheet, listing every calendar day.
 *
 * The "Indirekte Leistung" row combines real logged INDIRECT hours with the
 * optional "auffüllen" safety net: it never reports less than what was logged,
 * and (when `fillTarget` is set) tops up to the approved indirect-service
 * hours from the Bescheid.
 */
function buildMonth(
  year: number,
  month: number,
  events: ExportEvent[],
  fillTarget: number | null,
  quarterHour: { before: boolean; after: boolean },
): ExportMonth {
  const days: ExportDay[] = [];
  let directMinutes = 0;

  // INDIRECT minutes across the whole month; they don't appear in day rows,
  // only in the "Indirekte Leistung" summary line.
  const loggedIndirectMinutes = sumMinutesInMonth(
    events,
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

    const assistantNames = new Set<string>();
    const notes: string[] = [];
    const blocks: { start: string; end: string }[] = [];

    for (const event of dayEvents) {
      if (event.startTime && event.endTime) {
        blocks.push({ start: event.startTime, end: event.endTime });
      }
      if (event.user?.name) assistantNames.add(event.user.name);
      const note = event.note?.trim();
      if (note) notes.push(note);
    }

    // Vor-/Nachviertelstunde: widen the day's direct-service span by a quarter
    // hour on each enabled side. Applied once per day — to the earliest start
    // and the latest end, never per block — so a multi-block day still gains at
    // most 15 min per side. This is a billing-only convention: the underlying
    // Einträge/Historie stay untouched; the widening lives solely in the export.
    // A block that is not a real span (an impossible time, or an end that is
    // not after its start, #399) bills 0 hours and gets no quarter hour.
    const billable = blocks
      .map((block, index) => ({ block, index }))
      .filter(({ block }) => spanMinutes(block.start, block.end) > 0);
    if (billable.length > 0) {
      let earliestIndex = billable[0].index;
      let latestIndex = billable[0].index;
      for (const { block, index } of billable) {
        if (
          timeToMinutes(block.start) <
          timeToMinutes(blocks[earliestIndex].start)
        ) {
          earliestIndex = index;
        }
        if (timeToMinutes(block.end) > timeToMinutes(blocks[latestIndex].end)) {
          latestIndex = index;
        }
      }
      if (quarterHour.before) {
        blocks[earliestIndex].start = shiftTime(
          blocks[earliestIndex].start,
          -15,
        );
      }
      if (quarterHour.after) {
        blocks[latestIndex].end = shiftTime(blocks[latestIndex].end, 15);
      }
    }

    const ranges = blocks.map((block) => `${block.start} - ${block.end}`);
    const minutes = blocks.reduce(
      (sum, block) => sum + spanMinutes(block.start, block.end),
      0,
    );
    directMinutes += minutes;

    days.push({
      iso: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
      dateLabel: dateLabelShort(date),
      weekday: weekdayShort(date),
      isWeekend: isWeekend(date),
      uhrzeit: ranges.join(", "),
      // The exact sum of the day's blocks (#411); the files show it with two
      // decimals, the Excel cell holds it as it is.
      hours: minutes / 60,
      schulbegleiter: [...assistantNames].join(", "),
      bemerkungen: notes.join(" | "),
      signatureKey: dayEvents[0]?.signatureKey ?? null,
    });
  }

  const indirectMinutes = Math.max(
    loggedIndirectMinutes,
    (fillTarget ?? 0) * 60,
  );

  // Exact totals (#411): the month's minutes, turned into hours once. The
  // day rows add up to directHours, up to floating-point noise far below a
  // hundredth.
  return {
    year,
    month,
    label: monthLabel(year, month),
    days,
    directHours: directMinutes / 60,
    indirectHours: indirectMinutes / 60,
    totalHours: (directMinutes + indirectMinutes) / 60,
  };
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
    // child's approved indirect-service hours from the Bescheid.
    const fillTarget = request.fillWithIndirect
      ? (child.approvedIndirectHours ?? 0)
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
      { name: string; events: ExportEvent[] }
    >();
    for (const event of events) {
      const entry = byAssistant.get(event.userId) ?? {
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

    const sortedAssistants = [...byAssistant.values()].sort((a, b) =>
      a.name.localeCompare(b.name, "de"),
    );

    // Distribute the auffüllen budget across all assistants per month once,
    // so the rounded per-sheet shares still sum to the approved target.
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
            assistant.events,
            targetsByMonth[monthIndex][assistantIndex],
            quarterHour,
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
      { name: string; events: ExportEvent[] }
    >();
    for (const event of events) {
      const entry = byAssistant.get(event.userId) ?? {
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
      [...byAssistant.values()]
        .sort((a, b) => a.name.localeCompare(b.name, "de"))
        .map((assistant) => ({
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
