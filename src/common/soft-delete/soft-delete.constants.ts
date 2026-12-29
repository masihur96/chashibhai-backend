/**
 * Central registry of all database tables supporting soft delete (`deleted_at`).
 * Keep in sync with `prisma/schema.prisma`.
 */
export const SOFT_DELETE_TABLES = [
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
  'advertisements',
] as const;

export type SoftDeleteTable = (typeof SOFT_DELETE_TABLES)[number];

export const SOFT_DELETE_TABLE_SET: ReadonlySet<string> = new Set<string>(
  SOFT_DELETE_TABLES,
);

/**
 * Tables that also have an `updated_at` column to keep refreshed on soft delete / restore.
 */
export const TABLES_WITH_UPDATED_AT: ReadonlySet<string> = new Set<string>([
  'users',
  'profiles',
  'bids',
  'orders',
  'wallets',
  'wallet_requests',
  'escrow_locks',
  'bid_reservations',
  'disputes',
  'financial_policies',
  'fcm_tokens',
  'advertisements',
]);

/**
 * Maps Prisma model names (PascalCase) to PostgreSQL table names.
 */
export const PRISMA_MODEL_TO_TABLE: Readonly<Record<string, SoftDeleteTable>> =
  {
    User: 'users',
    Profile: 'profiles',
    Product: 'products',
    Bid: 'bids',
    Negotiation: 'negotiations',
    NegotiationOffer: 'negotiation_offers',
    DemandPost: 'demand_posts',
    DemandOffer: 'demand_offers',
    Order: 'orders',
    Wallet: 'wallets',
    WalletRequest: 'wallet_requests',
    Transaction: 'transactions',
    EscrowLock: 'escrow_locks',
    BidReservation: 'bid_reservations',
    EscrowTransaction: 'escrow_transactions',
    Commission: 'commissions',
    Dispute: 'disputes',
    FinancialPolicy: 'financial_policies',
    AuditLog: 'audit_logs',
    BuyingGroup: 'buying_groups',
    GroupMember: 'group_members',
    GroupMessage: 'group_messages',
    Review: 'reviews',
    Notification: 'notifications',
    FcmToken: 'fcm_tokens',
    TokenBlacklist: 'jwt_blacklist',
    Advertisement: 'advertisements',
  };

export function isSoftDeleteTable(table: string): table is SoftDeleteTable {
  return SOFT_DELETE_TABLE_SET.has(table);
}
