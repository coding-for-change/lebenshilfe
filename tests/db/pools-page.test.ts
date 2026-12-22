import type { ComponentProps } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { Role } from "@/generated/prisma/client";
import PoolsPage from "@/app/admin/pools/page";
import type { PoolsTable } from "@/features/pools";
import { actAs } from "../session";
import {
  createChild,
  createPool,
  createSchool,
  createSchoolAssistant,
  createUser,
  describeDb,
  resetDatabase,
} from "./helpers";

// What the pools page (/admin/pools) hands its forms. Only the props matter
// here, so the table is a stub: the test checks what is passed, and the UI
// modules stay unloaded (pools-table.test.tsx tests the forms).
vi.mock("@/features/pools/components/pools-table", () => ({
  PoolsTable: () => null,
}));

type Props = ComponentProps<typeof PoolsTable>;

/** The props the page passes to the pools table. */
async function tableProps(): Promise<Props> {
  const page = await PoolsPage();
  return (page.props as { children: { props: Props } }).children.props;
}

const byName = <T extends { name: string }>(rows: T[]) =>
  [...rows].sort((a, b) => a.name.localeCompare(b.name));

describeDb("pools page", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  // M5, decided 2026-12-18 (#425): the forms name each child and
  // Schulbegleiter who leaves another pool on saving, so they need everyone's
  // current pool, and nothing else about them.
  it("hands the forms each child and Schulbegleiter with the pool they are in now", async () => {
    const school = await createSchool();
    const mia = await createChild({
      firstName: "Mia",
      lastName: "Kahn",
      schoolId: school.id,
    });
    const tom = await createChild({ firstName: "Tom", lastName: "Weber" });
    const { profile: anna } = await createSchoolAssistant();
    const { profile: jan } = await createSchoolAssistant();
    const nord = await createPool({
      name: "Pool Nord",
      childIds: [mia.id],
      profileIds: [anna.id],
    });
    actAs(await createUser(Role.ADMIN));

    const { childOptions, assistantOptions } = await tableProps();

    expect(childOptions).toEqual([
      {
        id: mia.id,
        firstName: "Mia",
        lastName: "Kahn",
        schoolId: school.id,
        pool: { id: nord.id, name: "Pool Nord" },
      },
      {
        id: tom.id,
        firstName: "Tom",
        lastName: "Weber",
        schoolId: null,
        pool: null,
      },
    ]);
    expect(byName(assistantOptions)).toEqual(
      byName([
        {
          id: anna.id,
          name: anna.name,
          email: anna.email,
          pool: { id: nord.id, name: "Pool Nord" },
        },
        { id: jan.id, name: jan.name, email: jan.email, pool: null },
      ]),
    );
  });
});
