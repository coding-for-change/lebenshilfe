// lint-as: src/components/ui/zz-lint-fixture.tsx
// Types and enums from the generated client are fine in the UI (from its
// browser entry point).
import {
  EventType,
  Role,
  SchulbegleiterStatus,
} from "@/generated/prisma/browser";
import type { Event } from "@/generated/prisma/browser";
import * as utils from "@/lib/utils";

export type { Event };
export { EventType, Role, SchulbegleiterStatus, utils };
