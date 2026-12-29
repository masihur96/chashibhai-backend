import type { SupabaseClient } from '@supabase/supabase-js';
import {
  isSoftDeleteTable,
  TABLES_WITH_UPDATED_AT,
} from './soft-delete.constants';

interface FilterableResult {
  is?: (column: string, value: null) => unknown;
}

interface QueryBuilderLike {
  select: (...args: unknown[]) => FilterableResult;
  update: (...args: unknown[]) => FilterableResult;
  upsert: (values: unknown, options?: unknown) => unknown;
}

function normalizeUpsertValues(values: unknown): unknown {
  if (Array.isArray(values)) {
    return values.map((item: unknown): unknown =>
      item && typeof item === 'object' && !('deleted_at' in item)
        ? { ...(item as Record<string, unknown>), deleted_at: null }
        : item,
    );
  }
  if (values && typeof values === 'object' && !('deleted_at' in values)) {
    return { ...(values as Record<string, unknown>), deleted_at: null };
  }
  return values;
}

function applyActiveFilter(result: FilterableResult): unknown {
  if (result && typeof result.is === 'function') {
    return result.is('deleted_at', null);
  }
  return result;
}

/**
 * Wraps a Supabase PostgrestQueryBuilder for a soft-deletable table so that:
 * - `.select(...)` automatically excludes rows where `deleted_at IS NOT NULL`
 * - `.update(...)` automatically scopes updates to active (`deleted_at IS NULL`) rows
 * - `.delete(...)` converts into a soft-delete `.update({ deleted_at: now })` on active rows
 * - `.upsert(...)` ensures `deleted_at: null` when not explicitly set so soft-deleted rows revive cleanly
 */
function wrapQueryBuilder<T extends object>(queryBuilder: T, table: string): T {
  return new Proxy(queryBuilder, {
    get(target, prop): unknown {
      const qb = target as unknown as QueryBuilderLike;

      if (prop === 'select') {
        return (...args: unknown[]): unknown =>
          applyActiveFilter(qb.select(...args));
      }

      if (prop === 'update') {
        return (...args: unknown[]): unknown =>
          applyActiveFilter(qb.update(...args));
      }

      if (prop === 'delete') {
        return (options?: unknown): unknown => {
          const now = new Date().toISOString();
          const payload: Record<string, unknown> = { deleted_at: now };
          if (TABLES_WITH_UPDATED_AT.has(table)) {
            payload.updated_at = now;
          }
          return applyActiveFilter(qb.update(payload, options));
        };
      }

      if (prop === 'upsert') {
        return (values: unknown, options?: unknown): unknown =>
          qb.upsert(normalizeUpsertValues(values), options);
      }

      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value === 'function') {
        return (value as (...args: unknown[]) => unknown).bind(target);
      }
      return value;
    },
  });
}

/**
 * Wraps a SupabaseClient in a transparent soft-delete proxy for all tables
 * registered in `SOFT_DELETE_TABLES`.
 */
export function wrapSupabaseClientWithSoftDelete(
  client: SupabaseClient,
): SupabaseClient {
  return new Proxy(client, {
    get(target, prop): unknown {
      if (prop === 'from') {
        return (relation: string) => {
          const queryBuilder = target.from(relation);
          if (!isSoftDeleteTable(relation)) {
            return queryBuilder;
          }
          return wrapQueryBuilder(queryBuilder, relation);
        };
      }

      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value === 'function') {
        return (value as (...args: unknown[]) => unknown).bind(target);
      }
      return value;
    },
  });
}
