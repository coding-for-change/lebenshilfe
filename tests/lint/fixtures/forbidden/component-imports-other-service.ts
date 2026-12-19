// lint-as: src/features/handlungsbedarf/components/zz-lint-fixture.tsx
// expect: boundaries/dependencies, no-restricted-imports
// message: Components may only import another feature (children)
// The presentation rule forbids this too; the component rule comes later and
// names the fix.
import * as services from "@/features/children/services";

export { services };
