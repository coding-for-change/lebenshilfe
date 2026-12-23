import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import { updateSchoolAssistantAction } from "@/features/school-assistants/actions";
import { actAs, type TestUser } from "../session";
import {
  createSchoolAssistant,
  createUser,
  databaseSnapshot,
  describeDb,
  ok,
  resetDatabase,
  whileHeld,
} from "./helpers";

// Issue M8a: creating a Schulbegleiter refuses "ZV neu nach Bescheid" without
// a note (CreateSchulbegleiterSchema); editing one has to refuse it too.

const NOTE_REQUIRED =
  "Notiz erforderlich, wenn ZV neu nach Bescheid aktiv ist.";

describeDb("the ZV note rule on edit", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
  });

  describe("turning ZV on", () => {
    it.each([
      ["without a note", { zvNeuNachBescheid: true }],
      ["with an empty note", { zvNeuNachBescheid: true, zvNeuNote: null }],
      ["with a blank note", { zvNeuNachBescheid: true, zvNeuNote: "   " }],
    ])("is refused %s, and nothing changes", async (_why, input) => {
      const { profile } = await createSchoolAssistant();
      actAs(admin);
      const before = await databaseSnapshot();

      expect(await updateSchoolAssistantAction(profile.id, input)).toEqual({
        ok: false,
        error: NOTE_REQUIRED,
      });

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("is saved with a note", async () => {
      const { profile } = await createSchoolAssistant();
      actAs(admin);

      ok(
        await updateSchoolAssistantAction(profile.id, {
          zvNeuNachBescheid: true,
          zvNeuNote: "Bescheid kommt im Januar",
        }),
      );

      expect(
        await prisma.schoolAssistantProfile.findUniqueOrThrow({
          where: { id: profile.id },
        }),
      ).toMatchObject({
        zvNeuNachBescheid: true,
        zvNeuNote: "Bescheid kommt im Januar",
      });
    });
  });

  it("refuses to empty the note while ZV stays on", async () => {
    const { profile } = await createSchoolAssistant();
    await prisma.schoolAssistantProfile.update({
      where: { id: profile.id },
      data: { zvNeuNachBescheid: true, zvNeuNote: "Bescheid kommt im Januar" },
    });
    actAs(admin);
    const before = await databaseSnapshot();

    expect(
      await updateSchoolAssistantAction(profile.id, { zvNeuNote: null }),
    ).toEqual({ ok: false, error: NOTE_REQUIRED });

    expect(await databaseSnapshot()).toEqual(before);
  });

  // A profile stored with ZV on and no note, before the rule held on edit,
  // keeps it until ZV or its note changes: its other fields can still be
  // changed (DECISIONS.md, "ZV neu nach Bescheid needs a note on edit too").
  it("still saves other fields of a profile stored with ZV on and no note", async () => {
    const { profile } = await createSchoolAssistant();
    await prisma.schoolAssistantProfile.update({
      where: { id: profile.id },
      data: { zvNeuNachBescheid: true, zvNeuNote: null },
    });
    actAs(admin);

    ok(
      await updateSchoolAssistantAction(profile.id, { name: "Erika Neuname" }),
    );

    expect(
      await prisma.schoolAssistantProfile.findUniqueOrThrow({
        where: { id: profile.id },
      }),
    ).toMatchObject({
      name: "Erika Neuname",
      zvNeuNachBescheid: true,
      zvNeuNote: null,
    });
  });

  // Two admins change the same profile at the same moment. The edit locks
  // the profile (findProfileForUpdate, SELECT … FOR UPDATE) before it checks
  // the rule, so it checks what the other edit saved. Reading without the
  // lock, it would check the profile as it was before (ZV off) and then
  // write over the other edit: ZV on with no note.
  it("checks the rule against an edit saved at the same moment", async () => {
    const { profile } = await createSchoolAssistant();
    actAs(admin);

    const { outcome, result } = await whileHeld(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM school_assistant_profile WHERE id = ${profile.id} FOR UPDATE`;
        await tx.schoolAssistantProfile.update({
          where: { id: profile.id },
          data: { zvNeuNachBescheid: true, zvNeuNote: "Bescheid kommt" },
        });
      },
      () => updateSchoolAssistantAction(profile.id, { zvNeuNote: null }),
    );

    expect(outcome).toBe("waiting");
    expect(result).toEqual({ ok: false, error: NOTE_REQUIRED });
    expect(
      await prisma.schoolAssistantProfile.findUniqueOrThrow({
        where: { id: profile.id },
      }),
    ).toMatchObject({ zvNeuNachBescheid: true, zvNeuNote: "Bescheid kommt" });
  });
});
