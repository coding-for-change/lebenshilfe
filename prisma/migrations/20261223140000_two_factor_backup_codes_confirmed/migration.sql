-- When the user confirmed in the 2FA set-up that they saved their backup
-- codes (decided 2026-12-23). The set-up counts as finished only then; until
-- it is set, the set-up page shows the same codes again.
--
-- Accounts that already have 2FA set up are past that step: they get the time
-- of this migration, so nobody who set up 2FA before sees their codes again.
-- AlterTable
ALTER TABLE `user` ADD COLUMN `twoFactorBackupCodesConfirmedAt` DATETIME(3) NULL;

-- Backfill
UPDATE `user` SET `twoFactorBackupCodesConfirmedAt` = CURRENT_TIMESTAMP(3) WHERE `twoFactorEnabled` = true;
