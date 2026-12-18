// lint-as: src/features/pools/index.ts
// expect: boundaries/dependencies
// message: must not import anything from another feature (schools)
export { SchoolsFacade } from "@/features/schools/facade";
