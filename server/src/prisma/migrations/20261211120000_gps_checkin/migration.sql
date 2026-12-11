-- สิทธิ์เช็คอิน/เช็คเอาต์ด้วยพิกัดแทนสแกน QR (รายบุคคล default ปิด)
ALTER TABLE `employees` ADD COLUMN `gps_checkin_enabled` BOOLEAN NOT NULL DEFAULT false;

-- ค่าใหม่ของวิธีเช็คอิน: GPS
ALTER TABLE `attendance_records` MODIFY `check_in_method` ENUM('LIFF', 'QR', 'ADMIN', 'WEB_FALLBACK', 'SELFIE', 'OFFSITE', 'GPS') NOT NULL DEFAULT 'LIFF';
