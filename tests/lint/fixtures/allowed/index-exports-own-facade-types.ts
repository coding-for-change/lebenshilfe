// lint-as: src/features/invitations/index.ts
// Type-only exports are erased at build time, so even the facade's types are
// fine in an index. (Another feature's types are not: an index exports only
// its own feature.)
export type { InvitationTokenState } from "@/features/invitations/facade";
