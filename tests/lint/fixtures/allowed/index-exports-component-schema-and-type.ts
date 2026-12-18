// lint-as: src/features/schools/index.ts
// A feature index is the public API, browser included: components, schemas,
// types and browser-safe helpers. Type-only exports are erased, so even a
// facade's types are fine.
// @ts-expect-error -- resolves only at the lint-as path.
export { SchoolSelect, type SchoolOption } from "./components/school-select";
// @ts-expect-error -- resolves only at the lint-as path.
export { CreateSchoolSchema } from "./schemas";
// @ts-expect-error -- resolves only at the lint-as path.
export type { SchoolInput } from "./schemas";
export type { InvitationTokenState } from "@/features/invitations/facade";
