"use server";

import { serverAction } from "@/lib/server-action";

import { requireAdmin } from "@/lib/auth-guards";
import { auditActor } from "@/lib/audit";
import { downloadObject } from "@/lib/storage";
import { CostBearerExportFacade } from "./facade";
import { sanitizeFileName, uniqueFileNames } from "./format";
import { renderCsv } from "./render/csv";
import { renderPdf } from "./render/pdf";
import { renderXlsx } from "./render/xlsx";
import {
  ExportRequestSchema,
  PoolExportRequestSchema,
  type ExportDocument,
  type ExportFile,
  type ExportRequest,
  type MissingSignature,
  type PoolExportRequest,
  type UnsignedEntry,
} from "./schemas";

const MIME_TYPES: Record<ExportRequest["format"], string> = {
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv;charset=utf-8",
};

// `unsigned` non-empty with no files: nothing was exported yet; the admin decides.
// `unsigned` non-empty with files: exported without those entries, as chosen.
// `missingSignatures`: signatures the PDF should show but could not load; the
// files are delivered all the same, and the admin is told (#94).
type ExportResult = {
  files: ExportFile[];
  unsigned: UnsignedEntry[];
  missingSignatures: MissingSignature[];
};

function periodFilePart(request: {
  from: { year: number; month: number };
  to: { year: number; month: number };
}): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const from = `${request.from.year}-${pad(request.from.month)}`;
  const to = `${request.to.year}-${pad(request.to.month)}`;
  return from === to ? from : `${from}_bis_${to}`;
}

async function renderDocuments(
  documents: ExportDocument[],
  format: ExportRequest["format"],
  period: string,
  signatures: Map<string, Buffer> | undefined,
): Promise<Omit<ExportResult, "unsigned">> {
  const rendered: { name: string; bytes: Buffer }[] = [];
  const missingSignatures: MissingSignature[] = [];
  for (const doc of documents) {
    let bytes: Buffer;
    if (format === "csv") {
      bytes = renderCsv(doc);
    } else if (format === "xlsx") {
      bytes = await renderXlsx(doc);
    } else {
      const pdf = await renderPdf(doc, signatures);
      bytes = pdf.bytes;
      missingSignatures.push(...pdf.missingSignatures);
    }

    const namePart = doc.schulbegleiterName
      ? `${doc.subjectName}_${doc.schulbegleiterName}`
      : doc.subjectName;
    rendered.push({
      name: `${sanitizeFileName(`Einsatznachweis_${namePart}_${period}`)}.${format}`,
      bytes,
    });
  }

  const names = uniqueFileNames(rendered.map((file) => file.name));
  return {
    files: rendered.map((file, index) => ({
      filename: names[index],
      mimeType: MIME_TYPES[format],
      base64: file.bytes.toString("base64"),
    })),
    // By day, across the files; within a day as the rows list them.
    missingSignatures: missingSignatures.sort((a, b) =>
      a.date.localeCompare(b.date),
    ),
  };
}

/**
 * Fetches every signature the documents show from the storage. One that
 * fails is left out; the PDF reports it as missing.
 */
async function collectSignatures(
  documents: ExportDocument[],
): Promise<Map<string, Buffer>> {
  const keys = new Set<string>();
  for (const doc of documents) {
    for (const month of doc.months) {
      for (const day of month.days) {
        for (const signature of day.signatures) keys.add(signature.key);
      }
    }
  }
  const entries = await Promise.all(
    [...keys].map(async (key) => {
      try {
        return [key, await downloadObject(key)] as const;
      } catch {
        return null;
      }
    }),
  );
  return new Map(
    entries.filter((entry): entry is [string, Buffer] => entry !== null),
  );
}

/**
 * Builds the Kostenträger-Einsatznachweis export for a child. Returns one file
 * for `combined` scope, or one file per Schulbegleiter for `per-assistant`
 * scope. Files are base64-encoded for transport to the client.
 */
export const generateCostBearerExportAction = serverAction(
  async (input: ExportRequest): Promise<ExportResult> => {
    const actor = auditActor(await requireAdmin());
    const request = ExportRequestSchema.parse(input);

    // Only signed entries are billed. If the period has entries still waiting
    // for the Schulbegleiter's signature, tell the admin which ones first.
    const unsigned = await CostBearerExportFacade.findUnsignedForChild(request);
    if (unsigned.length > 0 && !request.exportWithoutUnsigned) {
      return { files: [], unsigned, missingSignatures: [] };
    }

    const build = await CostBearerExportFacade.build(request);
    const { documents } = build;
    const period = periodFilePart(request);

    const signatures =
      request.format === "pdf" && request.embedSignatures
        ? await collectSignatures(documents)
        : undefined;

    const { files, missingSignatures } = await renderDocuments(
      documents,
      request.format,
      period,
      signatures,
    );
    // No file leaves the server without its audit record.
    await CostBearerExportFacade.recordExport(actor, { request, build, files });
    return { files, unsigned, missingSignatures };
  },
);

/**
 * Builds the Einsatznachweis export for a pool. Returns one file for `combined`
 * scope, or one file per Schulbegleiter for `per-assistant` scope.
 */
export const generatePoolExportAction = serverAction(
  async (input: PoolExportRequest): Promise<ExportResult> => {
    const actor = auditActor(await requireAdmin());
    const request = PoolExportRequestSchema.parse(input);

    const unsigned = await CostBearerExportFacade.findUnsignedForPool(request);
    if (unsigned.length > 0 && !request.exportWithoutUnsigned) {
      return { files: [], unsigned, missingSignatures: [] };
    }

    const build = await CostBearerExportFacade.buildForPool(request);
    const { documents } = build;
    const period = periodFilePart(request);

    const signatures =
      request.format === "pdf" && request.embedSignatures
        ? await collectSignatures(documents)
        : undefined;

    const { files, missingSignatures } = await renderDocuments(
      documents,
      request.format,
      period,
      signatures,
    );
    // No file leaves the server without its audit record.
    await CostBearerExportFacade.recordExport(actor, { request, build, files });
    return { files, unsigned, missingSignatures };
  },
);
