/**
 * Central registry and explicit query helpers for soft delete (`deleted_at`, `deleted_by`).
 * No global client proxies — every module applies these helpers explicitly.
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
 * Tables that also maintain an `updated_at` column.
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

export interface CascadeChildRelation {
  table: SoftDeleteTable;
  foreignKey: string;
}

/**
 * Parent-to-child relations that cascade when soft-deleting or restoring with `cascade=true`.
 */
export const SOFT_DELETE_CASCADE_CHILDREN: Readonly<
  Partial<Record<SoftDeleteTable, readonly CascadeChildRelation[]>>
> = {
  demand_posts: [{ table: 'demand_offers', foreignKey: 'demand_id' }],
  buying_groups: [
    { table: 'group_members', foreignKey: 'group_id' },
    { table: 'group_messages', foreignKey: 'group_id' },
  ],
  negotiations: [
    { table: 'negotiation_offers', foreignKey: 'negotiation_id' },
  ],
};

export function isSoftDeleteTable(table: string): table is SoftDeleteTable {
  return SOFT_DELETE_TABLE_SET.has(table);
}

/**
 * Explicitly restricts a Supabase PostgREST query builder to active (non-deleted) rows
 * by appending `.is('deleted_at', null)`.
 */
export function excludeSoftDeleted<T>(query: T): T {
  const filterable = query as unknown as {
    is?: (column: string, value: null) => T;
  };
  if (filterable && typeof filterable.is === 'function') {
    return filterable.is('deleted_at', null);
  }
  return query;
}

/**
 * Explicitly restricts a Supabase PostgREST query builder to soft-deleted rows
 * by appending `.not('deleted_at', 'is', null)`.
 */
export function onlySoftDeleted<T>(query: T): T {
  const filterable = query as unknown as {
    not?: (column: string, operator: string, value: null) => T;
  };
  if (filterable && typeof filterable.not === 'function') {
    return filterable.not('deleted_at', 'is', null);
  }
  return query;
}

/**
 * Builds a consistent update payload for soft-deleting a record.
 */
export function buildSoftDeletePayload(
  deletedBy?: string | null,
  options?: {
    table?: string;
    hasUpdatedAt?: boolean;
    extra?: Record<string, unknown>;
    now?: string;
  },
): Record<string, unknown> {
  const now = options?.now ?? new Date().toISOString();
  const includeUpdatedAt =
    options?.hasUpdatedAt ??
    (options?.table ? TABLES_WITH_UPDATED_AT.has(options.table) : false);

  return {
    deleted_at: now,
    deleted_by: deletedBy ?? null,
    ...(includeUpdatedAt ? { updated_at: now } : {}),
    ...(options?.extra ?? {}),
  };
}

/**
 * Builds a consistent update payload for restoring a soft-deleted record.
 */
export function buildRestorePayload(options?: {
  table?: string;
  hasUpdatedAt?: boolean;
  extra?: Record<string, unknown>;
  now?: string;
}): Record<string, unknown> {
  const now = options?.now ?? new Date().toISOString();
  const includeUpdatedAt =
    options?.hasUpdatedAt ??
    (options?.table ? TABLES_WITH_UPDATED_AT.has(options.table) : false);

  return {
    deleted_at: null,
    deleted_by: null,
    ...(includeUpdatedAt ? { updated_at: now } : {}),
    ...(options?.extra ?? {}),
  };
}

/**
 * Filters out soft-deleted entries from embedded PostgREST relation arrays.
 */
export function filterActiveRows<T = any>(rows?: T[] | null): T[] {
  if (!Array.isArray(rows)) return [];
  return rows.filter(
    (row) => !(row as { deleted_at?: string | null } | null)?.deleted_at,
  );
}
