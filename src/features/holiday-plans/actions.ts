"use server";

import { serverAction } from "@/lib/server-action";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth-guards";
import { auditActor } from "@/lib/audit";
import { HolidayPlansFacade } from "./facade";
import type {
  CreateHolidayPlanInput,
  HolidayEntryInput,
  UpdateHolidayEntryInput,
  UpdateHolidayPlanInput,
} from "./schemas";

const PLANS_ROUTE = "/admin/holiday-plans";
const SCHOOLS_ROUTE = "/admin/schools";
const SB_ROUTE = "/"; // Schulbegleiter landing — holiday banner depends on this.

function revalidateAll() {
  revalidatePath(PLANS_ROUTE);
  revalidatePath(SCHOOLS_ROUTE);
  revalidatePath(SB_ROUTE);
}

export const createHolidayPlanAction = serverAction(
  async (input: CreateHolidayPlanInput) => {
    const actor = auditActor(await requireAdmin());
    const created = await HolidayPlansFacade.create(actor, input);
    revalidateAll();
    return {
      success: true as const,
      plan: { id: created.id, name: created.name },
    };
  },
);

export const updateHolidayPlanAction = serverAction(
  async (id: string, input: UpdateHolidayPlanInput) => {
    const actor = auditActor(await requireAdmin());
    await HolidayPlansFacade.update(actor, id, input);
    revalidateAll();
    return { success: true as const };
  },
);

export const deleteHolidayPlanAction = serverAction(async (id: string) => {
  const actor = auditActor(await requireAdmin());
  await HolidayPlansFacade.delete(actor, id);
  revalidateAll();
  return { success: true as const };
});

export const addHolidayEntryAction = serverAction(
  async (input: HolidayEntryInput) => {
    const actor = auditActor(await requireAdmin());
    await HolidayPlansFacade.addEntry(actor, input);
    revalidateAll();
    return { success: true as const };
  },
);

export const updateHolidayEntryAction = serverAction(
  async (id: string, input: UpdateHolidayEntryInput) => {
    const actor = auditActor(await requireAdmin());
    await HolidayPlansFacade.updateEntry(actor, id, input);
    revalidateAll();
    return { success: true as const };
  },
);

export const deleteHolidayEntryAction = serverAction(async (id: string) => {
  const actor = auditActor(await requireAdmin());
  await HolidayPlansFacade.deleteEntry(actor, id);
  revalidateAll();
  return { success: true as const };
});
