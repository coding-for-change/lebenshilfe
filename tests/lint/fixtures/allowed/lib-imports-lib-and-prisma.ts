// lint-as: src/lib/zz-lint-fixture.ts
// lib -> prisma stays allowed for now: src/lib/child-matching.ts queries the
// database directly (open design decision, see issue #98).
import { prisma } from "@/lib/prisma";
import * as utils from "@/lib/utils";
import { Role } from "@/generated/prisma";

export { prisma, utils, Role };
