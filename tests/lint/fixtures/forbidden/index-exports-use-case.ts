// lint-as: src/features/children/index.ts
// expect: boundaries/dependencies
// message: A feature index.ts is also loaded in the browser
// A use case imports facades, which are server code.
export { getAssignedChildrenForUser } from "@/use-cases/get-assigned-children";
