import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { EventType, Role } from "@/generated/prisma/client";
import { createWorkEventAsAdminAction } from "@/features/children/actions";
import { actAs, type TestUser } from "../session";
import {
  assign,
  auditRecords,
  createChild,
  createInvitedSchoolAssistant,
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// An admin's new entry ("Eintrag" in the child's Historie). The dialog's
// "Mitarbeiter" list offers every Schulbegleiter by their profile, as the
// assignment form needs them (a Schulbegleiter whose invitation is open has a
// profile but no account yet). So the action takes the person as
// `profileId`, and the entry is stored for the account behind it.

const DAY = "2026-11-02";
const NOT_FOUND = "Schulbegleitung nicht gefunden oder Einladung noch offen.";

describeDb("an admin's new entry names the Schulbegleiter by profile", () => {
  let admin: TestUser;
  let sb: TestUser;
  let profileId: string;
  let childId: string;

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
    const assistant = await createSchoolAssistant();
    sb = assistant.user;
    profileId = assistant.profile.id;
    childId = (await createChild()).id;
    actAs(admin);
  });

  const entry = (person: string) => ({
    childId,
    profileId: person,
    date: DAY,
    startTime: "14:00",
    endTime: "15:00",
  });

  it("saves the entry for the account of the Schulbegleiter picked by profile, unsigned", async () => {
    expect(ok(await createWorkEventAsAdminAction(entry(profileId)))).toEqual({
      success: true,
    });

    const saved = await prisma.event.findFirstOrThrow({ where: { childId } });
    expect(saved).toMatchObject({
      userId: sb.id,
      type: EventType.WORK,
      startTime: "14:00",
      endTime: "15:00",
      // It waits for the Schulbegleiter's confirmation.
      signatureKey: null,
      deleted: false,
    });
    const [record] = await auditRecords();
    expect(record).toMatchObject({
      action: "ENTRY_CREATED",
      actorUserId: admin.id,
      objectId: saved.id,
      subjectUserId: sb.id,
    });
  });

  // Decided by the developer on 2026-12-22: an admin may add an entry for any
  // Schulbegleiter, assigned to the child or not.
  it("saves the entry for a Schulbegleiter who is not assigned to the child", async () => {
    // Another Schulbegleiter has the child's Zuweisung on that Monday; the
    // one picked has neither a Zuweisung nor a Vertretung for the child.
    const other = await createSchoolAssistant();
    await assign(childId, other.profile.id, 0);

    expect(ok(await createWorkEventAsAdminAction(entry(profileId)))).toEqual({
      success: true,
    });

    expect(
      await prisma.event.findMany({
        where: { childId },
        select: { userId: true, type: true, signatureKey: true },
      }),
    ).toEqual([{ userId: sb.id, type: EventType.WORK, signatureKey: null }]);
  });

  it("refuses a Schulbegleiter whose invitation is still open, and saves nothing", async () => {
    const { profile: invited } = await createInvitedSchoolAssistant();
    const before = await databaseSnapshot();

    expect(await createWorkEventAsAdminAction(entry(invited.id))).toEqual({
      ok: false,
      error: NOT_FOUND,
    });

    expect(await databaseSnapshot()).toEqual(before);
  });

  it("refuses an account's id in place of a profile's, and saves nothing", async () => {
    const before = await databaseSnapshot();

    // The Schulbegleiter's own account, an admin's account, and an id that
    // is nobody's: each is refused with a message, not a database error.
    for (const id of [sb.id, admin.id, "no-such-profile"]) {
      expect(await createWorkEventAsAdminAction(entry(id))).toEqual({
        ok: false,
        error: NOT_FOUND,
      });
    }

    expect(await databaseSnapshot()).toEqual(before);
  });
});
