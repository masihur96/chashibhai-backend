import { createSoftDeletePrismaExtension } from './prisma-soft-delete.extension';

type QueryHandler = (params: {
  model: string;
  args: Record<string, unknown>;
  query: jest.Mock;
}) => Promise<unknown>;

interface ExtensionConfig {
  query: {
    $allModels: Record<string, QueryHandler>;
  };
}

describe('createSoftDeletePrismaExtension', () => {
  function buildHarness() {
    const mockUserDelegate = {
      update: jest
        .fn()
        .mockResolvedValue({ id: 'u-1', deleted_at: new Date() }),
      updateMany: jest.fn().mockResolvedValue({ count: 2 }),
    };

    let capturedConfig: ExtensionConfig | undefined;
    const mockClient = {
      user: mockUserDelegate,
      $extends: jest.fn((config: ExtensionConfig) => {
        capturedConfig = config;
        return config;
      }),
    };

    const extFactory = createSoftDeletePrismaExtension() as unknown as (
      client: typeof mockClient,
    ) => unknown;
    extFactory(mockClient);

    return {
      handlers: capturedConfig!.query.$allModels,
      mockUserDelegate,
    };
  }

  it('should inject deleted_at: null on findMany, findFirst, findUnique, count, aggregate, groupBy', async () => {
    const { handlers } = buildHarness();

    for (const op of [
      'findMany',
      'findFirst',
      'findFirstOrThrow',
      'findUnique',
      'findUniqueOrThrow',
      'count',
      'aggregate',
      'groupBy',
    ]) {
      const query = jest.fn().mockResolvedValue([]);
      const args: Record<string, unknown> = { where: { id: 'u-1' } };
      await handlers[op]({ model: 'User', args, query });

      expect(query).toHaveBeenCalledWith({
        where: { id: 'u-1', deleted_at: null },
      });
    }
  });

  it('should respect an explicit deleted_at filter in where', async () => {
    const { handlers } = buildHarness();
    const query = jest.fn().mockResolvedValue([]);
    const args: Record<string, unknown> = {
      where: { deleted_at: { not: null } },
    };

    await handlers.findMany({ model: 'Product', args, query });

    expect(query).toHaveBeenCalledWith({
      where: { deleted_at: { not: null } },
    });
  });

  it('should scope update and updateMany to active rows by default', async () => {
    const { handlers } = buildHarness();

    for (const op of ['update', 'updateMany', 'updateManyAndReturn']) {
      const query = jest.fn().mockResolvedValue({});
      const args: Record<string, unknown> = {
        where: { id: 'u-1' },
        data: { name: 'Updated' },
      };
      await handlers[op]({ model: 'User', args, query });

      expect(query).toHaveBeenCalledWith({
        where: { id: 'u-1', deleted_at: null },
        data: { name: 'Updated' },
      });
    }
  });

  it('should convert delete into a soft-delete update with deleted_at timestamp', async () => {
    const { handlers, mockUserDelegate } = buildHarness();
    const query = jest.fn();

    await handlers.delete({
      model: 'User',
      args: { where: { id: 'u-1' } },
      query,
    });

    expect(query).not.toHaveBeenCalled();
    expect(mockUserDelegate.update).toHaveBeenCalledWith({
      where: { id: 'u-1', deleted_at: null },
      data: { deleted_at: expect.any(Date) as unknown },
    });
  });

  it('should convert deleteMany into a soft-delete updateMany with deleted_at timestamp', async () => {
    const { handlers, mockUserDelegate } = buildHarness();
    const query = jest.fn();

    await handlers.deleteMany({
      model: 'User',
      args: { where: { role: 'BUYER' } },
      query,
    });

    expect(query).not.toHaveBeenCalled();
    expect(mockUserDelegate.updateMany).toHaveBeenCalledWith({
      where: { role: 'BUYER', deleted_at: null },
      data: { deleted_at: expect.any(Date) as unknown },
    });
  });
});
