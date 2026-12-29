import type { SupabaseClient } from '@supabase/supabase-js';
import { wrapSupabaseClientWithSoftDelete } from './supabase-soft-delete.proxy';
import { SOFT_DELETE_TABLES } from './soft-delete.constants';

describe('wrapSupabaseClientWithSoftDelete', () => {
  const createMockQueryBuilder = () => {
    const filterBuilder = {
      is: jest.fn(),
      eq: jest.fn(),
      single: jest.fn().mockResolvedValue({ data: { id: '1' }, error: null }),
    };
    filterBuilder.is.mockReturnValue(filterBuilder);
    filterBuilder.eq.mockReturnValue(filterBuilder);

    const queryBuilder = {
      select: jest.fn().mockReturnValue(filterBuilder),
      update: jest.fn().mockReturnValue(filterBuilder),
      delete: jest.fn().mockReturnValue(filterBuilder),
      insert: jest.fn().mockReturnValue(filterBuilder),
      upsert: jest.fn().mockReturnValue(filterBuilder),
    };

    return { queryBuilder, filterBuilder };
  };

  it('should automatically apply .is("deleted_at", null) on select for all soft-delete tables', () => {
    for (const table of SOFT_DELETE_TABLES) {
      const { queryBuilder, filterBuilder } = createMockQueryBuilder();
      const rawClient = {
        from: jest.fn().mockReturnValue(queryBuilder),
      };

      const wrapped = wrapSupabaseClientWithSoftDelete(
        rawClient as unknown as SupabaseClient,
      );
      wrapped.from(table).select('*');

      expect(rawClient.from).toHaveBeenCalledWith(table);
      expect(queryBuilder.select).toHaveBeenCalledWith('*');
      expect(filterBuilder.is).toHaveBeenCalledWith('deleted_at', null);
    }
  });

  it('should automatically apply .is("deleted_at", null) on update for soft-delete tables', () => {
    const { queryBuilder, filterBuilder } = createMockQueryBuilder();
    const rawClient = {
      from: jest.fn().mockReturnValue(queryBuilder),
    };

    const wrapped = wrapSupabaseClientWithSoftDelete(
      rawClient as unknown as SupabaseClient,
    );
    wrapped.from('products').update({ status: 'closed' });

    expect(queryBuilder.update).toHaveBeenCalledWith({ status: 'closed' });
    expect(filterBuilder.is).toHaveBeenCalledWith('deleted_at', null);
  });

  it('should convert .delete() into a soft-delete .update({ deleted_at }) scoped to active rows', () => {
    const { queryBuilder, filterBuilder } = createMockQueryBuilder();
    const rawClient = {
      from: jest.fn().mockReturnValue(queryBuilder),
    };

    const wrapped = wrapSupabaseClientWithSoftDelete(
      rawClient as unknown as SupabaseClient,
    );
    wrapped.from('products').delete();

    expect(queryBuilder.delete).not.toHaveBeenCalled();
    expect(queryBuilder.update).toHaveBeenCalledWith(
      expect.objectContaining({ deleted_at: expect.any(String) as unknown }),
      undefined,
    );
    expect(filterBuilder.is).toHaveBeenCalledWith('deleted_at', null);
  });

  it('should also set updated_at when soft-deleting tables that have updated_at', () => {
    const { queryBuilder } = createMockQueryBuilder();
    const rawClient = {
      from: jest.fn().mockReturnValue(queryBuilder),
    };

    const wrapped = wrapSupabaseClientWithSoftDelete(
      rawClient as unknown as SupabaseClient,
    );
    wrapped.from('orders').delete();

    expect(queryBuilder.update).toHaveBeenCalledWith(
      expect.objectContaining({
        deleted_at: expect.any(String) as unknown,
        updated_at: expect.any(String) as unknown,
      }),
      undefined,
    );
  });

  it('should inject deleted_at: null on upsert so soft-deleted rows revive cleanly', () => {
    const { queryBuilder } = createMockQueryBuilder();
    const rawClient = {
      from: jest.fn().mockReturnValue(queryBuilder),
    };

    const wrapped = wrapSupabaseClientWithSoftDelete(
      rawClient as unknown as SupabaseClient,
    );
    wrapped
      .from('bids')
      .upsert(
        { product_id: 'p1', buyer_id: 'b1', amount: 100 },
        { onConflict: 'product_id, buyer_id' },
      );

    expect(queryBuilder.upsert).toHaveBeenCalledWith(
      { product_id: 'p1', buyer_id: 'b1', amount: 100, deleted_at: null },
      { onConflict: 'product_id, buyer_id' },
    );
  });

  it('should leave insert untouched without injecting deleted_at filter', () => {
    const { queryBuilder, filterBuilder } = createMockQueryBuilder();
    const rawClient = {
      from: jest.fn().mockReturnValue(queryBuilder),
    };

    const wrapped = wrapSupabaseClientWithSoftDelete(
      rawClient as unknown as SupabaseClient,
    );
    wrapped.from('products').insert({ product_name: 'Rice' });

    expect(queryBuilder.insert).toHaveBeenCalledWith({ product_name: 'Rice' });
    expect(filterBuilder.is).not.toHaveBeenCalled();
  });

  it('should not wrap tables outside SOFT_DELETE_TABLES', () => {
    const { queryBuilder, filterBuilder } = createMockQueryBuilder();
    const rawClient = {
      from: jest.fn().mockReturnValue(queryBuilder),
    };

    const wrapped = wrapSupabaseClientWithSoftDelete(
      rawClient as unknown as SupabaseClient,
    );
    wrapped.from('external_unmanaged_table').select('*');

    expect(queryBuilder.select).toHaveBeenCalledWith('*');
    expect(filterBuilder.is).not.toHaveBeenCalled();
  });

  it('should pass through non-from properties like storage, auth, and rpc', () => {
    const rpc = jest.fn().mockResolvedValue({ data: true, error: null });
    const rawClient = {
      from: jest.fn(),
      rpc,
      storage: { from: jest.fn() },
      auth: { admin: {} },
    };

    const wrapped = wrapSupabaseClientWithSoftDelete(
      rawClient as unknown as SupabaseClient,
    );
    void wrapped.rpc('update_wallet_balance', { p_user_id: 'u1' });

    expect(rpc).toHaveBeenCalledWith('update_wallet_balance', {
      p_user_id: 'u1',
    });
    expect(wrapped.storage).toBe(rawClient.storage);
    expect(wrapped.auth).toBe(rawClient.auth);
  });
});
