import { createHash } from "node:crypto";
import { beforeEach, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { Role } from "@/generated/prisma";
import {
  generateCostBearerExportAction,
  generatePoolExportAction,
} from "@/features/kostentraeger-export/actions";
import { actAs, type TestUser } from "../session";
import {
  auditRecords,
  createChild,
  createEntry,
  createSchoolAssistant,
  createUser,
  describeDb,
  ok,
  resetDatabase,
} from "./helpers";

const NOVEMBER = { year: 2026, month: 11 };

function sha256(base64: string) {
  return createHash("sha256")
    .update(Buffer.from(base64, "base64"))
    .digest("hex");
}

describeDb("audit log: exports", () => {
  let admin: TestUser;
  let sb: TestUser;

  beforeEach(async () => {
    await resetDatabase();
    admin = await createUser(Role.ADMIN);
    sb = (await createSchoolAssistant()).user;
  });

  it("records a cost-bearer export with its parameters, entry count and file checksums", async () => {
    const child = await createChild();
    for (const day of ["2026-11-02", "2026-11-03"]) {
      await createEntry({
        userId: sb.id,
        childId: child.id,
        date: new Date(`${day}T00:00:00.000Z`),
        signatureKey: "sig.png",
      });
    }
    actAs(admin);
    const { files } = ok(
      await generateCostBearerExportAction({
        childId: child.id,
        format: "csv",
        scope: "per-assistant",
        from: NOVEMBER,
        to: NOVEMBER,
        fillWithIndirect: false,
        embedSignatures: false,
        exportWithoutUnsigned: false,
      }),
    );
    expect(files).toHaveLength(1);

    const [record] = await auditRecords();
    expect(record).toMatchObject({
      action: "COST_BEARER_EXPORT_GENERATED",
      actorUserId: admin.id,
      actorRole: "ADMIN",
      objectType: "Child",
      objectId: child.id,
      childId: child.id,
      details: {
        format: "csv",
        scope: "per-assistant",
        from: "2026-11",
        to: "2026-11",
        fillWithIndirect: false,
        embedSignatures: false,
        exportWithoutUnsigned: false,
        entryCount: 2,
        schulbegleiterUserIds: [sb.id],
        files: [
          {
            sha256: sha256(files[0].base64),
            sizeBytes: Buffer.from(files[0].base64, "base64").length,
          },
        ],
      },
    });
  });

  it("records nothing while the admin still has to decide about unsigned entries", async () => {
    const child = await createChild();
    await createEntry({ userId: sb.id, childId: child.id });
    actAs(admin);
    const result = ok(
      await generateCostBearerExportAction({
        childId: child.id,
        format: "csv",
        scope: "combined",
        from: NOVEMBER,
        to: NOVEMBER,
        fillWithIndirect: false,
        embedSignatures: false,
        exportWithoutUnsigned: false,
      }),
    );
    expect(result.files).toHaveLength(0);
    expect(await auditRecords()).toHaveLength(0);
  });

  it("records a pool export", async () => {
    const kostentraeger = await prisma.kostentraeger.create({
      data: { name: "Kostenträger" },
    });
    const school = await prisma.school.create({ data: { name: "Schule" } });
    const pool = await prisma.pool.create({
      data: {
        name: "Pool",
        schoolId: school.id,
        kostentraegerId: kostentraeger.id,
      },
    });
    await createEntry({
      userId: sb.id,
      poolId: pool.id,
      signatureKey: "sig.png",
    });
    actAs(admin);
    const { files } = ok(
      await generatePoolExportAction({
        poolId: pool.id,
        format: "csv",
        scope: "combined",
        from: NOVEMBER,
        to: NOVEMBER,
        embedSignatures: false,
        exportWithoutUnsigned: false,
      }),
    );

    const [record] = await auditRecords();
    expect(record).toMatchObject({
      action: "POOL_EXPORT_GENERATED",
      actorUserId: admin.id,
      objectType: "Pool",
      objectId: pool.id,
      details: {
        scope: "combined",
        entryCount: 1,
        files: [{ sha256: sha256(files[0].base64) }],
      },
    });
  });
});
