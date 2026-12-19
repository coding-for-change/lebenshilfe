// lint-as: src/features/schools/schemas.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: stay free of request context
import { revalidatePath } from "next/cache";

export { revalidatePath };
