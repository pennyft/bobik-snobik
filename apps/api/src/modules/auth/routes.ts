import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { accountResponse, contract } from '../../app/openapi.js';
import { ApiError, normalize, unauthorized } from '../../lib/http.js';
import { hashPassword, verifyPassword } from './password.js';
import {
  audit,
  includeRoles,
  lockAccounts,
  publicUser,
  type Auth,
} from './session.js';

export const loginName = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[\p{L}\p{N}_.-]+$/u);
const newPassword = z.string().min(12).max(128);
const existingPassword = z.string().min(1).max(128);
const loginBody = z.strictObject({
  login: loginName,
  password: existingPassword,
});
const passwordBody = z.strictObject({
  oldPassword: existingPassword,
  newPassword,
});
const logoutBody = z.strictObject({ endpoint: z.string().url().max(2048) });

export function registerAuth(
  app: FastifyInstance,
  prisma: PrismaClient,
  auth: Auth,
) {
  const attempts = new Map<string, number>();
  let resetAt = 0;
  function limit(ip: string, login: string) {
    const now = Date.now();
    if (now >= resetAt) {
      attempts.clear();
      resetAt = now + 15 * 60_000;
    }
    const limits = [
      [`ip:${ip}`, 30],
      [`login:${login}`, 10],
    ] as const;
    if (
      attempts.size >= 4096 ||
      limits.some(([key, max]) => (attempts.get(key) ?? 0) >= max)
    ) {
      throw new ApiError(
        429,
        'RATE_LIMIT',
        'Слишком много попыток. Повторите позже',
      );
    }
    for (const [key] of limits) attempts.set(key, (attempts.get(key) ?? 0) + 1);
    const windowEnd = resetAt;
    return () => {
      if (windowEnd !== resetAt) return;
      for (const [key] of limits) {
        const remaining = (attempts.get(key) ?? 1) - 1;
        if (remaining) attempts.set(key, remaining);
        else attempts.delete(key);
      }
    };
  }
  app.post(
    '/auth/login',
    contract({ body: loginBody, public: true, response: accountResponse }),
    async (request, reply) => {
      auth.origin(request);
      const { login, password } = loginBody.parse(request.body);
      const loginNormalized = normalize(login);
      const release = limit(request.ip, loginNormalized);
      const user = await prisma.user.findUnique({ where: { loginNormalized } });
      const valid = await verifyPassword(password, user?.passwordHash);
      const failure = new ApiError(
        401,
        'INVALID_CREDENTIALS',
        'Неверный логин или пароль',
      );
      if (!user?.active || !valid) {
        await audit(
          prisma,
          request,
          'LOGIN_FAILED',
          user?.id ?? null,
          'user',
          user?.id ?? null,
        );
        throw failure;
      }
      const result = await prisma.$transaction(async (db) => {
        await lockAccounts(db);
        const current = await db.user.findUnique({
          where: { id: user.id },
          include: includeRoles,
        });
        if (!current?.active || current.passwordHash !== user.passwordHash)
          return null;
        const token = await auth.issue(db, current.id);
        const previous = auth.requestHash(request);
        if (previous)
          await db.session.updateMany({
            where: { tokenHash: previous, revokedAt: null },
            data: { revokedAt: new Date() },
          });
        await db.session.deleteMany({
          where: { expiresAt: { lte: new Date() } },
        });
        await audit(
          db,
          request,
          'LOGIN_SUCCEEDED',
          current.id,
          'user',
          current.id,
        );
        return { token, user: publicUser(current) };
      });
      if (!result) {
        await audit(prisma, request, 'LOGIN_FAILED', user.id, 'user', user.id);
        throw failure;
      }
      release();
      auth.setCookie(reply, result.token);
      return { user: result.user, roles: result.user.roles };
    },
  );
  app.get(
    '/auth/me',
    contract({
      response: accountResponse.extend({ mustChangePassword: z.boolean() }),
    }),
    async (request) => {
      const { user } = await auth.session(request, {
        role: 'self',
        allowTemporary: true,
      });
      const account = publicUser(user);
      return {
        user: account,
        roles: account.roles,
        mustChangePassword: account.mustChangePassword,
      };
    },
  );
  app.get(
    '/auth/csrf',
    contract({ response: z.object({ csrfToken: z.string() }) }),
    async (request) => ({
      csrfToken: (
        await auth.session(request, { role: 'self', allowTemporary: true })
      ).csrfToken,
    }),
  );
  app.post(
    '/auth/logout',
    contract({ status: 204 }),
    async (request, reply) => {
      await prisma.$transaction(async (db) => {
        await lockAccounts(db);
        const record = await auth.session(request, {
          mutation: true,
          role: 'self',
          allowTemporary: true,
          db,
        });
        if (request.body !== undefined) {
          const { endpoint } = logoutBody.parse(request.body);
          await db.pushSubscription.updateMany({
            where: { endpoint, userId: record.userId },
            data: { active: false },
          });
        }
        await db.session.update({
          where: { id: record.id },
          data: { revokedAt: new Date() },
        });
        await audit(
          db,
          request,
          'LOGOUT',
          record.userId,
          'user',
          record.userId,
        );
      });
      auth.clearCookie(reply);
      return reply.code(204).send();
    },
  );
  app.post(
    '/auth/change-password',
    contract({ status: 204, body: passwordBody }),
    async (request, reply) => {
      const { oldPassword, newPassword } = passwordBody.parse(request.body);
      const record = await auth.session(request, {
        mutation: true,
        role: 'self',
        allowTemporary: true,
      });
      if (!(await verifyPassword(oldPassword, record.user.passwordHash))) {
        throw new ApiError(
          400,
          'INVALID_PASSWORD',
          'Текущий пароль указан неверно',
        );
      }
      if (oldPassword === newPassword)
        throw new ApiError(400, 'VALIDATION', 'Выберите новый пароль');
      const passwordHash = await hashPassword(newPassword);
      const token = await prisma.$transaction(async (db) => {
        await lockAccounts(db);
        const current = await auth.session(request, {
          mutation: true,
          role: 'self',
          allowTemporary: true,
          db,
        });
        if (current.user.passwordHash !== record.user.passwordHash)
          throw unauthorized();
        await db.user.update({
          where: { id: current.userId },
          data: { passwordHash, mustChangePassword: false },
        });
        await auth.revoke(db, current.userId);
        const token = await auth.issue(db, current.userId);
        await audit(
          db,
          request,
          'PASSWORD_CHANGED',
          current.userId,
          'user',
          current.userId,
        );
        return token;
      });
      auth.setCookie(reply, token);
      return reply.code(204).send();
    },
  );
}
