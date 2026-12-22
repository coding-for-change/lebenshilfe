import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma/client";
import { setMapsConsentAction } from "@/features/consent/actions";
import { ConsentFacade } from "@/features/consent/facade";
import { ConsentType } from "@/features/consent/schemas";
import { actAs, type TestUser } from "../session";
import {
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// Google Maps consent (L13). Every signed-in user decides whether the
// app may load Google Maps for them; the root layout reads the decision on
// every page. Each decision is a new row (Art. 7 DSGVO: the operator must be
// able to show when consent was given and withdrawn), and the latest one
// counts. The rows themselves are the record; there is no audit-log entry.

/** A user's Google Maps decisions, oldest first. */
async function decisionsOf(userId: string) {
  const rows = await prisma.consentEvent.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((row) => [row.type, row.granted]);
}

/**
 * Moves the user's decisions to one second apart, keeping their order, so
 * two quick calls in a test never share a millisecond (that case is #444).
 * Call it after each decision: the newest row then has the real time, later
 * than all the moved ones.
 */
async function spaceOut(userId: string) {
  const rows = await prisma.consentEvent.findMany({
    where: { userId },
    orderBy: { createdAt: "asc" },
  });
  for (const [i, row] of rows.entries()) {
    await prisma.consentEvent.update({
      where: { id: row.id },
      data: { createdAt: new Date(Date.UTC(2020, 0, 6, 8, 0, i)) },
    });
  }
}

describeDb("Google Maps consent", () => {
  let user: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    user = (await createSchoolAssistant()).user;
  });

  it("is not given until the user decides", async () => {
    expect(await ConsentFacade.getMapsConsent(user.id)).toBe(false);
  });

  it.each([
    ["a Schulbegleiter", Role.SCHOOL_ASSISTANT],
    ["an admin", Role.ADMIN],
    ["the Hauptadmin", Role.OWNER],
  ])("is recorded for %s, as a new row each time", async (_who, role) => {
    const someone = await createUser(role);
    actAs(someone);

    expect(ok(await setMapsConsentAction(true))).toEqual({
      success: true,
      granted: true,
    });
    expect(await ConsentFacade.getMapsConsent(someone.id)).toBe(true);
    expect(await decisionsOf(someone.id)).toEqual([
      [ConsentType.GOOGLE_MAPS, true],
    ]);
  });

  it("follows the latest decision, and keeps every earlier one", async () => {
    actAs(user);

    ok(await setMapsConsentAction(true));
    await spaceOut(user.id);
    expect(ok(await setMapsConsentAction(false))).toEqual({
      success: true,
      granted: false,
    });
    await spaceOut(user.id);

    expect(await ConsentFacade.getMapsConsent(user.id)).toBe(false);

    ok(await setMapsConsentAction(true));
    await spaceOut(user.id);

    expect(await ConsentFacade.getMapsConsent(user.id)).toBe(true);
    expect(await decisionsOf(user.id)).toEqual([
      ["google_maps", true],
      ["google_maps", false],
      ["google_maps", true],
    ]);
  });

  it("records the decision for the signed-in user only", async () => {
    const other = await createUser(Role.ADMIN);
    actAs(other);
    ok(await setMapsConsentAction(true));

    actAs(user);
    ok(await setMapsConsentAction(false));

    expect(await ConsentFacade.getMapsConsent(other.id)).toBe(true);
    expect(await ConsentFacade.getMapsConsent(user.id)).toBe(false);
    expect(await decisionsOf(other.id)).toEqual([["google_maps", true]]);
    expect(await decisionsOf(user.id)).toEqual([["google_maps", false]]);
  });

  it("refuses an anonymous caller and records nothing", async () => {
    actAs(null);
    const before = await databaseSnapshot();

    await expect(setMapsConsentAction(true)).rejects.toThrow("not signed in");

    expect(await databaseSnapshot()).toEqual(before);
  });

  // The action is called from the browser, so it can receive anything.
  it.each([
    ['the text "true"', "true"],
    ["nothing", undefined],
    ["1", 1],
  ])(
    "records nothing for %s instead of true or false",
    async (_what, value) => {
      actAs(user);
      const before = await databaseSnapshot();

      const result = await setMapsConsentAction(value as never).catch(
        () => null,
      );

      expect(result?.ok).not.toBe(true);
      expect(await databaseSnapshot()).toEqual(before);
      expect(await ConsentFacade.getMapsConsent(user.id)).toBe(false);
    },
  );

  it("is not given by a decision about something else", async () => {
    await prisma.consentEvent.create({
      data: { userId: user.id, type: "newsletter", granted: true },
    });

    expect(await ConsentFacade.getMapsConsent(user.id)).toBe(false);
  });
});
