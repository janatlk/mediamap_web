-- AlterTable
ALTER TABLE "sessions" ADD COLUMN "mfaAt" DATETIME;

-- AlterTable
ALTER TABLE "users" ADD COLUMN "totpEnabledAt" DATETIME;
ALTER TABLE "users" ADD COLUMN "totpLastStep" INTEGER;
ALTER TABLE "users" ADD COLUMN "totpSecret" TEXT;
