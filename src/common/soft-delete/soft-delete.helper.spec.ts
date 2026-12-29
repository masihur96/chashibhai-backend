import {
  SOFT_DELETE_TABLES,
  buildRestorePayload,
  buildSoftDeletePayload,
  excludeSoftDeleted,
  filterActiveRows,
  isSoftDeleteTable,
  onlySoftDeleted,
} from './soft-delete.helper';

describe('soft-delete.helper', () => {
  it('recognizes all registered tables and rejects unknown tables', () => {
    expect(SOFT_DELETE_TABLES.length).toBe(27);
    expect(isSoftDeleteTable('products')).toBe(true);
    expect(isSoftDeleteTable('demand_offers')).toBe(true);
    expect(isSoftDeleteTable('wallet_requests')).toBe(true);
    expect(isSoftDeleteTable('non_existent_table')).toBe(false);
  });

  it('excludeSoftDeleted appends .is("deleted_at", null)', () => {
    const query = { is: jest.fn().mockReturnThis() };
    const result = excludeSoftDeleted(query);
    expect(query.is).toHaveBeenCalledWith('deleted_at', null);
    expect(result).toBe(query);
  });

  it('onlySoftDeleted appends .not("deleted_at", "is", null)', () => {
    const query = { not: jest.fn().mockReturnThis() };
    const result = onlySoftDeleted(query);
    expect(query.not).toHaveBeenCalledWith('deleted_at', 'is', null);
    expect(result).toBe(query);
  });

  it('buildSoftDeletePayload includes deleted_at, deleted_by, and updated_at when table has it', () => {
    const withUpdated = buildSoftDeletePayload('user-1', {
      table: 'orders',
      now: '2026-12-29T10:00:00.000Z',
    });
    expect(withUpdated).toEqual({
      deleted_at: '2026-12-29T10:00:00.000Z',
      deleted_by: 'user-1',
      updated_at: '2026-12-29T10:00:00.000Z',
    });

    const withoutUpdated = buildSoftDeletePayload('user-1', {
      table: 'products',
      now: '2026-12-29T10:00:00.000Z',
    });
    expect(withoutUpdated).toEqual({
      deleted_at: '2026-12-29T10:00:00.000Z',
      deleted_by: 'user-1',
    });
  });

  it('buildRestorePayload resets deleted_at and deleted_by to null', () => {
    const payload = buildRestorePayload({
      table: 'advertisements',
      now: '2026-12-29T11:00:00.000Z',
    });
    expect(payload).toEqual({
      deleted_at: null,
      deleted_by: null,
      updated_at: '2026-12-29T11:00:00.000Z',
    });
  });

  it('filterActiveRows filters out soft-deleted embedded rows', () => {
    const rows = [
      { id: '1', deleted_at: null },
      { id: '2', deleted_at: '2026-12-29T09:00:00Z' },
      { id: '3' },
    ];
    expect(filterActiveRows(rows)).toEqual([
      { id: '1', deleted_at: null },
      { id: '3' },
    ]);
    expect(filterActiveRows(null)).toEqual([]);
  });
});
