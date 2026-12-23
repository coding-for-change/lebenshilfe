-- A workshop that someone attended can no longer be deleted by the database
-- either (#445). The app refuses to delete such a workshop, but it counted
-- the attendances and deleted in two steps: an attendance saved in between
-- was deleted together with the workshop (ON DELETE CASCADE). With RESTRICT
-- the delete itself fails instead, and the app answers with its message.
-- Every stored attendance points at an existing workshop already, so the new
-- constraint holds for the existing rows.

-- DropForeignKey
ALTER TABLE `workshop_attendance` DROP FOREIGN KEY `workshop_attendance_workshopId_fkey`;

-- AddForeignKey
ALTER TABLE `workshop_attendance` ADD CONSTRAINT `workshop_attendance_workshopId_fkey` FOREIGN KEY (`workshopId`) REFERENCES `workshop`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
