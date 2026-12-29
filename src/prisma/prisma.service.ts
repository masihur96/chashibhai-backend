import { Injectable, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { createSoftDeletePrismaExtension } from '../common/soft-delete/prisma-soft-delete.extension';
import { PRISMA_MODEL_TO_TABLE } from '../common/soft-delete/soft-delete.constants';

const MODEL_DELEGATES = new Set<string>(
  Object.keys(PRISMA_MODEL_TO_TABLE).map(
    (model) => model.charAt(0).toLowerCase() + model.slice(1),
  ),
);

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly rawClient: PrismaClient;
  private readonly extendedClient: ReturnType<PrismaClient['$extends']>;

  constructor() {
    const adapter = new PrismaPg({
      connectionString: process.env.DATABASE_URL,
    });
    super({ adapter });

    this.rawClient = this;
    this.extendedClient = this.$extends(createSoftDeletePrismaExtension());

    // Route model delegate and transaction calls through the soft-delete extended client,
    // while keeping `raw` available for admin restore / permanent-delete operations.
    return new Proxy(this, {
      get: (target, prop): unknown => {
        if (prop === 'raw') {
          return target.rawClient;
        }
        if (
          typeof prop === 'string' &&
          (MODEL_DELEGATES.has(prop) || prop === '$transaction')
        ) {
          const ext = target.extendedClient as unknown as Record<
            string,
            unknown
          >;
          const value = ext[prop];
          if (typeof value === 'function') {
            return (value as (...args: unknown[]) => unknown).bind(
              target.extendedClient,
            );
          }
          return value;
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
   * Unfiltered PrismaClient bypassing soft-delete filtering and delete interception.
   * Use ONLY for admin soft-delete inspection, restoration, and permanent purge operations.
   */
  get raw(): PrismaClient {
    return this.rawClient;
  }

  async onModuleInit() {
    await this.rawClient.$connect();
  }

  async onModuleDestroy() {
    await this.rawClient.$disconnect();
  }
}
