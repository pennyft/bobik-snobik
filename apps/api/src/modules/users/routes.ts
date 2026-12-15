import type { Prisma, PrismaClient, RoleCode } from '@prisma/client';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { accountSchema, contract, pageSchema } from '../../app/openapi.js';
import {
  ApiError,
  idParams,
  missing,
  normalize,
  pagination,
} from '../../lib/http.js';
import { loginName } from '../auth/routes.js';
import { hashPassword, temporaryPassword } from '../auth/password.js';
import {
  audit,
  includeRoles,
  lockAccounts,
  publicUser,
  rolesOf,
  type Auth,
} from '../auth/session.js';

const displayName = z.string().trim().min(1).max(120);
const roles = z
  .array(z.enum(['P', 'S', 'A']))
  .min(1)
  .max(3)
  .refine((value) => new Set(value).size === value.length);
export const createUserBody = z.strictObject({
  login: loginName,
  displayName,
  roles,
});
export const patchUserBody = z
  .strictObject({
    displayName: displayName.optional(),
    roles: roles.optional(),
    active: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0);
const passwordResponse = z.object({ temporaryPassword: z.string() });

export const roleLinks = (codes: RoleCode[]) =>
  codes.map((code) => ({ role: { connect: { code } } }));

export function registerUsers(
  app: FastifyInstance,
  prisma: PrismaClient,
  auth: Auth,
) {
  async function mutate<T>(
    request: FastifyRequest,
    task: (db: Prisma.TransactionClient, actorId: string) => Promise<T>,
  ) {
    return prisma.$transaction(async (db) => {
      await lockAccounts(db);
      const { userId } = await auth.session(request, {
        mutation: true,
        role: 'A',
        db,
      });
      return task(db, userId);
    });
  }
  app.get(
    '/users',
    contract({ query: pagination, response: pageSchema(accountSchema) }),
    async (request) => {
      await auth.session(request, { role: 'A' });
      const { page, pageSize, sort, search } = pagination.parse(request.query);
      const where: Prisma.UserWhereInput = search
        ? {
            OR: [
              { loginNormalized: { contains: normalize(search) } },
              { displayName: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {};
      const [records, total] = await prisma.$transaction(
        [
          prisma.user.findMany({
            where,
            orderBy: { loginNormalized: sort },
            skip: (page - 1) * pageSize,
            take: pageSize,
            include: includeRoles,
          }),
          prisma.user.count({ where }),
        ],
        { isolationLevel: 'RepeatableRead' },
      );
      return { items: records.map(publicUser), total, page, pageSize };
    },
  );
  app.post(
    '/users',
    contract({
      body: createUserBody,
      status: 201,
      response: passwordResponse.extend({ user: accountSchema }),
    }),
    async (request, reply) => {
      const body = createUserBody.parse(request.body);
      await auth.session(request, { mutation: true, role: 'A' });
      const password = temporaryPassword();
      const passwordHash = await hashPassword(password);
      const user = await mutate(request, async (db, actorId) => {
        const result = await db.user.create({
          data: {
            loginNormalized: normalize(body.login),
            displayName: body.displayName,
            passwordHash,
            roles: { create: roleLinks(body.roles) },
          },
          include: includeRoles,
        });
        await audit(db, request, 'USER_CREATED', actorId, 'user', result.id, {
          roles: body.roles,
        });
        return publicUser(result);
      });
      return reply.code(201).send({ user, temporaryPassword: password });
    },
  );
  app.patch(
    '/users/:id',
    contract({
      params: idParams,
      body: patchUserBody,
      response: z.object({ user: accountSchema }),
    }),
    async (request) => {
      const { id } = idParams.parse(request.params);
      const body = patchUserBody.parse(request.body);
      return mutate(request, async (db, actorId) => {
        const current = await db.user.findUnique({
          where: { id },
          include: includeRoles,
        });
        if (!current) throw missing();
        const previous = rolesOf(current);
        if ((body.active ?? current.active) && !(body.roles ?? previous).length)
          throw new ApiError(400, 'ROLE_REQUIRED', 'Выберите роль');
        const changedRoles =
          body.roles && [...body.roles].sort().join() !== previous.join();
        const active = body.active ?? current.active;
        if (
          current.active &&
          previous.includes('A') &&
          (!active || (body.roles && !body.roles.includes('A')))
        ) {
          const admins = await db.user.count({
            where: { active: true, roles: { some: { role: { code: 'A' } } } },
          });
          if (admins < 2)
            throw new ApiError(
              409,
              'LAST_ADMIN',
              'Нужен хотя бы один активный администратор',
            );
        }
        if (changedRoles) {
          await db.userRole.deleteMany({ where: { userId: id } });
        }
        const user = await db.user.update({
          where: { id },
          data: {
            displayName: body.displayName,
            active,
            roles:
              changedRoles && body.roles
                ? { create: roleLinks(body.roles) }
                : undefined,
          },
          include: includeRoles,
        });
        if (active !== current.active || changedRoles)
          await auth.revoke(db, id);
        await audit(db, request, 'USER_UPDATED', actorId, 'user', id, {
          before: {
            active: current.active,
            roles: previous,
            displayName: current.displayName,
          },
          after: {
            active,
            roles: rolesOf(user),
            displayName: user.displayName,
          },
        });
        return { user: publicUser(user) };
      });
    },
  );
  app.post(
    '/users/:id/reset-password',
    contract({ params: idParams, response: passwordResponse }),
    async (request) => {
      const { id } = idParams.parse(request.params);
      await auth.session(request, { mutation: true, role: 'A' });
      const password = temporaryPassword();
      const passwordHash = await hashPassword(password);
      await mutate(request, async (db, actorId) => {
        await db.user.update({
          where: { id },
          data: { passwordHash, mustChangePassword: true },
        });
        await auth.revoke(db, id);
        await audit(db, request, 'PASSWORD_RESET', actorId, 'user', id);
      });
      return { temporaryPassword: password };
    },
  );
}
