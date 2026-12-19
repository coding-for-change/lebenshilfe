// lint-as: src/lib/zz-lint-fixture.ts
// expect: boundaries/dependencies
// message: Tests and test helpers are not part of the app
// @ts-expect-error -- resolves only at the lint-as path.
import { parseXml } from "../../tests/xlsx";

export { parseXml };
