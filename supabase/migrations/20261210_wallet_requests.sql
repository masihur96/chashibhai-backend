-- ==============================================================================
-- Wallet & Deposit/Withdraw Requests Migration (with Admin Verification)
-- ==============================================================================

-- 1. Wallets table (stores wallet summary and status per user)
CREATE TABLE IF NOT EXISTS wallets (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  balance         NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  total_deposited NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  total_withdrawn NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
  status          TEXT NOT NULL DEFAULT 'active', -- 'active', 'frozen'
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallets_user_id ON wallets(user_id);
CREATE INDEX IF NOT EXISTS idx_wallets_status ON wallets(status);

-- Backfill wallets for existing profiles
INSERT INTO wallets (user_id, balance)
SELECT id, COALESCE(wallet_balance, 0.00)
FROM profiles
ON CONFLICT (user_id) DO NOTHING;

-- 2. Wallet Requests table (deposit & withdrawal requests with status & transaction_id)
CREATE TABLE IF NOT EXISTS wallet_requests (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id             UUID REFERENCES wallets(id) ON DELETE SET NULL,
  user_id               UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  type                  TEXT NOT NULL CHECK (type IN ('deposit', 'withdrawal')),
  amount                NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  transaction_id        TEXT,
  payment_method        TEXT,
  account_number        TEXT,
  status                TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  note                  TEXT,
  admin_note            TEXT,
  verified_by           UUID REFERENCES profiles(id) ON DELETE SET NULL,
  verified_at           TIMESTAMPTZ,
  ledger_transaction_id UUID REFERENCES transactions(id) ON DELETE SET NULL,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallet_requests_wallet_id ON wallet_requests(wallet_id);
CREATE INDEX IF NOT EXISTS idx_wallet_requests_user_id ON wallet_requests(user_id);
CREATE INDEX IF NOT EXISTS idx_wallet_requests_status ON wallet_requests(status);
CREATE INDEX IF NOT EXISTS idx_wallet_requests_type ON wallet_requests(type);
CREATE INDEX IF NOT EXISTS idx_wallet_requests_transaction_id ON wallet_requests(transaction_id);

-- 3. Add optional transaction_id and status to transactions ledger table
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS transaction_id TEXT;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'completed';

-- 4. Update atomic wallet balance RPC to also keep wallets table in sync
DROP FUNCTION IF EXISTS update_wallet_balance(UUID, NUMERIC, TEXT, UUID, TEXT);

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
  -- 1. Lock user profile row for atomic update
  SELECT wallet_balance INTO v_current_balance
  FROM profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User profile not found for id %', p_user_id;
  END IF;

  v_current_balance := COALESCE(v_current_balance, 0.0);

  -- 2. Validate sufficient funds for debit operations (withdrawals, escrow lock)
  IF p_amount < 0 AND (v_current_balance + p_amount) < 0 THEN
    RAISE EXCEPTION 'Insufficient wallet balance. Current: %, requested debit: %',
      v_current_balance, ABS(p_amount);
  END IF;

  v_new_balance := v_current_balance + p_amount;

  -- 3. Update profile balance
  UPDATE profiles
  SET wallet_balance = v_new_balance,
      updated_at = NOW()
  WHERE id = p_user_id;

  -- 4. Upsert & sync wallets table
  INSERT INTO wallets (user_id, balance, total_deposited, total_withdrawn, updated_at)
  VALUES (
    p_user_id,
    v_new_balance,
    CASE WHEN p_type = 'deposit' AND p_amount > 0 THEN p_amount ELSE 0 END,
    CASE WHEN p_type = 'withdrawal' AND p_amount < 0 THEN ABS(p_amount) ELSE 0 END,
    NOW()
  )
  ON CONFLICT (user_id) DO UPDATE SET
    balance = v_new_balance,
    total_deposited = wallets.total_deposited + CASE WHEN p_type = 'deposit' AND p_amount > 0 THEN p_amount ELSE 0 END,
    total_withdrawn = wallets.total_withdrawn + CASE WHEN p_type = 'withdrawal' AND p_amount < 0 THEN ABS(p_amount) ELSE 0 END,
    updated_at = NOW();

  -- 5. Record transaction log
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
