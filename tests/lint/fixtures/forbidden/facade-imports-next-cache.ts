// lint-as: src/features/schools/facade.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: stay free of request context
// A static import is caught by both checks (the dynamic one only by
// boundaries, see facade-imports-next-cache-dynamically).
import { revalidatePath } from "next/cache";

export { revalidatePath };
