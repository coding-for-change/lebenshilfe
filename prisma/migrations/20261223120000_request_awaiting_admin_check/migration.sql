-- Marks a Vertretung or indirect-service request whose typed name was matched
-- to a child on submission and waits for an admin's check ("Zu prüfen" in
-- Handlungsbedarf). Until then the Schulbegleiter sees it as an open request,
-- like one whose name matched no child (decided 2026-12-23).
--
-- Every existing row gets false: requests matched on submission before this
-- change stay as they are, shown to the Schulbegleiter as matched.
-- AlterTable
ALTER TABLE `pending_vertretung_request` ADD COLUMN `awaitingAdminCheck` BOOLEAN NOT NULL DEFAULT false;
