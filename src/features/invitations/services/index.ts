import "server-only";

import { prisma } from "@/lib/prisma";
import type { Role } from "@/generated/prisma";
import { randomBytes } from "crypto";
import { createElement } from "react";
import { sendMail } from "@/lib/mail";
import { renderEmail } from "@/lib/email/render";
import { InvitationEmail } from "@/lib/email/templates/invitation-email";
import { recordAudit, type AuditActor } from "@/lib/audit";
import { branding } from "@/lib/branding";

// The audit record refers to the invitation by id; the email stays in the
// invitation row and out of the log. Every other open invitation for the email
// is closed in the same transaction (one email has at most one working link),
// so an earlier link never stops working without the record of its successor.
// A closed invitation keeps no name: a resend has read it already, and nothing
// else needs it (data minimisation).
// `replacesEarlier` says whether a link that still worked was closed (#490):
// an earlier one that had expired or was withdrawn is closed too, but the
// mail doesn't claim to replace it.
export async function insertInvitation(
  email: string,
  token: string,
  role: Role,
  name: string | null,
  expiresAt: Date,
  audit: {
    actor: AuditActor;
    action: "USER_INVITED" | "INVITATION_RESENT";
  },
) {
  return prisma.$transaction(async (tx) => {
    // Links that still work: closing one replaces it.
    const stillWorking = await tx.invitation.updateMany({
      where: { email, isUsed: false, expiresAt: { gt: new Date() } },
      data: { expiresAt: new Date(0), name: null },
    });
    // Expired and withdrawn links are closed too, without their names.
    await tx.invitation.updateMany({
      where: { email, isUsed: false },
      data: { expiresAt: new Date(0), name: null },
    });
    const replacesEarlier = stillWorking.count > 0;
    const invitation = await tx.invitation.create({
      data: { email, token, role, name, expiresAt, isUsed: false },
    });
    await recordAudit(tx, {
      actor: audit.actor,
      action: audit.action,
      objectType: "Invitation",
      objectId: invitation.id,
      details: { role, replacesEarlier },
    });
    return { invitation, replacesEarlier };
  });
}

export async function findInvitationByToken(token: string) {
  return prisma.invitation.findUnique({ where: { token } });
}

export async function findInvitationById(id: string) {
  return prisma.invitation.findUnique({ where: { id } });
}

export async function expireInvitationById(id: string, actor: AuditActor) {
  return prisma.$transaction(async (tx) => {
    // Withdrawn: the link needs no name any more.
    const invitation = await tx.invitation.update({
      where: { id },
      data: { expiresAt: new Date(0), name: null },
    });
    await recordAudit(tx, {
      actor,
      action: "INVITATION_CANCELLED",
      objectType: "Invitation",
      objectId: id,
      details: { role: invitation.role },
    });
    return invitation;
  });
}

const SUBJECTS: Record<Role, string> = {
  SCHOOL_ASSISTANT: `Einladung: Willkommen bei der ${branding.name}`,
  ADMIN: `Einladung als Admin – ${branding.name}`,
  OWNER: `Einladung als Hauptadmin – ${branding.name}`,
};

export async function processNewInvitation(
  email: string,
  role: Role,
  name: string | null,
  audit: {
    actor: AuditActor;
    action: "USER_INVITED" | "INVITATION_RESENT";
  },
) {
  const token = randomBytes(64).toString("hex");
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

  const { invitation, replacesEarlier } = await insertInvitation(
    email,
    token,
    role,
    name,
    expiresAt,
    audit,
  );

  const inviteUrl = `${process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000"}/onboard?token=${token}`;

  const { html, text } = await renderEmail(
    createElement(InvitationEmail, { inviteUrl, role, replacesEarlier }),
  );

  await sendMail({
    to: email,
    subject: SUBJECTS[role],
    html,
    text,
  });

  return invitation;
}

/**
 * Every invitation sent to these addresses, for a data-subject export
 * (Art. 15/20 DSGVO). The token is never read.
 */
export async function listInvitationsForDataExport(emails: string[]) {
  if (emails.length === 0) return [];
  return prisma.invitation.findMany({
    where: { email: { in: emails } },
    select: {
      email: true,
      name: true,
      role: true,
      createdAt: true,
      expiresAt: true,
      isUsed: true,
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
}

export async function findOpenInvitationsByEmail(email: string) {
  return prisma.invitation.findMany({
    where: { email, isUsed: false, expiresAt: { gt: new Date() } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

// The most recent invitation for the same email created after `createdAt`, if
// any. Tells "this link was replaced by a resend" apart from "withdrawn": both
// set expiresAt to the epoch.
export async function findNewerInvitationForEmail(
  email: string,
  createdAt: Date,
) {
  return prisma.invitation.findFirst({
    where: { email, createdAt: { gt: createdAt } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

export async function getAllInvitations() {
  return prisma.invitation.findMany({
    orderBy: { createdAt: "desc" },
  });
}

export async function listPendingInvitationsByRoles(roles: Role[]) {
  return prisma.invitation.findMany({
    where: {
      isUsed: false,
      role: { in: roles },
      expiresAt: { gt: new Date() },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

export async function expireUnusedInvitationsForEmail(email: string) {
  return prisma.invitation.updateMany({
    where: { email, isUsed: false },
    data: { expiresAt: new Date(0) },
  });
}
