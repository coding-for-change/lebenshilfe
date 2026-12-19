// lint-as: src/features/schools/facade.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: Facades stay free of session context
// auth.api.getSession() would tie the facade to a request: it would fail in a
// cron job or script.
import { auth } from "@/lib/auth";

export { auth };
