// lint-as: src/lib/xlsx/zz-lint-fixture.test.ts
// A test next to the code may reach into any layer and use the shared test
// helpers in tests/: the layer rules apply to the code that ships.
import { prisma } from "@/lib/prisma";
import * as schoolServices from "@/features/schools/services";
import { parseXml } from "../../../tests/xlsx";

export { prisma, schoolServices, parseXml };
