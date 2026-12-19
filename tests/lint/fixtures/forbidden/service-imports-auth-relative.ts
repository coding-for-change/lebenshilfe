// lint-as: src/features/schools/services/zz-lint-fixture.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: Services are dumb data access
// A relative path is caught too: the second check matches "/lib/auth"
// anywhere in the import text.
// @ts-expect-error -- resolves only at the lint-as path.
import { auth } from "../../../lib/auth";

export { auth };
