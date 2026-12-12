# Бобик Снобик

Каркас системы производственного учёта. Требования и текущий этап описаны в [ТЗ](TECHNICAL_SPECIFICATION.md) и [статусе реализации](docs/IMPLEMENTATION_STATUS.md).

## Локальный запуск

Понадобятся Node.js 24 LTS, pnpm 10.28.2 и Docker с Compose. Если используете Corepack для управления pnpm, включите его командой `corepack enable pnpm`.

1. Скопируйте `.env.example` в `.env`. Задайте уникальный локальный `POSTGRES_PASSWORD`. В `DATABASE_URL` укажите те же имя пользователя, пароль, порт и имя базы. Спецсимволы пароля в URL должны быть закодированы.
2. Установите зависимости и поднимите PostgreSQL. Для инициализации используйте соединение владельца локальной БД.

   ```sh
   pnpm install --frozen-lockfile
   docker compose up -d --wait db
   pnpm --filter @bobik/api db:migrate
   pnpm --filter @bobik/api prisma:generate
   pnpm --filter @bobik/api db:seed
   pnpm --filter @bobik/api admin:create admin "Администратор"
   pnpm dev
   ```

3. Откройте `http://127.0.0.1:5173/login`, войдите с выданным временным паролем и смените его. CLI показывает пароль один раз. Передавайте его сотруднику по защищённому каналу. API по умолчанию слушает `127.0.0.1:3001`. `/health/live` проверяет процесс, `/health/ready` возвращает 200 после успешного запроса к PostgreSQL и 503 при недоступной базе. OpenAPI для разработки доступен по `/api/v1/openapi.json`.

Compose предназначен для локальной разработки. Перед запуском API с отдельной учётной записью примените права runtime и укажите её соединение в `DATABASE_URL`. [Подробности о БД](apps/api/prisma/README.md)

## Проверки

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm test:integration
pnpm build
pnpm exec playwright install chromium
pnpm test:e2e
```

Интеграционная проверка использует мигрированную тестовую БД без учётных записей. Укажите соединение владельца в `TEST_DATABASE_URL` и ограниченное соединение с той же БД в `TEST_RUNTIME_DATABASE_URL`. Для Playwright создайте первого администратора в отдельной чистой тестовой БД либо после завершения интеграционных тестов. Передайте логин и временный пароль только в переменных окружения `E2E_ADMIN_LOGIN` и `E2E_ADMIN_PASSWORD`. Тест меняет пароль временной учётной записи. Используйте чистую БД для повторного запуска.

Playwright запускает собранный API и Vite preview на портах 3001 и 4173. Остановите dev-сервер перед E2E. Для установленного Edge задайте `PLAYWRIGHT_CHANNEL=msedge`. Проверки покрывают оболочку PWA и действия администратора на мобильной ширине.
