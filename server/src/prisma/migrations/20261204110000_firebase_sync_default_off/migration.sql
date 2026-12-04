-- เลิกใช้ระบบเก่า (Firebase) แล้ว (2026-12-04): บริษัทใหม่ต้องไม่ถูกเปิดซิงค์อัตโนมัติ · ไม่แตะข้อมูลที่นำเข้ามาแล้ว
ALTER TABLE `tenants` ALTER COLUMN `firebase_sync_enabled` SET DEFAULT false;
