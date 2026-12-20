// lint-as: src/features/children/index.ts
// expect: boundaries/dependencies
// message: A feature index.ts is also loaded in the browser
// A use case imports facades, which are server code.
export { getChildWeekEntries } from "@/use-cases/get-child-week-entries";
