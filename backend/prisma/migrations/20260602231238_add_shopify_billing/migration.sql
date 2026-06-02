-- CreateEnum
CREATE TYPE "BillingSource" AS ENUM ('STRIPE', 'SHOPIFY');

-- AlterTable
ALTER TABLE "Shop" ADD COLUMN     "shopifyShopGid" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "billingSource" "BillingSource" NOT NULL DEFAULT 'STRIPE',
ADD COLUMN     "shopifyPlanCheckedAt" TIMESTAMP(3),
ADD COLUMN     "shopifyPlanHandle" TEXT,
ADD COLUMN     "shopifySubscriptionStatus" TEXT;

-- CreateTable
CREATE TABLE "AppUsageEvent" (
    "id" SERIAL NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "shopId" INTEGER NOT NULL,
    "eventHandle" TEXT NOT NULL,
    "value" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "AppUsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AppUsageEvent_idempotencyKey_key" ON "AppUsageEvent"("idempotencyKey");

