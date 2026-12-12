# PostgreSQL и Prisma

`schema.prisma` задаёт драйвер PostgreSQL и генератор клиента. Из корня workspace выполните `pnpm --filter @bobik/api prisma:generate`. Проверка `pnpm test:integration` использует `TEST_DATABASE_URL` и выполняет `SELECT 1`. Для проверки отказа она пытается подключиться к отсутствующей базе на том же экземпляре PostgreSQL.

Модели, первая миграция, роли БД и начальные данные входят в M1. `ledger-foundation.sql` остаётся черновиком для реализации учёта. Перед включением в миграции его нужно сверить с разделом 8 ТЗ и проверить ограничения на PostgreSQL. На границе хранения веса требуется Prisma.Decimal.
