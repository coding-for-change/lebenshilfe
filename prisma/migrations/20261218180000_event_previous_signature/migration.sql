-- The signature a restore takes off an entry, so its image is kept as
-- evidence that the entry was once signed (review of #380, N3). Nullable: no
-- existing row has one.
-- AlterTable
ALTER TABLE `event` ADD COLUMN `previousSignatureKey` VARCHAR(191) NULL;
