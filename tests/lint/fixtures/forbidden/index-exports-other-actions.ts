// lint-as: src/features/pools/index.ts
// expect: boundaries/dependencies
// message: must not import anything from another feature (schools)
// Only the cross-feature rule covers this, and it needs the feature name that
// the actions.ts pattern captures.
export { createSchoolAction } from "@/features/schools/actions";
