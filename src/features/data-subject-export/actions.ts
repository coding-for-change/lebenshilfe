"use server";

import { serverAction } from "@/lib/server-action";

import { requireOwner } from "@/lib/auth-guards";
import { auditActor } from "@/lib/audit";
import { exportChildData } from "@/use-cases/export-child-data";
import { exportPersonData } from "@/use-cases/export-person-data";
import type {
  ChildExportRequest,
  DataExportResult,
  PersonExportRequest,
} from "./schemas";

// Data-subject access exports (Art. 15/20 DSGVO). Only the Hauptadmin may
// create them: the organisation answers data-subject requests. The ZIP is
// returned base64-encoded, like the Kostenträger export, and changes no data,
// so nothing is revalidated.

/** ZIP with the data of a Schulbegleiter (by profile) or an admin (by account). */
export const exportPersonDataAction = serverAction(
  async (input: PersonExportRequest): Promise<DataExportResult> => {
    const actor = auditActor(await requireOwner());
    return exportPersonData(actor, input);
  },
);

/** ZIP with the data of a child. */
export const exportChildDataAction = serverAction(
  async (input: ChildExportRequest): Promise<DataExportResult> => {
    const actor = auditActor(await requireOwner());
    return exportChildData(actor, input);
  },
);
