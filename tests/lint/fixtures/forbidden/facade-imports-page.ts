// lint-as: src/features/schools/facade.ts
// expect: boundaries/dependencies
// message: Facades stay free of session context and import only downward
export { default as SchoolsPage } from "@/app/admin/schools/page";
