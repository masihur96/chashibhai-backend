import { Prisma } from '@prisma/client';
import { PRISMA_MODEL_TO_TABLE } from './soft-delete.constants';

interface SoftDeleteDelegate {
  update: (args: Record<string, unknown>) => Promise<unknown>;
  updateMany: (args: Record<string, unknown>) => Promise<unknown>;
}

function hasExplicitDeletedAt(where: unknown): boolean {
  return (
    where !== null &&
    where !== undefined &&
    typeof where === 'object' &&
    'deleted_at' in where
  );
}

function isSoftDeleteModel(model?: string): boolean {
  return Boolean(model && model in PRISMA_MODEL_TO_TABLE);
}

function toDelegateName(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

/**
 * Prisma Client Extension that enforces soft delete across all models:
 * - Read queries (`findUnique`, `findFirst`, `findMany`, `count`, `aggregate`, `groupBy`)
 *   automatically filter `deleted_at: null` unless `deleted_at` is explicitly specified in `where`.
 * - Update queries (`update`, `updateMany`, `updateManyAndReturn`) automatically scope
 *   to active (`deleted_at: null`) rows unless `deleted_at` is explicitly specified in `where`.
 * - Delete queries (`delete`, `deleteMany`) are transparently converted into soft deletes
 *   (`deleted_at = new Date()`).
 */
export function createSoftDeletePrismaExtension() {
  return Prisma.defineExtension((client) =>
    client.$extends({
      name: 'softDelete',
      query: {
        $allModels: {
          async findUnique({ model, args, query }) {
            if (isSoftDeleteModel(model) && !hasExplicitDeletedAt(args.where)) {
              args.where = { ...args.where, deleted_at: null };
            }
            return query(args);
          },
          async findUniqueOrThrow({ model, args, query }) {
            if (isSoftDeleteModel(model) && !hasExplicitDeletedAt(args.where)) {
              args.where = { ...args.where, deleted_at: null };
            }
            return query(args);
          },
          async findFirst({ model, args, query }) {
            if (isSoftDeleteModel(model) && !hasExplicitDeletedAt(args.where)) {
              args.where = { ...args.where, deleted_at: null };
            }
            return query(args);
          },
          async findFirstOrThrow({ model, args, query }) {
            if (isSoftDeleteModel(model) && !hasExplicitDeletedAt(args.where)) {
              args.where = { ...args.where, deleted_at: null };
            }
            return query(args);
          },
          async findMany({ model, args, query }) {
            if (isSoftDeleteModel(model) && !hasExplicitDeletedAt(args.where)) {
              args.where = { ...args.where, deleted_at: null };
            }
            return query(args);
          },
          async count({ model, args, query }) {
            if (isSoftDeleteModel(model) && !hasExplicitDeletedAt(args.where)) {
              args.where = { ...args.where, deleted_at: null };
            }
            return query(args);
          },
          async aggregate({ model, args, query }) {
            if (isSoftDeleteModel(model) && !hasExplicitDeletedAt(args.where)) {
              args.where = { ...args.where, deleted_at: null };
            }
            return query(args);
          },
          async groupBy({ model, args, query }) {
            if (isSoftDeleteModel(model) && !hasExplicitDeletedAt(args.where)) {
              args.where = { ...args.where, deleted_at: null };
            }
            return query(args);
          },
          async update({ model, args, query }) {
            if (isSoftDeleteModel(model) && !hasExplicitDeletedAt(args.where)) {
              args.where = { ...args.where, deleted_at: null };
            }
            return query(args);
          },
          async updateMany({ model, args, query }) {
            if (isSoftDeleteModel(model) && !hasExplicitDeletedAt(args.where)) {
              args.where = { ...args.where, deleted_at: null };
            }
            return query(args);
          },
          async updateManyAndReturn({ model, args, query }) {
            if (isSoftDeleteModel(model) && !hasExplicitDeletedAt(args.where)) {
              args.where = { ...args.where, deleted_at: null };
            }
            return query(args);
          },
          async delete({ model, args, query }) {
            if (!isSoftDeleteModel(model)) {
              return query(args);
            }
            const delegate = (
              client as unknown as Record<string, SoftDeleteDelegate>
            )[toDelegateName(model)];
            const where = hasExplicitDeletedAt(args.where)
              ? args.where
              : { ...args.where, deleted_at: null };
            return delegate.update({
              ...args,
              where,
              data: { deleted_at: new Date() },
            });
          },
          async deleteMany({ model, args, query }) {
            if (!isSoftDeleteModel(model)) {
              return query(args);
            }
            const delegate = (
              client as unknown as Record<string, SoftDeleteDelegate>
            )[toDelegateName(model)];
            const where = hasExplicitDeletedAt(args?.where)
              ? args?.where
              : { ...args?.where, deleted_at: null };
            return delegate.updateMany({
              where,
              data: { deleted_at: new Date() },
            });
          },
        },
      },
    }),
  );
}
