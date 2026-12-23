-- A note for the admins ("Zu prüfen" in Handlungsbedarf) on an entry that a
-- Schulbegleiter saved at once by a typed child name, on a child they support
-- or cover, while another child has the same name (decided 2026-12-23). An
-- admin's check deletes the row; the row goes with its entry.
--
-- New table, no existing rows change.
-- CreateTable
CREATE TABLE `shared_name_check` (
    `id` VARCHAR(191) NOT NULL,
    `eventId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `shared_name_check_eventId_key`(`eventId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `shared_name_check` ADD CONSTRAINT `shared_name_check_eventId_fkey` FOREIGN KEY (`eventId`) REFERENCES `event`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
