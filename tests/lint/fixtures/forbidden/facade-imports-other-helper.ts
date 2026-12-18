// lint-as: src/features/schools/facade.ts
// expect: boundaries/dependencies
// message: must not import anything from another feature (holiday-plans)
import * as holidayPlanSerialize from "@/features/holiday-plans/serialize";

export { holidayPlanSerialize };
