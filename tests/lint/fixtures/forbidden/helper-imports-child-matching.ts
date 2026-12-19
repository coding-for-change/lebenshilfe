// lint-as: src/features/schools/zz-lint-fixture.ts
// expect: boundaries/dependencies
// message: Feature helpers and schemas.ts are plain code
// The child-matching rule forbids this too; the helper rule comes later and
// names the fix.
import { exactMatchChild } from "@/lib/child-matching";

export { exactMatchChild };
