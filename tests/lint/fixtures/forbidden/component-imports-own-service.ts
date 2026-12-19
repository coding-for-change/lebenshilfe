// lint-as: src/features/schools/components/zz-lint-fixture.tsx
// expect: boundaries/dependencies, no-restricted-imports
// Even the component's own feature: services are reached through actions.
import * as services from "@/features/schools/services";

export { services };
