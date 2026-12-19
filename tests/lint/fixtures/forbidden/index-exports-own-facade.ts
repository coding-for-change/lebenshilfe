// lint-as: src/features/schools/index.ts
// expect: boundaries/dependencies
// message: Import server code from @/features/schools/facade instead
// Client components import other features through their index, so a facade
// exported here would end up in the browser. Server code imports it from
// @/features/schools/facade instead.
// @ts-expect-error -- resolves only at the lint-as path.
export { SchoolsFacade } from "./facade";
