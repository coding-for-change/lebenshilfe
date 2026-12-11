import { beforeEach, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import {
  createWorkEventAsAdminAction,
  deleteWorkEventAsAdminAction,
} from "@/features/children/actions";
import { promoteUserToOwnerAction } from "@/features/users/actions";
import { actAs } from "../session";
import {
  createChild,
  createEntry,
  createSchoolAssistant,
  createUser,
  describeDb,
  resetDatabase,
} from "./helpers";

// The audit record is written in the transaction of the change: when it
// cannot be written, the change does not happen either.
vi.mock("@/lib/audit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/audit")>()),
  recordAudit: vi.fn(async () => {
    throw new Error("audit log unavailable");
  }),
}));

describeDb("audit log: same transaction as the change", () => {
  beforeEach(resetDatabase);

  it("creates no entry without its audit record", async () => {
    const admin = await createUser(Role.ADMIN);
    const { user: sb } = await createSchoolAssistant();
    const child = await createChild();
    actAs(admin);

    await expect(
      createWorkEventAsAdminAction({
        childId: child.id,
        userId: sb.id,
        date: "2026-11-02",
        startTime: "08:00",
        endTime: "12:00",
      }),
    ).rejects.toThrow("audit log unavailable");
    expect(await prisma.event.count()).toBe(0);
  });

  it("deletes no entry without its audit record", async () => {
    const admin = await createUser(Role.ADMIN);
    const { user: sb } = await createSchoolAssistant();
    const child = await createChild();
    const entry = await createEntry({ userId: sb.id, childId: child.id });
    actAs(admin);

    await expect(deleteWorkEventAsAdminAction(entry.id)).rejects.toThrow(
      "audit log unavailable",
    );
    const row = await prisma.event.findUniqueOrThrow({
      where: { id: entry.id },
    });
    expect(row.deleted).toBe(false);
  });

  it("changes no role without its audit record", async () => {
    const owner = await createUser(Role.OWNER);
    const admin = await createUser(Role.ADMIN);
    actAs(owner);

    await expect(promoteUserToOwnerAction(admin.id)).rejects.toThrow(
      "audit log unavailable",
    );
    const row = await prisma.user.findUniqueOrThrow({
      where: { id: admin.id },
    });
    expect(row.role).toBe(Role.ADMIN);
  });
});
