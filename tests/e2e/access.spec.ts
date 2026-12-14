import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });
let producer: { login: string; temporary: string; password?: string };
let administrator: { login: string; password: string };
let firstProduct: string;

async function section(page: Page, name: string) {
  const primary = page.getByRole('navigation', {
    name: 'Разделы приложения',
    exact: true,
  });
  const link = primary.getByRole('link', { name, exact: true });
  if (await link.isVisible()) await link.click();
  else {
    await primary.getByRole('button', { name: 'Ещё' }).click();
    await page
      .getByRole('navigation', { name: 'Дополнительные разделы' })
      .getByRole('link', { name, exact: true })
      .click();
  }
}

test('администратор входит, меняет пароль, управляет сотрудником и справочником', async ({
  page,
}) => {
  const login = process.env.E2E_ADMIN_LOGIN;
  const temporary = process.env.E2E_ADMIN_PASSWORD;
  if (!login || !temporary)
    throw new Error(
      'Set E2E_ADMIN_LOGIN and E2E_ADMIN_PASSWORD from the local bootstrap',
    );
  const password = randomBytes(24).toString('base64url');
  administrator = { login, password };
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/login');
  await page.getByLabel('Логин').fill(login);
  await page.getByLabel('Пароль', { exact: true }).fill(temporary);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(
    page.getByRole('heading', { name: 'Смените временный пароль' }),
  ).toBeVisible();
  await page.getByLabel('Текущий пароль').fill(temporary);
  await page.getByLabel('Новый пароль').fill(password);
  await page.getByRole('button', { name: 'Сменить пароль' }).click();
  await expect(page.getByRole('navigation')).toBeVisible();

  await section(page, 'Сотрудники');
  const staff = `test-${randomUUID()}`;
  const createUser = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Новый сотрудник' }) });
  await createUser.getByLabel('Логин').fill(staff);
  await createUser.getByLabel('Имя сотрудника').fill('Сотрудник для проверки');
  await createUser.getByLabel('Производство').check();
  await createUser.getByLabel('Отгрузки').check();
  await createUser.getByRole('button', { name: 'Создать сотрудника' }).click();
  await expect(
    page.getByRole('heading', { name: `Временный пароль для ${staff}` }),
  ).toBeVisible();
  producer = {
    login: staff,
    temporary: await page.locator('section[role="status"] code').innerText(),
  };
  await page.getByRole('button', { name: 'Скрыть пароль' }).click();

  await section(page, 'Справочники');
  const directory = `Тестовый справочник ${randomUUID()}`;
  const createRow = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Новая запись' }) });
  await createRow.getByLabel('Название').fill(directory);
  await createRow.getByRole('button', { name: 'Добавить' }).click();
  await page.getByLabel('Поиск').fill(directory);
  const row = page
    .locator('details.record-editor')
    .filter({ hasText: directory });
  await row.locator('summary').click();
  await row.getByLabel('Активна').uncheck();
  await row.getByRole('button', { name: 'Сохранить запись' }).click();
  await expect(row.getByText('В архиве')).toBeVisible();
  await page.getByRole('link', { name: 'Профиль' }).click();
  await page.getByRole('button', { name: 'Выйти' }).click();
  await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible();
});

test('принимает сырьё, проводит выпуск и восстанавливает результат после обрыва ответа', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/login');
  await page.getByLabel('Логин').fill(producer.login);
  await page.getByLabel('Пароль', { exact: true }).fill(producer.temporary);
  await page.getByRole('button', { name: 'Войти' }).click();
  await page.getByLabel('Текущий пароль').fill(producer.temporary);
  producer.password = randomBytes(24).toString('base64url');
  await page.getByLabel('Новый пароль').fill(producer.password);
  await page.getByRole('button', { name: 'Сменить пароль' }).click();
  await page.getByRole('link', { name: 'Сырьё', exact: true }).click();
  await page.getByRole('link', { name: 'Принять сырьё' }).click();
  await expect(
    page.getByRole('option', { name: 'Тестовое сырьё' }),
  ).toBeAttached();
  await page
    .getByRole('combobox', { name: 'Вид сырья', exact: true })
    .selectOption({ label: 'Тестовое сырьё' });
  await page
    .getByRole('combobox', { name: 'Поставщик', exact: true })
    .selectOption({ label: 'Тестовый поставщик' });
  await page.getByLabel('Вес сырья, кг').fill('0,0001');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'с точностью до трёх знаков',
  );
  await page.getByLabel('Вес сырья, кг').fill('5,003');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  const receipt = page.getByRole('heading', { name: /^Проведено: С-/ });
  await expect(receipt).toBeVisible();
  const rawNumber = (await receipt.innerText()).split(': ')[1]!;
  await page.getByRole('link', { name: 'Сырьё', exact: true }).click();
  await page.getByRole('link', { name: new RegExp(rawNumber) }).click();
  await expect(
    page.locator('.batch-summary').getByText('5,003 кг', { exact: true }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Оформить выпуск из партии' }).click();
  await expect(
    page.getByRole('option', { name: new RegExp(rawNumber) }),
  ).toBeAttached();
  const option = await page
    .getByRole('option', { name: new RegExp(rawNumber) })
    .getAttribute('value');
  await page
    .getByRole('combobox', { name: 'Партия сырья', exact: true })
    .selectOption(option!);
  await page
    .getByRole('combobox', { name: 'Вид продукции', exact: true })
    .selectOption({ label: 'Тестовая продукция' });
  await page.getByLabel('Расход сырья, кг').fill('2,002');
  await page.getByLabel('Вес выпуска, кг').fill('2,003');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'Вес готовой продукции не может превышать вес израсходованного сырья',
  );
  await expect(
    page.getByRole('button', { name: 'Провести', exact: true }),
  ).toHaveCount(0);
  await page.getByLabel('Вес выпуска, кг').fill('0,125');
  let postedKey: string | undefined;
  await page.route('**/api/v1/production', async (route) => {
    const key = route.request().headers()['idempotency-key'];
    if (!postedKey) {
      postedKey = key;
      const result = await route.fetch();
      expect(result.status()).toBe(201);
      await route.abort();
    } else {
      expect(key).toBe(postedKey);
      await route.continue();
    }
  });
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Проверяем статус операции' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Проверить результат' }).click();
  const finished = page.getByRole('heading', { name: /^Проведено: Г-/ });
  await expect(finished).toBeVisible();
  const product = (await finished.innerText()).split(': ')[1]!;
  firstProduct = product;
  await expect(page.getByText(`${rawNumber}: остаток 3,001 кг`)).toBeVisible();
  await page.getByRole('link', { name: 'Продукция', exact: true }).click();
  await page.getByRole('link', { name: new RegExp(product) }).click();
  await expect(page.getByText('0,125 кг', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('link', { name: rawNumber, exact: true }),
  ).toBeVisible();
});

test('отгружает две партии, списывает, показывает предпросмотр сторно и историю', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login');
  await page.getByLabel('Логин').fill(producer.login);
  await page.getByLabel('Пароль', { exact: true }).fill(producer.password!);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page.getByRole('navigation')).toBeVisible();

  await page.goto('/raw-batches/new');
  await page
    .getByRole('combobox', { name: 'Вид сырья', exact: true })
    .selectOption({ label: 'Тестовое сырьё' });
  await page
    .getByRole('combobox', { name: 'Поставщик', exact: true })
    .selectOption({ label: 'Тестовый поставщик' });
  await page.getByLabel('Вес сырья, кг').fill('7,000');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  const raw = page.getByRole('heading', { name: /^Проведено: С-/ });
  await expect(raw).toBeVisible();
  const number = (await raw.innerText()).split(': ')[1]!;
  await page.goto('/production/new');
  const rawOption = page.getByRole('option', { name: new RegExp(number) });
  await page
    .getByRole('combobox', { name: 'Партия сырья', exact: true })
    .selectOption((await rawOption.getAttribute('value'))!);
  await page
    .getByRole('combobox', { name: 'Вид продукции', exact: true })
    .selectOption({ label: 'Тестовая продукция' });
  await page.getByLabel('Расход сырья, кг').fill('7');
  await page.getByLabel('Вес выпуска, кг').fill('3');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  const product = page.getByRole('heading', { name: /^Проведено: Г-/ });
  await expect(product).toBeVisible();
  const secondProduct = (await product.innerText()).split(': ')[1]!;

  await section(page, 'Отгрузки');
  let batches = 0;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (
      url.pathname === '/api/v1/batches' &&
      url.searchParams.get('available') === 'true' &&
      url.searchParams.get('kind') === 'PRODUCT'
    )
      batches++;
  });
  await page.getByRole('link', { name: 'Новая отгрузка' }).click();
  await page
    .getByRole('combobox', { name: 'Получатель', exact: true })
    .selectOption({ label: 'Тестовый получатель' });
  await page
    .getByRole('combobox', { name: 'Партия продукции 1', exact: true })
    .selectOption(
      (await page
        .getByRole('option', { name: new RegExp(firstProduct) })
        .getAttribute('value'))!,
    );
  await page.getByLabel('Вес строки 1, кг').fill('0,050');
  await page.getByRole('button', { name: 'Добавить партию' }).click();
  const second = page.getByRole('combobox', {
    name: 'Партия продукции 2',
    exact: true,
  });
  await second.selectOption(
    (await second
      .getByRole('option', { name: new RegExp(secondProduct) })
      .getAttribute('value'))!,
  );
  expect(batches).toBe(1);
  await page.getByLabel('Вес строки 2, кг').fill('1');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: /^Проведено: О-/ }),
  ).toBeVisible();
  await expect(
    page.getByText(`${secondProduct}: остаток 2,000 кг`),
  ).toBeVisible();

  await section(page, 'Списания');
  await page.getByRole('link', { name: 'Новое списание' }).click();
  const batch = page.getByRole('combobox', { name: 'Партия', exact: true });
  await batch.selectOption(
    (await batch
      .getByRole('option', { name: new RegExp(secondProduct) })
      .getAttribute('value'))!,
  );
  await page.getByLabel('Вес, кг', { exact: true }).fill('0,250');
  await page.getByLabel('Причина', { exact: true }).fill('Контроль качества');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  const written = page.getByRole('heading', { name: /^Проведено: СП-/ });
  await expect(written).toBeVisible();
  const writeOff = (await written.innerText()).split(': ')[1]!;
  await page.getByRole('link', { name: 'Профиль', exact: true }).click();
  await page.getByRole('button', { name: 'Выйти' }).click();
  await page.getByLabel('Логин').fill(administrator.login);
  await page.getByLabel('Пароль', { exact: true }).fill(administrator.password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await section(page, 'Корректировки');
  await page
    .locator('tr')
    .filter({ hasText: 'О-' })
    .getByText('Корректировать')
    .click();
  await expect(page.getByLabel('Вес строки 1, кг')).toHaveValue('0,050');
  await expect(page.getByLabel('Вес строки 2, кг')).toHaveValue('1,000');
  await page.getByLabel('Причина корректировки').fill('Проверка без изменений');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await expect(page.getByText(/Измените данные документа/)).toBeVisible();
  await page.goBack();
  const row = page.locator('tr').filter({ hasText: writeOff });
  await row.getByText('Корректировать').click();
  await expect(page.getByLabel('Вес, кг', { exact: true })).toHaveValue(
    '0,250',
  );
  await expect(
    page.getByRole('textbox', { name: 'Причина', exact: true }),
  ).toHaveValue('Контроль качества');
  await page.getByLabel('Вес, кг', { exact: true }).fill('0,200');
  await page.getByLabel('Причина корректировки').fill('Повторное взвешивание');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await expect(
    page.getByText(/Было:.*0,250 кг.*Стало:.*0,200 кг.*1,800 кг/s),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Сохранить изменения' }).click();
  await expect(
    page.getByRole('heading', { name: /^Проведено: К-/ }),
  ).toBeVisible();
  await page.getByText('К журналу операций').click();
  await page
    .locator('tr')
    .filter({ hasText: 'СП-' })
    .getByText('Отменить операцию')
    .first()
    .click();
  await page.getByLabel('Причина отмены').fill('Повторный документ');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await expect(
    page.getByText(/Остатки после подтверждения.*2,000 кг/s),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Подтвердить отмену' }).click();
  await expect(
    page.getByRole('heading', { name: /^Проведено: К-/ }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Продукция', exact: true }).click();
  await page.getByRole('link', { name: new RegExp(secondProduct) }).click();
  await expect(
    page.getByRole('heading', { name: 'Журнал движений' }),
  ).toBeVisible();
  await expect(
    page.getByText(/Списание .*Контроль качества/).first(),
  ).toBeVisible();
  await expect(page.getByText(/Сторно .*Повторное взвешивание/)).toBeVisible();
});

test('показывает кабинеты по ролям и сохраняет объединённые права при переключении', async ({
  page,
  browser,
}, info) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  async function signIn(target: Page, login: string, password: string) {
    await target.goto('/login');
    await target.getByLabel('Логин').fill(login);
    await target.getByLabel('Пароль', { exact: true }).fill(password);
    await target.getByRole('button', { name: 'Войти' }).click();
  }
  await signIn(page, administrator.login, administrator.password);
  await expect(
    page.getByRole('heading', { name: 'Администрирование', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Последние операции' }),
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Приём сырья', exact: true }),
  ).toHaveCount(0);
  if (process.env.CAPTURE_REDESIGN === '1') {
    await expect(
      page.getByRole('table', { name: 'Последние операции' }),
    ).toBeVisible();
    await page.screenshot({
      path: info.outputPath('desktop.png'),
      fullPage: true,
    });
  }
  await page.setViewportSize({ width: 768, height: 820 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    768,
  );
  await page.setViewportSize({ width: 1280, height: 860 });
  const origin = new URL(page.url()).origin;
  const csrf = await (await page.request.get('/api/v1/auth/csrf')).json();
  for (const [role, cabin, action, deniedRoute] of [
    ['P', 'Производство', 'Приём сырья', '/shipments'],
    ['S', 'Отгрузки', 'Создать отгрузку', '/raw-batches'],
    ['B', 'Бухгалтерия', 'История отгрузок', '/admin/users'],
  ]) {
    const login = `workspace-${randomUUID()}`;
    const created = await page.request.post('/api/v1/users', {
      headers: { origin, 'x-csrf-token': csrf.csrfToken },
      data: { login, displayName: `Проверка ${role}`, roles: [role] },
    });
    expect(created.status()).toBe(201);
    const { temporaryPassword } = await created.json();
    const context = await browser.newContext({
      baseURL: origin,
      viewport: { width: 320, height: 740 },
    });
    try {
      const target = await context.newPage();
      await signIn(target, login, temporaryPassword);
      await target.getByLabel('Текущий пароль').fill(temporaryPassword);
      await target
        .getByLabel('Новый пароль')
        .fill(randomBytes(24).toString('base64url'));
      await target.getByRole('button', { name: 'Сменить пароль' }).click();
      await target
        .getByRole('navigation', { name: 'Разделы приложения' })
        .getByRole('link', { name: 'Главная', exact: true })
        .click();
      await expect(
        target.getByRole('heading', { name: cabin, exact: true }),
      ).toBeVisible();
      await expect(
        target.getByRole('link', { name: action, exact: true }),
      ).toBeVisible();
      if (role === 'P') {
        await expect(
          target.getByRole('heading', { name: 'Последние операции' }),
        ).toHaveCount(0);
        if (process.env.CAPTURE_REDESIGN === '1')
          await target.screenshot({
            path: info.outputPath('mobile.png'),
            fullPage: true,
          });
      }
      expect(
        await target.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(320);
      if (role === 'B') {
        await section(target, 'Отчёты');
        await target
          .getByRole('button', { name: 'Выбрать все разделы' })
          .click();
        await expect(
          target.getByRole('checkbox', { checked: true }),
        ).toHaveCount(5);
        await target
          .getByRole('button', { name: 'Сформировать отчёт' })
          .click();
        await expect(
          target.getByRole('table', { name: 'Остатки на дату' }),
        ).toBeVisible();
        await expect(
          target.getByRole('table', { name: 'Производство' }),
        ).toBeVisible();
        await expect(
          target.getByRole('table', { name: 'Приёмка сырья' }),
        ).toBeVisible();
        for (const [label, extension] of [
          ['Скачать Excel', '.xlsx'],
          ['Скачать PDF', '.pdf'],
        ]) {
          const download = target.waitForEvent('download');
          await target.getByRole('button', { name: label }).click();
          expect(
            (await download).suggestedFilename().endsWith(extension!),
          ).toBe(true);
        }
        expect(
          await target.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(320);
      }
      await target.goto(deniedRoute);
      await expect(
        target.getByRole('heading', { name: 'Доступ запрещён' }),
      ).toBeVisible();
    } finally {
      await context.close();
    }
  }
  await page.goto('/profile');
  await page.getByRole('button', { name: 'Выйти' }).click();
  await expect(
    page.getByRole('heading', { name: 'Вход', exact: true }),
  ).toBeVisible();
  await signIn(page, producer.login, producer.password!);
  await expect(
    page.getByRole('heading', { name: 'Производство', exact: true }),
  ).toBeVisible();
  await page
    .getByRole('combobox', { name: 'Рабочий кабинет' })
    .selectOption('S');
  await expect(
    page.getByRole('heading', { name: 'Отгрузки', exact: true }),
  ).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Разделы приложения' })
    .getByRole('link', { name: 'Сырьё' })
    .click();
  await expect(page.getByRole('link', { name: 'Принять сырьё' })).toBeVisible();
});

test('черновик переживает потерю API и перезагрузку, проведение остаётся ручным', async ({
  page,
  context,
}) => {
  await page.goto('/login');
  await page.getByLabel('Логин').fill(producer.login);
  await page.getByLabel('Пароль', { exact: true }).fill(producer.password!);
  await page.getByRole('button', { name: 'Войти' }).click();
  await page.getByRole('link', { name: 'Приём сырья', exact: true }).click();
  await expect(
    page.getByRole('option', { name: 'Тестовое сырьё' }),
  ).toBeAttached();
  await page
    .getByRole('combobox', { name: 'Вид сырья' })
    .selectOption({ label: 'Тестовое сырьё' });
  await page
    .getByRole('combobox', { name: 'Поставщик' })
    .selectOption({ label: 'Тестовый поставщик' });
  await page.evaluate(() =>
    navigator.serviceWorker.ready.then(() => undefined),
  );
  await page.reload();
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
    )
    .toBe(true);
  await expect(page.getByRole('combobox', { name: 'Вид сырья' })).toBeVisible();
  await context.setOffline(true);
  await expect(
    page.getByText(/Проведение доступно после восстановления/),
  ).toBeVisible();
  await page.getByLabel('Вес сырья, кг').fill('7,321');
  await page.getByRole('button', { name: 'Сохранить черновик' }).click();
  await expect(
    page.getByText('Черновик на устройстве', { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible();
  await expect(page.getByLabel('Вес сырья, кг')).toHaveCount(0);
  await context.setOffline(false);
  await page.goto('/raw-batches/new');
  await expect(page.getByLabel('Вес сырья, кг')).toHaveValue('7,321');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await expect(
    page.getByRole('heading', { name: 'Подтвердите проведение' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Операция проведена' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Новая операция' }).click();
  await page.getByLabel('Вес сырья, кг').fill('10,123');
  await page.getByRole('button', { name: 'Сохранить черновик' }).click();
  await expect(
    page.getByText('Черновик на устройстве', { exact: true }),
  ).toBeVisible();
  await page.goto('/profile');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Выйти' }).click();
  await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible();
  await page.getByLabel('Логин').fill(producer.login);
  await page.getByLabel('Пароль', { exact: true }).fill(producer.password!);
  await page.getByRole('button', { name: 'Войти' }).click();
  await page.getByRole('link', { name: 'Приём сырья', exact: true }).click();
  await expect(page.getByLabel('Вес сырья, кг')).toHaveValue('');
});

test('не перезаписывает чужую редакцию и синхронизирует выход', async ({
  page,
  context,
}) => {
  await loginForDraft(page);
  const other = await context.newPage();
  await other.goto('/raw-batches/new');
  await expect(other.getByLabel('Вес сырья, кг')).toBeVisible();
  await page.getByLabel('Вес сырья, кг').fill('1,234');
  await expect(
    page.getByText('Черновик на устройстве', { exact: true }),
  ).toBeVisible();
  await other.getByLabel('Вес сырья, кг').fill('2,345');
  await expect(other.getByText(/изменён в другой вкладке/)).toBeVisible();
  await other.reload();
  await expect(other.getByLabel('Вес сырья, кг')).toHaveValue('1,234');
  await page.goto('/profile');
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Выйти' }).click();
  await expect(other.getByRole('heading', { name: 'Вход' })).toBeVisible();
});
async function loginForDraft(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Логин').fill(producer.login);
  await page.getByLabel('Пароль', { exact: true }).fill(producer.password!);
  await page.getByRole('button', { name: 'Войти' }).click();
  await page.getByRole('link', { name: 'Приём сырья', exact: true }).click();
  await expect(page.getByLabel('Вес сырья, кг')).toBeVisible();
}
test('не отправляет операцию при ошибке записи pending', async ({ page }) => {
  await loginForDraft(page);
  await page
    .getByRole('combobox', { name: 'Вид сырья' })
    .selectOption({ label: 'Тестовое сырьё' });
  await page
    .getByRole('combobox', { name: 'Поставщик' })
    .selectOption({ label: 'Тестовый поставщик' });
  await page.getByLabel('Вес сырья, кг').fill('1');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  let posted = false;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/receipts'))
      posted = true;
  });
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = function () {
      throw new DOMException('quota', 'QuotaExceededError');
    };
  });
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  await expect(page.getByText(/Отправка остановлена/)).toBeVisible();
  expect(posted).toBe(false);
});
