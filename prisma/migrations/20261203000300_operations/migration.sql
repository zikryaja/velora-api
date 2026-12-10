-- CreateTable
CREATE TABLE `room_types` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `slug` VARCHAR(100) NOT NULL,
    `nameId` VARCHAR(120) NOT NULL,
    `nameEn` VARCHAR(120) NOT NULL,
    `descriptionId` TEXT NOT NULL,
    `descriptionEn` TEXT NOT NULL,
    `capacity` INTEGER NOT NULL,
    `sizeM2` INTEGER NULL,
    `baseRate` DECIMAL(14, 2) NOT NULL,
    `published` BOOLEAN NOT NULL DEFAULT false,
    `active` BOOLEAN NOT NULL DEFAULT true,

    UNIQUE INDEX `room_types_hotelId_slug_key`(`hotelId`, `slug`),
    UNIQUE INDEX `room_types_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `rooms` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `roomTypeId` CHAR(36) NOT NULL,
    `number` VARCHAR(20) NOT NULL,
    `floor` INTEGER NOT NULL,
    `physicalStatus` ENUM('READY', 'CLEANING', 'MAINTENANCE', 'OUT_OF_SERVICE') NOT NULL DEFAULT 'READY',
    `activeFrom` DATE NOT NULL,
    `retiredAt` DATE NULL,
    `version` INTEGER NOT NULL DEFAULT 0,

    INDEX `rooms_hotelId_roomTypeId_physicalStatus_idx`(`hotelId`, `roomTypeId`, `physicalStatus`),
    UNIQUE INDEX `rooms_hotelId_number_key`(`hotelId`, `number`),
    UNIQUE INDEX `rooms_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `guests` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `fullName` VARCHAR(120) NOT NULL,
    `email` VARCHAR(254) NULL,
    `phone` VARCHAR(32) NULL,
    `notes` VARCHAR(500) NULL,

    INDEX `guests_hotelId_fullName_idx`(`hotelId`, `fullName`),
    UNIQUE INDEX `guests_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `reservations` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `guestId` CHAR(36) NOT NULL,
    `bookingCode` VARCHAR(32) NOT NULL,
    `source` ENUM('PUBLIC', 'WALK_IN') NOT NULL,
    `status` ENUM('PENDING_PAYMENT', 'CONFIRMED', 'CHECKED_IN', 'CHECKED_OUT', 'CANCELLED', 'EXPIRED', 'NO_SHOW') NOT NULL,
    `checkInDate` DATE NOT NULL,
    `checkOutDate` DATE NOT NULL,
    `guestCount` INTEGER NOT NULL,
    `total` DECIMAL(14, 2) NOT NULL,
    `policySnapshot` JSON NOT NULL,
    `holdExpiresAt` DATETIME(3) NULL,
    `createdById` CHAR(36) NULL,
    `version` INTEGER NOT NULL DEFAULT 0,

    INDEX `reservations_hotelId_status_checkInDate_checkOutDate_idx`(`hotelId`, `status`, `checkInDate`, `checkOutDate`),
    UNIQUE INDEX `reservations_hotelId_bookingCode_key`(`hotelId`, `bookingCode`),
    UNIQUE INDEX `reservations_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `reservation_rooms` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `reservationId` CHAR(36) NOT NULL,
    `roomId` CHAR(36) NOT NULL,
    `roomTypeId` CHAR(36) NOT NULL,
    `guestCount` INTEGER NOT NULL,
    `rateSnapshot` DECIMAL(14, 2) NOT NULL,
    `checkedInAt` DATETIME(3) NULL,
    `checkedOutAt` DATETIME(3) NULL,

    UNIQUE INDEX `reservation_rooms_reservationId_roomId_key`(`reservationId`, `roomId`),
    UNIQUE INDEX `reservation_rooms_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `reservation_room_nights` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `reservationRoomId` CHAR(36) NOT NULL,
    `stayDate` DATE NOT NULL,
    `rateSnapshot` DECIMAL(14, 2) NOT NULL,
    `discountSnapshot` DECIMAL(14, 2) NOT NULL DEFAULT 0,
    `actualSold` BOOLEAN NOT NULL DEFAULT false,

    UNIQUE INDEX `reservation_room_nights_reservationRoomId_stayDate_key`(`reservationRoomId`, `stayDate`),
    UNIQUE INDEX `reservation_room_nights_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `room_blocks` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `roomId` CHAR(36) NOT NULL,
    `actorId` CHAR(36) NOT NULL,
    `startDate` DATE NOT NULL,
    `endDate` DATE NOT NULL,
    `reason` VARCHAR(500) NOT NULL,
    `cancelledAt` DATETIME(3) NULL,

    INDEX `room_blocks_hotelId_roomId_startDate_endDate_idx`(`hotelId`, `roomId`, `startDate`, `endDate`),
    UNIQUE INDEX `room_blocks_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `inventory_nights` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `roomId` CHAR(36) NOT NULL,
    `stayDate` DATE NOT NULL,
    `kind` ENUM('HOLD', 'BOOKED', 'BLOCK') NOT NULL,
    `reservationRoomId` CHAR(36) NULL,
    `roomBlockId` CHAR(36) NULL,
    `expiresAt` DATETIME(3) NULL,

    INDEX `inventory_nights_hotelId_stayDate_idx`(`hotelId`, `stayDate`),
    INDEX `inventory_nights_kind_expiresAt_idx`(`kind`, `expiresAt`),
    UNIQUE INDEX `inventory_nights_hotelId_roomId_stayDate_key`(`hotelId`, `roomId`, `stayDate`),
    UNIQUE INDEX `inventory_nights_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `room_status_logs` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `roomId` CHAR(36) NOT NULL,
    `actorId` CHAR(36) NOT NULL,
    `oldCondition` ENUM('READY', 'CLEANING', 'MAINTENANCE', 'OUT_OF_SERVICE') NOT NULL,
    `newCondition` ENUM('READY', 'CLEANING', 'MAINTENANCE', 'OUT_OF_SERVICE') NOT NULL,
    `effectiveAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `reason` VARCHAR(500) NOT NULL,

    INDEX `room_status_logs_hotelId_roomId_effectiveAt_idx`(`hotelId`, `roomId`, `effectiveAt`),
    UNIQUE INDEX `room_status_logs_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `reservation_events` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `reservationId` CHAR(36) NOT NULL,
    `actorId` CHAR(36) NULL,
    `type` VARCHAR(60) NOT NULL,
    `status` ENUM('PENDING_PAYMENT', 'CONFIRMED', 'CHECKED_IN', 'CHECKED_OUT', 'CANCELLED', 'EXPIRED', 'NO_SHOW') NOT NULL,
    `occurredAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `metadata` JSON NULL,

    INDEX `reservation_events_hotelId_occurredAt_type_idx`(`hotelId`, `occurredAt`, `type`),
    UNIQUE INDEX `reservation_events_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `payments` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `reservationId` CHAR(36) NOT NULL,
    `verifiedById` CHAR(36) NULL,
    `relatedPaymentId` CHAR(36) NULL,
    `amount` DECIMAL(14, 2) NOT NULL,
    `currency` CHAR(3) NOT NULL DEFAULT 'IDR',
    `method` ENUM('CASH', 'TRANSFER', 'ONLINE') NOT NULL,
    `status` ENUM('PENDING_VERIFICATION', 'POSTED', 'REJECTED', 'VOIDED', 'REFUNDED') NOT NULL,
    `kind` ENUM('PAYMENT', 'REFUND', 'VOID') NOT NULL,
    `postedAt` DATETIME(3) NULL,
    `providerRef` VARCHAR(191) NULL,

    UNIQUE INDEX `payments_providerRef_key`(`providerRef`),
    INDEX `payments_hotelId_postedAt_status_idx`(`hotelId`, `postedAt`, `status`),
    UNIQUE INDEX `payments_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `invoices` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `reservationId` CHAR(36) NOT NULL,
    `invoiceNo` VARCHAR(48) NOT NULL,
    `snapshot` JSON NOT NULL,
    `type` ENUM('PROFORMA', 'FINAL') NOT NULL,
    `issuedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `version` INTEGER NOT NULL DEFAULT 1,

    UNIQUE INDEX `invoices_hotelId_invoiceNo_key`(`hotelId`, `invoiceNo`),
    UNIQUE INDEX `invoices_reservationId_type_version_key`(`reservationId`, `type`, `version`),
    UNIQUE INDEX `invoices_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `cms_revisions` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `sectionKey` VARCHAR(64) NOT NULL,
    `locale` ENUM('id', 'en') NOT NULL,
    `revision` INTEGER NOT NULL,
    `state` ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL,
    `structuredContent` JSON NOT NULL,
    `updatedById` CHAR(36) NOT NULL,
    `publishedAt` DATETIME(3) NULL,

    INDEX `cms_revisions_hotelId_sectionKey_state_locale_idx`(`hotelId`, `sectionKey`, `state`, `locale`),
    UNIQUE INDEX `cms_revisions_hotelId_sectionKey_locale_revision_key`(`hotelId`, `sectionKey`, `locale`, `revision`),
    UNIQUE INDEX `cms_revisions_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `media_assets` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `storageKey` VARCHAR(191) NOT NULL,
    `mime` VARCHAR(50) NOT NULL,
    `byteSize` INTEGER NOT NULL,
    `width` INTEGER NOT NULL,
    `height` INTEGER NOT NULL,
    `md5Checksum` CHAR(32) NULL,
    `sha256` CHAR(64) NULL,
    `uploaderId` CHAR(36) NOT NULL,

    UNIQUE INDEX `media_assets_storageKey_key`(`storageKey`),
    UNIQUE INDEX `media_assets_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `room_images` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `roomTypeId` CHAR(36) NULL,
    `roomId` CHAR(36) NULL,
    `mediaId` CHAR(36) NOT NULL,
    `position` INTEGER NOT NULL,
    `altId` VARCHAR(240) NOT NULL,
    `altEn` VARCHAR(240) NOT NULL,

    UNIQUE INDEX `room_images_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `facilities` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `nameId` VARCHAR(120) NOT NULL,
    `nameEn` VARCHAR(120) NOT NULL,
    `descriptionId` TEXT NOT NULL,
    `descriptionEn` TEXT NOT NULL,
    `mediaId` CHAR(36) NULL,
    `position` INTEGER NOT NULL,
    `published` BOOLEAN NOT NULL DEFAULT false,
    `active` BOOLEAN NOT NULL DEFAULT true,

    INDEX `facilities_hotelId_published_position_idx`(`hotelId`, `published`, `position`),
    UNIQUE INDEX `facilities_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `public_access_tokens` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `reservationId` CHAR(36) NOT NULL,
    `tokenHash` CHAR(64) NOT NULL,
    `purpose` VARCHAR(40) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `revokedAt` DATETIME(3) NULL,

    UNIQUE INDEX `public_access_tokens_tokenHash_key`(`tokenHash`),
    UNIQUE INDEX `public_access_tokens_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `idempotency_records` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `scope` VARCHAR(128) NOT NULL,
    `key` VARCHAR(100) NOT NULL,
    `requestHash` CHAR(64) NOT NULL,
    `resultRef` VARCHAR(64) NULL,
    `status` INTEGER NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,

    INDEX `idempotency_records_expiresAt_idx`(`expiresAt`),
    UNIQUE INDEX `idempotency_records_hotelId_scope_key_key`(`hotelId`, `scope`, `key`),
    UNIQUE INDEX `idempotency_records_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `audit_logs` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `actorId` CHAR(36) NULL,
    `action` VARCHAR(64) NOT NULL,
    `entityType` VARCHAR(64) NOT NULL,
    `entityId` VARCHAR(64) NULL,
    `result` VARCHAR(32) NOT NULL,
    `occurredAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `metadata` JSON NULL,
    `requestId` VARCHAR(64) NOT NULL,

    INDEX `audit_logs_hotelId_occurredAt_actorId_idx`(`hotelId`, `occurredAt`, `actorId`),
    UNIQUE INDEX `audit_logs_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notifications` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `recipientId` CHAR(36) NULL,
    `role` ENUM('ADMIN', 'MANAGER', 'RECEPTIONIST') NULL,
    `type` VARCHAR(64) NOT NULL,
    `entityRef` VARCHAR(64) NOT NULL,
    `readAt` DATETIME(3) NULL,

    INDEX `notifications_hotelId_recipientId_readAt_idx`(`hotelId`, `recipientId`, `readAt`),
    UNIQUE INDEX `notifications_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `payment_provider_events` (
    `id` CHAR(36) NOT NULL,
    `hotelId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `provider` VARCHAR(64) NOT NULL,
    `externalEventId` VARCHAR(191) NOT NULL,
    `payloadHash` CHAR(64) NOT NULL,
    `status` VARCHAR(32) NOT NULL,
    `processedAt` DATETIME(3) NULL,

    UNIQUE INDEX `payment_provider_events_provider_externalEventId_key`(`provider`, `externalEventId`),
    UNIQUE INDEX `payment_provider_events_hotelId_id_key`(`hotelId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE UNIQUE INDEX `users_hotelId_id_key` ON `users`(`hotelId`, `id`);

-- AddForeignKey
ALTER TABLE `room_types` ADD CONSTRAINT `room_types_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `rooms` ADD CONSTRAINT `rooms_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `rooms` ADD CONSTRAINT `rooms_hotelId_roomTypeId_fkey` FOREIGN KEY (`hotelId`, `roomTypeId`) REFERENCES `room_types`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `guests` ADD CONSTRAINT `guests_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_hotelId_guestId_fkey` FOREIGN KEY (`hotelId`, `guestId`) REFERENCES `guests`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reservations` ADD CONSTRAINT `reservations_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reservation_rooms` ADD CONSTRAINT `reservation_rooms_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reservation_rooms` ADD CONSTRAINT `reservation_rooms_hotelId_reservationId_fkey` FOREIGN KEY (`hotelId`, `reservationId`) REFERENCES `reservations`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reservation_rooms` ADD CONSTRAINT `reservation_rooms_hotelId_roomId_fkey` FOREIGN KEY (`hotelId`, `roomId`) REFERENCES `rooms`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reservation_rooms` ADD CONSTRAINT `reservation_rooms_hotelId_roomTypeId_fkey` FOREIGN KEY (`hotelId`, `roomTypeId`) REFERENCES `room_types`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reservation_room_nights` ADD CONSTRAINT `reservation_room_nights_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reservation_room_nights` ADD CONSTRAINT `reservation_room_nights_hotelId_reservationRoomId_fkey` FOREIGN KEY (`hotelId`, `reservationRoomId`) REFERENCES `reservation_rooms`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `room_blocks` ADD CONSTRAINT `room_blocks_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `room_blocks` ADD CONSTRAINT `room_blocks_hotelId_roomId_fkey` FOREIGN KEY (`hotelId`, `roomId`) REFERENCES `rooms`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `room_blocks` ADD CONSTRAINT `room_blocks_hotelId_actorId_fkey` FOREIGN KEY (`hotelId`, `actorId`) REFERENCES `users`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `inventory_nights` ADD CONSTRAINT `inventory_nights_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `inventory_nights` ADD CONSTRAINT `inventory_nights_hotelId_roomId_fkey` FOREIGN KEY (`hotelId`, `roomId`) REFERENCES `rooms`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `inventory_nights` ADD CONSTRAINT `inventory_nights_reservationRoomId_fkey` FOREIGN KEY (`reservationRoomId`) REFERENCES `reservation_rooms`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `inventory_nights` ADD CONSTRAINT `inventory_nights_roomBlockId_fkey` FOREIGN KEY (`roomBlockId`) REFERENCES `room_blocks`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `room_status_logs` ADD CONSTRAINT `room_status_logs_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `room_status_logs` ADD CONSTRAINT `room_status_logs_hotelId_roomId_fkey` FOREIGN KEY (`hotelId`, `roomId`) REFERENCES `rooms`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `room_status_logs` ADD CONSTRAINT `room_status_logs_hotelId_actorId_fkey` FOREIGN KEY (`hotelId`, `actorId`) REFERENCES `users`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reservation_events` ADD CONSTRAINT `reservation_events_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reservation_events` ADD CONSTRAINT `reservation_events_hotelId_reservationId_fkey` FOREIGN KEY (`hotelId`, `reservationId`) REFERENCES `reservations`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reservation_events` ADD CONSTRAINT `reservation_events_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_hotelId_reservationId_fkey` FOREIGN KEY (`hotelId`, `reservationId`) REFERENCES `reservations`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_verifiedById_fkey` FOREIGN KEY (`verifiedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_relatedPaymentId_fkey` FOREIGN KEY (`relatedPaymentId`) REFERENCES `payments`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_hotelId_reservationId_fkey` FOREIGN KEY (`hotelId`, `reservationId`) REFERENCES `reservations`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cms_revisions` ADD CONSTRAINT `cms_revisions_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cms_revisions` ADD CONSTRAINT `cms_revisions_hotelId_updatedById_fkey` FOREIGN KEY (`hotelId`, `updatedById`) REFERENCES `users`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `media_assets` ADD CONSTRAINT `media_assets_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `media_assets` ADD CONSTRAINT `media_assets_hotelId_uploaderId_fkey` FOREIGN KEY (`hotelId`, `uploaderId`) REFERENCES `users`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `room_images` ADD CONSTRAINT `room_images_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `room_images` ADD CONSTRAINT `room_images_roomTypeId_fkey` FOREIGN KEY (`roomTypeId`) REFERENCES `room_types`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `room_images` ADD CONSTRAINT `room_images_roomId_fkey` FOREIGN KEY (`roomId`) REFERENCES `rooms`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `room_images` ADD CONSTRAINT `room_images_hotelId_mediaId_fkey` FOREIGN KEY (`hotelId`, `mediaId`) REFERENCES `media_assets`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `facilities` ADD CONSTRAINT `facilities_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `facilities` ADD CONSTRAINT `facilities_mediaId_fkey` FOREIGN KEY (`mediaId`) REFERENCES `media_assets`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `public_access_tokens` ADD CONSTRAINT `public_access_tokens_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `public_access_tokens` ADD CONSTRAINT `public_access_tokens_hotelId_reservationId_fkey` FOREIGN KEY (`hotelId`, `reservationId`) REFERENCES `reservations`(`hotelId`, `id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `idempotency_records` ADD CONSTRAINT `idempotency_records_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `audit_logs` ADD CONSTRAINT `audit_logs_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `audit_logs` ADD CONSTRAINT `audit_logs_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_recipientId_fkey` FOREIGN KEY (`recipientId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payment_provider_events` ADD CONSTRAINT `payment_provider_events_hotelId_fkey` FOREIGN KEY (`hotelId`) REFERENCES `hotels`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
