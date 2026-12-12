# Бобик Снобик

Каркас системы производственного учёта. Требования и текущий этап описаны в [ТЗ](TECHNICAL_SPECIFICATION.md) и [статусе реализации](docs/IMPLEMENTATION_STATUS.md).

## Локальный запуск

Понадобятся Node.js 24 LTS, pnpm 10.28.2 и Docker с Compose. Если используете Corepack для управления pnpm, включите его командой `corepack enable pnpm`.

1. Скопируйте `.env.example` в `.env`. Задайте уникальный локальный `POSTGRES_PASSWORD`. В `DATABASE_URL` укажите те же имя пользователя, пароль, порт и имя базы. Спецсимволы пароля в URL должны быть закодированы. Для проверки подключения можно задать в `TEST_DATABASE_URL` тот же локальный URL. Интеграционный тест M0 выполняет только чтение.
2. Установите зависимости и поднимите PostgreSQL.

   ```sh
   pnpm install --frozen-lockfile
   docker compose up -d --wait db
   pnpm --filter @bobik/api prisma:generate
   pnpm dev
   ```

3. Откройте `http://127.0.0.1:5173`. API по умолчанию слушает `127.0.0.1:3001`. `/health/live` проверяет процесс, `/health/ready` возвращает 200 после успешного запроса к PostgreSQL и 503 при недоступной базе. При изменении порта API обновите dev-прокси Vite.

Compose предназначен для локальной разработки. Каркас Prisma включает подключение к PostgreSQL и генерацию клиента. Модели, миграции и начальные данные входят в M1. [Подробности о БД](apps/api/prisma/README.md)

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

Интеграционная проверка использует `TEST_DATABASE_URL`. Playwright самостоятельно запускает собранный API и Vite preview на портах 3001 и 4173. Остановите dev-сервер перед запуском E2E. Для запуска в установленном Edge задайте `PLAYWRIGHT_CHANNEL=msedge`. Проверка открывает оболочку, читает manifest и значки, подтверждает работу service worker и повторно открывает оболочку без сети.
