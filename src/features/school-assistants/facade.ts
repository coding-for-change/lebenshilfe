import { Role, SchulbegleiterStatus } from "@/generated/prisma";
import {
  CreateSchulbegleiterSchema,
  DELETION_CONFIRMATION_MISMATCH,
  DeleteSchulbegleiterSchema,
  matchesDeletionConfirmation,
  UpdateSchulbegleiterSchema,
  type CreateSchoolAssistantInput,
  type DeleteSchoolAssistantInput,
  type SchoolAssistantDeletionSummary,
  type UpdateSchoolAssistantInput,
} from "./schemas";
import {
  createProfileWithAttendances,
  deleteProfileById,
  deleteSignatureFiles,
  findDeletionImpact,
  findProfileByEmail,
  findProfileById,
  findProfileForDataExport,
  linkUserToProfileByEmail,
  listProfiles,
  listSignatureKeysForUser,
  lockProfileForDeletion,
  recordSignatureFilesDeleted,
  runInTransaction,
  updateProfilePartial,
  listWorkEventsForUser,
} from "./services";
import { logBusinessEvent, logger } from "@/lib/logger";
import { UserError } from "@/lib/action-result";
import { formatIsoDateUtc } from "@/lib/utils";
import type { AuditActor, AuditDetails } from "@/lib/audit";

function toFields(input: CreateSchoolAssistantInput) {
  return {
    leosOne: input.leosOne,
    outlook: input.outlook,
    weeklyHours: input.weeklyHours ?? null,
    zvNeuNachBescheid: input.zvNeuNachBescheid,
    zvNeuNote: input.zvNeuNachBescheid ? (input.zvNeuNote ?? null) : null,
    introductionDay: input.introductionDay
      ? new Date(`${input.introductionDay}T00:00:00.000Z`)
      : null,
  };
}

function toAttendances(input: CreateSchoolAssistantInput) {
  return input.workshops.map((w) => ({
    workshopId: w.workshopId,
    attendedOn: new Date(`${w.attendedOn}T00:00:00.000Z`),
  }));
}

type DeletionImpact = NonNullable<
  Awaited<ReturnType<typeof findDeletionImpact>>
>;

function toDeletionSummary(
  impact: DeletionImpact,
): SchoolAssistantDeletionSummary {
  const { user } = impact;
  // Mirrors deleteProfileById: only a Schulbegleiter login goes with the
  // profile. An account that has since become an Admin or Hauptadmin stays,
  // and so do its entries, reports and requests.
  const deletesAccount = !!user && user.role === Role.SCHOOL_ASSISTANT;
  return {
    account: !user ? "none" : deletesAccount ? "deleted" : "kept",
    requiresTypedConfirmation: deletesAccount,
    entries: {
      total: deletesAccount ? user.entries : 0,
      signed: deletesAccount ? user.signedEntries : 0,
      firstDate:
        deletesAccount && user.firstEntryDate
          ? formatIsoDateUtc(user.firstEntryDate)
          : null,
      lastDate:
        deletesAccount && user.lastEntryDate
          ? formatIsoDateUtc(user.lastEntryDate)
          : null,
      history: deletesAccount ? user.historyEntries : 0,
    },
    monthlyReports: deletesAccount ? user.monthlyReports : 0,
    requests: {
      total: deletesAccount ? user.requests : 0,
      open: deletesAccount ? user.openRequests : 0,
    },
    assignedChildren: impact.assignedChildren,
    vertretungen: impact.vertretungen,
    workshopAttendances: impact.workshopAttendances,
  };
}

/**
 * The audit record of a deletion keeps the summary the admin confirmed, read
 * in the deletion transaction: counts and the date range of the entries, no
 * names or other content.
 */
function toDeletionAuditDetails(
  summary: SchoolAssistantDeletionSummary,
): AuditDetails {
  const { account, requiresTypedConfirmation, ...deleted } = summary;
  return { account, typedConfirmation: requiresTypedConfirmation, deleted };
}

export const SchoolAssistantsFacade = {
  async list() {
    return listProfiles();
  },

  async getById(id: string) {
    return findProfileById(id);
  },

  async getByEmail(email: string) {
    return findProfileByEmail(email);
  },

  async create(input: CreateSchoolAssistantInput) {
    const parsed = CreateSchulbegleiterSchema.parse(input);

    const existing = await findProfileByEmail(parsed.email);
    if (existing) {
      throw new UserError(
        "Ein Schulbegleiter mit dieser E-Mail existiert bereits.",
      );
    }

    const created = await createProfileWithAttendances({
      email: parsed.email,
      name: parsed.name,
      fields: toFields(parsed),
      attendances: toAttendances(parsed),
    });
    logBusinessEvent("SCHOOL_ASSISTANT_CREATED", { profileId: created.id });
    return created;
  },

  async update(profileId: string, input: UpdateSchoolAssistantInput) {
    const parsed = UpdateSchulbegleiterSchema.parse(input);
    const existing = await findProfileById(profileId);
    if (!existing) {
      throw new UserError("Schulbegleiter nicht gefunden.");
    }

    const patch: Parameters<typeof updateProfilePartial>[0]["patch"] = {};
    if (parsed.name !== undefined) patch.name = parsed.name;
    if (parsed.leosOne !== undefined) patch.leosOne = parsed.leosOne;
    if (parsed.outlook !== undefined) patch.outlook = parsed.outlook;
    if (parsed.weeklyHours !== undefined) {
      patch.weeklyHours = parsed.weeklyHours ?? null;
    }
    if (parsed.zvNeuNachBescheid !== undefined) {
      patch.zvNeuNachBescheid = parsed.zvNeuNachBescheid;
      // Toggling off must clear the note so stale text doesn't linger.
      if (parsed.zvNeuNachBescheid === false) patch.zvNeuNote = null;
    }
    if (parsed.zvNeuNote !== undefined) {
      const isActive = parsed.zvNeuNachBescheid ?? existing.zvNeuNachBescheid;
      patch.zvNeuNote = isActive ? (parsed.zvNeuNote ?? null) : null;
    }
    if (parsed.introductionDay !== undefined) {
      patch.introductionDay = parsed.introductionDay
        ? new Date(`${parsed.introductionDay}T00:00:00.000Z`)
        : null;
    }

    const attendances =
      parsed.workshops !== undefined
        ? parsed.workshops.map((w) => ({
            workshopId: w.workshopId,
            attendedOn: new Date(`${w.attendedOn}T00:00:00.000Z`),
          }))
        : undefined;

    return updateProfilePartial({ profileId, patch, attendances });
  },

  /** What deleting this Schulbegleiter removes; null if the profile does not exist. */
  async getDeletionSummary(
    profileId: string,
  ): Promise<SchoolAssistantDeletionSummary | null> {
    const impact = await findDeletionImpact(profileId);
    return impact ? toDeletionSummary(impact) : null;
  },

  /**
   * Deletes the profile and, for a Schulbegleiter login, the account with all
   * its entries, monthly reports and requests (database cascade), then the
   * signature images in object storage.
   *
   * When an account goes, `input.confirmation` must be the typed confirmation
   * phrase; this is checked here so no caller can skip it.
   *
   * The deletion is recorded in the audit log (issue #81): the counts in the
   * same transaction as the delete, the signature files in a second record
   * once storage has answered.
   *
   * Returns what was deleted, for logging by the caller.
   */
  async delete(
    profileId: string,
    input: DeleteSchoolAssistantInput,
    actor: AuditActor,
  ) {
    const parsed = DeleteSchulbegleiterSchema.parse(input);

    // One transaction, with the profile and its account locked first: the
    // summary the confirmation is checked against, the audit record and the
    // signature keys all describe exactly the rows the delete removes.
    const { summary, userId, signatureKeys } = await runInTransaction(
      async (tx) => {
        await lockProfileForDeletion(profileId, tx);
        const impact = await findDeletionImpact(profileId, tx);
        if (!impact) {
          throw new UserError("Schulbegleiter nicht gefunden.");
        }
        const summary = toDeletionSummary(impact);
        if (
          summary.requiresTypedConfirmation &&
          !matchesDeletionConfirmation(parsed.confirmation)
        ) {
          throw new UserError(DELETION_CONFIRMATION_MISMATCH);
        }

        // Read the keys while the rows that point at the files still exist.
        const userId =
          summary.account === "deleted" ? impact.user?.id : undefined;
        const signatureKeys = userId
          ? await listSignatureKeysForUser(userId, tx)
          : [];

        await deleteProfileById(
          profileId,
          { actor, details: toDeletionAuditDetails(summary) },
          tx,
        );
        return { summary, userId, signatureKeys };
      },
    );

    // The database rows are gone, so the deletion stands even if storage
    // fails. Log the leftover keys (storage paths made of IDs, no names) so
    // they can be removed by hand.
    const files = await deleteSignatureFiles(signatureKeys);
    if (files.failed.length > 0) {
      logger.error(
        {
          err: files.firstError,
          profileId,
          userId,
          failedObjectKeys: files.failed,
        },
        "[school-assistants] could not delete signature files after deleting a Schulbegleiter",
      );
    }
    const signatureFiles = {
      deleted: files.deleted,
      failed: files.failed.length,
    };

    if (userId) {
      // Storage is outside the transaction, so this is a record of its own.
      // The deletion has already happened: a failure to record it is logged,
      // not shown to the admin as a failed deletion.
      try {
        await recordSignatureFilesDeleted(actor, {
          profileId,
          userId,
          ...signatureFiles,
        });
      } catch (err) {
        logger.error(
          { err, profileId, userId, ...signatureFiles },
          "[school-assistants] could not record the signature file deletion in the audit log",
        );
      }
    }

    return { summary, signatureFiles };
  },

  async getEmailForResend(profileId: string) {
    const profile = await findProfileById(profileId);
    if (!profile) throw new UserError("Schulbegleiter nicht gefunden.");
    if (profile.status === SchulbegleiterStatus.ACCEPTED) {
      throw new UserError(
        "Einladung kann nicht erneut gesendet werden — bereits angenommen.",
      );
    }
    return profile.email;
  },

  async linkUserToProfile(userId: string, email: string) {
    return linkUserToProfileByEmail(userId, email);
  },

  async listWorkEventsForUser(userId: string) {
    return listWorkEventsForUser(userId);
  },

  /**
   * The profile of a Schulbegleiter for a data-subject export, by profile or
   * by account. Null if there is none.
   */
  async getProfileForDataExport(
    by: { profileId: string } | { userId: string },
  ) {
    return findProfileForDataExport(
      "profileId" in by ? { id: by.profileId } : { userId: by.userId },
    );
  },
};
