// lint-as: src/lib/prisma.ts
// expect: boundaries/dependencies
// message: src/lib must not import features or use cases.
// The src/lib modules with a category of their own (prisma.ts, auth.ts,
// auth-guards.ts, child-matching.ts) are src/lib too.
import * as schoolActions from "@/features/schools/actions";

export { schoolActions };
