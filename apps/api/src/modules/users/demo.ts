import { PrismaClient, type RoleCode } from '@prisma/client';
import { hashPassword, temporaryPassword } from '../auth/password.js';
import { lockAccounts } from '../auth/session.js';
import { roleLinks } from './routes.js';

const accounts: { login: string; name: string; roles: RoleCode[] }[] = [
  { login: 'demo.admin', name: 'Демо администратор', roles: ['A'] },
  { login: 'demo.production', name: 'Демо производство', roles: ['P'] },
  { login: 'demo.shipping', name: 'Демо отгрузки', roles: ['S'] },
  { login: 'demo.accounting', name: 'Демо бухгалтер', roles: ['B'] },
];

async function run() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (
    process.env.NODE_ENV === 'production' ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    url.pathname !== '/bobik_demo'
  ) {
    throw new Error('Demo accounts require local bobik_demo database');
  }
  const prisma = new PrismaClient();
  try {
    const credentials = accounts.map((account) => ({
      ...account,
      password: temporaryPassword(),
    }));
    const users = await Promise.all(
      credentials.map(async (account) => ({
        loginNormalized: account.login,
        displayName: account.name,
        passwordHash: await hashPassword(account.password),
        roles: { create: roleLinks(account.roles) },
      })),
    );
    await prisma.$transaction(async (db) => {
      await lockAccounts(db);
      if (await db.user.count())
        throw new Error('Demo accounts already initialized');
      for (const data of users) {
        const user = await db.user.create({ data });
        await db.auditLog.create({
          data: {
            action: 'DEMO_ACCOUNT_CREATED',
            entityType: 'user',
            entityId: user.id,
            requestId: 'demo-accounts',
            safeDetails: {},
          },
        });
      }
    });
    for (const { login, password } of credentials)
      process.stdout.write(`${login}  ${password}\n`);
  } finally {
    await prisma.$disconnect();
  }
}

try {
  await run();
} catch {
  process.stderr.write(
    'Нужна чистая мигрированная локальная база bobik_demo.\n',
  );
  process.exitCode = 1;
}
