// lint-as: src/app/admin/schools/page.tsx
// Pages render components from a feature's index, read through its facade,
// call use cases and actions, guard themselves, and may use enums from the
// generated client.
import * as schools from "@/features/schools";
import * as schoolsFacade from "@/features/schools/facade";
import * as invitationsFacade from "@/features/invitations/facade";
import * as schoolActions from "@/features/schools/actions";
import * as schoolSchemas from "@/features/schools/schemas";
import * as assignedChildren from "@/use-cases/get-assigned-children";
import * as authGuards from "@/lib/auth-guards";
import { Role } from "@/generated/prisma/client";
import * as button from "@/components/ui/button";

export {
  schools,
  schoolsFacade,
  invitationsFacade,
  schoolActions,
  schoolSchemas,
  assignedChildren,
  authGuards,
  Role,
  button,
};
