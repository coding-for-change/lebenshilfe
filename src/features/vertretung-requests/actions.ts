"use server";

import { serverAction } from "@/lib/server-action";

import { revalidatePath } from "next/cache";
import { requireAuth, requireAdmin } from "@/lib/auth-guards";
import { auditActor } from "@/lib/audit";
import { VertretungRequestsFacade } from "./facade";
import type {
  CreateVertretungRequestInput,
  MarkRequestsCheckedInput,
  ResolveIndirectRequestInput,
  ResolveVertretungRequestInput,
} from "./schemas";

const VERTRETUNG_REVALIDATE_PATHS = [
  "/",
  "/admin/handlungsbedarf",
  "/admin/children",
];

function revalidateVertretungPaths() {
  for (const p of VERTRETUNG_REVALIDATE_PATHS) revalidatePath(p);
}

export const createVertretungRequestAction = serverAction(
  async (input: CreateVertretungRequestInput) => {
    const actor = auditActor(await requireAuth());
    const result = await VertretungRequestsFacade.create(actor, input);
    revalidateVertretungPaths();
    return result;
  },
);

export const resolveVertretungRequestAction = serverAction(
  async (id: string, input: ResolveVertretungRequestInput) => {
    const actor = auditActor(await requireAdmin());
    await VertretungRequestsFacade.resolve(id, actor, input);
    revalidateVertretungPaths();
  },
);

export const rejectVertretungRequestAction = serverAction(
  async (id: string) => {
    const actor = auditActor(await requireAdmin());
    await VertretungRequestsFacade.reject(id, actor);
    revalidateVertretungPaths();
  },
);

export const deleteOwnVertretungRequestAction = serverAction(
  async (id: string) => {
    const actor = auditActor(await requireAuth());
    await VertretungRequestsFacade.deleteOwn(id, actor);
    revalidateVertretungPaths();
  },
);

export const deleteOwnVertretungAction = serverAction(async (id: string) => {
  const actor = auditActor(await requireAuth());
  await VertretungRequestsFacade.deleteOwnVertretung(id, actor);
  revalidateVertretungPaths();
});

export const resolveIndirectRequestAction = serverAction(
  async (id: string, input: ResolveIndirectRequestInput) => {
    const actor = auditActor(await requireAdmin());
    await VertretungRequestsFacade.resolveIndirect(id, actor, input);
    revalidateVertretungPaths();
  },
);

export const rejectIndirectRequestAction = serverAction(async (id: string) => {
  const actor = auditActor(await requireAdmin());
  await VertretungRequestsFacade.reject(id, actor);
  revalidateVertretungPaths();
});

// Handlungsbedarf: an admin confirms requests whose typed name was matched
// to a child on submission, and shared-name notes, one or all at once
// ("Bestätigen", decided 2026-12-23).
export const markRequestsCheckedAction = serverAction(
  async (input: MarkRequestsCheckedInput) => {
    const actor = auditActor(await requireAdmin());
    const result = await VertretungRequestsFacade.markChecked(actor, input);
    revalidateVertretungPaths();
    return result;
  },
);

// "Anderes Kind": an admin takes back a match on submission and assigns
// another child, as for an open request (decided 2026-12-23).
export const reassignMatchedRequestAction = serverAction(
  async (id: string, input: ResolveVertretungRequestInput) => {
    const actor = auditActor(await requireAdmin());
    await VertretungRequestsFacade.reassignMatch(id, actor, input);
    revalidateVertretungPaths();
  },
);

// "Ablehnen" on a match on submission: an admin takes the match back and
// declines the request, as an open one (decided 2026-12-23).
export const rejectMatchedRequestAction = serverAction(async (id: string) => {
  const actor = auditActor(await requireAdmin());
  await VertretungRequestsFacade.rejectMatch(id, actor);
  revalidateVertretungPaths();
});
