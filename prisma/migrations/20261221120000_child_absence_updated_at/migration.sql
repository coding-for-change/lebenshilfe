-- The version of a child's sick day (ChildAbsence): when it was last written.
-- An admin's "Notiz bearbeiten" sends back the version its dialog showed, and
-- the note is saved only if the sick day still has it, so a dialog opened
-- before another change can't overwrite that change. Rows stored before this
-- column get the time of the migration; Prisma sets it on every write after.
-- AlterTable
ALTER TABLE `child_absence` ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3);
