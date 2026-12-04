-- ข้อมูลการใช้งานระบบ (Superadmin → การใช้งานระบบ): โหลดรายชั่วโมงต่อ tenant + ตัวอย่างค่าเครื่องรายชั่วโมง
CREATE TABLE `usage_hourly` (
    `bucket` DATETIME(3) NOT NULL,
    `tenant_id` VARCHAR(191) NOT NULL DEFAULT '',
    `requests` INT NOT NULL DEFAULT 0,
    `errors` INT NOT NULL DEFAULT 0,
    `duration_ms` BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (`bucket`, `tenant_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `system_hourly` (
    `bucket` DATETIME(3) NOT NULL,
    `mem_used_mb` INT NOT NULL,
    `mem_total_mb` INT NOT NULL,
    `load_pct` INT NOT NULL,
    `disk_used_mb` INT NOT NULL,
    `disk_total_mb` INT NOT NULL,
    PRIMARY KEY (`bucket`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ความจุดิสก์ของเครื่องฐานข้อมูล (อยู่คนละเครื่องกับแอป ต้องกรอกเอง)
ALTER TABLE `platform_settings` ADD COLUMN `db_capacity_gb` INT NULL;
