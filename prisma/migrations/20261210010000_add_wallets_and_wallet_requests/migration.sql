-- CreateTable: wallets
CREATE TABLE IF NOT EXISTS "wallets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "balance" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total_deposited" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total_withdrawn" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallets_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "wallets_user_id_key" ON "wallets"("user_id");

-- CreateTable: wallet_requests
CREATE TABLE IF NOT EXISTS "wallet_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "wallet_id" UUID,
    "user_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "transaction_id" TEXT,
    "payment_method" TEXT,
    "account_number" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "note" TEXT,
    "admin_note" TEXT,
    "verified_by" UUID,
    "verified_at" TIMESTAMPTZ,
    "ledger_transaction_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "wallet_requests_user_id_idx" ON "wallet_requests"("user_id");
CREATE INDEX IF NOT EXISTS "wallet_requests_status_idx" ON "wallet_requests"("status");
CREATE INDEX IF NOT EXISTS "wallet_requests_type_idx" ON "wallet_requests"("type");
CREATE INDEX IF NOT EXISTS "wallet_requests_transaction_id_idx" ON "wallet_requests"("transaction_id");

-- AlterTable: transactions
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "transaction_id" TEXT;
ALTER TABLE "transactions" ADD COLUMN IF NOT EXISTS "status" TEXT DEFAULT 'completed';
