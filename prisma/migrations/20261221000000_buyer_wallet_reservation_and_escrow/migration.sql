-- Migration: Buyer Wallet Reservation & Escrow Management System
-- Uses NUMERIC/DECIMAL for all financial amounts, proper constraints, indexes, and idempotency keys.

-- 1. Products (Auction winner & closing metadata)
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "winner_id" UUID;
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "winning_bid_id" UUID;
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "closed_at" TIMESTAMPTZ;

-- 2. Bids (Status & reservation link)
ALTER TABLE "bids" ALTER COLUMN "amount" TYPE DECIMAL(12, 2);
ALTER TABLE "bids" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'active';
ALTER TABLE "bids" ADD COLUMN IF NOT EXISTS "reservation_id" UUID;
ALTER TABLE "bids" ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;
CREATE INDEX IF NOT EXISTS "bids_product_id_status_idx" ON "bids"("product_id", "status");

-- 3. Negotiations (Mutual acceptance & agreed amount)
ALTER TABLE "negotiations" ADD COLUMN IF NOT EXISTS "agreed_amount" DECIMAL(12, 2);
ALTER TABLE "negotiations" ADD COLUMN IF NOT EXISTS "buyer_accepted" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "negotiations" ADD COLUMN IF NOT EXISTS "farmer_accepted" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "negotiations" ADD COLUMN IF NOT EXISTS "accepted_at" TIMESTAMPTZ;
ALTER TABLE "negotiations" ADD COLUMN IF NOT EXISTS "cancelled_at" TIMESTAMPTZ;

-- 4. Demand Posts & Offers (Supplier selection before confirmation)
ALTER TABLE "demand_posts" ADD COLUMN IF NOT EXISTS "selected_offer_id" UUID;
ALTER TABLE "demand_posts" ADD COLUMN IF NOT EXISTS "selected_farmer_id" UUID;
ALTER TABLE "demand_posts" ADD COLUMN IF NOT EXISTS "agreed_price" DECIMAL(12, 2);
ALTER TABLE "demand_posts" ADD COLUMN IF NOT EXISTS "confirmed_at" TIMESTAMPTZ;

ALTER TABLE "demand_offers" ALTER COLUMN "offer_price" TYPE DECIMAL(12, 2);
ALTER TABLE "demand_offers" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'pending';

-- 5. Orders (Source, escrow status, lifecycle timestamps)
ALTER TABLE "orders" ALTER COLUMN "final_price" TYPE DECIMAL(12, 2);
ALTER TABLE "orders" ALTER COLUMN "commission" TYPE DECIMAL(12, 2);
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "order_source" TEXT NOT NULL DEFAULT 'direct';
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "escrow_status" TEXT NOT NULL DEFAULT 'locked';
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "delivered_at" TIMESTAMPTZ;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "completed_at" TIMESTAMPTZ;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "cancelled_at" TIMESTAMPTZ;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "cancelled_by" UUID;
ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "cancellation_reason" TEXT;
CREATE INDEX IF NOT EXISTS "orders_buyer_id_status_idx" ON "orders"("buyer_id", "status");
CREATE INDEX IF NOT EXISTS "orders_farmer_id_status_idx" ON "orders"("farmer_id", "status");

-- 6. Wallets (4-balance architecture: total, available, reserved, escrow_locked)
ALTER TABLE "wallets" ADD COLUMN IF NOT EXISTS "total_balance" DECIMAL(12, 2) NOT NULL DEFAULT 0;
ALTER TABLE "wallets" ADD COLUMN IF NOT EXISTS "available_balance" DECIMAL(12, 2) NOT NULL DEFAULT 0;
ALTER TABLE "wallets" ADD COLUMN IF NOT EXISTS "reserved_balance" DECIMAL(12, 2) NOT NULL DEFAULT 0;
ALTER TABLE "wallets" ADD COLUMN IF NOT EXISTS "escrow_locked_balance" DECIMAL(12, 2) NOT NULL DEFAULT 0;

-- Backfill existing wallets so available_balance and total_balance match existing balance
UPDATE "wallets"
SET
  "total_balance" = COALESCE("balance", 0),
  "available_balance" = COALESCE("balance", 0)
WHERE "total_balance" = 0 AND "available_balance" = 0 AND COALESCE("balance", 0) > 0;

-- Prevent negative balances at the database level
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallets_non_negative_balances') THEN
    ALTER TABLE "wallets" ADD CONSTRAINT "wallets_non_negative_balances"
      CHECK (
        "total_balance" >= 0 AND
        "available_balance" >= 0 AND
        "reserved_balance" >= 0 AND
        "escrow_locked_balance" >= 0
      );
  END IF;
END $$;

-- 7. Transactions (Immutable Wallet Transaction Ledger)
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "wallet_id" UUID;
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "direction" TEXT;
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "balance_before" DECIMAL(12, 2);
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "balance_after" DECIMAL(12, 2);
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "reference_type" TEXT;
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "reference_id" UUID;
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "idempotency_key" TEXT;
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "metadata" JSONB DEFAULT '{}'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS "transactions_idempotency_key_key" ON "transactions"("idempotency_key");
CREATE INDEX IF NOT EXISTS "transactions_user_id_created_at_idx" ON "transactions"("user_id", "created_at");
CREATE INDEX IF NOT EXISTS "transactions_order_id_idx" ON "transactions"("order_id");

-- 8. Escrow Locks (Escrow Accounts)
ALTER TABLE "escrow_locks" ADD COLUMN IF NOT EXISTS "farmer_id" UUID;
ALTER TABLE "escrow_locks" ADD COLUMN IF NOT EXISTS "source_type" TEXT;
ALTER TABLE "escrow_locks" ADD COLUMN IF NOT EXISTS "source_id" UUID;
ALTER TABLE "escrow_locks" ADD COLUMN IF NOT EXISTS "bid_reservation_id" UUID;
ALTER TABLE "escrow_locks" ADD COLUMN IF NOT EXISTS "commission_amount" DECIMAL(12, 2) NOT NULL DEFAULT 0;
ALTER TABLE "escrow_locks" ADD COLUMN IF NOT EXISTS "net_payout_amount" DECIMAL(12, 2);
ALTER TABLE "escrow_locks" ADD COLUMN IF NOT EXISTS "penalty_amount" DECIMAL(12, 2) NOT NULL DEFAULT 0;
ALTER TABLE "escrow_locks" ADD COLUMN IF NOT EXISTS "idempotency_key" TEXT;
ALTER TABLE "escrow_locks" ADD COLUMN IF NOT EXISTS "released_at" TIMESTAMPTZ;
ALTER TABLE "escrow_locks" ADD COLUMN IF NOT EXISTS "refunded_at" TIMESTAMPTZ;
ALTER TABLE "escrow_locks" ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE UNIQUE INDEX IF NOT EXISTS "escrow_locks_idempotency_key_key" ON "escrow_locks"("idempotency_key");
CREATE INDEX IF NOT EXISTS "escrow_locks_buyer_id_status_idx" ON "escrow_locks"("buyer_id", "status");
CREATE INDEX IF NOT EXISTS "escrow_locks_farmer_id_status_idx" ON "escrow_locks"("farmer_id", "status");

-- 9. Bid Reservations Table
CREATE TABLE IF NOT EXISTS "bid_reservations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "product_id" UUID NOT NULL,
  "bid_id" UUID,
  "buyer_id" UUID NOT NULL,
  "wallet_id" UUID,
  "amount" DECIMAL(12, 2) NOT NULL CHECK ("amount" >= 0),
  "status" TEXT NOT NULL DEFAULT 'reserved',
  "idempotency_key" TEXT,
  "released_at" TIMESTAMPTZ,
  "converted_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "bid_reservations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "bid_reservations_product_id_buyer_id_key" ON "bid_reservations"("product_id", "buyer_id");
CREATE UNIQUE INDEX IF NOT EXISTS "bid_reservations_idempotency_key_key" ON "bid_reservations"("idempotency_key");
CREATE INDEX IF NOT EXISTS "bid_reservations_product_id_status_idx" ON "bid_reservations"("product_id", "status");
CREATE INDEX IF NOT EXISTS "bid_reservations_buyer_id_status_idx" ON "bid_reservations"("buyer_id", "status");

-- 10. Escrow Transactions Ledger
CREATE TABLE IF NOT EXISTS "escrow_transactions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "escrow_id" UUID,
  "order_id" UUID,
  "buyer_id" UUID NOT NULL,
  "farmer_id" UUID,
  "action" TEXT NOT NULL,
  "amount" DECIMAL(12, 2) NOT NULL CHECK ("amount" >= 0),
  "reference_id" TEXT,
  "idempotency_key" TEXT,
  "note" TEXT,
  "metadata" JSONB DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "escrow_transactions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "escrow_transactions_idempotency_key_key" ON "escrow_transactions"("idempotency_key");
CREATE INDEX IF NOT EXISTS "escrow_transactions_escrow_id_idx" ON "escrow_transactions"("escrow_id");
CREATE INDEX IF NOT EXISTS "escrow_transactions_order_id_idx" ON "escrow_transactions"("order_id");
CREATE INDEX IF NOT EXISTS "escrow_transactions_buyer_id_idx" ON "escrow_transactions"("buyer_id");

-- 11. Commissions Table
CREATE TABLE IF NOT EXISTS "commissions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "order_id" UUID NOT NULL,
  "escrow_id" UUID,
  "order_amount" DECIMAL(12, 2) NOT NULL,
  "commission_rate" DECIMAL(5, 4) NOT NULL,
  "commission_amount" DECIMAL(12, 2) NOT NULL,
  "farmer_payout" DECIMAL(12, 2) NOT NULL,
  "source_type" TEXT,
  "status" TEXT NOT NULL DEFAULT 'collected',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "commissions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "commissions_order_id_key" ON "commissions"("order_id");

-- 12. Disputes Table
CREATE TABLE IF NOT EXISTS "disputes" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "order_id" UUID NOT NULL,
  "escrow_id" UUID,
  "raised_by" UUID NOT NULL,
  "reason" TEXT NOT NULL,
  "evidence_urls" JSONB DEFAULT '[]'::jsonb,
  "status" TEXT NOT NULL DEFAULT 'open',
  "resolution_note" TEXT,
  "refund_amount" DECIMAL(12, 2),
  "release_amount" DECIMAL(12, 2),
  "resolved_by" UUID,
  "resolved_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "disputes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "disputes_order_id_key" ON "disputes"("order_id");
CREATE INDEX IF NOT EXISTS "disputes_status_idx" ON "disputes"("status");

-- 13. Financial Policies Table
CREATE TABLE IF NOT EXISTS "financial_policies" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "policy_key" TEXT NOT NULL DEFAULT 'default',
  "commission_rate" DECIMAL(5, 4) NOT NULL DEFAULT 0.02,
  "auction_winner_cancel_penalty_rate" DECIMAL(5, 4) NOT NULL DEFAULT 0.05,
  "confirmed_order_cancel_penalty_rate" DECIMAL(5, 4) NOT NULL DEFAULT 0.00,
  "active_bid_cancel_allowed" BOOLEAN NOT NULL DEFAULT false,
  "updated_by" UUID,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "financial_policies_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "financial_policies_policy_key_key" ON "financial_policies"("policy_key");

INSERT INTO "financial_policies" ("policy_key", "commission_rate", "auction_winner_cancel_penalty_rate", "confirmed_order_cancel_penalty_rate", "active_bid_cancel_allowed")
VALUES ('default', 0.0200, 0.0500, 0.0000, false)
ON CONFLICT ("policy_key") DO NOTHING;

-- 14. Audit Logs Table
CREATE TABLE IF NOT EXISTS "audit_logs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "admin_id" UUID,
  "action" TEXT NOT NULL,
  "entity_type" TEXT NOT NULL,
  "entity_id" UUID,
  "details" JSONB DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "audit_logs_admin_id_idx" ON "audit_logs"("admin_id");
CREATE INDEX IF NOT EXISTS "audit_logs_entity_type_entity_id_idx" ON "audit_logs"("entity_type", "entity_id");
