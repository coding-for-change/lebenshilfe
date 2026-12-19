// lint-as: src/features/schools/actions.ts
// expect: boundaries/dependencies, no-restricted-imports
// The same import written relative to the action.
// @ts-expect-error -- resolves only at the lint-as path.
import * as services from "./services";

export { services };
