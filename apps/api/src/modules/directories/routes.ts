import type { Prisma, PrismaClient, RoleCode } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { contract, pageSchema } from '../../app/openapi.js';
import {
  ApiError,
  idParams,
  forbidden,
  normalize,
  pagination,
} from '../../lib/http.js';
import { audit, lockAccounts, rolesOf, type Auth } from '../auth/session.js';

export const directoryType = z.enum([
  'material-types',
  'product-types',
  'suppliers',
  'customers',
]);
const params = z.strictObject({ type: directoryType });
const itemParams = params.extend({ id: z.uuid() });
const productTypeId = z.uuid().optional();
const name = z.string().trim().min(1).max(120);
export const createDirectoryBody = z.strictObject({ name, productTypeId });
export const patchDirectoryBody = z
  .strictObject({
    name: name.optional(),
    productTypeId: z.uuid().nullable().optional(),
    active: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0);
const entry = z.object({
  id: z.uuid(),
  name: z.string(),
  productTypeId: z.uuid().nullable().optional(),
  active: z.boolean(),
  productName: z.string().optional(),
  createdAt: z.iso.datetime(),
});
const access: Record<z.infer<typeof directoryType>, RoleCode[]> = {
  'material-types': ['P', 'A'],
  'product-types': ['P', 'S', 'A'],
  suppliers: ['P', 'A'],
  customers: ['S', 'A'],
};
const field = {
  'material-types': 'materialType',
  'product-types': 'productType',
  suppliers: 'supplier',
  customers: 'customer',
} as const;
type Row = {
  productTypeId?: string | null;
  id: string;
  name: string;
  nameNormalized: string;
  active: boolean;
  createdAt: Date;
};
type Filter = { active?: boolean; nameNormalized?: { contains: string } };
type Directory = {
  findUniqueOrThrow(args: { where: { id: string } }): Promise<Row>;
  findMany(args: {
    where: Filter;
    orderBy: { nameNormalized: 'asc' | 'desc' };
    skip: number;
    take: number;
  }): Prisma.PrismaPromise<Row[]>;
  count(args: { where: Filter }): Prisma.PrismaPromise<number>;
  create(args: {
    data: { productTypeId?: string; name: string; nameNormalized: string };
  }): Promise<Row>;
  update(args: {
    where: { id: string };
    data: {
      productTypeId?: string | null;
      name?: string;
      nameNormalized?: string;
      active?: boolean;
    };
  }): Promise<Row>;
};
const table = (
  db: Prisma.TransactionClient,
  type: z.infer<typeof directoryType>,
): Directory => db[field[type]];
const display = ({ id, name, active, createdAt, productTypeId }: Row) => ({
  productTypeId,
  id,
  name,
  active,
  createdAt,
});

export function registerDirectories(
  app: FastifyInstance,
  prisma: PrismaClient,
  auth: Auth,
) {
  const sku = z.strictObject({
    name: z.string().trim().min(1).max(500),
    article: name,
    code: name,
    brand: name.nullable().optional(),
    productTypeId: z.uuid(),
    packGrams: z.number().int().positive().max(2147483647),
    active: z.boolean(),
  });
  app.get('/admin/skus', contract({ query: pagination }), async (request) => {
    await auth.session(request, { role: 'A' });
    const { page, pageSize, search } = pagination.parse(request.query);
    const where = {
      OR: search
        ? ['article', 'name', 'code', 'brand'].map((field) => ({
            [field]: { contains: search, mode: 'insensitive' },
          }))
        : undefined,
    };
    const [items, total] = await prisma.$transaction([
      prisma.sku.findMany({
        where,
        include: { productType: { select: { name: true } } },
        orderBy: { article: 'asc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.sku.count({ where }),
    ]);
    return { items, total, page, pageSize };
  });
  for (const method of ['POST', 'PATCH'] as const) {
    const updating = method === 'PATCH';
    app.route({
      method,
      url: updating ? '/admin/skus/:id' : '/admin/skus',
      ...contract({ body: sku, ...(updating ? { params: idParams } : {}) }),
      handler: async (request) => {
        const data = sku.parse(request.body);
        const id = updating ? idParams.parse(request.params).id : undefined;
        return prisma.$transaction(async (db) => {
          await lockAccounts(db);
          const { userId } = await auth.session(request, {
            role: 'A',
            mutation: true,
            db,
          });
          if (id)
            await db.$queryRaw`SELECT id FROM skus WHERE id=${id}::uuid FOR UPDATE`;
          const before = id
            ? await db.sku.findUniqueOrThrow({ where: { id } })
            : null;
          if (
            data.active &&
            !(await db.productType.findUnique({
              where: { id: data.productTypeId, active: true },
            }))
          )
            throw new ApiError(
              409,
              'INACTIVE',
              'Выберите действующий вид продукции',
            );
          if (
            before &&
            (before.packGrams !== data.packGrams ||
              before.productTypeId !== data.productTypeId) &&
            (await db.stockBalance.findFirst({
              where: { batch: { skuId: before.id }, packs: { gt: 0n } },
              select: { batchId: true },
            }))
          )
            throw new ApiError(
              409,
              'SKU_IN_STOCK',
              'У товара есть готовые пачки. Для другого веса или вида продукции создайте новый товар.',
            );
          const row = id
            ? await db.sku.update({ where: { id }, data })
            : await db.sku.create({ data });
          await audit(
            db,
            request,
            id ? 'DIRECTORY_UPDATED' : 'DIRECTORY_CREATED',
            userId,
            'sku',
            row.id,
            { before, after: row },
          );
          return row;
        });
      },
    });
  }
  app.get(
    '/directories/:type',
    contract({ params, query: pagination, response: pageSchema(entry) }),
    async (request) => {
      const { type } = params.parse(request.params);
      const { user } = await auth.session(request);
      const roles = rolesOf(user);
      if (!access[type].some((role) => roles.includes(role))) throw forbidden();
      const { page, pageSize, sort, search } = pagination.parse(request.query);
      const model = table(prisma, type);
      const where = {
        active: roles.includes('A') ? undefined : true,
        nameNormalized: search ? { contains: normalize(search) } : undefined,
      };
      const [rows, total] = await prisma.$transaction(
        [
          model.findMany({
            where,
            orderBy: { nameNormalized: sort },
            skip: (page - 1) * pageSize,
            take: pageSize,
          }),
          model.count({ where }),
        ],
        { isolationLevel: 'RepeatableRead' },
      );
      const links =
        type === 'material-types' && roles.includes('A')
          ? await prisma.productType.findMany({
              where: {
                id: {
                  in: rows.flatMap((row) =>
                    row.productTypeId ? [row.productTypeId] : [],
                  ),
                },
              },
              select: { id: true, name: true },
            })
          : [];
      return {
        items: rows.map((row) => ({
          ...display(row),
          productName: links.find((x) => x.id === row.productTypeId)?.name,
        })),
        total,
        page,
        pageSize,
      };
    },
  );
  app.post(
    '/directories/:type',
    contract({
      params,
      body: createDirectoryBody,
      status: 201,
      response: entry,
    }),
    async (request, reply) => {
      const { type } = params.parse(request.params);
      const { name, productTypeId: link } = createDirectoryBody.parse(
        request.body,
      );
      const row = await prisma.$transaction(async (db) => {
        await lockAccounts(db);
        const { userId } = await auth.session(request, {
          mutation: true,
          role: 'A',
          db,
        });
        if (
          link &&
          (type !== 'material-types' ||
            !(await db.productType.findUnique({
              where: { id: link, active: true },
            })))
        )
          throw forbidden();
        const row = await table(db, type).create({
          data: { productTypeId: link, name, nameNormalized: normalize(name) },
        });
        await audit(db, request, 'DIRECTORY_CREATED', userId, type, row.id, {
          name,
          ...(link ? { productTypeId: link } : {}),
        });
        return row;
      });
      return reply.code(201).send(display(row));
    },
  );
  app.patch(
    '/directories/:type/:id',
    contract({ params: itemParams, body: patchDirectoryBody, response: entry }),
    async (request) => {
      const { type, id } = itemParams.parse(request.params);
      const {
        name,
        active,
        productTypeId: link,
      } = patchDirectoryBody.parse(request.body);
      return prisma.$transaction(async (db) => {
        await lockAccounts(db);
        const { userId } = await auth.session(request, {
          mutation: true,
          role: 'A',
          db,
        });
        if (link === null && type !== 'material-types') throw forbidden();
        const before = await table(db, type).findUniqueOrThrow({
          where: { id },
        });
        if (
          link &&
          (type !== 'material-types' ||
            !(await db.productType.findUnique({
              where: { id: link, active: true },
            })))
        )
          throw forbidden();
        const row = await table(db, type).update({
          where: { id },
          data: {
            productTypeId: link,
            name,
            nameNormalized: name && normalize(name),
            active,
          },
        });
        await audit(db, request, 'DIRECTORY_UPDATED', userId, type, id, {
          before: {
            ...(link !== undefined
              ? { productTypeId: before.productTypeId ?? null }
              : {}),
            name: before.name,
            active: before.active,
          },
          after: {
            ...(link !== undefined
              ? { productTypeId: row.productTypeId ?? null }
              : {}),
            name: row.name,
            active: row.active,
          },
        });
        return display(row);
      });
    },
  );
}
