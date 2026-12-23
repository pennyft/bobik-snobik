import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Prisma, PrismaClient, RoleCode } from '@prisma/client';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ApiError, forbidden, unauthorized } from '../../lib/http.js';

type Db = Prisma.TransactionClient;
export type AuthConfig = { origins: string[]; secureCookies: boolean };
const idle = 12 * 60 * 60 * 1000;
const absolute = 7 * 24 * 60 * 60 * 1000;
const token = () => randomBytes(32).toString('base64url');
const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');
export const includeRoles = { roles: { include: { role: true } } } as const;
type Account = Prisma.UserGetPayload<{ include: typeof includeRoles }>;
export const rolesOf = (user: Account) =>
  user.roles.map((item) => item.role.code).sort();
export const publicUser = (user: Account) => ({
  id: user.id,
  login: user.loginNormalized,
  displayName: user.displayName,
  active: user.active,
  mustChangePassword: user.mustChangePassword,
  roles: rolesOf(user),
});

export const audit = (
  db: Db,
  request: FastifyRequest,
  action: string,
  actorId: string | null,
  entityType: string,
  entityId: string | null,
  safeDetails: Prisma.InputJsonObject = {},
) =>
  db.auditLog.create({
    data: {
      action,
      actorId,
      entityType,
      entityId,
      safeDetails,
      requestId: request.id,
    },
  });

// Serialize changes to accounts and permissions, including checking the last administrator.
export const lockAccounts = async (db: Db) => {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(42610361)`;
};

export function createAuth(prisma: PrismaClient, config: AuthConfig) {
  const cookieName = config.secureCookies
    ? '__Host-bobik_session'
    : 'bobik_session';
  const cookie = (reply: FastifyReply, value = '', maxAge = 0) => {
    reply.header(
      'Set-Cookie',
      `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${config.secureCookies ? '; Secure' : ''}`,
    );
  };
  function origin(request: FastifyRequest) {
    if (
      !request.headers.origin ||
      !config.origins.includes(request.headers.origin)
    )
      throw forbidden();
  }
  function requestHash(request: FastifyRequest) {
    const values =
      request.headers.cookie
        ?.split(';')
        .map((part) => part.trim())
        .filter((part) => part.startsWith(`${cookieName}=`)) ?? [];
    const value =
      values.length === 1 ? values[0]?.slice(cookieName.length + 1) : undefined;
    return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? hash(value) : undefined;
  }
  async function session(
    request: FastifyRequest,
    options: {
      role?: RoleCode | 'self';
      mutation?: boolean;
      allowTemporary?: boolean;
      db?: Db;
    } = {},
  ) {
    if (options.mutation) origin(request);
    const db = options.db ?? prisma;
    const tokenHash = requestHash(request);
    if (!tokenHash) throw unauthorized();
    const now = new Date();
    const recent = new Date(now.getTime() - idle);
    const record = await db.session.findUnique({
      where: { tokenHash },
      include: { user: { include: includeRoles } },
    });
    if (
      !record ||
      record.revokedAt ||
      record.expiresAt <= now ||
      record.lastSeenAt <= recent ||
      !record.user.active
    )
      throw unauthorized();
    const expected = request.headers['x-bobik-account'];
    if (expected !== undefined && expected !== record.userId)
      throw new ApiError(
        409,
        'ACCOUNT_CHANGED',
        'Сотрудник изменился. Проверьте текущий сеанс.',
      );
    if (options.mutation) {
      const csrf = request.headers['x-csrf-token'];
      if (
        typeof csrf !== 'string' ||
        !/^[A-Za-z0-9_-]{43}$/.test(csrf) ||
        !timingSafeEqual(Buffer.from(csrf), Buffer.from(record.csrfToken))
      )
        throw forbidden();
    }
    if (record.user.mustChangePassword && !options.allowTemporary) {
      throw new ApiError(
        403,
        'PASSWORD_CHANGE_REQUIRED',
        'Смените временный пароль',
      );
    }
    const roles = rolesOf(record.user);
    // Only account self-service and explicitly scoped reads are open to managers.
    if (options.role !== 'self') {
      if (
        roles.includes('M') &&
        (roles.length !== 1 || options.role !== 'M' || options.mutation)
      )
        throw forbidden();
      if (options.role && !roles.includes(options.role)) throw forbidden();
    }
    const touched = await db.session.updateMany({
      where: {
        id: record.id,
        revokedAt: null,
        expiresAt: { gt: now },
        lastSeenAt: { gt: recent },
      },
      data: { lastSeenAt: now },
    });
    if (!touched.count) throw unauthorized();
    return record;
  }
  async function adminMutation<T>(
    request: FastifyRequest,
    task: (db: Db, actorId: string) => Promise<T>,
  ) {
    return prisma.$transaction(async (db) => {
      await lockAccounts(db);
      const { userId } = await session(request, {
        mutation: true,
        role: 'A',
        db,
      });
      return task(db, userId);
    });
  }

  async function issue(db: Db, userId: string) {
    const value = token();
    await db.session.create({
      data: {
        userId,
        tokenHash: hash(value),
        csrfToken: token(),
        expiresAt: new Date(Date.now() + absolute),
      },
    });
    return value;
  }
  const revoke = (db: Db, userId: string) =>
    db.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  return {
    session,
    adminMutation,
    origin,
    issue,
    requestHash,
    revoke,
    clearCookie: cookie,
    setCookie: (reply: FastifyReply, value: string) =>
      cookie(reply, value, absolute / 1000),
  };
}
export type Auth = ReturnType<typeof createAuth>;
