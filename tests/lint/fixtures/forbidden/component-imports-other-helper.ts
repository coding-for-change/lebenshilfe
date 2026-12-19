// lint-as: src/features/handlungsbedarf/components/zz-lint-fixture.tsx
// expect: boundaries/dependencies
// message: Components may only import another feature (children)
import * as historyPeriod from "@/features/children/history-period";

export { historyPeriod };
