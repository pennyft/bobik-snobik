# Бобик Снобик

Складской и производственный учёт. [Требования V1.2](TECHNICAL_SPECIFICATION.md) · [Правила работы с проектом](AGENTS.md)

## Локальный запуск

Нужны Node.js 24, pnpm 10.28.2 и Docker Compose v2. Команды из корня проекта. Скопируйте `.env.example` в `.env`. Задайте `POSTGRES_DB`, `POSTGRES_USER`, уникальный `POSTGRES_PASSWORD` и свободный `POSTGRES_PORT` (по умолчанию `15432`). В `DATABASE_URL` укажите те же данные в формате `postgresql://USER:PASSWORD@127.0.0.1:PORT/DB` с URL-кодированием пароля. Для локальной разработки оставьте `APP_ORIGIN` пустым.

Для демонстрации с нуля выберите **пустую** `bobik_demo` и отдельный том (`COMPOSE_PROJECT_NAME=bobik-demo` в `.env`). Переменные окружения терминала имеют приоритет над файлом. Существующий том сохраняет исходные БД и пароль. Перед инициализацией проверьте адрес и имя БД.

```sh
pnpm install --frozen-lockfile
docker compose up -d --wait db
pnpm --filter @bobik/api db:migrate
pnpm --filter @bobik/api prisma:generate
```

Выберите один вариант первого запуска.

- **Пустая база.** Выполните `pnpm --filter @bobik/api admin:create admin "Администратор"`, затем `pnpm dev`. CLI работает только до создания первого пользователя. Временный пароль показывается один раз, при входе его нужно сменить.
- **Демо.** Запустите `pnpm dev` и во втором терминале `node --env-file=.env scripts/demo.mjs`. Скрипт создаёт справочники, операции и аккаунты `admin`, `production`, `shipping`, выводит случайные пароли. Не запускайте повторно. Не используйте демонстрационную БД для работы.

Вход — [127.0.0.1:5173/login](http://127.0.0.1:5173/login). API — `127.0.0.1:3001`, проверки `/health/live` и `/health/ready`, локальный контракт `/openapi.json`. Для повторного запуска достаточно поднять `db` и выполнить `pnpm dev`. Остановка — Ctrl+C и `docker compose stop`.

## Доступ руководителей

Перед обновлением сделайте резервную копию и примените миграции по инструкции выше. После миграции `202612230002_manager` откройте «Сотрудники» → «Добавить сотрудника». Для каждого владельца создайте отдельную запись с единственной ролью «Руководитель». Передайте временный пароль лично. После смены пароля доступны сводные остатки, отгрузки и собственный профиль. Данные обновляются при открытии раздела, возвращении на вкладку и по кнопке «Обновить».

## Загрузка и выгрузка печи

В «В печи» выберите «Отправить в печь». Для каждой партии укажите вид сырья, номер и вес. Повторные загрузки одного номера различаются временем. В «Выгрузить из печи» выберите сырьё и конкретную загрузку либо откройте её из списка. Для всего остатка укажите фактический выход. При выборе «Часть» укажите также вес этой части **до сушки**. Остаток можно выгрузить позже. В отчёте по загрузкам показан остаток на конец периода для выбранных загрузок, в выпуске — усушка каждой части.

При обновлении сначала сделайте резервную копию. Миграция `202612230001_partial_drying` сохраняет прежние загрузки и выпуски. Обновите API и PWA вместе. Для старых запросов без `inputWeight` используется полный первоначальный вес загрузки. После частичной выгрузки такой запрос отклоняется.

## Черновики

Перед работой без связи войдите в кабинет и дождитесь загрузки вариантов. В открытом сеансе доступны сохранённые на устройстве справочники и последние известные остатки. После перезапуска для проверки сеанса нужна связь.

Автосохранение оставляет форму открытой. «Сохранить черновик» возвращает в рабочий раздел, а без связи или при редактировании — в «Черновики». Нажмите «Открыть» в уведомлении, чтобы вернуться к записи. «Отмена» после подтверждения отбрасывает изменения текущего сеанса редактирования. Для продолжения откройте «Ещё» → «Черновики» (на компьютере — боковое меню). В списках можно выбирать источники с пометкой «Черновик». После подключения откройте документы в указанном порядке, проверьте и подтвердите каждый. Если результат неизвестен, выберите «Проверить результат».

Черновики видны только этому сотруднику в этом браузере. Они не резервируют склад. Перед выходом из аккаунта завершите работу с черновиками — выход удаляет их с устройства.

## Импорт справочников

Только на отдельной локальной мигрированной БД, например `bobik_catalog_import`. Задайте `DATABASE_URL` **в окружении процесса** без параметров URL, хост `127.0.0.1`. Импорт не загружает `.env` автоматически. Вне репозитория соберите `СЫРЬЕ.xlsx`, `НОМЕНКЛАТУРА СУХОЕ.xlsx`, `Контрагенты.xlsx` и `покупатели.xlsx`. Сохраняйте исходный формат, ведущие нули кодов и артикулов.

```sh
pnpm --filter @bobik/api db:import "/path/to/imports"
pnpm --filter @bobik/api db:import "/path/to/imports" --apply
```

Первая команда только проверяет. Перед второй разберите спорные строки, дубли и расхождения веса. В необязательном `mapping.json` рядом с Excel укажите подтверждённые связи `materials` (сырьё → группа), `brands` (код → бренд) и массив `suppliers`. Контрагент сам по себе не становится поставщиком. После импорта повторите проверку, сверьте связи и остатки. Импорт не создаёт движений. До согласования данных копия считается предварительной.

## Проверки

- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `git diff --check`.
- `pnpm test:integration` — чистая мигрированная PostgreSQL без пользователей приложения. `TEST_DATABASE_URL` для владельца, `TEST_RUNTIME_DATABASE_URL` для ограниченной роли той же БД с правами из `apps/api/prisma/runtime-grants.sql`.
- Для E2E направьте `DATABASE_URL` на чистую тестовую БД, выполните `pnpm --filter @bobik/api db:seed` и команду `admin:create` из раздела первого запуска. Передайте логин и временный пароль через `E2E_ADMIN_LOGIN` и `E2E_ADMIN_PASSWORD`. После сборки остановите dev-сервер, выполните `pnpm exec playwright install chromium` и `pnpm test:e2e`. Порты 3001 и 4173. Тесты меняют пароль и данные.
- Для проверки PWA после сборки запустите отдельно `node --env-file=.env apps/api/dist/main.js` и `pnpm --filter @bobik/web exec vite preview --host 127.0.0.1`. Откройте `http://127.0.0.1:4173`. На телефоне нужен доверенный HTTPS. На iOS используйте Safari → «Поделиться» → «На экран Домой».

## Развёртывание и обновление

Linux, Docker Compose v2, отдельный каталог без локального `.env` и `COMPOSE_PROJECT_NAME`, согласованное окно обслуживания. Проверьте подсеть `172.30.0.0/24`, DNS, доверенный HTTPS и возможность продления сертификата. Только Caddy публикует TCP 80/443. Для работы без внешнего интернета нужен локальный DNS с тем же доменом. Внешний доступ согласуйте отдельно.

Экспортируйте `DOMAIN` (имя хоста), `BOBIK_ROOT` (корень проекта), `SECRETS_DIR` (вне Git), `BACKUP_DIR` (выделенный каталог согласно режиму хранения), `DATA_DISK_PROBE` (пустой каталог на разделе данных PostgreSQL). Пути абсолютные. Файлы без BOM, по одному присваиванию на строку в env-файлах. Ограничьте доступ, проверьте чтение из контейнеров и запись копий для UID 1000.

| Файл в `SECRETS_DIR` | Содержимое |
|---|---|
| `db_password` | Пароль `bobik_owner` для инициализации нового тома |
| `owner.env` | `DATABASE_URL` владельца на `db:5432/bobik` для миграций |
| `api.env` | `DATABASE_URL` для `bobik_runtime` на той же базе с `?connection_limit=5` |
| `ops.env` | `PGHOST=db`, `PGPORT=5432`, `PGDATABASE=bobik`, `PGUSER=bobik_backup`, `PGPASSWORD`, `PGCONNECT_TIMEOUT=5` |
| `backup.key` | Случайные 32 байта как 64 шестнадцатеричных символа. Резерв ключа храните отдельно от копий |

Для push добавьте в `api.env` постоянные `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` и `VAPID_SUBJECT` (mailto или HTTPS). Генерация в защищённом терминале — `pnpm --filter @bobik/api exec web-push generate-vapid-keys`.

**При обновлении** сначала проверьте миграции на восстановленной копии. Остановите запись, сохраните старые образы, выполните и проверьте свежую копию, сверьте журнал исходной версией. Не запускайте прежний API с несовместимой схемой. При переходе с V1 отдельно проверьте ICU, роли, соответствия сырья и `tests/ops/stock-v11.sql` до новых операций.

```sh
bobik_compose() { docker compose -f compose.production.yaml "$@"; }
bobik_compose --profile maintenance config -q
bobik_compose --profile maintenance build
bobik_compose run --rm --no-deps -T web caddy validate --config /etc/caddy/Caddyfile
bobik_compose up -d --wait db
```

При первой установке откройте `bobik_compose exec db psql -X -U bobik_owner -d bobik`. Выполните `CREATE ROLE bobik_runtime LOGIN;` и `CREATE ROLE bobik_backup LOGIN;` без суперправ и членства в роли владельца. Через `\password bobik_runtime` и `\password bobik_backup` задайте разные пароли из соответствующих файлов. Выйдите через `\q`.

При каждой миграции повторяйте выдачу прав.

```sh
bobik_compose run --rm migrate
bobik_psql() { bobik_compose exec -T db psql -X -U bobik_owner -d bobik -v ON_ERROR_STOP=1 "$@"; }
bobik_psql -v runtime_role=bobik_runtime < apps/api/prisma/runtime-grants.sql
bobik_psql -c 'GRANT USAGE ON SCHEMA public TO bobik_backup; GRANT SELECT ON ALL TABLES IN SCHEMA public TO bobik_backup; GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO bobik_backup;'
bobik_psql < infra/backup/reconcile.sql
```

Дождитесь `Ledger OK` и сверьте контрольные остатки. Только для базы без пользователей задайте `ADMIN_LOGIN` и `ADMIN_NAME`, затем выполните в закрытом терминале `bobik_compose run --rm api node --env-file=/run/secrets/api_env dist/modules/users/bootstrap.js "$ADMIN_LOGIN" "$ADMIN_NAME"`. Передайте временный пароль лично.

```sh
bobik_compose up -d --wait api web
bobik_compose ps
curl -fsS "https://$DOMAIN/health/ready"
```

Проверьте вход, права, отчёт и остатки. При ошибке остановите переход. Возврат старого образа допустим только с совместимой схемой. Сохраните записи, сделанные после копирования.

## Резервирование и восстановление

Обновление работающего VPS выполняйте после публикации проверенного коммита. Запускайте от root. Файл /etc/bobik/deploy.env должен принадлежать root и содержать совместимые с sh присваивания. Сначала убедитесь, что последняя копия доступна вне VPS.

```sh
set -eu
set -a
. /etc/bobik/deploy.env
set +a
cd "$BOBIK_ROOT"
git pull --ff-only
docker compose -f compose.production.yaml --profile maintenance --profile telegram build ops telegram
docker compose -f compose.production.yaml --profile telegram up -d --no-deps telegram
```

По умолчанию BACKUP_STORAGE_MODE=mount требует отдельную точку монтирования. Для одного диска укажите BACKUP_STORAGE_MODE=local-telegram в /etc/bobik/deploy.env. Используйте существующий выделенный каталог копий, доступный UID 1000. Подтвердите его назначение командой `touch "$BACKUP_DIR/.bobik-local-backups"`. При отказе диска восстановление требует доставленной копии и отдельно сохранённого ключа.

На Ubuntu cron использует часовой пояс хоста. Следующие команды проверяют UTC и устанавливают расписание в /etc/cron.d/bobik-ops. Удалите дубли этих заданий из прежнего crontab. Заново загрузите deploy.env после изменения.

```sh
set -eu
test "$(timedatectl show -p Timezone --value)" = Etc/UTC || test "$(timedatectl show -p Timezone --value)" = UTC
cat >/etc/cron.d/bobik-ops <<'CRON'
SHELL=/bin/sh
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
15 1 * * * root set -ae; . /etc/bobik/deploy.env; exec flock -n /run/lock/bobik-backup sh "$BOBIK_ROOT/infra/backup/scheduled.sh" daily
*/5 * * * * root set -ae; . /etc/bobik/deploy.env; exec flock -n /run/lock/bobik-monitor sh "$BOBIK_ROOT/infra/backup/scheduled.sh" monitor
* * * * * root set -ae; . /etc/bobik/deploy.env; exec flock -n /run/lock/bobik-telegram sh "$BOBIK_ROOT/infra/backup/scheduled.sh" telegram
45 2 1 * * root set -ae; . /etc/bobik/deploy.env; exec sh "$BOBIK_ROOT/infra/backup/scheduled.sh" cloud
CRON
chmod 0644 /etc/cron.d/bobik-ops
systemctl is-active cron
```

Для Google Drive после авторизации настройте rclone для пользователя cron, установите jq и добавьте RCLONE_DEST вида gdrive:bobik в deploy.env. До авторизации оставьте значение пустым. Команда cloud копирует последний зашифрованный архив и его манифест. Проверьте первый запуск вручную. /status показывает дату последней успешной выгрузки или отсутствие подтверждённого облачного архива. Ошибки daily и cloud видны боту при доступном каталоге копий.

Мониторинг записывает snapshot каждые 5 минут, бот считает его устаревшим через 10 минут. CPU появляется после второго замера. Для приёмки выполните monitor и daily, проверьте /status, /health, /server и получение файла обоими владельцами. Проверьте /backup и /backups. Оповещение при полном отказе сервера требует внешнего мониторинга.

`daily` создаёт зашифрованный дамп, сверяет журнал и ротирует копии (7 дневных и 4 недельные). Для внеплановой копии запустите `sh "$BOBIK_ROOT/infra/backup/scheduled.sh" daily` без пересечения с расписанием. Подключите оповещения о пропуске задания, ненулевом коде и JSON-авариях `monitor`. Контролируйте доступность API, outbox, возраст копии, диски, снаружи — HTTPS и срок сертификата.

Сохраняйте старые ключи до истечения срока соответствующих копий. При пробном восстановлении измеряйте потерю данных по времени и длительность возврата в работу. Ориентиры до согласования — RPO 24 часа и RTO 4 часа.

**Проверяйте восстановление до запуска, ежемесячно и перед обновлением.** Только на изолированном хосте с Node 24, совместимыми клиентами PostgreSQL и защищённым временным каталогом. Задайте `PGHOST`, `PGPORT`, `PGUSER` с CREATEDB, `PGPASSFILE`, `PGDATABASE` (исходное имя) и `BACKUP_KEY_FILE`. Используйте новое имя `bobik_restore_*`.

```sh
node infra/backup/backup.mjs restore /secure/copy.backup bobik_restore_trial
PGDATABASE=bobik_restore_trial node infra/backup/backup.mjs check
```

Сверьте документы, число движений, остатки и отчёты. При аварии остановите запись и сохраните исходный том. Не перезаписывайте рабочую БД. До согласованного переключения восстановите права, отзовите старые сессии, проверьте роли и очередь уведомлений. Согласуйте с владельцем перенос операций после точки восстановления.

### Telegram для владельца (необязательно)

Создайте бота командой `/newbot` в @BotFather. До запуска проверьте числовые ID владельцев в личных сообщениях боту через getUpdates. Вне Git подготовьте `$SECRETS_DIR/telegram.env` (UID 1000, режим 0400) с `TELEGRAM_BOT_TOKEN` и `TELEGRAM_ALLOWED_IDS` (ID через запятую). Не передавайте токен в командной строке или логах. Задайте для Compose и cron `BOT_QUEUE` — абсолютный путь к отдельной локальной папке (UID 1000, 0700).

`bobik_compose --profile telegram up -d --build telegram` запускает опрос без входящего порта. Расписание обработки запросов приведено выше.

Отправьте /start для главного меню. Создание копии требует подтверждения в течение пяти минут. Утренний отчёт приходит в 09:00 по Минску. В telegram.env можно указать TELEGRAM_REPORT_TIME=08:30 или TELEGRAM_REPORT_TIME=off и пересоздать только сервис telegram. Обновите также образ ops для расширенных измерений ресурсов.

В личном чате используйте `/help`, `/status`, `/health`, `/server`, `/backup`, `/backups`. Для получения копии укажите идентификатор после `/backups`. На обработку запроса планировщиком отведите до минуты плюс время выполнения. Отправляются только зашифрованные копии до 49 000 000 байт. Для больших файлов организуйте отдельную внешнюю доставку из BACKUP_DIR. Храните ключ отдельно. Для обнаружения полного отказа VPS нужен независимый мониторинг. Для отключения выполните `bobik_compose --profile telegram stop telegram` и уберите только строку cron для Telegram.

### Обновление интерфейса Telegram на действующем VPS

После публикации версии выполните от root в одной сессии:

```sh
set -eu
set -a
. /etc/bobik/deploy.env
set +a
cd "$BOBIK_ROOT"
dc() { docker compose -f compose.production.yaml --profile maintenance --profile telegram "$@"; }
test "$(git branch --show-current)" = main
test -z "$(git status --porcelain)"
bot_image=$(dc config --images telegram)
ops_image=$(dc config --images ops)
docker image tag "$(docker inspect -f '{{.Image}}' "$(dc ps -q telegram)")" bobik-telegram:before-menu
docker image tag "$ops_image" bobik-ops:before-menu
git pull --ff-only origin main
dc build telegram ops
dc up -d --no-deps --no-build telegram
dc ps telegram
dc logs --since 5m telegram
```

После ближайшего monitor откройте /start, «Ресурсы сервера» и «Обновить». Проверьте CPU, время замера, статус копии и возврат в меню. При необходимости отката в той же сессии:

```sh
docker image tag bobik-ops:before-menu "$ops_image"
docker image tag bobik-telegram:before-menu "$bot_image"
dc up -d --no-deps --no-build --force-recreate telegram
dc ps telegram
```

Откат переключает эксплуатационные образы. Перед следующей сборкой выберите нужную версию исходников.
