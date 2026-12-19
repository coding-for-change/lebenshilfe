// lint-as: src/app/admin/schools/page.tsx
// Pages read through a feature's index or facade, call use cases and actions,
// guard themselves, and may use enums from the generated client.
import * as schools from "@/features/schools";
import * as invitationsFacade from "@/features/invitations/facade";
import * as schoolActions from "@/features/schools/actions";
import * as schoolSchemas from "@/features/schools/schemas";
import * as assignedChildren from "@/use-cases/get-assigned-children";
import * as authGuards from "@/lib/auth-guards";
import { Role } from "@/generated/prisma";
import * as button from "@/components/ui/button";

export {
  schools,
  invitationsFacade,
  schoolActions,
  schoolSchemas,
  assignedChildren,
  authGuards,
  Role,
  button,
};
