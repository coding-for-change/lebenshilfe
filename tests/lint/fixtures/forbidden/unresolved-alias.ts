// lint-as: src/lib/zz-lint-fixture.ts
// expect: boundaries/no-unknown-dependencies
// An alias that does not resolve must not pass as an external package.
// @ts-expect-error -- deliberately unresolvable.
import * as missing from "@/lib/does-not-exist";

export { missing };
