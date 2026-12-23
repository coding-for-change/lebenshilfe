"use client";

import { useMemo, useState } from "react";
import { UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PageSection } from "@/components/page-section";
import { RecordCard } from "@/components/record-card";
import { SearchableTable } from "@/components/searchable-table";
import { Role } from "@/generated/prisma";
import { ROLE_LABELS } from "@/lib/roles";
import { formatDateInBerlin, getInitials } from "@/lib/utils";
import { AdminUserActions } from "./admin-user-actions";
import { InvitationActions } from "./invitation-actions";
import { InviteAdminDialog } from "./invite-admin-dialog";
import { RoleBadge } from "./role-badge";

export type AdminUserRow = {
  id: string;
  name: string;
  email: string;
  role: Role;
  createdAt: string; // ISO
  twoFactorEnabled: boolean;
  hasTwoFactorRow: boolean;
};

export type AdminInvitationRow = {
  id: string;
  email: string;
  // The name the admin entered: the invited person signs up with it, so the
  // list shows it for checking. Null on an invitation sent before the name
  // was stored.
  name: string | null;
  role: Role;
  createdAt: string; // ISO
};

// What an open invitation is titled: the name it was sent with.
function invitationTitle(invitation: AdminInvitationRow): string {
  return invitation.name ?? "Ausstehende Einladung";
}

type CombinedRow =
  | { kind: "user"; key: string; data: AdminUserRow }
  | { kind: "invitation"; key: string; data: AdminInvitationRow };

type Props = {
  users: AdminUserRow[];
  invitations: AdminInvitationRow[];
  ownerCount: number;
  currentUser: { id: string; role: Role };
};

function NameCell({ name, email }: { name: string; email: string }) {
  return (
    <div className="flex items-center gap-3">
      <div className="grid size-9 shrink-0 place-items-center rounded-full bg-muted text-xs font-semibold text-muted-foreground">
        {getInitials(name)}
      </div>
      <div className="grid leading-tight">
        <span className="font-medium">{name}</span>
        <span className="text-xs text-muted-foreground">{email}</span>
      </div>
    </div>
  );
}

export function UserManagementTable({
  users,
  invitations,
  ownerCount,
  currentUser,
}: Props) {
  const [inviteOpen, setInviteOpen] = useState(false);

  const rows = useMemo<CombinedRow[]>(
    () => [
      ...users.map<CombinedRow>((u) => ({
        kind: "user",
        key: `u-${u.id}`,
        data: u,
      })),
      ...invitations.map<CombinedRow>((i) => ({
        kind: "invitation",
        key: `i-${i.id}`,
        data: i,
      })),
    ],
    [users, invitations],
  );

  return (
    <>
      <PageSection
        title="Benutzerverwaltung"
        action={
          <>
            <Button
              onClick={() => setInviteOpen(true)}
              size="icon"
              className="md:hidden"
              aria-label="Neuen Admin einladen"
            >
              <UserPlus />
            </Button>
            <Button
              onClick={() => setInviteOpen(true)}
              className="hidden md:inline-flex"
            >
              <UserPlus />
              Neuen Admin einladen
            </Button>
          </>
        }
      >
        <div className="p-4">
          <SearchableTable<CombinedRow>
            rows={rows}
            placeholder="Nach Name, E-Mail oder Rolle suchen…"
            filterBy={(row, q) => {
              // By the role's name as the badge shows it ("Hauptadmin"),
              // not its code (OWNER).
              const role = ROLE_LABELS[row.data.role].toLowerCase();
              if (row.kind === "user") {
                return (
                  row.data.name.toLowerCase().includes(q) ||
                  row.data.email.toLowerCase().includes(q) ||
                  role.includes(q)
                );
              }
              return (
                (row.data.name ?? "").toLowerCase().includes(q) ||
                row.data.email.toLowerCase().includes(q) ||
                role.includes(q) ||
                "eingeladen".includes(q)
              );
            }}
            emptyState={
              <div className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">
                Keine Admins oder Einladungen gefunden.
              </div>
            }
            getRowKey={(row) => row.key}
            renderCard={(row) => {
              const isSelf =
                row.kind === "user" && row.data.id === currentUser.id;
              return (
                <RecordCard
                  title={
                    row.kind === "user"
                      ? isSelf
                        ? `${row.data.name} (Sie)`
                        : row.data.name
                      : invitationTitle(row.data)
                  }
                  subtitle={row.data.email}
                  badges={
                    row.kind === "user" ? (
                      <RoleBadge
                        variant={
                          row.data.role === Role.OWNER ? "OWNER" : "ADMIN"
                        }
                      />
                    ) : (
                      <>
                        <RoleBadge variant="PENDING" />
                        <RoleBadge
                          variant={
                            row.data.role === Role.OWNER ? "OWNER" : "ADMIN"
                          }
                        />
                      </>
                    )
                  }
                  meta={`Hinzugefügt: ${formatDateInBerlin(row.data.createdAt)}`}
                  action={
                    row.kind === "user" ? (
                      <AdminUserActions
                        user={row.data}
                        currentUser={currentUser}
                        ownerCount={ownerCount}
                      />
                    ) : (
                      <InvitationActions
                        invitation={row.data}
                        currentUser={currentUser}
                      />
                    )
                  }
                />
              );
            }}
          >
            {(filtered) => (
              <Table>
                <TableHeader className="bg-muted/50">
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Rolle</TableHead>
                    <TableHead>Hinzugefügt</TableHead>
                    <TableHead className="w-12 text-right">Aktion</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map((row) => {
                    const isSelf =
                      row.kind === "user" && row.data.id === currentUser.id;

                    return (
                      <TableRow key={row.key}>
                        <TableCell>
                          {row.kind === "user" ? (
                            <NameCell
                              name={
                                isSelf
                                  ? `${row.data.name} (Sie)`
                                  : row.data.name
                              }
                              email={row.data.email}
                            />
                          ) : (
                            <NameCell
                              name={invitationTitle(row.data)}
                              email={row.data.email}
                            />
                          )}
                        </TableCell>
                        <TableCell>
                          {row.kind === "user" ? (
                            <RoleBadge
                              variant={
                                row.data.role === Role.OWNER ? "OWNER" : "ADMIN"
                              }
                            />
                          ) : (
                            <div className="flex items-center gap-2">
                              <RoleBadge variant="PENDING" />
                              <RoleBadge
                                variant={
                                  row.data.role === Role.OWNER
                                    ? "OWNER"
                                    : "ADMIN"
                                }
                              />
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {formatDateInBerlin(row.data.createdAt)}
                        </TableCell>
                        <TableCell className="text-right">
                          {row.kind === "user" ? (
                            <AdminUserActions
                              user={row.data}
                              currentUser={currentUser}
                              ownerCount={ownerCount}
                            />
                          ) : (
                            <InvitationActions
                              invitation={row.data}
                              currentUser={currentUser}
                            />
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </SearchableTable>
        </div>
      </PageSection>

      <InviteAdminDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        currentUserRole={currentUser.role}
      />
    </>
  );
}
