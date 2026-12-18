# Бобик Снобик — техническая спецификация v1.1

Статус: базовая спецификация для реализации; открытые бизнес-вопросы отмечены явно. Язык интерфейса и документации — русский. Источник бизнес-требований: коммерческое предложение (разделы 2–9) и согласованные решения заказчика разработки. При конфликте новый согласованный формат PWA имеет приоритет над исходным APK. Не считать дополнительные технические предложения подтверждёнными заказчиком.

## 1. Цель и границы
Единая система количественного учёта сырья и готовой продукции от поставщика до получателя. До 20 сотрудников, один склад, несколько ролей на пользователя, доступ из любой точки. Адаптивное веб-приложение/PWA для Android, iOS и ПК; без магазинов приложений. Серверное размещение выбирается после разработки. Цель — отсутствие обязательных платных платформ, но домен, сеть, оборудование и сопровождение могут стоить денег.

Изменение v1.1: гибридная PWA, локальный доступ при отключении WAN и офлайн-черновики без проведения операций.

V1: авторизация, справочники, приём, выпуск, отгрузки, списания, корректировки, остатки, история партий, отчёты XLSX/PDF, аудит, PWA, офлайн-черновики, push, резервирование. Вне V1: инвентаризация, 1С, финансовый учёт, цены, несколько складов, штрихкоды, офлайн-проведение операций и автоматическая синхронизация записей, прогнозирование. Система не обнаруживает физическую пропажу без сверки.

## 2. Дизайн-система
Светлая тёплая тема по утверждённому брифу редизайна. Использовать оригинальный чёрно-белый рисунок собаки в шапке, favicon и PWA. Минимализм, без декоративных градиентов, теней и избыточных карточек. CSS tokens:

| Token | HEX | Назначение |
|---|---|---|
| primary | #292927 | основное действие |
| background | #F7F6F2 | фон |
| surface | #FFFFFF | панели |
| text | #20201E | основной текст |
| muted | #777670 | вторичный текст |
| border | #E5E3DE | границы и разделители |
| success | #347A43 | успешные состояния |
| error | #C43D36 | ошибки и опасные действия |

Inter с кириллицей, локально размещённые шрифты, fallback system-ui. Поля на мобильных не менее 16 px. Радиус 4–8 px, иконки Lucide, зона нажатия ≥44×44 px. WCAG 2.2 AA как цель, проверить контраст, фокус, клавиатуру, screen reader. До 767 px — компактная шапка и нижняя навигация, от 768 px — боковая панель. Проверять 320 px и увеличение 200%. Таблицы на телефоне превращаются в строки с видимыми подписями полей. Один главный CTA на форму. Русские подписи, кг, десятичная запятая при вводе, формат дат ДД.ММ.ГГГГ. Не использовать цвет как единственный сигнал.

### Экраны и поведение
| Маршрут | Содержимое и действия |
|---|---|
| /login | логин, пароль, показать пароль, ошибка без раскрытия существования аккаунта |
| / | доступные роли, быстрые действия, разрешённые остатки, последние операции |
| /raw-batches | поиск, фильтры, остатки, приём; карточка партии |
| /production/new | входные партии, доступный вес, выходные позиции, проверка и подтверждение |
| /product-batches | готовая продукция, поиск, остаток, история в рамках прав |
| /shipments | список, новая отгрузка с несколькими строками, получатель, подтверждение |
| /write-offs | тип партии, вес, причина, подтверждение |
| /reports | конструктор с выбором разделов и периода, фильтры, предпросмотр, XLSX/PDF, отдельные отчёты |
| /audit | фильтры сотрудника, даты, действия, детали в пределах прав |
| /admin/users | создание, роли, блокировка, сброс пароля |
| /admin/directories | виды сырья/продукции, поставщики, получатели |
| /admin/corrections | исходная операция, причина, предварительный эффект, подтверждение |
| /profile | смена пароля, выход, уведомления, инструкция установки |

Каждый экран: loading, empty, error, forbidden, offline; сохранять введённые значения в памяти формы при ошибке и локальный черновик согласно разделу 11, не отправлять автоматически. После успешного ответа показать номер операции и актуальный остаток. При неопределённом результате сети показать «Проверяем статус операции», повторять только с тем же ключом идемпотентности. Не показывать успех до подтверждения сервера. На мобильных учитывать safe-area и клавиатуру.

## 3. Роли и права (RBAC)
Права P, S и A объединяются. Сервер проверяет доступ для каждого запроса и объекта. По умолчанию доступ запрещён.

| Действие | P Производство | S Отгрузка | A Администратор |
|---|---|---|---|
| Приём, сырьё, выпуск, списание сырья | да | нет | да |
| Остатки сушёной продукции | да | да | да |
| Отгрузка, получатели, списание продукции, доставка | нет | да | да |
| Отчёты, экспорт, аудит, сотрудники, корректировки, задняя дата | нет | нет | да |
| Справочники | чтение по роли | чтение по роли | управление |

История фильтруется по разрешённым операциям. Удаление проведённых документов запрещено. Для V1.1 доставка подтверждается вручную сотрудником S или A. Снять подтверждение может только A с обязательной причиной. Доставленный документ сначала возвращают в статус «Отгружено», затем при необходимости оформляют корректировку. Для сторнированных документов изменение статуса запрещено. Переходы статуса сохраняются в аудите без складских движений.

## 4. User Stories и критерии приёмки
Каждая строка — самостоятельная история и проверяемый критерий. Для всех операций дополнительно действуют RBAC, аудит, валидация, атомарность, идемпотентность и обработка сетевых ошибок. P/S/A — роли выше; U — любой авторизованный пользователь.

| ID | Как пользователь, я хочу… | Acceptance criteria |
|---|---|---|
| US-001 U | войти по логину и паролю | корректные данные создают сессию; неверные — общая ошибка; лимит попыток |
| US-002 U | выйти | сессия отозвана, защищённый API возвращает 401 |
| US-003 U | видеть свои разделы | меню соответствует объединению ролей; прямой запрещённый запрос даёт 403 |
| US-004 U | сменить пароль | старый пароль проверен, другие сессии отозваны |
| US-005 A | сбросить пароль | временный пароль, обязательная смена, аудит без секрета |
| US-006 P | принять сырьё | положительный вес, активные справочники; партия и движение созданы атомарно |
| US-007 P | указать поставщика, вид, вес, дату | обязательные поля валидируются; дата ограничена правилами |
| US-008 P | указать номер партии | одинаковый номер у того же вида пополняет партию отдельным документом |
| US-009 P | видеть партии сырья | пагинация, поиск по номеру/виду, остаток и статус |
| US-010 P | открыть партию | данные приёма, разрешённая история и остаток |
| US-011 P | выбрать сырьё для выпуска | доступны активные партии с остатком; вес проверяется повторно сервером |
| US-012 P | указать расход сырья | вес >0 и не выше остатка; при ошибке ничего не записано |
| US-013 P | указать выпуск продукции | активный вид, положительный вес не больше расхода сырья, номер выпуска в истории |
| US-014 P | связать выпуск с сырьём | связи сохраняются через production run, доступна трассировка |
| US-015 P | провести выпуск | входы и выходы, остатки, аудит в одной транзакции |
| US-016 P | видеть историю выпуска | фильтры даты и партии, без отгрузочных данных |
| US-017 S | видеть готовую продукцию | единый остаток каждого вида |
| US-018 S | выбрать товары | строки номенклатуры с количеством пачек |
| US-019 S | указать получателя | действующий получатель, вес рассчитан сервером |
| US-020 S | отгрузить часть запаса | вес всех строк одного вида уменьшает его общий остаток |
| US-021 S | не допустить превышения остатка | 400 кг при 300 кг отклоняются; вся многострочная операция откатывается |
| US-022 S | видеть историю отгрузок | один документ на отгрузку, фильтр периода, покупателя и статуса, поиск по номеру, покупателю, названию товара и артикулу, состав и история доставки |
| US-023 P | списать сырьё | положительный вес и причина; остаток уменьшается |
| US-024 S | списать продукцию | аналогично; превышение остатка отклоняется |
| US-025 P/S | указать причину списания | непустая строка, до 500 символов, сохраняется в истории |
| US-026 U | видеть актуальный остаток | только разрешённые категории; сервер — источник истины |
| US-027 U | видеть статус партии | статус вычисляется по правилам раздела 5 |
| US-028 A | проследить выпуск | приёмки и поставщики → партия сырья → выпуски → общий запас вида без распределения по отгрузкам |
| US-029 U | искать и фильтровать партии | поиск/фильтры работают с пагинацией и правами |
| US-030 A | получить остатки на дату | сумма движений до конца выбранного дня по Минску |
| US-031 A | получить движение партии | хронология, веса, номера, авторы, корректировки |
| US-032 A | получить отгрузки за период | строки и итоги по получателям, фильтры включительны по дням |
| US-033 A | получить списания за период | тип партии, причина, вес, автор, итоги |
| US-034 A | видеть аудит | фильтр сотрудника, даты, действия; нет изменения записей |
| US-035 A | экспортировать XLSX | файл соответствует фильтрам, итоги совпадают, формулы из ввода не исполняются |
| US-036 A | экспортировать PDF | кириллица, повтор заголовков таблиц, период и страницы |
| US-037 A | работать на ПК | таблицы и фильтры доступны с клавиатуры, экспорт работает |
| US-038 A | создать сотрудника | уникальный логин, ≥1 роль, временный пароль |
| US-039 A | назначить несколько ролей | объединение прав, аудит, отзыв сессий |
| US-040 A | заблокировать сотрудника | вход и существующие сессии запрещены, история сохранена |
| US-041 A | управлять видами сырья | создание/переименование/архив; использованные записи не удаляются |
| US-042 A | управлять видами продукции | аналогично |
| US-043 A | управлять поставщиками | аналогично |
| US-044 A | управлять получателями | аналогично |
| US-045 A | исправить ошибку или отменить операцию | предзаполнение, обязательная причина, сравнение и прогноз остатков до подтверждения, ссылка на оригинал, компенсирующие движения и сохранение истории |
| US-046 A | провести операцию задним числом | дата не будущая, исторические остатки не отрицательны, автор и время записи сохранены |
| US-047 A | видеть аудит | кто, когда, что изменил; секреты исключены |
| US-048 U | открыть на iOS/Android/ПК | основные сценарии проходят на поддерживаемых браузерах |
| US-049 U | установить PWA | manifest, иконки, HTTPS; инструкция для Safari и Chrome |
| US-050 U | получать обновления | новый service worker активируется после согласия, форма не теряется молча |
| US-051 U | видеть отсутствие связи | проведение запрещено без API; локальный черновик разрешён; проверяется доступность API, а не только navigator.onLine |
| US-052 U | понимать результат операции | успех только после ответа; при timeout проверка по ключу |
| US-053 U | избежать дублей | одинаковый ключ и тело возвращают прежний результат, другое тело — 409 |
| US-054 U | включить push | явное согласие, подписка привязана к пользователю и устройству |
| US-055 U | отключить push | подписка удалена/деактивирована; дальнейшая отправка прекращена |
| US-056 A | получить уведомление о выпуске/отгрузке/списании | после commit создаётся событие; доставка best effort, без секретных данных |
| US-057 U | открыть уведомление | переход в разрешённый раздел после проверки сессии |
| US-058 A | восстановить систему | документированное восстановление проверено на отдельной БД |

US-056 — предложенный минимальный сценарий push, получателей и события подтвердить до релиза. Складские отчёты не заменяют финансовый учёт.

## 5. Бизнес-правила и алгоритмы
- Вес хранить NUMERIC(15,3) в кг; в API передавать строкой с точкой, использовать Decimal (Prisma.Decimal), не JS Number для арифметики. Ввод с запятой нормализовать; >3 дробных знаков отклонять, не округлять молча. Ноль/отрицательный вес операции запрещён.
- Приём: +сырьё. Производство: −входное сырьё, +выходная продукция. Отгрузка: −продукция. Списание: −соответствующая партия. Вес выпуска больше нуля и не превышает фактический расход сырья. Сравнение выполняется в целых граммах. Правило действует в форме и API, включая заднюю дату и замену выпуска при корректировке. Разница уже отражена расходом сырья и не создаёт отдельного списания.
- Источник истины — append-only stock_movements. stock_balances — транзакционная проекция текущих остатков, сверяемая с суммой движений. Не редактировать остаток напрямую. Ограничение БД balance >=0.
- Сырьё: «Принята» при полном исходном остатке без чистого расхода, «В работе» при частичном расходе/списании, «Израсходована» при нуле. Продукция: «На складе» при >0; при нуле отображать «Отгружена» только если остаток исчерпан отгрузками, иначе «Остаток исчерпан» (предлагаемое уточнение исходного ТЗ, согласовать). Статус вычисляется, не редактируется.
- V1.1. Номер партии приёмки и выпуска вводится вручную. При отсутствии номера оставлена серверная нумерация С-/Г-. Уникальна только пара вида сырья и номера партии. Поставщик, сотрудник, вес, дата и UUID принадлежат отдельному документу поступления.
- Сырьё имеет единственный разрешённый вид сушёной продукции. До подтверждения связи выпуск запрещён. Выпуск расходует конкретную партию сырья и увеличивает общий остаток вида. Номер выпуска остаётся в документе. Фасовка при отгрузке, вес строки равен числу пачек × массе пачки в граммах. Нет FIFO, остатков по артикулам и выбора партий выпуска при расходе.
- Время created_at — серверное UTC; effective_date — хозяйственная дата Europe/Minsk. Обычные сотрудники проводят текущим днём, A может выбрать прошлую дату. Будущая дата запрещена. Исторический отчёт учитывает effective_date, может измениться после корректировки; аудит фиксирует реальное время. Для проверки истории упорядочить движения по effective_date, created_at, id; агрегировать движения одной операции на партию. При задней дате проверять все последующие префиксные остатки и дату возникновения партии, не только текущий баланс. Запретить дату выхода раньше входных партий. При изменении исходных операций с зависимыми движениями отклонять небезопасную корректировку.
- Корректировка V1: полное сторно исходной операции и при необходимости новая правильная операция в одной транзакции, с причиной и ссылкой; повторное сторно запрещено. Отмена и замена проверяют всю историю по складскому ключу, включая промежуточное состояние после сторно. При недостатке остатка отклонить транзакцию, не переписывать историю и связи. Нельзя исправить операцию простым UPDATE. Дату сторно по умолчанию ставить текущую; ретроспективную корректировку разрешать A с проверкой истории. Журнал движений и остатки учитывают сторно на его хозяйственную дату. Рабочие журналы и операционные отчёты по умолчанию показывают только действующие документы. История исходного документа доступна администратору через GET `/api/v1/admin/operations/:id/history`.
- Справочники архивируются, исторические ссылки сохраняются; сохранять исторические наименования в документах/снимках операции, чтобы переименование не меняло старые отчёты.
- Несколько входов/выходов: схема поддерживает 1..N; пока UI и сервер V1 ограничены одной входной и одной выходной партией до подтверждения заказчиком. Не включать смешивание автоматически. Отгрузка 1..N согласована, максимум 100 строк как технический предел.

### Транзакция проведения
1. Проверить сессию, права, схему, ключ идемпотентности и hash нормализованного тела. В транзакции зарезервировать уникальный ключ (user_id, route, key); конкурентный дубль ждёт или получает retryable conflict.
2. Заблокировать строки всех затрагиваемых партий/остатков в едином порядке UUID через SELECT FOR UPDATE; новые партии создаются в той же транзакции. Все пути записи обязаны использовать этот протокол.
3. Повторно проверить остатки, активность справочников, даты и историческую неотрицательность. Проверить зависимости при сторно.
4. Создать документ, строки, движения, обновить проекцию, записать аудит, outbox push и результат идемпотентности в той же транзакции. Commit; при любой ошибке rollback.
5. Deadlock/serialization failure — ограниченный retry с тем же ключом; не выполнять сетевые вызовы внутри транзакции. Не подтверждать операцию до commit. Тест: два запроса по 200 кг при 300 кг → один успех, остаток 100 кг.

## 6. Стек (фиксирован)
TypeScript strict, Node.js LTS (предпочтительно 24 LTS при совместимости), React, Vite, Tailwind CSS, shadcn/ui, Lucide, React Router, TanStack Query, React Hook Form, Zod, vite-plugin-pwa, IndexedDB через Dexie.js. Fastify REST + OpenAPI, PostgreSQL (поддерживаемый major, предварительно 17), Prisma ORM/migrations, Argon2id, серверные сессии в PostgreSQL, ExcelJS, PDFMake, web-push/VAPID, Pino, Caddy, Docker Compose, pnpm workspaces, Git/GitHub, ESLint/Prettier, Vitest, Playwright, GitHub Actions. При bootstrap проверить совместимость и закрепить точные версии и lockfile; не использовать latest в production. SQL допустим для блокировок и ограничений. Не добавлять NestJS, Python, Java, Supabase, Redis, брокеры, Kubernetes без отдельного ADR. Node.js не гарантирует низкую нагрузку; это проверяется измерениями.

## 7. Архитектура
Модульный монолит, один API, одна БД, статический frontend. Same-origin: браузер → HTTPS Caddy → статические файлы React или /api/v1 → Fastify → PostgreSQL. Push worker внутри API как ограниченная периодическая задача с DB outbox; внешние push endpoints только по HTTPS. Backup — отдельная регламентная задача. Не публиковать порт БД. Нет SSR, нет постоянного frontend Node-процесса. Сборка образов вне сервера заказчика.

```mermaid
flowchart TD
 U[Android / iOS / Desktop] -->|HTTPS| C[Caddy]
 C --> W[React PWA static]
 C --> A[Fastify API]
 A --> D[(PostgreSQL)]
 A --> P[Web Push endpoints]
 D --> B[Encrypted off-host backup]
```

Backend modules: auth, users, directories, inventory, production, shipments, write-offs, corrections, reports, audit, notifications, health. Каждый модуль: routes → application service → domain rules → repository. Inventory service — единственный путь записи движений. Не вызывать Prisma из route handlers. Shared package содержит Zod DTO, enum, типы и общие форматы; не содержит секретов, Prisma client или серверных зависимостей. API остаётся авторитетом. Frontend features используют query hooks; после мутации инвалидировать соответствующие queries; не делать optimistic update остатков.

```text
apps/web/src/{app,features,components,lib,styles}
apps/api/src/{app,plugins,modules,lib,workers}
apps/api/prisma/{schema.prisma,migrations,seed.ts}
packages/shared/src/{schemas,types,constants}
infra/{caddy,docker,backup}
docs/{adr,runbooks}
tests/e2e
compose.yaml
.env.example
pnpm-workspace.yaml
AGENTS.md
TECHNICAL_SPECIFICATION.md
README.md
```

## 8. Модель данных (логическая, обязательные ограничения)
Все PK UUID, timestamps timestamptz; FK RESTRICT для учётных данных; индексы на FK и фильтры. Prisma schema + SQL migrations для CHECK/partial indexes/прав. Runtime DB user не владелец схемы; отдельный migration role. Для ledger/audit runtime не имеет UPDATE/DELETE. Не использовать каскадное удаление истории.

| Таблица | Основные поля и ограничения |
|---|---|
| users | id, login_normalized UNIQUE, display_name, password_hash, active, must_change_password, created_at |
| roles / user_roles | role code UNIQUE; composite PK user_id, role_id |
| sessions | token_hash UNIQUE, user_id, expires_at, last_seen_at, revoked_at; индекс expiry |
| material_types / product_types / suppliers / customers | id, name, active, created_at; нормализованная уникальность имени по типу |
| partners | идентификатор контрагента, независимые связи с suppliers и customers |
| skus | код, строковый артикул, имя, бренд при наличии, вес пачки в граммах, вид продукции |
| batches | складской ключ для RAW по material_type_id и number, для PRODUCT по product_type_id. Исторические партии V1 исключены из текущей проекции |
| receipts | operation_id, batch_id, supplier_id, weight, снимки названий |
| production_runs | operation_id, number |
| production_inputs | run_id, batch_id, weight, RAW |
| production_outputs | run_id, batch_id, weight, номер выпуска, PRODUCT |
| shipments | operation_id, number, customer_id, customer_snapshot, SHIPPED или DELIVERED |
| shipment_items | shipment_id, batch_id, sku_id, article, sku_name, packs, pack_grams, weight. Для V1 данные фасовки отсутствуют |
| write_offs | id, batch_id, weight, reason, effective_date, actor_id |
| operations | id, kind, effective_date, created_at, actor_id; единый идентификатор для документов и движений |
| corrections | operation_id PK/FK, original_operation_id UNIQUE, reason, replacement_operation_id nullable |
| stock_movements | id, operation_id FK, batch_id FK, delta NUMERIC nonzero, effective_date, created_at; индекс(batch_id,effective_date,created_at,id) |
| stock_balances | batch_id PK, quantity NUMERIC CHECK >=0, updated_at |
| audit_logs | id, actor_id nullable, action, entity_type, entity_id, request_id, safe_details JSONB, created_at |
| idempotency_keys | user_id, route, key, request_hash, response_status, response_body, created_at; composite UNIQUE |
| push_subscriptions | id, user_id, endpoint UNIQUE, p256dh, auth, active, created_at; секретные поля не логировать |
| notification_outbox | id, operation_id, recipient_user_id, type, payload, status, attempts, next_attempt_at; UNIQUE(operation_id,recipient_user_id,type) |
| notification_deliveries | outbox_id, subscription_id, status, attempts; UNIQUE(outbox_id,subscription_id) |

Документы используют operations.id как PK/FK (receipt, run, shipment, write_off, correction); строки документов ссылаются на документ. Движения ссылаются на operation, не полиморфный невалидируемый ID. Индексы operations(effective_date,kind), audit_logs(actor_id,created_at), shipments(customer_id), batches(kind,number), outbox(status,next_attempt_at). Проверки соответствия kind для межтабличных связей — сервис и при необходимости SQL trigger; интеграционные тесты обязательны. Снимки названий партий/справочников хранить в соответствующих строках документов. Не вводить отдельную таблицу склада в V1.

## 9. REST API v1
JSON UTF-8; same-origin cookies. Списки: page (>=1), pageSize (default 25, max 100), sort из allowlist, search, dateFrom/dateTo; ответ {items,total,page,pageSize}. Даты YYYY-MM-DD; timestamps ISO UTC; вес строка. Ошибка {error:{code,message,fieldErrors?,requestId}}. 400 validation, 401 unauthenticated, 403 forbidden, 404 not found, 409 conflict/insufficient stock/idempotency mismatch, 429 limit, 503 unavailable. Не раскрывать stack trace.

| Method/path (prefix /api/v1) | Права / контракт |
|---|---|
| POST /auth/login | login,password → user,roles; Set-Cookie |
| GET /auth/me | U → user,roles,mustChangePassword |
| GET /auth/csrf | U → CSRF token |
| POST /auth/logout | U; revoke |
| POST /auth/change-password | U; oldPassword,newPassword |
| GET/POST /users | A; list/create login,displayName,roles |
| PATCH /users/:id | A; displayName,roles,active |
| POST /users/:id/reset-password | A; one-time temporary password response, no logs |
| GET /directories/:type | U scoped by role; type allowlist |
| POST /directories/:type | A; name |
| PATCH /directories/:type/:id | A; name,active |
| GET /batches | U scoped; kind,status,search |
| GET /batches/:id | U scoped; details |
| GET /batches/:id/history | U scoped; allowed fields/events |
| POST /receipts | P/A; materialTypeId,supplierId,weight,batchNumber?,effectiveDate? |
| GET /receipts | P/A; filters |
| POST /production | P/A; batchNumber?,inputs[{batchId,weight}],outputs[{productTypeId,weight}],effectiveDate? |
| GET /production | P/A |
| GET /skus | S/A, действующие товарные позиции |
| POST /shipments | S/A; customerId,items[{skuId,packs}],effectiveDate? |
| GET /shipments | S/A |
| POST /write-offs | P/S/A по типу; batchId,weight,reason,effectiveDate? |
| GET /write-offs | P/S/A по типу |
| POST /corrections/preview | A; originalOperationId,reason,effectiveDate,replacement?; nonbinding preview |
| POST /corrections | A; same payload, full revalidation |
| POST /admin/operations | A; kind + validated payload for backdated posting, audit |
| GET /reports/:type | A; balances, batch-movement, shipments, write-offs, audit |
| GET /reports/:type/export | A; format=xlsx/pdf and same filters |
| GET /reports/combined | A; `sections` через запятую, обязательные `dateFrom` и `dateTo`, необязательные `productTypeId`, `batchId`, `supplierId`, `customerId` |
| GET /reports/combined/export | A; те же условия и `format=xlsx\|pdf` |
| GET /audit | A; actor,action,date filters |
| GET /operations/by-key/:key | U; own committed operation only |
| GET /push/public-key | U; VAPID public key |
| POST /push/subscriptions | U; endpoint,keys |
| DELETE /push/subscriptions/:id | U; own subscription |
| GET /health/live | internal or minimal public response |
| GET /health/ready | internal; DB check, no sensitive details |

All accounting POSTs require Idempotency-Key UUID. Success 201 with operationId, number, affected balances; replay same response. Store committed operation keys durably; do not expire while replay could duplicate accounting records. Admin backdate endpoint explicitly validates kind-specific schema. Swagger restricted in production. Generate OpenAPI from validated schemas and test contract. Export limits: initial 10,000 rows, one concurrent export per user and two globally; larger requests return clear limit error; measure and adjust. PDF embed Cyrillic font; Excel text cells for user strings, no formula injection. Use consistent DB snapshot for report totals and rows.

### Сводный отчёт

Доступные разделы в порядке документа — `receipts` (приёмка сырья), `production` (производство), `shipments` (отгрузки), `write-offs` (списания), `balances` (складские остатки). Даты периода включительны. Остатки выводятся по сумме всех движений на конец `dateTo` по Минску, в том числе движений до начала периода. Сторно отражается в хозяйственную дату сторно.

Фильтр поставщика действует в приёмке, фильтр получателя — в отгрузках. Фильтр вида продукции действует в производстве, отгрузках, списаниях и остатках. В производстве фильтр партии или продукции выбирает выпуск целиком с его входами и выходами. В остальных разделах фильтр партии ограничивает отдельные строки.

В V1.1 остатки сырья сгруппированы по виду. Параметр `detail=batches` или выбор конкретной партии показывает детализацию. Масса сушёной продукции общая по виду. Номер выпуска относится к истории производства.

Отгрузки группируются по документу. Позиция содержит снимок товара, артикул, фасовку, число пачек и вес. Для старых отгрузок отсутствующие сведения не восстанавливаются расчётом. Вес всего документа показывается однократно, даже если фильтры оставили лишь часть позиций. Итоги раздела и итоги покупателей рассчитываются по весу отобранных строк. В XLSX даты, масса, фасовка и количество пачек имеют соответствующие типы ячеек, артикул остаётся строкой. Интерфейс и PDF показывают килограммы с разделением тысяч и без незначащих нулей, с точностью до грамма.

В предпросмотре до 25 строк на раздел с итогами по всему набору. Разделы одного запроса читаются из общего снимка PostgreSQL. Лимит выгрузки — 10 000 строк на весь документ. В Excel первый лист «Сводка», далее по листу на раздел. PDF содержит последовательные разделы с итогами. Расход сырья и выпуск продукции считаются отдельно. Списания и остатки имеют отдельные итоги сырья и продукции. Единого итога веса по документу нет. Формирование и экспорт не меняют складские документы и остатки, экспорт фиксируется в аудите.

## 10. Security
Login normalized case-insensitively; no public registration. Argon2id parameters at least 19 MiB, 2 iterations, parallelism 1, benchmark; rate-limit login per account and IP, cap concurrent hashing. Password 12–128 characters, temporary password generated cryptographically, forced change. Initial admin created via one-time CLI, no default credentials. Session random ≥32 bytes, store hash, Secure HttpOnly SameSite=Lax cookie, path /, no Domain, rotate on login/password change. Proposed session policy idle 12h, absolute 7d; enforce server-side, cleanup expired sessions. CSRF token bound to session + Origin checks on mutations; login origin check; no cross-origin API by default. HTTPS only in production, HSTS after verification, CSP, frame denial, nosniff. Trust proxy only from configured Caddy network. Validate input size (default 256 KiB), lengths, enums, identifiers. Parameterized SQL only. No secrets in frontend, Git, logs or error responses. Redact cookies/passwords/tokens/push keys. Audit login outcomes, account changes, operations, corrections, exports; retain according to agreed policy, no automatic deletion of accounting history. OS/DB administrators remain technically capable of tampering; do not claim cryptographic immutability. Backups encrypted and access controlled.

## 11. PWA and notifications
Manifest name «Бобик Снобик», short_name, standalone, start_url /, scope /, theme/background tokens, 192/512 and maskable icons, Apple touch icon. Service worker precaches only versioned static assets; network-only /api, auth, reports, private responses; Cache-Control no-store for sensitive data. Offline shell supports local drafts according to the rules below; no queued accounting writes or private API response caching. Logout clears in-memory query cache and revokes current device push association. Update prompt when new build ready, no forced reload during editing. Support current and previous major Chrome/Edge/Safari, iOS Web Push ≥16.4 installed home-screen app; test actual iPhone and Android before acceptance. Browser permission requested only on user action. Push V1 proposed events: completed production, shipment, write-off to active admins who opted in; generic text «Новая операция учёта», no weights/customer names on lock screen; link to permitted detail. No guarantee of delivery; operation success independent of push. Outbox worker polls with bounded batch (10), exponential retry up to 5 attempts, 404/410 deactivate endpoint, permanent errors logged. Check recipient active and permissions before send. Validate HTTPS endpoint against known push provider policy and block private/link-local addresses, redirects and DNS rebinding (SSRF); never blindly fetch user URLs. VAPID keys persistent secrets. Internet egress required; no Apple developer subscription for Web Push. Confirm exact notification recipients/events with customer.

### 11.1 Гибридный режим V1 (обязательное требование)
- Сервер остаётся единственным источником истины. При доступном API все функции работают независимо от наличия внешнего интернета. Без API разрешены только локальные черновики приёма, выпуска, отгрузки и списания; корректировки, администрирование, отчёты и проведение запрещены. Первый вход и первоначальная загрузка требуют связи.
- Service Worker кеширует только статические ресурсы, включая локальные шрифты. IndexedDB (Dexie.js) хранит отдельно минимальный набор полей черновиков и разрешённых справочников/партий, необходимых для форм, без полных API-ответов, токенов, аудита и отчётов. Остатки помечаются «Неактуальные данные» с временем последнего получения; неизвестный остаток не заменять нулём. Не считать кеш гарантированно сохранным: браузер может очистить хранилище.
- Локальная запись: UUID, userId, installationId, schemaVersion, тип, поля формы, createdAt, updatedAt, состояние, idempotencyKey. Изоляция по аккаунту и origin; не показывать данные другого пользователя. Офлайн-доступ только после успешной авторизации в текущем сеансе приложения; после холодного запуска без связи показывать нейтральный экран, не раскрывать приватные данные до онлайн-проверки сессии. При выходе предупредить о несохранённых на сервере черновиках и очистить локальные данные после подтверждения; при блокировке/смене прав очистить после обнаружения сервером. Удалённая блокировка без сети невозможна; использовать защищённые личные устройства, не хранить секреты. Предварительный срок хранения черновиков 7 дней; предупредить до удаления, не обещать восстановление. При ошибке IndexedDB показать явное сообщение, не утверждать что черновик сохранён.
- Состояния: «Черновик на устройстве», «Проверяем статус операции», «Требует исправления», «Проведено». Последнее только после подтверждения сервера. Сохранять форму автоматически локально при изменении и явно по кнопке; отображать статус сохранения. Не изменять официальные остатки и не выдавать номер проведённой партии офлайн. Не выполнять физическую отгрузку на основании неподтверждённого черновика; аварийный ручной регламент согласовать с заказчиком.
- После восстановления связи проверить сессию, права, обновить справочники и остатки; сотрудник вручную проверяет и отправляет черновик. Сервер повторно валидирует все поля и остатки в транзакции. При конфликте сохранить черновик, показать причину и предложить исправить. Дата проведения определяется серверными правилами; локальное время создания не даёт права задней даты. Не использовать Background Sync для проведения.
- Если запрос мог завершиться на сервере, сохранить исходное тело и ключ идемпотентности; проверить результат повтором того же запроса с тем же ключом согласно API. До разрешения неопределённости не редактировать тело и не создавать новый ключ. После подтверждённого отказа и исправления использовать новый ключ. После commit удалить локальный черновик; при сбое удаления повтор безопасен.
- Проверять доступность API при открытии, возврате приложения на экран, сетевых событиях и с ограниченным интервалом/backoff; не опрашивать сервер постоянно в фоне. Push требует внешнего интернета; не влияет на проведение.

### 11.2 Дополнительные User Stories и критерии приёмки
| ID | User Story | Acceptance Criteria |
|---|---|---|
| US-059 U | Сохранить форму без связи | После потери API черновик сохраняется в IndexedDB; журнал и остатки не меняются; ошибка хранения видима |
| US-060 U | Видеть последние доступные данные | Только разрешённые минимальные данные, дата актуальности, явный статус офлайн |
| US-061 U | Провести черновик после восстановления | После проверки сессии и ручного подтверждения сервер проводит ровно один раз либо возвращает конфликт без изменения остатков |
| US-062 U | Работать при отключении WAN | При доступных LAN, локальном DNS, доверенном TLS и сервере операции и отчёты работают; push может быть недоступен |
| US-063 U | Защитить локальные черновики | Другой аккаунт не видит данные; холодный запуск без онлайн-проверки не раскрывает их; выход очищает данные после предупреждения |
| US-064 U | Не потерять результат при обрыве ответа | Повтор с исходным ключом не создаёт дубль; статус не объявляется успешным до подтверждения |

## 12. Deployment and resource safety
Dev on own PC: pnpm install --frozen-lockfile; compose up db; migrate dev; seed synthetic data; pnpm dev. Production: three services web (Caddy static), api (non-root Node), db (Postgres persistent volume); private network, only Caddy exposed, restart policy, healthchecks, pinned images, secrets outside repo. Build CI or developer machine; no production dev server. Migration as explicit one-off job after backup, before compatible API deployment. Document rollback (previous image only if schema compatible; otherwise restore with explicit approval and data-loss assessment). Never run migrate reset/db push in production. No docker compose down -v on production.

Preliminary dedicated budget: 2 vCPU, 2 GiB RAM minimum candidate; 4 GiB recommended; 20 GiB free SSD minimum candidate, 40–60 recommended. Not measured. For 2 GiB isolated Linux VM trial: API 512 MiB, DB 768 MiB, Caddy 128 MiB, remainder OS/overhead; tune after tests, do not set on unknown host blindly. DB pool initially 5 connections, bounded reports, pagination, log rotation, disk alarms. CPU caps based on actual allocation. Resource limits reduce risk but can cause OOM/latency; monitor. Do not install Docker or change firewall/ports on customer machine without authorization, inspect OS, free CPU/RAM/disk, existing services, network, backups and maintenance window first. Prefer dedicated Linux VM; if incompatible use VPS. No guarantee of safe coexistence before inspection.

Remote access: stable domain + trusted TLS. Preferred direct HTTPS only if customer authorizes public ingress and network supports it; otherwise approved VPN for all devices or outbound tunnel with reviewed access/security/terms, or VPS. CGNAT may prevent direct ingress. Do not expose DB/admin interfaces. Confirm Belarus connectivity, provider availability, domain and firewall at deployment. Caddy automatic public certificates require suitable DNS/challenge reachability. Local-only testing uses localhost; real-device PWA tests require trusted HTTPS. No recurring subscription guarantee for remote connectivity.

### 12.1 Локальная сеть и внешний доступ
Предпочтительный вариант — один сервер на предприятии, один HTTPS origin для LAN и WAN. Split-horizon DNS: внутри предприятия домен разрешается в локальный IP Caddy, извне — в разрешённую точку входа. Локальный DNS должен работать без WAN; сертификат доверенный на всех устройствах, действующий при отключении WAN (например, публичный сертификат с DNS-01 при доступности провайдера и плановым продлением). Не использовать внешний CDN, обязательный облачный login или туннель как единственный локальный маршрут. Внешний VPN/туннель при необходимости не должен ломать локальный доступ. Проверить Wi-Fi в цехах, изоляцию клиентов, DNS, маршрутизацию и поведение реальных телефонов при отключении WAN. Если сервер размещён на VPS, полноценной работы при отсутствии внешнего интернета не будет: остаются черновики. Не обещать LAN-режим до проверки инфраструктуры.

## 13. Backups, monitoring, operations
Proposed RPO 24h, RTO 4h subject to restore test and customer agreement. Daily pg_dump custom format, encrypted copy off physical server, retention 7 daily + 4 weekly as initial policy; backup config and VAPID keys separately encrypted. Verify checksum and restore to isolated DB before launch and monthly thereafter. Restore runbook: stop writes, preserve current data, select backup, restore clean DB, run compatible migrations, reconcile ledger vs balances, smoke tests, reopen access. Alert on failed backup, disk <20% free, sustained memory/CPU, readiness failure; agree recipient and mechanism. Pino JSON logs with request ID, duration, status; rotate, default 14 days operational logs; audit separate. Monitor RSS, DB pool, latency, errors, outbox backlog. No paid monitoring required; choose local tools at deployment. Customer owns hardware/network/power; software maintenance responsibilities and access agreed separately.

## 14. Nonfunctional targets and testing
Provisional workload: 20 concurrent authenticated users, 5 operations/sec burst, 100k movements synthetic dataset. Target p95 ordinary API reads/writes <500 ms on candidate server excluding network; reports up to 10k rows <15 s; zero negative balances, duplicates or unauthorized data. Measure actual CPU/RAM/disk, latency and errors; adjust targets with customer. Do not claim benchmarks before running.

Unit: decimal, status, validation, RBAC, dates, correction rules. Integration with real PostgreSQL: transaction rollback, constraints, concurrent requests, idempotency, historical balances, audit, migrations, permissions, push outbox. E2E Playwright: login each role, receipt→production→shipment→write-off→report, multi-role, mobile and desktop, offline, duplicate submission, password reset, denied direct API. Manual real devices: install PWA, update, push consent/delivery, exports. Security tests: CSRF, IDOR, SQL injection, session revocation, rate limits, SSRF, formula injection. Backup restore drill. Load test (e.g. k6 optional dev tool) on isolated environment, never customer production without permission.

Дополнительные обязательные тесты: отключение WAN при работающем LAN/DNS/TLS; полная потеря API; сохранение черновика и восстановление после онлайн-входа; конфликт остатков после восстановления; обрыв ответа после commit; смена аккаунта, отзыв прав, отказ IndexedDB, обновление service worker с черновиком; отсутствие внешних ресурсов при LAN-only. Проверить на реальных iOS/Android.

Golden scenario: receive 3000 kg raw С-000001; consume 3000, produce 500 kg Г-000001; ship 200 → 300; attempt 400 rejected; write off 5 → 295. Report matches ledger and author/date. Additional tests: two 200 shipments against 300 → one success; multi-line shipment with one invalid line → no changes; duplicate key → one document; backdated expense that causes historical negative → reject; correction with downstream dependency → reject; unauthorized role POST → 403; P cannot read customer even via direct API.

## 15. Implementation roadmap and Definition of Done
M0 scaffold monorepo, version pins, compose dev, lint/typecheck/test scripts, README, ADRs. M1 schema/migrations, auth/RBAC, admin and directories. M2 ledger/receipt/production with transaction tests. M3 shipments/write-offs/corrections/history. M4 reports/export/audit. M5 responsive UI/PWA/push/offline drafts and LAN/WAN tests. M6 security, concurrency/load, device tests, backup/restore, production images/runbooks. M7 customer deployment after inspection and approval. Each milestone includes frontend + backend integration where applicable, tests, docs and reproducible commands; no fake data in production. CI on PR: frozen install, lint, typecheck, unit, integration with Postgres, build, E2E; no automatic customer deploy without approval. Done means acceptance criteria pass, migrations reproducible, permissions verified, no unresolved critical defects, docs updated. Record actual test results, not invented passes.

## 16. Open decisions / assumptions
- Подтвердить покрытие Wi-Fi, наличие локального DNS и сервера, допустимость локального хранения на устройствах, срок хранения черновиков и ручной регламент при полном отсутствии сети. Если нужна физическая отгрузка без связи, это отдельное изменение требований.
- Multiple production inputs/outputs unknown: schema supports them, V1 feature gate off until confirmed. Confirm mixing and splitting rules before enabling.
- Proposed push events/recipients, session lifetime, status at zero after write-off, correction restrictions, historical reporting semantics, backup RPO/RTO, export templates and load targets require customer acceptance. Defaults above allow development; document them as provisional.
- Confirm whether customer accepts PWA instead of APK, remote access method, actual hardware/OS, responsible administrator, network/domain, backup location, support responsibilities. No server changes before approval.
- Original budget 1000 BYN development and 4–8 weeks was for Android scope; PWA, offline drafts, multi-role, multi-line shipments, push and hardened deployment change scope. Re-estimate before promising price/date; no assumption of free maintenance.
- Report columns/layout to be agreed with administrator; use preliminary fields from US-030–036 until then. No financial/inventory valuation requirements supplied.

## V1.2 · Производство и склад

Актуальная последовательность — «Сырое» → «В печи» → «Высушено» → «Готовая продукция» → «Отгрузка» → «Доставка». В части производства требования этапа 5 заменяют прямой выпуск V1.1. Правила этапа 7 заменяют прежнюю модель расхода при отгрузке.

### Этап 5. Сушка

- P и A выбирают партию сырья и вес. POST `/api/v1/oven-loads` принимает `batchId` и `weight`. Одно проведение создаёт самостоятельную загрузку, уменьшает остаток RAW и увеличивает OVEN на тот же вес. Загрузок одной партии может быть несколько. Оборудование и номера физических печей не учитываются.
- GET `/api/v1/oven-loads` возвращает открытые загрузки, вес по всей отфильтрованной выборке, партию, вид сырья, время, сотрудника и действующее соответствие. Параметр `ovenId` идентифицирует складской ключ конкретной загрузки. Доступ ограничен P и A.
- POST `/api/v1/drying` принимает `ovenId`, `productTypeId`, фактический `weight` и номер выпуска `batchNumber` по правилам V1.1. Сервер проверяет справочник. Если соответствие отсутствует, завершение блокируется до его настройки. Входной вес определяется на сервере. Выход строго положителен и не больше загрузки. Из OVEN уходит вся загрузка, в PRODUCT поступает фактический выход по виду. Технологические потери не создают дополнительного списания. Повторного расхода RAW нет.
- Время, автор, журнал, проекция остатков, защита истории, ключ идемпотентности и аудит обслуживаются Inventory Service. Новые запросы прямого выпуска через POST `/production` и ввод задним числом запрещены, включая администратора. Чтение истории и безопасная замена документов V1.1 остаются доступны. Исправления связанных документов выполняются по правилам этапа 7. Каскадных действий нет.
- Миграция `202612150003_oven` добавляет типы OVEN и OVEN_LOAD, таблицу `oven_loads` и необязательную уникальную ссылку `production_runs.oven_id`. У прежних выпусков ссылка пуста. Вход выпуска хранит исходную партию для прослеживаемости. Сверка использует ключ загрузки при его наличии. После применения миграции повторно выдать права из `runtime-grants.sql`.
- Черновики сохраняются по аккаунтам. Перед проведением повторно проверить остаток или доступность загрузки и соответствие. После восстановления связи требуется ручное подтверждение. Черновики прямого выпуска показываются для проверки. При неизвестном результате сначала проверяется ключ исходной операции.

### Этап 6. Фасовка и брак

- «Высушено» хранит общую массу по виду сушёной продукции. «Готовая продукция» хранит целое число пачек по SKU и соответствующую массу с точностью до грамма. У каждого артикула свой остаток. Поиск по артикулу и наименованию доступен всем трём ролям.
- Производство и администратор проводят фасовку через POST `/api/v1/packing`. В документе от 1 до 100 разных SKU. Для каждой строки передают вид, товар, версию выбора, положительное целое количество годных пачек, при необходимости целое количество бракованных пачек и массу брака без упаковки. Отрицательные значения запрещены. При любой потере обязательна причина.
- Сервер определяет вес пачки по действующему справочнику и проверяет соответствие виду. Расход строки в граммах равен (годные + бракованные пачки) × граммы одной пачки + брак без упаковки в граммах. Один расход по каждому виду и приход только годных пачек по SKU проводят атомарно. Для всех строк действуют общие проверки текущего и исторического остатка. При ошибке откатывается весь документ.
- Брак без упаковки вне фасовки проводят через POST `/api/v1/write-offs` с `isDefect: true` по виду сушёной продукции в кг. Действуют обычные права списания сушёной продукции (S, A). Для уже оприходованных пачек P, S и A проводят POST `/api/v1/pack-write-offs` по SKU в целых пачках. Масса уменьшается только у этого SKU. Обе операции требуют причины. Распаковки, возврата и склада брака нет.
- GET `/api/v1/packed-stock` возвращает положительные остатки, включая архивные позиции. GET `/api/v1/packing` возвращает журнал документов с сотрудником, временем, строками, потерями, причиной и итогами. Для S без P и A доступны только списания пачек. Снимки сохраняют вид, товар, бренд, артикул и вес. При положительном остатке запрещено менять вес пачки и вид продукции в API и PostgreSQL. После обнуления допустима смена без пересчёта истории.
- В миграции `202612150004_packing` добавлены PACKED, PACKING, PACK_WRITE_OFF, документы и строки, счётчики пачек в движениях и остатках. Прежние движения сохраняются. Начисления по старым отгрузкам или сушёной массе нет. Обязательны актуальные runtime grants и сверка количества, массы, документов и журнала.
- Для фасовки и списаний пачек POST на подмаршрут `/preview` возвращает прогноз с откатом. При проведении проверка повторяется под блокировками. Действуют аудит, outbox, ключ идемпотентности и локальные черновики аккаунта. После восстановления связи требуется ручное подтверждение. При устаревшем выборе сотрудник повторно выбирает товар.

### Этап 7. Отгрузка, исправления и отчёты

- Отгрузка (S, A) расходует только готовые пачки. GET `/packed-stock` даёт доступный запас, массу и версию выбора. POST `/shipments/check` проверяет документ без сохранения. POST `/shipments` принимает покупателя и 1–100 строк с SKU, обязательной версией и целым положительным числом пачек. Одинаковые SKU одной версии объединяются, переполнение и противоречивые версии отклоняются. Масса в граммах вычисляется сервером по справочнику. Выбранные SKU и складские позиции блокируются в согласованном порядке, все строки проводятся одной транзакцией. Те же ограничения действуют при вводе задним числом и исправлении.
- Положительный остаток архивного SKU можно отгрузить или списать с актуальной версией выбора. Пополнять его фасовкой нельзя. Изменение статуса доставки не создаёт движений. Подтверждают S и A, снимает подтверждение A с причиной. Для исправления доставленной отгрузки сначала снять подтверждение.
- В `shipments.stock_model` исторические документы имеют признак BULK, новые — PACKED. Первые остаются расходом сушёной массы. Доступна полная отмена в исходный склад, без замены и без пересчёта в пачки. Черновик прежней модели требует явного переноса покупателя и нового выбора строк. Результат отправки с неизвестным исходом проверяется по ключу.
- Только A исправляет и отменяет документы через `/corrections/preview` и `/corrections`. Предпросмотр показывает последствия, сервер повторно проверяет данные при подтверждении. Сторно и замена того же вида атомарны. При одинаковой хозяйственной дате их совокупное изменение проверяется как одно событие в истории остатка. Исходный документ, снимки, причина, движения и аудит сохраняются. Отрицательная масса или число пачек в любой точке истории запрещены.
- Загрузку закрывает один действующий выпуск. Чтобы изменить закрытую загрузку, сначала вручную отменить выпуск. Отмена завершения сушки вновь открывает загрузку, исправление сохраняет её идентификатор. Отмена фасовки возвращает весь расход, включая учтённый брак, и убирает оприходованные пачки. Списания возвращаются в исходный склад. При недостатке запаса, несовместимой фасовке или зависимости операция отклоняется без каскада.
- Брак сырья отмечается в списании по партии с `isDefect: true`. Правила доступа те же, что для списания сырья. В сводке при выборе фасовки и списаний общий брак продукции включает потери при фасовке и отдельный брак сушёной продукции и пачек. Брак сырья и технологическая потеря при сушке учитываются отдельно.
- Конструктор A объединяет приёмки, печь, сушку, фасовку, отгрузки, списания и остатки. Внутренние переходы учитываются отдельно. Итог отгрузки выводится один раз на документ, виден склад расхода и статус доставки. Сторнированные документы доступны в истории. Остатки на конец периода разделены по сырью, загрузкам, сушёной массе и готовым SKU. Excel и PDF используют те же строки и итоги, что и отчёт.

## Очерёдность V1.1

1. Фундамент модели, перенос данных, журнал и сверка, роли, справочники, импорт и минимальная совместимость API и форм.
2. Приёмка, выпуск, складские экраны и списания.
3. Отгрузка по номенклатуре и пачкам, статусы «Отгружено» и «Доставлено».
4. Корректировки, поиск, форматирование веса, отчётность и итоговые проверки.

Записи без подтверждённой связи сырья сохраняются до уточнения. Прежние отгрузки сохраняют фактический вес и исходные ссылки без вымышленных упаковок. Новые документы фиксируют снимок товара и результат серверного расчёта. Процедура перехода и правила загрузки описаны в README.
