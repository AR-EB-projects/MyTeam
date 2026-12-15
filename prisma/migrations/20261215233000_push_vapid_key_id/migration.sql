BEGIN;
SET LOCAL lock_timeout = '500ms';

ALTER TABLE "push_subscriptions" ADD COLUMN "vapid_key_id" TEXT;
ALTER TABLE "admin_push_subscriptions" ADD COLUMN "vapid_key_id" TEXT;
ALTER TABLE "platform_admin_push_subscriptions" ADD COLUMN "vapid_key_id" TEXT;

COMMIT;
