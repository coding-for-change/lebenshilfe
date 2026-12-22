import { describe, expect, it } from "vitest";
import { Role } from "@/generated/prisma";
import {
  canDemoteOwner,
  canInviteAsRole,
  canManageOwners,
  canManageUsers,
  canPromoteToOwner,
  canRemoveTarget,
  canResetTwoFactor,
  canUnlockTwoFactor,
  isAdmin,
  isOwner,
  ROLE_LABELS,
  type RoleLike,
} from "./roles";

// What the user-management screens show to whom. The server checks the same
// rules again in the actions; tests/db/user-management.test.ts holds these
// helpers against what the actions allow.

const { SCHOOL_ASSISTANT: SB, ADMIN, OWNER } = Role;

describe("roles", () => {
  it.each<[RoleLike, boolean, boolean]>([
    // role, isAdmin, isOwner
    [OWNER, true, true],
    [ADMIN, true, false],
    [SB, false, false],
    [null, false, false],
    [undefined, false, false],
    ["owner", false, false],
    ["", false, false],
  ])("%s: admin %s, Hauptadmin %s", (role, admin, owner) => {
    expect(isAdmin(role)).toBe(admin);
    expect(isOwner(role)).toBe(owner);
    expect(canManageUsers(role)).toBe(admin);
    expect(canManageOwners(role)).toBe(owner);
    expect(canPromoteToOwner(role)).toBe(owner);
  });

  it("keeps a Hauptadmin's account matters to a Hauptadmin and everything else to admins", () => {
    const actors: RoleLike[] = [OWNER, ADMIN, SB, null];
    const targets: Role[] = [OWNER, ADMIN, SB];
    for (const actor of actors) {
      for (const target of targets) {
        const expected =
          target === OWNER
            ? actor === OWNER
            : actor === OWNER || actor === ADMIN;
        const where = `${actor} → ${target}`;
        expect(canInviteAsRole(actor, target), where).toBe(expected);
        expect(canRemoveTarget(actor, target), where).toBe(expected);
        expect(canResetTwoFactor(actor, target), where).toBe(expected);
        expect(canUnlockTwoFactor(actor, target), where).toBe(expected);
      }
    }
    // Nobody demotes a Hauptadmin, not even another one.
    expect(canDemoteOwner()).toBe(false);
  });

  it("names every role as users read it: OWNER is the Hauptadmin", () => {
    expect(ROLE_LABELS).toEqual({
      [SB]: "Schulbegleiter",
      [ADMIN]: "Admin",
      [OWNER]: "Hauptadmin",
    });
  });
});
