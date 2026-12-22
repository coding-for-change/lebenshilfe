// Local development seed. Data lives in scripts/seed/dataset-muenchen.ts; the
// insert logic is shared with the demo seed in scripts/seed/engine.ts.
//
// Unlike the demo seed, it first removes the rows its dataset owns, so it can
// run again on a development database (`npm run db:seed` empties the whole
// database before it anyway).
import { prisma } from "../src/lib/prisma";
import { insertDataset, runSeedScript } from "./seed/engine";
import { DEV_PASSWORD, muenchenDataset } from "./seed/dataset-muenchen";
import type { SeedDataset } from "./seed/types";

async function wipe(d: SeedDataset) {
  console.log("Wiping previous seed data…");
  const emails = [...d.users.map((u) => u.email), d.pendingInvitation.email];
  const childIds = d.children.map((c) => c.id);
  const workshopIds = d.workshops.map((w) => w.id);

  await prisma.event.deleteMany({ where: { user: { email: { in: emails } } } });
  await prisma.monthlyReport.deleteMany({
    where: { user: { email: { in: emails } } },
  });
  await prisma.childAssignment.deleteMany({
    where: { profile: { email: { in: emails } } },
  });
  await prisma.childAbsence.deleteMany({
    where: { childId: { in: childIds } },
  });
  await prisma.childVertretung.deleteMany({
    where: { childId: { in: childIds } },
  });
  await prisma.schedule.deleteMany({ where: { childId: { in: childIds } } });
  await prisma.child.deleteMany({ where: { id: { in: childIds } } });
  // Pools point at a school and a Kostenträger without a cascade, and pools
  // created on the dataset's schools would make the school delete below fail
  // (P2003). Children, events and profiles in such a pool lose the reference by
  // themselves (onDelete: SetNull).
  await prisma.pool.deleteMany({
    where: {
      OR: [
        { schoolId: { in: d.schools.map((s) => s.id) } },
        { kostentraegerId: { in: d.kostentraeger.map((k) => k.id) } },
      ],
    },
  });
  await prisma.school.deleteMany({
    where: { id: { in: d.schools.map((s) => s.id) } },
  });
  // HolidayPlanEntry rows cascade when their plan is removed.
  await prisma.holidayPlan.deleteMany({
    where: { id: { in: d.holidayPlans.map((p) => p.id) } },
  });
  await prisma.kostentraeger.deleteMany({
    where: { id: { in: d.kostentraeger.map((k) => k.id) } },
  });
  await prisma.workshopAttendance.deleteMany({
    where: { workshop: { id: { in: workshopIds } } },
  });
  await prisma.workshop.deleteMany({ where: { id: { in: workshopIds } } });
  await prisma.schoolAssistantProfile.deleteMany({
    where: { email: { in: emails } },
  });
  await prisma.invitation.deleteMany({ where: { email: { in: emails } } });
  await prisma.user.deleteMany({ where: { email: { in: emails } } });
}

/** Settles when the script is done; for the tests. */
export const done = runSeedScript(async () => {
  await wipe(muenchenDataset);
  await insertDataset(muenchenDataset, {
    password: DEV_PASSWORD,
    showPassword: true,
  });
});
