// lint-as: src/app/admin/schools/page.tsx
// expect: boundaries/dependencies
// message: Tests and test helpers are not part of the app
// The layer rules do not apply to tests, so app code must not import one: a
// file named *.test.ts could otherwise carry database code into a page.
import * as xmlTest from "@/lib/xlsx/xml.test";

export { xmlTest };
