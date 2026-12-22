-- Append-only audit log (issue #81). No foreign keys on purpose: a record must
-- survive the deletion of the acting user, the child or the entry it is about.
-- The app only ever INSERTs and SELECTs here; restricting the database user to
-- exactly those two privileges on this table follows separately.

-- CreateTable
CREATE TABLE `audit_log` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `actorUserId` VARCHAR(191) NULL,
    `actorRole` VARCHAR(32) NULL,
    `action` VARCHAR(64) NOT NULL,
    `objectType` VARCHAR(64) NULL,
    `objectId` VARCHAR(191) NULL,
    `childId` VARCHAR(191) NULL,
    `subjectUserId` VARCHAR(191) NULL,
    `ipAddress` VARCHAR(64) NULL,
    `userAgent` VARCHAR(512) NULL,
    `details` JSON NULL,

    INDEX `audit_log_createdAt_idx`(`createdAt`),
    INDEX `audit_log_actorUserId_createdAt_idx`(`actorUserId`, `createdAt`),
    INDEX `audit_log_subjectUserId_createdAt_idx`(`subjectUserId`, `createdAt`),
    INDEX `audit_log_childId_createdAt_idx`(`childId`, `createdAt`),
    INDEX `audit_log_objectType_objectId_createdAt_idx`(`objectType`, `objectId`, `createdAt`),
    INDEX `audit_log_action_createdAt_idx`(`action`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
