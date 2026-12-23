import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { sendMail } from "@/lib/mail";
import { Role, SchulbegleiterStatus } from "@/generated/prisma";
import type { ActionResult } from "@/lib/action-result";
import {
  createSchoolAssistantAction,
  updateSchoolAssistantAction,
} from "@/features/school-assistants/actions";
import { SchoolAssistantsFacade } from "@/features/school-assistants/facade";
import { serializeProfile } from "@/features/school-assistants/serialize";
import type {
  CreateSchoolAssistantInput,
  UpdateSchoolAssistantInput,
} from "@/features/school-assistants/schemas";
import { actAs, type TestUser } from "../session";
import {
  asText,
  auditRecords,
  createChild,
  createEntry,
  createInvitation,
  createInvitedSchoolAssistant,
  createSchoolAssistant,
  createUser,
  createWorkshop,
  databaseSnapshot,
  dateOnly,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// Creating and editing a Schulbegleiter (L10): the wizard's create action,
// which saves the profile and sends the invitation, and the detail sheet's
// update action. Deleting one is tested in school-assistant-deletion.test.ts,
// resending the invitation in invitations.test.ts.

const NOW = new Date("2026-12-01T09:00:00.000Z");
const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

/** What the wizard sends, with every field filled in. */
function wizardInput(
  overrides: Partial<CreateSchoolAssistantInput> = {},
): CreateSchoolAssistantInput {
  return {
    name: "Erika Beispiel",
    email: "erika.beispiel@example.test",
    leosOne: false,
    outlook: false,
    weeklyHours: null,
    zvNeuNachBescheid: false,
    zvNeuNote: null,
    introductionDay: null,
    workshops: [],
    ...overrides,
  };
}

async function profileByEmail(email: string) {
  return prisma.schoolAssistantProfile.findUnique({
    where: { email },
    include: { attendances: { orderBy: { attendedOn: "asc" } } },
  });
}

async function storedProfile(id: string) {
  return prisma.schoolAssistantProfile.findUniqueOrThrow({
    where: { id },
    include: { attendances: { orderBy: { attendedOn: "asc" } } },
  });
}

/**
 * A Schulbegleiter with an account, contract data, a workshop and an entry.
 * Every contract field holds a value other than the one a `.default()` in the
 * shared schema would write, so a test that sends one field sees whether the
 * others are overwritten (schemas.ts).
 */
async function fixture() {
  const workshop = await createWorkshop({ name: "Erste Hilfe" });
  const { user, profile } = await createSchoolAssistant();
  await prisma.schoolAssistantProfile.update({
    where: { id: profile.id },
    data: {
      leosOne: true,
      outlook: true,
      zvNeuNachBescheid: true,
      zvNeuNote: "Bescheid kommt im Januar",
      weeklyHours: 20,
      introductionDay: dateOnly("2026-09-01"),
      attendances: {
        create: { workshopId: workshop.id, attendedOn: dateOnly("2026-10-05") },
      },
    },
  });
  const child = await createChild({ firstName: "Mia", lastName: "Beispiel" });
  const entry = await createEntry({ userId: user.id, childId: child.id });
  return { workshop, user, profile, child, entry };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

const WORKSHOP_GONE =
  "Ein ausgewählter Workshop wurde nicht gefunden. Bitte die Ansicht neu laden.";

/**
 * More than two decimals, refused by the server too: the column keeps two,
 * so a third would be rounded without a word (7.125 saved as 7.13).
 */
const HOURS_TOO_PRECISE =
  "Die Stunden pro Woche dürfen höchstens zwei Nachkommastellen haben, z. B. 7,25.";

/**
 * The id of a workshop that no longer exists: one another admin deleted
 * while the form was open (#449), or an id that never was a workshop.
 */
const GONE_WORKSHOPS: [string, () => Promise<string>][] = [
  [
    "a workshop deleted meanwhile",
    async () => {
      const gone = await createWorkshop({ name: "Gebärden" });
      await prisma.workshop.delete({ where: { id: gone.id } });
      return gone.id;
    },
  ],
  ["an unknown workshop", async () => "no-such-workshop"],
];

const ACTIONS: {
  name: string;
  call: (f: Fixture) => Promise<ActionResult<unknown>>;
  outcome: (f: Fixture, data: unknown) => Promise<void>;
}[] = [
  {
    name: "createSchoolAssistantAction",
    call: () =>
      createSchoolAssistantAction(
        wizardInput({ email: "neu@example.test", name: "Neu Test" }),
      ),
    outcome: async () => {
      expect(await profileByEmail("neu@example.test")).toMatchObject({
        name: "Neu Test",
        status: SchulbegleiterStatus.INVITATION_PENDING,
        userId: null,
      });
      expect(
        await prisma.invitation.count({ where: { email: "neu@example.test" } }),
      ).toBe(1);
      expect(sendMail).toHaveBeenCalledWith(
        expect.objectContaining({ to: "neu@example.test" }),
      );
      // The list shows the new Schulbegleiter.
      expect(revalidatePath).toHaveBeenCalledWith("/admin/school-assistants");
    },
  },
  {
    name: "updateSchoolAssistantAction",
    call: (f) => updateSchoolAssistantAction(f.profile.id, { outlook: false }),
    outcome: async (f) => {
      expect(await storedProfile(f.profile.id)).toMatchObject({
        outlook: false,
        leosOne: true,
      });
      // The detail sheet gets the saved profile; the children calendar shows
      // the Schulbegleiter's name, which an edit may change.
      expect(revalidatePath).toHaveBeenCalledWith("/admin/school-assistants");
      expect(revalidatePath).toHaveBeenCalledWith("/admin/children");
    },
  },
];

describeDb("Schulbegleiter create and edit", () => {
  let admin: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    // Only Date: the database driver keeps its real timers.
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    admin = await createUser(Role.ADMIN);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe.each(ACTIONS)("$name", ({ call, outcome }) => {
    it.each([Role.ADMIN, Role.OWNER])("succeeds for %s", async (role) => {
      const f = await fixture();
      actAs(await createUser(role));

      const data = ok(await call(f));

      await outcome(f, data);
    });

    // The caller is the fixture's own Schulbegleiter: the profile, the entries
    // and the account are theirs, and they are still refused.
    it.each([
      ["the Schulbegleiter themselves", "not an admin"],
      ["an anonymous caller", "not signed in"],
    ])("refuses %s and changes nothing", async (caller, why) => {
      const f = await fixture();
      actAs(caller === "an anonymous caller" ? null : f.user);
      const before = await databaseSnapshot();

      await expect(call(f)).rejects.toThrow(why);

      expect(await databaseSnapshot()).toEqual(before);
      expect(sendMail).not.toHaveBeenCalled();
      expect(revalidatePath).not.toHaveBeenCalled();
    });
  });

  describe("creating a Schulbegleiter", () => {
    it("saves hours a week with two decimals as they are", async () => {
      actAs(admin);

      ok(await createSchoolAssistantAction(wizardInput({ weeklyHours: 7.25 })));

      expect(
        (
          await profileByEmail("erika.beispiel@example.test")
        )?.weeklyHours?.toString(),
      ).toBe("7.25");
    });

    it("saves the profile and its workshops, then sends a 7-day invitation and records it without personal data", async () => {
      const workshop = await createWorkshop({ name: "Erste Hilfe" });
      actAs(admin);

      ok(
        await createSchoolAssistantAction(
          wizardInput({
            name: "  Erika Beispiel ",
            email: " Erika.Beispiel@Example.TEST ",
            leosOne: true,
            weeklyHours: 19.5,
            zvNeuNachBescheid: true,
            zvNeuNote: "Bescheid kommt im Januar",
            introductionDay: "2026-09-01",
            workshops: [{ workshopId: workshop.id, attendedOn: "2026-10-05" }],
          }),
        ),
      );

      const profile = await profileByEmail("erika.beispiel@example.test");
      expect(profile).toMatchObject({
        name: "Erika Beispiel",
        status: SchulbegleiterStatus.INVITATION_PENDING,
        userId: null,
        leosOne: true,
        outlook: false,
        zvNeuNachBescheid: true,
        zvNeuNote: "Bescheid kommt im Januar",
        introductionDay: dateOnly("2026-09-01"),
      });
      expect(Number(profile!.weeklyHours)).toBe(19.5);
      expect(profile!.attendances).toEqual([
        expect.objectContaining({
          workshopId: workshop.id,
          attendedOn: dateOnly("2026-10-05"),
        }),
      ]);

      const invitation = await prisma.invitation.findFirstOrThrow();
      // No name on the invitation: sign-up reads it from the profile.
      expect(invitation).toMatchObject({
        email: "erika.beispiel@example.test",
        role: Role.SCHOOL_ASSISTANT,
        name: null,
        isUsed: false,
        expiresAt: new Date(NOW.getTime() + SEVEN_DAYS),
      });
      expect(sendMail).toHaveBeenCalledTimes(1);
      expect(sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: "erika.beispiel@example.test",
          text: expect.stringContaining(`/onboard?token=${invitation.token}`),
        }),
      );

      const records = await auditRecords();
      expect(records).toEqual([
        expect.objectContaining({
          action: "USER_INVITED",
          actorUserId: admin.id,
          actorRole: "ADMIN",
          objectType: "Invitation",
          objectId: invitation.id,
          subjectUserId: null,
          details: { role: "SCHOOL_ASSISTANT", replacesEarlier: false },
        }),
      ]);
      expect(asText(records)).not.toMatch(/erika|beispiel|Januar/i);
    });

    it("fills in the defaults for what the wizard leaves out, and drops a ZV note while ZV is off", async () => {
      actAs(admin);

      ok(
        await createSchoolAssistantAction({
          name: "Erika Beispiel",
          email: "erika.beispiel@example.test",
          zvNeuNote: "bleibt nicht",
        } as CreateSchoolAssistantInput),
      );

      expect(await profileByEmail("erika.beispiel@example.test")).toMatchObject(
        {
          leosOne: false,
          outlook: false,
          weeklyHours: null,
          zvNeuNachBescheid: false,
          zvNeuNote: null,
          introductionDay: null,
          attendances: [],
        },
      );
    });

    it.each<[string, Partial<CreateSchoolAssistantInput>, string]>([
      [
        "ZV neu nach Bescheid without a note",
        { zvNeuNachBescheid: true, zvNeuNote: "  " },
        "Notiz erforderlich, wenn ZV neu nach Bescheid aktiv ist.",
      ],
      ["a blank name", { name: " " }, "Name fehlt."],
      [
        "an invalid email",
        { email: "keine-adresse" },
        "Ungültige E-Mail-Adresse.",
      ],
      [
        "169 hours a week",
        { weeklyHours: 169 },
        "Maximal 168 Stunden pro Woche.",
      ],
      [
        "negative hours",
        { weeklyHours: -1 },
        "Stunden dürfen nicht negativ sein.",
      ],
      ["hours with three decimals", { weeklyHours: 7.125 }, HOURS_TOO_PRECISE],
      [
        "an introduction day that is not YYYY-MM-DD",
        { introductionDay: "01.09.2026" },
        "Ungültiges Datum.",
      ],
    ])(
      "refuses %s, creating and sending nothing",
      async (_why, overrides, message) => {
        actAs(admin);
        const before = await databaseSnapshot();

        expect(
          await createSchoolAssistantAction(wizardInput(overrides)),
        ).toEqual({ ok: false, error: message });

        expect(await databaseSnapshot()).toEqual(before);
        expect(sendMail).not.toHaveBeenCalled();
      },
    );

    it.each([Role.SCHOOL_ASSISTANT, Role.ADMIN, Role.OWNER])(
      "refuses an email that already has a %s account, in any letter case",
      async (role) => {
        await createUser(role, { email: "vergeben@example.test" });
        actAs(admin);
        const before = await databaseSnapshot();

        expect(
          await createSchoolAssistantAction(
            wizardInput({ email: "Vergeben@Example.TEST" }),
          ),
        ).toEqual({
          ok: false,
          error: "Es existiert bereits ein Benutzer mit dieser E-Mail.",
        });

        expect(await databaseSnapshot()).toEqual(before);
        expect(sendMail).not.toHaveBeenCalled();
      },
    );

    it.each([Role.ADMIN, Role.OWNER])(
      "refuses an email with an open %s invitation, which the new link would close",
      async (role) => {
        await createInvitation({ role, email: "eingeladen@example.test" });
        actAs(admin);
        const before = await databaseSnapshot();

        expect(
          await createSchoolAssistantAction(
            wizardInput({ email: "Eingeladen@example.test" }),
          ),
        ).toEqual({
          ok: false,
          error:
            "Für diese E-Mail gibt es eine offene Admin-Einladung. Bitte ziehen Sie sie zuerst in der Benutzerverwaltung zurück.",
        });

        expect(await databaseSnapshot()).toEqual(before);
        expect(sendMail).not.toHaveBeenCalled();
      },
    );

    it("is not stopped by an admin invitation that was withdrawn", async () => {
      await createInvitation({
        role: Role.ADMIN,
        email: "eingeladen@example.test",
        expiresAt: new Date(0),
      });
      actAs(admin);

      ok(
        await createSchoolAssistantAction(
          wizardInput({ email: "eingeladen@example.test" }),
        ),
      );

      const open = await prisma.invitation.findMany({
        where: { expiresAt: { gt: NOW } },
      });
      expect(open).toEqual([
        expect.objectContaining({
          email: "eingeladen@example.test",
          role: Role.SCHOOL_ASSISTANT,
        }),
      ]);
    });

    it("closes a leftover Schulbegleiter link for the same email, so only the new one works", async () => {
      const leftover = await createInvitation({
        role: Role.SCHOOL_ASSISTANT,
        email: "neu@example.test",
      });
      actAs(admin);

      ok(
        await createSchoolAssistantAction(
          wizardInput({ email: "neu@example.test" }),
        ),
      );

      expect(
        (
          await prisma.invitation.findUniqueOrThrow({
            where: { id: leftover.id },
          })
        ).expiresAt.getTime(),
      ).toBe(0);
      const fresh = await prisma.invitation.findFirstOrThrow({
        where: { id: { not: leftover.id } },
      });
      expect(fresh.expiresAt).toEqual(new Date(NOW.getTime() + SEVEN_DAYS));
      expect(await auditRecords()).toEqual([
        expect.objectContaining({
          action: "USER_INVITED",
          objectId: fresh.id,
          details: { role: "SCHOOL_ASSISTANT", replacesEarlier: true },
        }),
      ]);
    });

    it("refuses a second Schulbegleiter with the same email, and keeps the first one's open link", async () => {
      const { profile, invitation } = await createInvitedSchoolAssistant({
        email: "doppelt@example.test",
      });
      actAs(admin);
      const before = await databaseSnapshot();

      expect(
        await createSchoolAssistantAction(
          wizardInput({
            email: "Doppelt@Example.test",
            name: "Jemand Anderes",
          }),
        ),
      ).toEqual({
        ok: false,
        error: "Ein Schulbegleiter mit dieser E-Mail existiert bereits.",
      });

      expect(await databaseSnapshot()).toEqual(before);
      expect(sendMail).not.toHaveBeenCalled();
      expect(await storedProfile(profile.id)).toMatchObject({
        name: profile.name,
      });
      expect(
        (
          await prisma.invitation.findUniqueOrThrow({
            where: { id: invitation.id },
          })
        ).expiresAt,
      ).toEqual(invitation.expiresAt);
    });

    it("shows the new Schulbegleiter first in the list, as the page serializes it", async () => {
      const workshop = await createWorkshop({ name: "Erste Hilfe" });
      await createSchoolAssistant();
      vi.setSystemTime(new Date(NOW.getTime() + 60_000));
      actAs(admin);
      ok(
        await createSchoolAssistantAction(
          wizardInput({
            weeklyHours: 19.5,
            introductionDay: "2026-09-01",
            workshops: [{ workshopId: workshop.id, attendedOn: "2026-10-05" }],
          }),
        ),
      );

      const [first, second] = (await SchoolAssistantsFacade.list()).map(
        serializeProfile,
      );

      expect(first).toEqual({
        id: expect.any(String),
        userId: null,
        email: "erika.beispiel@example.test",
        name: "Erika Beispiel",
        status: SchulbegleiterStatus.INVITATION_PENDING,
        leosOne: false,
        outlook: false,
        weeklyHours: 19.5,
        zvNeuNachBescheid: false,
        zvNeuNote: null,
        introductionDay: "2026-09-01",
        pool: null,
        attendances: [{ workshopId: workshop.id, attendedOn: "2026-10-05" }],
      });
      expect(second).toMatchObject({
        status: SchulbegleiterStatus.ACCEPTED,
        weeklyHours: null,
        introductionDay: null,
        attendances: [],
      });
    });

    it.each(GONE_WORKSHOPS)(
      "creates and sends nothing with %s, and says so",
      async (_what, goneWorkshopId) => {
        const workshop = await createWorkshop({ name: "Erste Hilfe" });
        const goneId = await goneWorkshopId();
        actAs(admin);
        const before = await databaseSnapshot();

        expect(
          await createSchoolAssistantAction(
            wizardInput({
              workshops: [
                { workshopId: workshop.id, attendedOn: "2026-10-05" },
                { workshopId: goneId, attendedOn: "2026-10-06" },
              ],
            }),
          ),
        ).toEqual({ ok: false, error: WORKSHOP_GONE });

        expect(await databaseSnapshot()).toEqual(before);
        expect(sendMail).not.toHaveBeenCalled();
      },
    );
  });

  describe("editing a Schulbegleiter", () => {
    // Numbers with two decimals that are not exact in binary still pass.
    it.each([7.25, 0.1, 7.13])(
      "saves %j hours a week as they are",
      async (hours) => {
        const f = await fixture();
        actAs(admin);

        ok(
          await updateSchoolAssistantAction(f.profile.id, {
            weeklyHours: hours,
          }),
        );

        expect(
          (await storedProfile(f.profile.id)).weeklyHours?.toString(),
        ).toBe(String(hours));
      },
    );

    it("changes only the fields it is sent and leaves the rest as stored", async () => {
      const f = await fixture();
      const before = await storedProfile(f.profile.id);
      actAs(admin);

      // Not a field with a schema default: its default would be written
      // anyway, and the test could not see it.
      ok(await updateSchoolAssistantAction(f.profile.id, { weeklyHours: 12 }));

      const after = await storedProfile(f.profile.id);
      expect(after).toEqual({
        ...before,
        weeklyHours: expect.anything(),
        updatedAt: expect.any(Date),
      });
      expect(Number(after.weeklyHours)).toBe(12);
    });

    it("renames the profile and the Schulbegleiter's account, and no other account", async () => {
      const f = await fixture();
      const other = await createSchoolAssistant();
      actAs(admin);

      ok(
        await updateSchoolAssistantAction(f.profile.id, {
          name: "  Erika Neuname ",
        }),
      );

      expect(await storedProfile(f.profile.id)).toMatchObject({
        name: "Erika Neuname",
      });
      expect(
        await prisma.user.findUniqueOrThrow({ where: { id: f.user.id } }),
      ).toMatchObject({ name: "Erika Neuname" });
      expect(
        await prisma.user.findUniqueOrThrow({ where: { id: other.user.id } }),
      ).toMatchObject({ name: other.user.name });
      expect(
        await prisma.user.findUniqueOrThrow({ where: { id: admin.id } }),
      ).toMatchObject({ name: admin.name });
    });

    it("renames a profile whose invitation is still open, without any account", async () => {
      const { profile } = await createInvitedSchoolAssistant();
      const usersBefore = await prisma.user.findMany({
        orderBy: { id: "asc" },
      });
      actAs(admin);

      ok(await updateSchoolAssistantAction(profile.id, { name: "Neuer Name" }));

      expect(await storedProfile(profile.id)).toMatchObject({
        name: "Neuer Name",
        userId: null,
      });
      expect(await prisma.user.findMany({ orderBy: { id: "asc" } })).toEqual(
        usersBefore,
      );
    });

    it.each<[string, UpdateSchoolAssistantInput]>([
      ["turning ZV off alone", { zvNeuNachBescheid: false }],
      [
        "turning ZV off with a note",
        { zvNeuNachBescheid: false, zvNeuNote: "bleibt nicht" },
      ],
    ])("clears the ZV note when %s", async (_why, input) => {
      const { profile } = await createSchoolAssistant();
      await prisma.schoolAssistantProfile.update({
        where: { id: profile.id },
        data: {
          zvNeuNachBescheid: true,
          zvNeuNote: "Bescheid kommt im Januar",
        },
      });
      actAs(admin);

      ok(await updateSchoolAssistantAction(profile.id, input));

      expect(await storedProfile(profile.id)).toMatchObject({
        zvNeuNachBescheid: false,
        zvNeuNote: null,
      });
    });

    it("stores a new ZV note only while ZV is on", async () => {
      const on = (await createSchoolAssistant()).profile;
      const off = (await createSchoolAssistant()).profile;
      await prisma.schoolAssistantProfile.update({
        where: { id: on.id },
        data: { zvNeuNachBescheid: true, zvNeuNote: "alt" },
      });
      actAs(admin);

      ok(await updateSchoolAssistantAction(on.id, { zvNeuNote: "neu" }));
      ok(await updateSchoolAssistantAction(off.id, { zvNeuNote: "neu" }));

      expect(await storedProfile(on.id)).toMatchObject({
        zvNeuNachBescheid: true,
        zvNeuNote: "neu",
      });
      expect(await storedProfile(off.id)).toMatchObject({
        zvNeuNachBescheid: false,
        zvNeuNote: null,
      });
    });

    it("clears the weekly hours and the introduction day with null, and sets a new day", async () => {
      const f = await fixture();
      const other = (await createSchoolAssistant()).profile;
      actAs(admin);

      ok(
        await updateSchoolAssistantAction(f.profile.id, {
          weeklyHours: null,
          introductionDay: null,
        }),
      );
      ok(
        await updateSchoolAssistantAction(other.id, {
          weeklyHours: 12.5,
          introductionDay: "2027-01-11",
        }),
      );

      expect(await storedProfile(f.profile.id)).toMatchObject({
        weeklyHours: null,
        introductionDay: null,
      });
      const changed = await storedProfile(other.id);
      expect(Number(changed.weeklyHours)).toBe(12.5);
      expect(changed.introductionDay).toEqual(dateOnly("2027-01-11"));
    });

    it("replaces the workshop attendances with exactly the set it is sent", async () => {
      const f = await fixture();
      const second = await createWorkshop({ name: "Deeskalation" });
      const third = await createWorkshop({ name: "Gebärden" });
      const other = (await createSchoolAssistant()).profile;
      await prisma.workshopAttendance.create({
        data: {
          workshopId: second.id,
          profileId: other.id,
          attendedOn: dateOnly("2026-10-01"),
        },
      });
      actAs(admin);

      ok(
        await updateSchoolAssistantAction(f.profile.id, {
          workshops: [
            { workshopId: second.id, attendedOn: "2026-11-03" },
            { workshopId: third.id, attendedOn: "2026-11-10" },
          ],
        }),
      );

      expect(
        (await storedProfile(f.profile.id)).attendances.map((a) => [
          a.workshopId,
          a.attendedOn,
        ]),
      ).toEqual([
        [second.id, dateOnly("2026-11-03")],
        [third.id, dateOnly("2026-11-10")],
      ]);
      // Another Schulbegleiter's attendance of the same workshop stays.
      expect((await storedProfile(other.id)).attendances).toHaveLength(1);

      ok(await updateSchoolAssistantAction(f.profile.id, { workshops: [] }));
      expect((await storedProfile(f.profile.id)).attendances).toEqual([]);
    });

    it.each(GONE_WORKSHOPS)(
      "changes nothing with %s, and says so",
      async (_what, goneWorkshopId) => {
        const f = await fixture();
        const goneId = await goneWorkshopId();
        actAs(admin);
        const before = await databaseSnapshot();

        expect(
          await updateSchoolAssistantAction(f.profile.id, {
            name: "Erika Neuname",
            workshops: [
              { workshopId: f.workshop.id, attendedOn: "2026-10-05" },
              { workshopId: goneId, attendedOn: "2026-11-03" },
            ],
          }),
        ).toEqual({ ok: false, error: WORKSHOP_GONE });

        expect(await databaseSnapshot()).toEqual(before);
      },
    );

    it("keeps the email, which links the profile to its invitation and account", async () => {
      const f = await fixture();
      actAs(admin);

      ok(
        await updateSchoolAssistantAction(f.profile.id, {
          email: "andere@example.test",
          name: "Erika Neuname",
        } as UpdateSchoolAssistantInput),
      );

      expect(await storedProfile(f.profile.id)).toMatchObject({
        email: f.profile.email,
        name: "Erika Neuname",
      });
      expect(
        await prisma.user.findUniqueOrThrow({ where: { id: f.user.id } }),
      ).toMatchObject({ email: f.user.email });
    });

    it.each<[string, UpdateSchoolAssistantInput, string]>([
      ["a blank name", { name: "  " }, "Name fehlt."],
      [
        "169 hours a week",
        { weeklyHours: 169 },
        "Maximal 168 Stunden pro Woche.",
      ],
      [
        "negative hours",
        { weeklyHours: -0.5 },
        "Stunden dürfen nicht negativ sein.",
      ],
      ["hours with three decimals", { weeklyHours: 7.125 }, HOURS_TOO_PRECISE],
      [
        "an introduction day like 2026-9-1",
        { introductionDay: "2026-9-1" },
        "Ungültiges Datum.",
      ],
      [
        "a workshop day like 05.10.2026",
        { workshops: [{ workshopId: "w", attendedOn: "05.10.2026" }] },
        "Ungültiges Datum.",
      ],
    ])("refuses %s and changes nothing", async (_why, input, message) => {
      const f = await fixture();
      actAs(admin);
      const before = await databaseSnapshot();

      expect(await updateSchoolAssistantAction(f.profile.id, input)).toEqual({
        ok: false,
        error: message,
      });

      expect(await databaseSnapshot()).toEqual(before);
    });

    it("refuses an unknown profile and changes nothing", async () => {
      await fixture();
      actAs(admin);
      const before = await databaseSnapshot();

      expect(
        await updateSchoolAssistantAction("no-such-profile", { name: "Wer" }),
      ).toEqual({ ok: false, error: "Schulbegleiter nicht gefunden." });

      expect(await databaseSnapshot()).toEqual(before);
    });
  });
});
