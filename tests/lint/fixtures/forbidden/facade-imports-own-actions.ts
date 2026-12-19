// lint-as: src/features/schools/facade.ts
// expect: boundaries/dependencies
// message: Facades stay free of session context
// Imports flow downward: the action calls the facade, not the other way.
import * as actions from "@/features/schools/actions";

export { actions };
