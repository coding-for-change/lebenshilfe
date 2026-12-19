// lint-as: src/features/schools/facade.ts
// expect: boundaries/dependencies
// message: Facades stay free of session context and import only downward
// Its own index.ts: another feature's index.ts is also caught by the
// cross-feature rule (facade-imports-other-index).
import * as schools from "@/features/schools";

export { schools };
