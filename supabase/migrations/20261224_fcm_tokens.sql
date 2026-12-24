-- ==============================================================================
-- Multi-device FCM Tokens Migration
-- ==============================================================================

CREATE TABLE IF NOT EXISTS fcm_tokens (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  token       TEXT NOT NULL UNIQUE,
  device_type TEXT CHECK (device_type IS NULL OR device_type IN ('android', 'ios', 'web')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fcm_tokens_user_id ON fcm_tokens(user_id);

-- Backfill existing single fcm_token values from profiles
INSERT INTO fcm_tokens (user_id, token)
SELECT id, fcm_token
FROM profiles
WHERE fcm_token IS NOT NULL AND TRIM(fcm_token) <> ''
ON CONFLICT (token) DO NOTHING;
