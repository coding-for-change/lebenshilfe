// lint-as: src/features/schools/services/zz-lint-fixture.ts
// A service uses the database client, its own feature's schemas and helpers,
// other files in services/, and infrastructure such as mail and storage.
import "server-only";
import { prisma } from "@/lib/prisma";
import * as schemas from "@/features/schools/schemas";
import * as serialize from "@/features/schools/serialize";
import * as ownServices from "@/features/schools/services";
import * as mail from "@/lib/mail";
import * as storage from "@/lib/storage";

export { prisma, schemas, serialize, ownServices, mail, storage };
