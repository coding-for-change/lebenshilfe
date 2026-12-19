// lint-as: src/features/schools/services/zz-lint-fixture.ts
// expect: boundaries/dependencies
// message: Services are dumb data access
// The child-matching rule forbids this too; the service rule comes later and
// names the fix.
import { exactMatchChild } from "@/lib/child-matching";

export { exactMatchChild };
