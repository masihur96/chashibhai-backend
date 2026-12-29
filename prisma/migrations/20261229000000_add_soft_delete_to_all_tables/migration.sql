-- ==============================================================================
-- Universal Soft Delete Migration (deleted_at TIMESTAMPTZ NULL on all tables)
-- ==============================================================================

-- 1. Add deleted_at column to all 27 application tables
ALTER TABLE IF EXISTS "users" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "profiles" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "products" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "bids" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "negotiations" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "negotiation_offers" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "demand_posts" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "demand_offers" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "orders" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "wallets" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "wallet_requests" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "transactions" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "escrow_locks" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "bid_reservations" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "escrow_transactions" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "commissions" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "disputes" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "financial_policies" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "audit_logs" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "buying_groups" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "group_members" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "group_messages" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "reviews" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "notifications" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "fcm_tokens" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "jwt_blacklist" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;
ALTER TABLE IF EXISTS "advertisements" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ;

-- 2. Indexes on deleted_at for efficient active/deleted row queries
CREATE INDEX IF NOT EXISTS "users_deleted_at_idx" ON "users"("deleted_at");
CREATE INDEX IF NOT EXISTS "profiles_deleted_at_idx" ON "profiles"("deleted_at");
CREATE INDEX IF NOT EXISTS "products_deleted_at_idx" ON "products"("deleted_at");
CREATE INDEX IF NOT EXISTS "bids_deleted_at_idx" ON "bids"("deleted_at");
CREATE INDEX IF NOT EXISTS "negotiations_deleted_at_idx" ON "negotiations"("deleted_at");
CREATE INDEX IF NOT EXISTS "negotiation_offers_deleted_at_idx" ON "negotiation_offers"("deleted_at");
CREATE INDEX IF NOT EXISTS "demand_posts_deleted_at_idx" ON "demand_posts"("deleted_at");
CREATE INDEX IF NOT EXISTS "demand_offers_deleted_at_idx" ON "demand_offers"("deleted_at");
CREATE INDEX IF NOT EXISTS "orders_deleted_at_idx" ON "orders"("deleted_at");
CREATE INDEX IF NOT EXISTS "wallets_deleted_at_idx" ON "wallets"("deleted_at");
CREATE INDEX IF NOT EXISTS "wallet_requests_deleted_at_idx" ON "wallet_requests"("deleted_at");
CREATE INDEX IF NOT EXISTS "transactions_deleted_at_idx" ON "transactions"("deleted_at");
CREATE INDEX IF NOT EXISTS "escrow_locks_deleted_at_idx" ON "escrow_locks"("deleted_at");
CREATE INDEX IF NOT EXISTS "bid_reservations_deleted_at_idx" ON "bid_reservations"("deleted_at");
CREATE INDEX IF NOT EXISTS "escrow_transactions_deleted_at_idx" ON "escrow_transactions"("deleted_at");
CREATE INDEX IF NOT EXISTS "commissions_deleted_at_idx" ON "commissions"("deleted_at");
CREATE INDEX IF NOT EXISTS "disputes_deleted_at_idx" ON "disputes"("deleted_at");
CREATE INDEX IF NOT EXISTS "financial_policies_deleted_at_idx" ON "financial_policies"("deleted_at");
CREATE INDEX IF NOT EXISTS "audit_logs_deleted_at_idx" ON "audit_logs"("deleted_at");
CREATE INDEX IF NOT EXISTS "buying_groups_deleted_at_idx" ON "buying_groups"("deleted_at");
CREATE INDEX IF NOT EXISTS "group_members_deleted_at_idx" ON "group_members"("deleted_at");
CREATE INDEX IF NOT EXISTS "group_messages_deleted_at_idx" ON "group_messages"("deleted_at");
CREATE INDEX IF NOT EXISTS "reviews_deleted_at_idx" ON "reviews"("deleted_at");
CREATE INDEX IF NOT EXISTS "notifications_deleted_at_idx" ON "notifications"("deleted_at");
CREATE INDEX IF NOT EXISTS "fcm_tokens_deleted_at_idx" ON "fcm_tokens"("deleted_at");
CREATE INDEX IF NOT EXISTS "jwt_blacklist_deleted_at_idx" ON "jwt_blacklist"("deleted_at");
CREATE INDEX IF NOT EXISTS "advertisements_deleted_at_idx" ON "advertisements"("deleted_at");

-- 3. Convert group_members (group_id, user_id) uniqueness to a partial unique index
--    so members who leave a buying group (soft-deleted) can rejoin cleanly.
ALTER TABLE IF EXISTS "group_members" DROP CONSTRAINT IF EXISTS "group_members_group_id_user_id_key";
DROP INDEX IF EXISTS "group_members_group_id_user_id_key";
CREATE INDEX IF NOT EXISTS "group_members_group_id_user_id_idx" ON "group_members"("group_id", "user_id");
CREATE UNIQUE INDEX IF NOT EXISTS "group_members_active_group_id_user_id_key"
  ON "group_members"("group_id", "user_id")
  WHERE "deleted_at" IS NULL;

-- 4. Update PostgreSQL RPC functions to respect deleted_at IS NULL
CREATE OR REPLACE FUNCTION update_user_rating(
  p_user_id UUID,
  p_rating NUMERIC
)
RETURNS TABLE (
  new_rating NUMERIC,
  new_rating_count INT
)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_current_rating NUMERIC;
  v_current_count INT;
  v_calc_rating NUMERIC;
  v_calc_count INT;
BEGIN
  SELECT COALESCE(rating, 0.0), COALESCE(rating_count, 0)
  INTO v_current_rating, v_current_count
  FROM profiles
  WHERE id = p_user_id
    AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User profile with ID % not found', p_user_id;
  END IF;

  v_calc_count := v_current_count + 1;
  v_calc_rating := ROUND(((v_current_rating * v_current_count + p_rating) / v_calc_count)::NUMERIC, 2);

  UPDATE profiles
  SET
    rating = v_calc_rating,
    rating_count = v_calc_count,
    updated_at = NOW()
  WHERE id = p_user_id
    AND deleted_at IS NULL;

  RETURN QUERY SELECT v_calc_rating, v_calc_count;
END;
$$;

CREATE OR REPLACE FUNCTION update_wallet_balance(
  p_user_id UUID,
  p_amount NUMERIC,
  p_type TEXT,
  p_order_id UUID DEFAULT NULL,
  p_note TEXT DEFAULT NULL,
  p_transaction_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_current_balance NUMERIC;
  v_new_balance NUMERIC;
  v_transaction_id UUID;
BEGIN
  SELECT wallet_balance INTO v_current_balance
  FROM profiles
  WHERE id = p_user_id
    AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User profile not found for id %', p_user_id;
  END IF;

  v_current_balance := COALESCE(v_current_balance, 0.0);

  IF p_amount < 0 AND (v_current_balance + p_amount) < 0 THEN
    RAISE EXCEPTION 'Insufficient wallet balance. Current: %, requested debit: %',
      v_current_balance, ABS(p_amount);
  END IF;

  v_new_balance := v_current_balance + p_amount;

  UPDATE profiles
  SET wallet_balance = v_new_balance,
      updated_at = NOW()
  WHERE id = p_user_id
    AND deleted_at IS NULL;

  INSERT INTO wallets (user_id, balance, total_deposited, total_withdrawn, updated_at, deleted_at)
  VALUES (
    p_user_id,
    v_new_balance,
    CASE WHEN p_type = 'deposit' AND p_amount > 0 THEN p_amount ELSE 0 END,
    CASE WHEN p_type = 'withdrawal' AND p_amount < 0 THEN ABS(p_amount) ELSE 0 END,
    NOW(),
    NULL
  )
  ON CONFLICT (user_id) DO UPDATE SET
    balance = v_new_balance,
    total_deposited = wallets.total_deposited + CASE WHEN p_type = 'deposit' AND p_amount > 0 THEN p_amount ELSE 0 END,
    total_withdrawn = wallets.total_withdrawn + CASE WHEN p_type = 'withdrawal' AND p_amount < 0 THEN ABS(p_amount) ELSE 0 END,
    deleted_at = NULL,
    updated_at = NOW();

  INSERT INTO transactions (user_id, order_id, type, amount, transaction_id, status, note, created_at)
  VALUES (p_user_id, p_order_id, p_type, ABS(p_amount), p_transaction_id, 'completed', p_note, NOW())
  RETURNING id INTO v_transaction_id;

  RETURN jsonb_build_object(
    'success', true,
    'userId', p_user_id,
    'previousBalance', v_current_balance,
    'newBalance', v_new_balance,
    'amount', ABS(p_amount),
    'transactionId', v_transaction_id,
    'externalTransactionId', p_transaction_id,
    'type', p_type
  );
END;
$$;
