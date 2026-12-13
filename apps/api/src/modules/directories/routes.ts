import type { Prisma, PrismaClient, RoleCode } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { contract, pageSchema } from '../../app/openapi.js';
import { forbidden, normalize, pagination } from '../../lib/http.js';
import { audit, lockAccounts, rolesOf, type Auth } from '../auth/session.js';

export const directoryType = z.enum([
  'material-types',
  'product-types',
  'suppliers',
  'customers',
]);
const params = z.strictObject({ type: directoryType });
const itemParams = params.extend({ id: z.uuid() });
const name = z.string().trim().min(1).max(120);
export const createDirectoryBody = z.strictObject({ name });
export const patchDirectoryBody = z
  .strictObject({ name: name.optional(), active: z.boolean().optional() })
  .refine((value) => Object.keys(value).length > 0);
const entry = z.object({
  id: z.uuid(),
  name: z.string(),
  active: z.boolean(),
  createdAt: z.iso.datetime(),
});
const access: Record<z.infer<typeof directoryType>, RoleCode[]> = {
  'material-types': ['P', 'B', 'A'],
  'product-types': ['P', 'S', 'B', 'A'],
  suppliers: ['P', 'B', 'A'],
  customers: ['S', 'B', 'A'],
};
const field = {
  'material-types': 'materialType',
  'product-types': 'productType',
  suppliers: 'supplier',
  customers: 'customer',
} as const;
type Row = {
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
    data: { name: string; nameNormalized: string };
  }): Promise<Row>;
  update(args: {
    where: { id: string };
    data: { name?: string; nameNormalized?: string; active?: boolean };
  }): Promise<Row>;
};
const table = (
  db: Prisma.TransactionClient,
  type: z.infer<typeof directoryType>,
): Directory => db[field[type]];
const display = ({ id, name, active, createdAt }: Row) => ({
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
        active: roles.includes('A') || roles.includes('B') ? undefined : true,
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
      return { items: rows.map(display), total, page, pageSize };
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
      const { name } = createDirectoryBody.parse(request.body);
      const row = await prisma.$transaction(async (db) => {
        await lockAccounts(db);
        const { userId } = await auth.session(request, {
          mutation: true,
          role: 'A',
          db,
        });
        const row = await table(db, type).create({
          data: { name, nameNormalized: normalize(name) },
        });
        await audit(db, request, 'DIRECTORY_CREATED', userId, type, row.id, {
          name,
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
      const { name, active } = patchDirectoryBody.parse(request.body);
      return prisma.$transaction(async (db) => {
        await lockAccounts(db);
        const { userId } = await auth.session(request, {
          mutation: true,
          role: 'A',
          db,
        });
        const before = await table(db, type).findUniqueOrThrow({
          where: { id },
        });
        const row = await table(db, type).update({
          where: { id },
          data: { name, nameNormalized: name && normalize(name), active },
        });
        await audit(db, request, 'DIRECTORY_UPDATED', userId, type, id, {
          before: { name: before.name, active: before.active },
          after: { name: row.name, active: row.active },
        });
        return display(row);
      });
    },
  );
}
