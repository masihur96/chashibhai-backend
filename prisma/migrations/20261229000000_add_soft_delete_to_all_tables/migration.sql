-- Add soft-delete columns (`deleted_at`, `deleted_by`) and indexes to all tables
-- Idempotent so it can be safely run against both Prisma-managed and Supabase databases.

DO $$
DECLARE
  tbl TEXT;
  tables TEXT[] := ARRAY[
    'users',
    'profiles',
    'products',
    'bids',
    'negotiations',
    'negotiation_offers',
    'demand_posts',
    'demand_offers',
    'orders',
    'wallets',
    'wallet_requests',
    'transactions',
    'escrow_locks',
    'bid_reservations',
    'escrow_transactions',
    'commissions',
    'disputes',
    'financial_policies',
    'audit_logs',
    'buying_groups',
    'group_members',
    'group_messages',
    'reviews',
    'notifications',
    'fcm_tokens',
    'jwt_blacklist',
    'advertisements'
  ];
BEGIN
  FOREACH tbl IN ARRAY tables LOOP
    IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
      EXECUTE format(
        'ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL',
        tbl
      );
      EXECUTE format(
        'ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS deleted_by UUID DEFAULT NULL',
        tbl
      );
      EXECUTE format(
        'CREATE INDEX IF NOT EXISTS %I ON public.%I (deleted_at)',
        tbl || '_deleted_at_idx',
        tbl
      );
    END IF;
  END LOOP;
END $$;
