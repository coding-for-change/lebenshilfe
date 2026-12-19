// lint-as: src/features/school-assistants/index.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: Only the facade may call the feature's services
// Pages import a feature's index, so a service re-exported here would reach
// them past the "pages never import services" rule.
// @ts-expect-error -- resolves only at the lint-as path.
export { listProfiles } from "./services";
