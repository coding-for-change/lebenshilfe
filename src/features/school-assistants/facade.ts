import "server-only";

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
  AccountDeletionNotAllowedError,
  createProfileWithAttendances,
  deleteProfileById,
  deleteSignatureFiles,
  findDeletionImpact,
  findProfileByEmail,
  findProfileById,
  linkUserToProfileByEmail,
  listProfiles,
  signatureFolderPrefixes,
  updateProfilePartial,
  listWorkEventsForUser,
} from "./services";
import { logBusinessEvent, logger } from "@/lib/logger";
import { UserError } from "@/lib/action-result";
import { formatIsoDateUtc } from "@/lib/utils";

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
  // Whether the account goes with the profile. By default read from the
  // role, mirroring deleteProfileById: only a Schulbegleiter login goes. An
  // account that has since become an Admin or Hauptadmin stays, and so do its
  // entries, reports and requests. After the deletion, the caller passes what
  // deleteProfileById really did.
  deletesAccount = impact.user?.role === Role.SCHOOL_ASSISTANT,
): SchoolAssistantDeletionSummary {
  const { user } = impact;
  const counted = deletesAccount && user ? user : null;
  return {
    account: deletesAccount ? "deleted" : user ? "kept" : "none",
    requiresTypedConfirmation: deletesAccount,
    entries: {
      total: counted?.entries ?? 0,
      signed: counted?.signedEntries ?? 0,
      firstDate: counted?.firstEntryDate
        ? formatIsoDateUtc(counted.firstEntryDate)
        : null,
      lastDate: counted?.lastEntryDate
        ? formatIsoDateUtc(counted.lastEntryDate)
        : null,
      history: counted?.historyEntries ?? 0,
    },
    monthlyReports: counted?.monthlyReports ?? 0,
    requests: {
      total: counted?.requests ?? 0,
      open: counted?.openRequests ?? 0,
    },
    assignedChildren: impact.assignedChildren,
    vertretungen: impact.vertretungen,
    workshopAttendances: impact.workshopAttendances,
  };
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
   * its entries, monthly reports and requests (one database transaction),
   * then the account's signature images in object storage.
   *
   * When an account goes, `input.confirmation` must be the typed confirmation
   * phrase; this is checked here so no caller can skip it.
   *
   * Returns what was deleted, for logging and auditing by the caller.
   */
  async delete(profileId: string, input: DeleteSchoolAssistantInput) {
    const parsed = DeleteSchulbegleiterSchema.parse(input);
    const impact = await findDeletionImpact(profileId);
    if (!impact) {
      throw new UserError("Schulbegleiter nicht gefunden.");
    }
    const confirmed = matchesDeletionConfirmation(parsed.confirmation);
    if (toDeletionSummary(impact).requiresTypedConfirmation && !confirmed) {
      throw new UserError(DELETION_CONFIRMATION_MISMATCH);
    }

    // What really happens is decided inside the transaction, not by the read
    // above: the role may have changed in between (or a pending invitation
    // been accepted). An account that turns out to be a Schulbegleiter login
    // is only deleted with the typed phrase.
    let deleted: Awaited<ReturnType<typeof deleteProfileById>>;
    try {
      deleted = await deleteProfileById(profileId, {
        allowAccountDeletion: confirmed,
      });
    } catch (error) {
      if (error instanceof AccountDeletionNotAllowedError) {
        throw new UserError(DELETION_CONFIRMATION_MISMATCH);
      }
      throw error;
    }
    if (!deleted) {
      throw new UserError("Schulbegleiter nicht gefunden.");
    }
    const userId = deleted.deletedAccountId;
    const summary = toDeletionSummary(impact, userId !== null);
    if (!userId) {
      // No account went, so its files stay with its rows.
      return { summary, signatureFiles: { deleted: 0, failed: 0 } };
    }

    // The database rows are gone, so the deletion stands even if storage
    // fails. Besides the files the rows pointed at, empty the account's own
    // folders: they also hold the files of entries and Vertretungen the
    // Schulbegleiter withdrew earlier, which no row points at any more.
    const files = await deleteSignatureFiles({
      keys: deleted.signatureKeys,
      folders: signatureFolderPrefixes(userId),
    });
    const failed = files.failed.length + files.unlistedFolders.length;
    if (failed > 0) {
      // Counts only, no storage keys: they are kept out of the logs like
      // signatureKey (lib/logger.ts). The files left over in the account's
      // folders can be found again from the user ID.
      logger.error(
        {
          err: files.firstError,
          profileId,
          userId,
          failedFiles: files.failed.length,
          unlistedFolders: files.unlistedFolders.length,
        },
        "[school-assistants] could not delete all signature files after deleting a Schulbegleiter",
      );
    }

    return {
      summary,
      signatureFiles: { deleted: files.deleted, failed },
    };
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
};
