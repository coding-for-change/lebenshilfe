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
});
