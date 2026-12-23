import "server-only";

import { CreateInvitationSchema } from "./schemas";
import {
  expireInvitationById,
  expireUnusedInvitationsForEmail,
  findInvitationById,
  findInvitationByToken,
  findNewerInvitationForEmail,
  findOpenInvitationsByEmail,
  listInvitationsForDataExport,
  listPendingInvitationsByRoles,
  processNewInvitation,
  getAllInvitations as fetchAllInvitations,
} from "./services";
import type { Role } from "@/generated/prisma";
import { UserError } from "@/lib/action-result";
import type { AuditActor } from "@/lib/audit";

type Invitation = NonNullable<
  Awaited<ReturnType<typeof findInvitationByToken>>
>;

export type InvitationTokenState =
  | { state: "valid"; invite: Invitation }
  | { state: "used" | "replaced" | "revoked" | "expired"; email: string }
  | { state: "notfound" };

export const InvitationFacade = {
  // Sends a new invitation. Any other open invitation for this email is closed
  // with it (in its transaction): one email has at most one working link, so
  // an old link can never decide the role (e.g. an old Schulbegleiter link
  // after an Admin invite).
  //
  // `name` is the name the admin entered for a new Admin or Hauptadmin:
  // sign-up takes it instead of the name in the request. A Schulbegleiter
  // invitation has none (null); sign-up takes their name from their profile.
  // Every caller states it, so none drops a name by leaving it out.
  async generateAndSendInvite(
    actor: AuditActor,
    email: string,
    role: Role,
    name: string | null,
  ) {
    const parsed = CreateInvitationSchema.parse({ email, role, name });
    return processNewInvitation(parsed.email, parsed.role, parsed.name, {
      actor,
      action: "USER_INVITED",
    });
  },

  // Resends with the role and name of the invitation being resent. (It used
  // to take the role of the newest invitation for the email, so a resend from
  // the Schulbegleiter list could go out as an Admin invite and vice versa.)
  // Like a new invitation, its mail says that it replaces an earlier link
  // only when a link that still worked was closed (#490).
  async regenerateAndSend(
    actor: AuditActor,
    email: string,
    role: Role,
    name: string | null,
  ) {
    const parsed = CreateInvitationSchema.parse({ email, role, name });
    return processNewInvitation(parsed.email, parsed.role, parsed.name, {
      actor,
      action: "INVITATION_RESENT",
    });
  },

  // What the onboarding page should say about a link. Never throws.
  async getTokenState(token: string): Promise<InvitationTokenState> {
    const invite = await findInvitationByToken(token);
    if (!invite) return { state: "notfound" };
    const { email } = invite;
    if (invite.isUsed) return { state: "used", email };
    if (invite.expiresAt > new Date()) return { state: "valid", invite };

    // Closed links: a resend or a later invitation replaces them, a cancel or
    // deleting the Schulbegleiter withdraws them, otherwise the 7 days ran out.
    const newer = await findNewerInvitationForEmail(email, invite.createdAt);
    if (newer?.isUsed) return { state: "used", email };
    if (newer) return { state: "replaced", email };
    if (invite.expiresAt.getTime() === 0) return { state: "revoked", email };
    return { state: "expired", email };
  },

  async listOpenByEmail(email: string) {
    return findOpenInvitationsByEmail(email);
  },

  /** Every invitation sent to these addresses, without tokens. */
  async listForDataExport(emails: string[]) {
    return listInvitationsForDataExport([...new Set(emails)]);
  },

  // Withdraws every open invitation for this email. Idempotent.
  async cancelOpenForEmail(email: string) {
    await expireUnusedInvitationsForEmail(email);
  },

  async getAllInvitations() {
    return fetchAllInvitations();
  },

  async listPendingByRoles(roles: Role[]) {
    return listPendingInvitationsByRoles(roles);
  },

  async getById(id: string) {
    return findInvitationById(id);
  },

  // Cancel a pending invitation by expiring it. Idempotent.
  async cancelById(actor: AuditActor, id: string) {
    const invitation = await findInvitationById(id);
    if (!invitation) {
      throw new UserError("Einladung nicht gefunden.");
    }
    if (invitation.isUsed) {
      throw new UserError(
        "Eingelöste Einladungen können nicht widerrufen werden.",
      );
    }
    await expireInvitationById(id, actor);
    return invitation;
  },
};
