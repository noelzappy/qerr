-- Staff roles: 'admin' or 'member'. Only a staff admin changes the deployment's storage settings (the staff app's Storage page) and,
-- with the set-staff-role script, another staff account's role. Every staff account that exists now becomes an admin, so nobody is
-- locked out; an account made later is a member unless it is the first one (apps/staff/scripts/create-staff.ts).
ALTER TABLE "staff_users" ADD COLUMN "role" TEXT NOT NULL DEFAULT 'admin';
ALTER TABLE "staff_users" ALTER COLUMN "role" SET DEFAULT 'member';
ALTER TABLE "staff_users" ADD CONSTRAINT "staff_users_role_check" CHECK ("role" IN ('admin', 'member'));
