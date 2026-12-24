import "server-only";

import { Role, SchulbegleiterStatus } from "@/generated/prisma";
import {
  CreateSchulbegleiterSchema,
  DELETION_CONFIRMATION_MISMATCH,
  DeleteSchulbegleiterSchema,
  lacksZvNote,
  matchesDeletionConfirmation,
  UpdateSchulbegleiterSchema,
  ZV_NOTE_REQUIRED,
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
  findProfileIdsByUserIds,
  findProfileForDataExport,
  findProfileForUpdate,
  linkUserToProfileByEmail,
  listProfiles,
  lockProfileForDeletion,
  lockWorkshopsAndListUnknown,
  recordSignatureFilesDeleted,
  runInTransaction,
  signatureFolderPrefixes,
  updateProfilePartial,
  type Db,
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

function toAttendances(workshops: CreateSchoolAssistantInput["workshops"]) {
  return workshops.map((w) => ({
    workshopId: w.workshopId,
    attendedOn: new Date(`${w.attendedOn}T00:00:00.000Z`),
  }));
}

const WORKSHOP_GONE =
  "Ein ausgewählter Workshop wurde nicht gefunden. Bitte die Ansicht neu laden.";

/**
 * Refuses attendances of a workshop that doesn't exist, typically one another
 * admin deleted while this form was open (#449). Locks the listed workshops
 * until `tx` ends, so none of them can be deleted before the attendances are
 * written.
 */
async function requireWorkshops(
  attendances: Array<{ workshopId: string }>,
  tx: Db,
) {
  const ids = attendances.map((a) => a.workshopId);
  if ((await lockWorkshopsAndListUnknown(ids, tx)).length > 0) {
    throw new UserError(WORKSHOP_GONE);
  }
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

  /** The Schulbegleiter profiles of these accounts: ids only. */
  async listProfileIdsOfUsers(userIds: string[]): Promise<string[]> {
    return findProfileIdsByUserIds(userIds);
  },

  async create(input: CreateSchoolAssistantInput) {
    const parsed = CreateSchulbegleiterSchema.parse(input);

    const existing = await findProfileByEmail(parsed.email);
    if (existing) {
      throw new UserError(
        "Ein Schulbegleiter mit dieser E-Mail existiert bereits.",
      );
    }

    const attendances = toAttendances(parsed.workshops);
    const created = await runInTransaction(async (tx) => {
      await requireWorkshops(attendances, tx);
      return createProfileWithAttendances(
        {
          email: parsed.email,
          name: parsed.name,
          fields: toFields(parsed),
          attendances,
        },
        tx,
      );
    });
    logBusinessEvent("SCHOOL_ASSISTANT_CREATED", { profileId: created.id });
    return created;
  },

  /**
   * Changes the fields that are sent and keeps the others as stored. The
   * detail sheet sends only what changed. One transaction, with the profile
   * locked first, so the rules below read what is stored at that moment.
   */
  async update(profileId: string, input: UpdateSchoolAssistantInput) {
    const parsed = UpdateSchulbegleiterSchema.parse(input);
    return runInTransaction(async (tx) => {
      const existing = await findProfileForUpdate(profileId, tx);
      if (!existing) {
        throw new UserError("Schulbegleiter nicht gefunden.");
      }

      // "ZV neu nach Bescheid" needs a note, as when the Schulbegleiter was
      // created (#434). What isn't sent counts as stored: turning ZV on
      // without a note is refused, and so is emptying the note while ZV
      // stays on. Checked only when ZV or its note changes, so a profile
      // stored without a note before can still be changed otherwise.
      if (
        parsed.zvNeuNachBescheid !== undefined ||
        parsed.zvNeuNote !== undefined
      ) {
        const zvActive = parsed.zvNeuNachBescheid ?? existing.zvNeuNachBescheid;
        const zvNote =
          parsed.zvNeuNote !== undefined
            ? parsed.zvNeuNote
            : existing.zvNeuNote;
        if (lacksZvNote(zvActive, zvNote)) {
          throw new UserError(ZV_NOTE_REQUIRED);
        }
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
          ? toAttendances(parsed.workshops)
          : undefined;
      if (attendances) await requireWorkshops(attendances, tx);

      return updateProfilePartial({ profileId, patch, attendances }, tx);
    });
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
    const confirmed = matchesDeletionConfirmation(parsed.confirmation);

    // One transaction, with the profile and its account locked first: the
    // summary the confirmation is checked against, the audit record and the
    // signature keys all describe exactly the rows the delete removes.
    // What really happens is still decided by the delete itself, not by the
    // read: deleteProfileById removes the account only if it is a
    // Schulbegleiter login at that moment, and only with the typed phrase.
    let deletion: {
      summary: SchoolAssistantDeletionSummary;
      deleted: NonNullable<Awaited<ReturnType<typeof deleteProfileById>>>;
    };
    try {
      deletion = await runInTransaction(async (tx) => {
        await lockProfileForDeletion(profileId, tx);
        const impact = await findDeletionImpact(profileId, tx);
        if (!impact) {
          throw new UserError("Schulbegleiter nicht gefunden.");
        }
        const confirmedSummary = toDeletionSummary(impact);
        if (confirmedSummary.requiresTypedConfirmation && !confirmed) {
          throw new UserError(DELETION_CONFIRMATION_MISMATCH);
        }

        const deleted = await deleteProfileById(
          profileId,
          {
            allowAccountDeletion: confirmed,
            audit: { actor, details: toDeletionAuditDetails(confirmedSummary) },
          },
          tx,
        );
        if (!deleted) {
          throw new UserError("Schulbegleiter nicht gefunden.");
        }
        return {
          summary: toDeletionSummary(impact, deleted.deletedAccountId !== null),
          deleted,
        };
      });
    } catch (error) {
      if (error instanceof AccountDeletionNotAllowedError) {
        throw new UserError(DELETION_CONFIRMATION_MISMATCH);
      }
      throw error;
    }
    const { summary, deleted } = deletion;
    const userId = deleted.deletedAccountId;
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
    const signatureFiles = { deleted: files.deleted, failed };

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
