// lint-as: src/features/schools/services/zz-lint-fixture.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: stay free of request context
import { revalidateTag } from "next/cache";

export { revalidateTag };
