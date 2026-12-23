import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { setMapsConsentAction } from "@/features/consent/actions";
import { ConsentFacade } from "@/features/consent/facade";
import { actAs, type TestUser } from "../session";
import {
  createSchoolAssistant,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

// #444: the current Google Maps consent is the newest decision, found by its
// time (createdAt, to the millisecond). Two decisions can share a millisecond
// (a double click on the banner, two open tabs), and then nothing says which
// one is newer. Decided on 2026-12-22: such a tie counts as "not granted"
// as soon as one of the tied decisions is a withdrawal, whichever was
// recorded first. A withdrawal is never ignored; a grant at the same moment
// needs one more click.
//
// The tests record the decisions through the action and then give them the
// times they need, as two requests in the same millisecond get.

const SAME_MILLISECOND = new Date("2026-11-02T08:00:00.000Z");
const ONE_MILLISECOND_LATER = new Date("2026-11-02T08:00:00.001Z");

describeDb(
  "Google Maps consent: decisions in the same millisecond (#444)",
  () => {
    let user: TestUser;

    beforeEach(async () => {
      await resetDatabase();
      user = (await createSchoolAssistant()).user;
      actAs(user);
    });

    /** Records the decisions in this order, then gives them all one time. */
    async function decideInOneMillisecond(...decisions: boolean[]) {
      for (const granted of decisions) ok(await setMapsConsentAction(granted));
      await prisma.consentEvent.updateMany({
        where: { userId: user.id },
        data: { createdAt: SAME_MILLISECOND },
      });
    }

    it.each([
      ["a withdrawal recorded after a grant", [true, false]],
      ["a withdrawal recorded before a grant", [false, true]],
    ])("counts as not granted for %s", async (_what, decisions) => {
      await decideInOneMillisecond(...decisions);

      expect(await ConsentFacade.getMapsConsent(user.id)).toBe(false);
    });

    it("counts as granted for two grants", async () => {
      await decideInOneMillisecond(true, true);

      expect(await ConsentFacade.getMapsConsent(user.id)).toBe(true);
    });

    it("counts as not granted for two withdrawals", async () => {
      await decideInOneMillisecond(false, false);

      expect(await ConsentFacade.getMapsConsent(user.id)).toBe(false);
    });

    // Only the newest millisecond decides: a tie with a withdrawal doesn't
    // block a grant one millisecond later, and a tie of grants doesn't outlast
    // a withdrawal one millisecond later.
    it.each([
      [
        "a grant one millisecond after a tie with a withdrawal",
        [true, false],
        true,
      ],
      ["a withdrawal one millisecond after two grants", [true, true], false],
    ])("follows %s", async (_what, tie, latest) => {
      await decideInOneMillisecond(...tie);
      ok(await setMapsConsentAction(latest));
      const newest = await prisma.consentEvent.findFirstOrThrow({
        where: { userId: user.id, createdAt: { gt: SAME_MILLISECOND } },
      });
      await prisma.consentEvent.update({
        where: { id: newest.id },
        data: { createdAt: ONE_MILLISECOND_LATER },
      });

      expect(await ConsentFacade.getMapsConsent(user.id)).toBe(latest);
    });

    it("follows a later grant after a withdrawal", async () => {
      ok(await setMapsConsentAction(false));
      await prisma.consentEvent.updateMany({
        where: { userId: user.id },
        data: { createdAt: SAME_MILLISECOND },
      });
      ok(await setMapsConsentAction(true));

      expect(await ConsentFacade.getMapsConsent(user.id)).toBe(true);
    });
  },
);
