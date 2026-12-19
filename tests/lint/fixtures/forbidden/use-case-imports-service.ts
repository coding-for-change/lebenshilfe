// lint-as: src/use-cases/zz-lint-fixture.ts
// expect: boundaries/dependencies, no-restricted-imports
// The probe from issue #98, which used to pass lint.
import { listProfiles } from "@/features/school-assistants/services";

export { listProfiles };
