// lint-as: src/app/admin/map/actions.ts
// expect: boundaries/dependencies, no-restricted-imports
// message: Server actions and use cases must not import
// An actions.ts under src/app is a server action, not a page: it gets the
// action rule's message.
import * as services from "@/features/children/services";

export { services };
