-- AlterTable: negotiations
ALTER TABLE "negotiations" ADD COLUMN IF NOT EXISTS "quantity" DECIMAL(10,2);

-- AlterTable: negotiation_offers
ALTER TABLE "negotiation_offers" ADD COLUMN IF NOT EXISTS "quantity" DECIMAL(10,2);

-- AlterTable: orders
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "negotiation_id" UUID;
CREATE INDEX IF NOT EXISTS "orders_negotiation_id_idx" ON "orders"("negotiation_id");
