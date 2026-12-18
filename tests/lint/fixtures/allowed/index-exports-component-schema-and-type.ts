// lint-as: src/features/schools/index.ts
// A feature index is the public API, browser included: components, schemas,
// types and browser-safe helpers.
// @ts-expect-error -- resolves only at the lint-as path.
export { SchoolSelect, type SchoolOption } from "./components/school-select";
// @ts-expect-error -- resolves only at the lint-as path.
export { CreateSchoolSchema } from "./schemas";
// @ts-expect-error -- resolves only at the lint-as path.
export type { SchoolInput } from "./schemas";
