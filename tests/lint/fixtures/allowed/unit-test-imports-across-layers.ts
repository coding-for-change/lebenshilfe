// lint-as: src/lib/xlsx/zz-lint-fixture.test.ts
// A test next to the code may reach into any layer and use the shared test
// helpers in tests/: the layer rules apply to the code that ships.
import { prisma } from "@/lib/prisma";
import { exactMatchChild } from "@/lib/child-matching";
import * as schoolServices from "@/features/schools/services";
// @ts-expect-error -- resolves only at the lint-as path.
import { parseXml } from "../../../tests/xlsx";

export { prisma, exactMatchChild, schoolServices, parseXml };
