import { PrismaClient } from '@prisma/client';
import { normalize } from '../../lib/http.js';
import { loginName } from '../auth/routes.js';
import { hashPassword, temporaryPassword } from '../auth/password.js';
import { lockAccounts } from '../auth/session.js';
import { roleLinks } from './routes.js';
import { z } from 'zod';

const prisma = new PrismaClient();
try {
  const [login, displayName] = z
    .tuple([loginName, z.string().trim().min(1).max(120)])
    .parse(process.argv.slice(2));
  const password = temporaryPassword();
  const passwordHash = await hashPassword(password);
  await prisma.$transaction(async (db) => {
    await lockAccounts(db);
    if (await db.user.count())
      throw new Error('Bootstrap is only available before users exist');
    const user = await db.user.create({
      data: {
        loginNormalized: normalize(login),
        displayName,
        passwordHash,
        roles: { create: roleLinks(['A']) },
      },
    });
    await db.auditLog.create({
      data: {
        action: 'ADMIN_BOOTSTRAPPED',
        entityType: 'user',
        entityId: user.id,
        requestId: 'bootstrap',
        safeDetails: {},
      },
    });
  });
  process.stdout.write(`Временный пароль: ${password}\n`);
} catch {
  process.stderr.write(
    'Создание первого администратора не выполнено. Проверьте аргументы, миграции и отсутствие пользователей.\n',
  );
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
