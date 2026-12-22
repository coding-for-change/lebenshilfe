import { beforeEach, describe, expect, it, vi } from "vitest";

// The real chain runs: action → use case → facade. Only the edges are mocked:
// the session, the database services, the invitations feature and the logger.
// The deletion transaction is simulated: runInTransaction hands `TX` to the
// services, so the tests can check what runs inside it.
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth-guards", () => ({
  requireAdmin: vi.fn(async () => ({ id: "admin-1", role: "ADMIN" })),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
  logBusinessEvent: vi.fn(),
}));
vi.mock("@/features/invitations/facade", () => ({
  InvitationFacade: { cancelOpenForEmail: vi.fn() },
}));
vi.mock("./services", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./services")>();
  return {
    // Plain code without database access: the real ones.
    AccountDeletionNotAllowedError: actual.AccountDeletionNotAllowedError,
    signatureFolderPrefixes: actual.signatureFolderPrefixes,
    findProfileById: vi.fn(),
    findDeletionImpact: vi.fn(),
    deleteProfileById: vi.fn(),
    deleteSignatureFiles: vi.fn(),
    runInTransaction: vi.fn(),
    lockProfileForDeletion: vi.fn(),
    recordSignatureFilesDeleted: vi.fn(),
  };
});

import { Role } from "@/generated/prisma/client";
import { InvitationFacade } from "@/features/invitations/facade";
import { logBusinessEvent, logger } from "@/lib/logger";
import { runAction } from "@/lib/run-action";
import {
  deleteSchoolAssistantAction,
  getSchoolAssistantDeletionSummaryAction,
} from "./actions";
import {
  DELETION_CONFIRMATION_MISMATCH,
  DELETION_CONFIRMATION_PHRASE,
} from "./schemas";
import * as services from "./services";

const PROFILE_ID = "profile-1";
const USER_ID = "user-1";
const ADMIN = { userId: "admin-1", role: "ADMIN" };
const TX = { transaction: "deletion" };
const USER_FOLDERS = [
  "signatures/events/user-1/",
  "signatures/monthly/user-1/",
  "signatures/vertretung-requests/user-1/",
  "signatures/indirect-requests/user-1/",
];
const ROW_KEYS = [
  "signatures/events/user-1/a.png",
  "signatures/monthly/user-1/2026-11.png",
];

type Impact = NonNullable<
  Awaited<ReturnType<typeof services.findDeletionImpact>>
>;

function impactWithAccount(role: Role = Role.SCHOOL_ASSISTANT): Impact {
  return {
    assignedChildren: 3,
    vertretungen: 2,
    workshopAttendances: 1,
    user: {
      id: USER_ID,
      role,
      entries: 412,
      signedEntries: 398,
      firstEntryDate: new Date("2025-09-03T00:00:00.000Z"),
      lastEntryDate: new Date("2026-12-10T00:00:00.000Z"),
      historyEntries: 4,
      monthlyReports: 15,
      requests: 2,
      openRequests: 1,
    },
  };
}

const pendingInvitationImpact: Impact = {
  assignedChildren: 1,
  vertretungen: 0,
  workshopAttendances: 0,
  user: null,
};

function setup(impact: Impact) {
  vi.mocked(services.findProfileById).mockResolvedValue({
    id: PROFILE_ID,
    email: "sb@example.org",
  } as Awaited<ReturnType<typeof services.findProfileById>>);
  vi.mocked(services.findDeletionImpact).mockResolvedValue(impact);
  // What the transaction does when the account is what the summary showed.
  vi.mocked(services.deleteProfileById).mockResolvedValue(
    impact.user?.role === Role.SCHOOL_ASSISTANT
      ? { deletedAccountId: USER_ID, signatureKeys: ROW_KEYS }
      : { deletedAccountId: null, signatureKeys: [] },
  );
  vi.mocked(services.deleteSignatureFiles).mockImplementation(
    async ({ keys }) => ({
      deleted: keys.length,
      failed: [],
      unlistedFolders: [],
    }),
  );
  vi.mocked(services.runInTransaction).mockImplementation(async (fn) =>
    fn(TX as never),
  );
  vi.mocked(services.recordSignatureFilesDeleted).mockResolvedValue(undefined);
}

function deleteWith(confirmation?: string) {
  return runAction(deleteSchoolAssistantAction(PROFILE_ID, { confirmation }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("deleteSchoolAssistantAction: typed confirmation", () => {
  it("rejects deleting a Schulbegleiter with an account without the phrase", async () => {
    setup(impactWithAccount());

    await expect(deleteWith(undefined)).rejects.toThrow(
      DELETION_CONFIRMATION_MISMATCH,
    );
    await expect(deleteWith("")).rejects.toThrow(
      DELETION_CONFIRMATION_MISMATCH,
    );

    expect(services.deleteProfileById).not.toHaveBeenCalled();
    expect(services.deleteSignatureFiles).not.toHaveBeenCalled();
    expect(InvitationFacade.cancelOpenForEmail).not.toHaveBeenCalled();
  });

  it("rejects a phrase with a word missing", async () => {
    setup(impactWithAccount());

    await expect(
      deleteWith("Ich bestätige, dass alle Einträge mitgelöscht werden"),
    ).rejects.toThrow(DELETION_CONFIRMATION_MISMATCH);
    expect(services.deleteProfileById).not.toHaveBeenCalled();
  });

  it("deletes with the phrase typed in lower case with ae/oe", async () => {
    setup(impactWithAccount());

    await expect(
      deleteWith(
        "ich bestaetige, dass alle eintraege des schulbegleiters mitgeloescht werden",
      ),
    ).resolves.toEqual({ success: true });

    expect(services.deleteProfileById).toHaveBeenCalledWith(
      PROFILE_ID,
      {
        allowAccountDeletion: true,
        audit: expect.objectContaining({ actor: ADMIN }),
      },
      TX,
    );
    expect(InvitationFacade.cancelOpenForEmail).toHaveBeenCalledWith(
      "sb@example.org",
    );
  });

  it("does not ask a pending invitation for the phrase", async () => {
    setup(pendingInvitationImpact);

    await expect(deleteWith(undefined)).resolves.toEqual({ success: true });
    expect(services.deleteProfileById).toHaveBeenCalledWith(
      PROFILE_ID,
      expect.objectContaining({ allowAccountDeletion: false }),
      TX,
    );
    expect(services.deleteSignatureFiles).not.toHaveBeenCalled();
  });

  it("refuses when an account turns up that the dialog did not show, e.g. an invitation accepted meanwhile", async () => {
    setup(pendingInvitationImpact);
    // The transaction finds a Schulbegleiter login and rolls back.
    vi.mocked(services.deleteProfileById).mockRejectedValue(
      new services.AccountDeletionNotAllowedError(),
    );

    await expect(deleteWith(undefined)).rejects.toThrow(
      DELETION_CONFIRMATION_MISMATCH,
    );
    expect(services.deleteSignatureFiles).not.toHaveBeenCalled();
    expect(InvitationFacade.cancelOpenForEmail).not.toHaveBeenCalled();
    expect(logBusinessEvent).not.toHaveBeenCalled();
  });

  it("refuses when the profile is gone before the deletion runs", async () => {
    setup(impactWithAccount());
    // Deleted in between, e.g. by a second admin.
    vi.mocked(services.findDeletionImpact).mockResolvedValue(null);

    await expect(deleteWith(DELETION_CONFIRMATION_PHRASE)).rejects.toThrow(
      "Schulbegleiter nicht gefunden.",
    );
    expect(services.deleteProfileById).not.toHaveBeenCalled();
    expect(services.deleteSignatureFiles).not.toHaveBeenCalled();
    expect(InvitationFacade.cancelOpenForEmail).not.toHaveBeenCalled();
  });

  it("does not ask for the phrase when the account has become an admin, and keeps its files", async () => {
    setup(impactWithAccount(Role.ADMIN));

    await expect(deleteWith(undefined)).resolves.toEqual({ success: true });
    expect(services.deleteProfileById).toHaveBeenCalledWith(
      PROFILE_ID,
      expect.objectContaining({ allowAccountDeletion: false }),
      TX,
    );
    expect(services.deleteSignatureFiles).not.toHaveBeenCalled();
  });

  it("refuses when the profile disappears during the deletion", async () => {
    setup(impactWithAccount());
    vi.mocked(services.deleteProfileById).mockResolvedValue(null);

    await expect(deleteWith(DELETION_CONFIRMATION_PHRASE)).rejects.toThrow(
      "Schulbegleiter nicht gefunden.",
    );
    expect(services.deleteSignatureFiles).not.toHaveBeenCalled();
    expect(InvitationFacade.cancelOpenForEmail).not.toHaveBeenCalled();
  });
});

describe("deleteSchoolAssistantAction: signature files", () => {
  it("removes the files the rows pointed at and the account's folders, after the database delete", async () => {
    setup(impactWithAccount());

    await deleteWith(DELETION_CONFIRMATION_PHRASE);

    expect(services.deleteSignatureFiles).toHaveBeenCalledWith({
      keys: ROW_KEYS,
      folders: USER_FOLDERS,
    });
    const dbDelete = vi.mocked(services.deleteProfileById).mock
      .invocationCallOrder[0];
    const fileDelete = vi.mocked(services.deleteSignatureFiles).mock
      .invocationCallOrder[0];
    expect(dbDelete).toBeLessThan(fileDelete);
  });

  it("keeps the files when the account was not deleted after all, e.g. it became an admin meanwhile", async () => {
    // The dialog read a Schulbegleiter login ...
    setup(impactWithAccount());
    // ... but at the moment of the delete the account was no longer one.
    vi.mocked(services.deleteProfileById).mockResolvedValue({
      deletedAccountId: null,
      signatureKeys: [],
    });

    await expect(deleteWith(DELETION_CONFIRMATION_PHRASE)).resolves.toEqual({
      success: true,
    });
    expect(services.deleteSignatureFiles).not.toHaveBeenCalled();
    expect(logBusinessEvent).toHaveBeenCalledWith(
      "SCHOOL_ASSISTANT_DELETED",
      expect.objectContaining({
        account: "kept",
        entries: 0,
        signatureFilesDeleted: 0,
      }),
    );
  });

  it("keeps the files when the database delete fails", async () => {
    setup(impactWithAccount());
    vi.mocked(services.deleteProfileById).mockRejectedValue(
      new Error("database down"),
    );

    await expect(deleteWith(DELETION_CONFIRMATION_PHRASE)).rejects.toThrow();
    expect(services.deleteSignatureFiles).not.toHaveBeenCalled();
  });

  it("logs how many files are left over, without their storage keys, and does not fail the deletion", async () => {
    setup(impactWithAccount());
    vi.mocked(services.deleteSignatureFiles).mockResolvedValue({
      deleted: 1,
      failed: ["signatures/monthly/user-1/2026-11.png"],
      unlistedFolders: ["signatures/events/user-1/"],
      firstError: new Error("storage down"),
    });

    await expect(deleteWith(DELETION_CONFIRMATION_PHRASE)).resolves.toEqual({
      success: true,
    });
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        profileId: PROFILE_ID,
        userId: USER_ID,
        failedFiles: 1,
        unlistedFolders: 1,
      }),
      expect.any(String),
    );
    // Storage keys stay out of the logs, like signatureKey (lib/logger.ts).
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain(
      "signatures/",
    );
    expect(logBusinessEvent).toHaveBeenCalledWith(
      "SCHOOL_ASSISTANT_DELETED",
      expect.objectContaining({
        signatureFilesDeleted: 1,
        signatureFilesFailed: 2,
      }),
    );
  });
});

describe("deleteSchoolAssistantAction: audit log", () => {
  it("checks and records the counts in the deletion transaction, after locking", async () => {
    setup(impactWithAccount());

    await deleteWith(DELETION_CONFIRMATION_PHRASE);

    expect(services.lockProfileForDeletion).toHaveBeenCalledWith(
      PROFILE_ID,
      TX,
    );
    expect(services.findDeletionImpact).toHaveBeenCalledWith(PROFILE_ID, TX);
    const locked = vi.mocked(services.lockProfileForDeletion).mock
      .invocationCallOrder[0];
    const counted = vi.mocked(services.findDeletionImpact).mock
      .invocationCallOrder[0];
    expect(locked).toBeLessThan(counted);
    expect(services.deleteProfileById).toHaveBeenCalledWith(
      PROFILE_ID,
      {
        allowAccountDeletion: true,
        audit: {
          actor: ADMIN,
          details: {
            account: "deleted",
            typedConfirmation: true,
            deleted: {
              entries: {
                total: 412,
                signed: 398,
                firstDate: "2025-09-03",
                lastDate: "2026-12-10",
                history: 4,
              },
              monthlyReports: 15,
              requests: { total: 2, open: 1 },
              assignedChildren: 3,
              vertretungen: 2,
              workshopAttendances: 1,
            },
          },
        },
      },
      TX,
    );
  });

  it("records the signature file deletion afterwards, with counts only", async () => {
    setup(impactWithAccount());
    vi.mocked(services.deleteSignatureFiles).mockResolvedValue({
      deleted: 1,
      failed: ["signatures/monthly/user-1/2026-11.png"],
      unlistedFolders: [],
    });

    await deleteWith(DELETION_CONFIRMATION_PHRASE);

    expect(services.recordSignatureFilesDeleted).toHaveBeenCalledWith(ADMIN, {
      profileId: PROFILE_ID,
      userId: USER_ID,
      deleted: 1,
      failed: 1,
    });
    const fileDelete = vi.mocked(services.deleteSignatureFiles).mock
      .invocationCallOrder[0];
    const recorded = vi.mocked(services.recordSignatureFilesDeleted).mock
      .invocationCallOrder[0];
    expect(fileDelete).toBeLessThan(recorded);
  });

  it("does not fail a done deletion when the file record cannot be written", async () => {
    setup(impactWithAccount());
    vi.mocked(services.recordSignatureFilesDeleted).mockRejectedValue(
      new Error("database down"),
    );

    await expect(deleteWith(DELETION_CONFIRMATION_PHRASE)).resolves.toEqual({
      success: true,
    });
    expect(InvitationFacade.cancelOpenForEmail).toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: PROFILE_ID, deleted: 2, failed: 0 }),
      expect.any(String),
    );
  });

  it("writes no file record when no account was deleted", async () => {
    setup(impactWithAccount(Role.ADMIN));

    await deleteWith(undefined);

    expect(services.recordSignatureFilesDeleted).not.toHaveBeenCalled();
  });
});

describe("getSchoolAssistantDeletionSummaryAction", () => {
  it("lists what goes with a Schulbegleiter who has an account", async () => {
    setup(impactWithAccount());

    await expect(
      runAction(getSchoolAssistantDeletionSummaryAction(PROFILE_ID)),
    ).resolves.toEqual({
      account: "deleted",
      requiresTypedConfirmation: true,
      entries: {
        total: 412,
        signed: 398,
        firstDate: "2025-09-03",
        lastDate: "2026-12-10",
        history: 4,
      },
      monthlyReports: 15,
      requests: { total: 2, open: 1 },
      assignedChildren: 3,
      vertretungen: 2,
      workshopAttendances: 1,
    });
  });

  it("refuses a profile that does not exist", async () => {
    setup(impactWithAccount());
    vi.mocked(services.findDeletionImpact).mockResolvedValue(null);

    await expect(
      runAction(getSchoolAssistantDeletionSummaryAction("no-such-profile")),
    ).rejects.toThrow("Schulbegleiter nicht gefunden.");
    expect(services.findDeletionImpact).toHaveBeenCalledWith("no-such-profile");
  });

  it("counts no entries for an account that has become an admin", async () => {
    setup(impactWithAccount(Role.OWNER));

    const summary = await runAction(
      getSchoolAssistantDeletionSummaryAction(PROFILE_ID),
    );
    expect(summary.account).toBe("kept");
    expect(summary.requiresTypedConfirmation).toBe(false);
    expect(summary.entries.total).toBe(0);
    expect(summary.monthlyReports).toBe(0);
  });
});

describe("signatureFolderPrefixes", () => {
  it("names the account's own folders, one per kind of signature", () => {
    expect(services.signatureFolderPrefixes(USER_ID)).toEqual(USER_FOLDERS);
  });

  it.each([
    ["an empty ID", ""],
    ["an ID with a slash", "user-1/../"],
    ["an ID with a space", "user 1"],
  ])(
    "refuses %s, which would widen a folder to other users' files",
    (_, id) => {
      expect(() => services.signatureFolderPrefixes(id)).toThrow(
        "Ungültige Benutzer-ID",
      );
    },
  );
});
