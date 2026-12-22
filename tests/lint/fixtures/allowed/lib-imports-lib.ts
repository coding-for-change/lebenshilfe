// lint-as: src/lib/zz-lint-fixture.ts
// src/lib uses other src/lib modules and the generated enums. Only
// src/lib/auth.ts and src/lib/child-matching.ts may import @/lib/prisma.
import * as utils from "@/lib/utils";
import * as logger from "@/lib/logger";
import { Role } from "@/generated/prisma/browser";

export { utils, logger, Role };
