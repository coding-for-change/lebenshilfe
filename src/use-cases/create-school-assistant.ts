import { Role } from "@/generated/prisma";
import { requireAdmin } from "@/lib/auth-guards";
import { InvitationFacade } from "@/features/invitations/facade";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { UserFacade } from "@/features/users/facade";
import type { CreateSchoolAssistantInput } from "@/features/school-assistants/schemas";
import { errorFields, logBusinessEvent, logger } from "@/lib/logger";
import { UserError } from "@/lib/action-result";
import { auditActor } from "@/lib/audit";

/**
 * An admin creates a new Schulbegleiter:
 * 1. Persist profile + workshop attendances (status = INVITATION_PENDING).
 * 2. Send invitation email so the person can sign up.
 *
 * The profile stays when step 2 fails (#435): `invitationSent` is false, and
 * the admin sends the invitation again from the list ("Einladung erneut
 * senden").
 */
export async function createSchoolAssistantUseCase(
  input: CreateSchoolAssistantInput,
): Promise<{ name: string; invitationSent: boolean }> {
  const actor = await requireAdmin();

  // An email that already has an account (e.g. an admin) can never accept a
  // Schulbegleiter invitation; refuse instead of creating an entry that stays
  // "Einladung ausstehend" forever.
  const email = input.email.trim().toLowerCase();
  if (await UserFacade.getByEmail(email)) {
    throw new UserError("Es existiert bereits ein Benutzer mit dieser E-Mail.");
  }
  // Sending this invitation would close an open Admin/Hauptadmin invitation for
  // the same email (one working link per email). Make the admin decide.
  const open = await InvitationFacade.listOpenByEmail(email);
  if (open.some((invite) => invite.role !== Role.SCHOOL_ASSISTANT)) {
    throw new UserError(
      "Für diese E-Mail gibt es eine offene Admin-Einladung. Bitte ziehen Sie sie zuerst in der Benutzerverwaltung zurück.",
    );
  }

  const profile = await SchoolAssistantsFacade.create(input);
  let invitation;
  try {
    // No name on the invitation: sign-up reads it from the profile, so a
    // correction the admin makes before then counts.
    invitation = await InvitationFacade.generateAndSendInvite(
      auditActor(actor),
      email,
      Role.SCHOOL_ASSISTANT,
      null,
    );
  } catch (error) {
    // Mail server down, address refused: the profile is saved, and a resend
    // replaces whatever invitation was stored. The error's name and code
    // only: its message can name the recipient.
    logger.error(
      { ...errorFields(error), profileId: profile.id },
      "[school-assistants] saved a new Schulbegleiter, but could not send the invitation",
    );
    return { name: profile.name, invitationSent: false };
  }
  // Who invited whom, by reference only (no email/PII). Only for a mail that
  // went out; the audit record USER_INVITED is written with the invitation
  // row, before the mail, so it stays when the mail fails.
  logBusinessEvent("USER_INVITED", {
    role: Role.SCHOOL_ASSISTANT,
    invitationId: invitation.id,
    invitedByUserId: actor.id,
  });

  return { name: profile.name, invitationSent: true };
}
