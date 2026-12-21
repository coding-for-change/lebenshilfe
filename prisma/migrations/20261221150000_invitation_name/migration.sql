-- The name the admin entered for a new Admin or Hauptadmin. Sign-up takes it
-- instead of the name in the request (src/lib/auth.ts).
--
-- Nullable, and nothing is backfilled: Schulbegleiter invitations keep
-- reading the name from their profile, and admin invitations sent before this
-- change have no name, so that person types it at sign-up as before.
-- AlterTable
ALTER TABLE `invitation` ADD COLUMN `name` VARCHAR(191) NULL;
