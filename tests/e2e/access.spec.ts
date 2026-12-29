import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

test.describe.configure({ mode: 'serial' });
let producer: { login: string; temporary: string; password?: string };
let administrator: { login: string; password: string };

async function chooseOption(page: Page, label: string, option: string) {
  const trigger = page.getByRole('combobox', { name: label, exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: label, exact: true });
  await dialog.getByRole('button', { name: option, exact: true }).click();
  await expect(dialog).toBeHidden();
}

async function section(page: Page, name: string) {
  const primary = page.getByRole('navigation', {
    name: 'Разделы приложения',
    exact: true,
  });
  await expect(primary).toBeVisible();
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

test.beforeAll(async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL });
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
  const createUser = page.locator('details.record-create');
  await createUser.getByText('Добавить сотрудника').click();
  await createUser.getByLabel('Логин').fill(staff);
  await createUser.getByLabel('Имя сотрудника').fill('Сотрудник для проверки');
  await createUser.getByLabel('Администратор').check();
  await createUser.getByLabel('Руководитель').check();
  await expect(createUser.getByLabel('Администратор')).not.toBeChecked();
  await createUser.getByLabel('Производство').check();
  await expect(createUser.getByLabel('Руководитель')).not.toBeChecked();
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

  await page.close();
  const employee = await browser.newPage({ baseURL });
  await employee.goto('/login');
  await employee.getByLabel('Логин').fill(producer.login);
  await employee.getByLabel('Пароль', { exact: true }).fill(producer.temporary);
  await employee.getByRole('button', { name: 'Войти' }).click();
  await employee.getByLabel('Текущий пароль').fill(producer.temporary);
  producer.password = randomBytes(24).toString('base64url');
  await employee.getByLabel('Новый пароль').fill(producer.password);
  await employee.getByRole('button', { name: 'Сменить пароль' }).click();
  await expect(employee.getByRole('navigation')).toBeVisible();
  await employee.close();
});
async function workflowApi(page: Page) {
  const origin = new URL(page.url()).origin;
  const csrf = (await (await page.request.get('/api/v1/auth/csrf')).json())
    .csrfToken;
  const get = async (path: string) =>
    (await (await page.request.get('/api/v1/' + path)).json()).items as {
      id: string;
      name: string;
      article: string;
      version: string;
      productTypeId: string;
      quantity: string;
    }[];
  const entry = async (path: string, name: string) =>
    (await get('directories/' + path)).find((x) => x.name === name)!.id;
  const post = async (path: string, data: object) => {
    const res = await page.request.post('/api/v1/' + path, {
      headers: {
        origin,
        'x-csrf-token': csrf,
        'idempotency-key': randomUUID(),
      },
      data,
    });
    expect(res.ok(), path + ' ' + res.status()).toBeTruthy();
    return res.json();
  };
  return { entry, get, post };
}
async function seedWorkflow(
  page: Page,
  purpose: 'raw' | 'pack' | 'ship' | 'delivered',
) {
  const { entry, get, post } = await workflowApi(page);
  const raw = async (batchNumber: string, weight: string) =>
    post('receipts', {
      batchNumber,
      weight,
      materialTypeId: await entry('material-types', 'Тестовое сырьё'),
      supplierId: await entry('suppliers', 'Тестовый поставщик'),
    });
  if (purpose === 'raw') return raw('С-Черновик', '3.001');
  const skus = await get('skus');
  const items = ['0050', '00100'].map((article, j) => {
    const x = skus.find((s) => s.article === article)!;
    return {
      skuId: x.id,
      version: x.version,
      productTypeId: x.productTypeId,
      packs: j ? 10 : 3,
    };
  });
  if (purpose !== 'pack') {
    const source = await raw('Испытание-' + randomUUID(), '2');
    const load = await post('oven-loads', {
      batchId: source.balances[0].batchId,
      weight: '2',
    });
    await post('drying', {
      ovenId: load.balances[1].batchId,
      weight: '1.15',
      productTypeId: items[0]!.productTypeId,
    });
  }
  await post('packing', { items });
  if (purpose === 'pack') return;
  const ready = await get('packed-stock');
  const sale = await post('shipments', {
    customerId: await entry('customers', 'Тестовый получатель'),
    items: items.map(({ skuId }, j) => ({
      skuId,
      version: ready.find((x) => x.id === skuId)!.version,
      packs: j ? 10 : 1,
    })),
  });
  if (purpose === 'delivered')
    await post('shipments/' + sale.operationId + '/delivery', {
      status: 'DELIVERED',
      revision: 0,
    });
  return sale.number;
}
test('администратор входит и управляет справочниками', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/login');
  const password = page.getByLabel('Пароль', { exact: true });
  const eye = page.getByRole('button', { name: 'Показать пароль' });
  await eye.hover();
  await expect(eye).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(password).toHaveCSS('padding-right', '48px');
  await eye.click();
  await expect(password).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Скрыть пароль' }).click();
  await expect(password).toHaveAttribute('type', 'password');
  await page.getByLabel('Логин').fill(administrator.login);
  await password.fill(administrator.password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await section(page, 'Справочники');
  const directory = `Тестовый справочник ${randomUUID()}`;
  const createRow = page.locator('details.record-create');
  await chooseOption(page, 'Справочник', 'Виды сырья');
  await createRow.getByText('Добавить запись').click();
  await createRow
    .getByRole('combobox', {
      name: 'Сушёная продукция по умолчанию',
      exact: true,
    })
    .selectOption({ label: 'Тестовая продукция' });
  await createRow.getByLabel('Название').fill(directory);
  await createRow.getByRole('button', { name: 'Добавить' }).click();
  await page.getByRole('searchbox').fill(directory);
  const row = page
    .locator('details.record-editor')
    .filter({ hasText: directory });
  await row.locator('summary').click();
  await row.getByLabel('Активна').uncheck();
  await row.getByRole('button', { name: 'Сохранить запись' }).click();
  await expect(row.locator('.record-meta')).toContainText('В архиве');
  await chooseOption(page, 'Справочник', 'Товарная номенклатура');
  await createRow.getByText('Добавить запись').click();
  await createRow.getByLabel('Название').fill(directory);
  await createRow
    .getByRole('combobox', { name: 'Сушёная продукция', exact: true })
    .selectOption({ label: 'Тестовая продукция' });
  await createRow.getByLabel('Артикул').fill(directory);
  await createRow.getByLabel('Код').fill(directory);
  await createRow.getByLabel('Фасовка').fill('250');
  await createRow.getByRole('button', { name: 'Добавить' }).click();
  await expect(row.locator('.record-meta')).toContainText('250 г');
  await page.route('**/api/v1/push/config', (route) =>
    route.fulfill({ json: { publicKey: null } }),
  );
  await page.getByRole('link', { name: 'Профиль' }).click();
  await expect(
    page.getByText('Уведомления пока недоступны', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Включить уведомления' }),
  ).toHaveCount(0);
  const logout = page.getByRole('button', { name: 'Выйти' });
  await expect(logout).toHaveCSS('background-color', 'rgb(196, 61, 54)');
  await logout.click();
  await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible();
});

function resultBalance(page: Page, label: string) {
  return page
    .getByRole('list', { name: 'Остатки после операции' })
    .getByRole('listitem')
    .filter({ has: page.getByText(label, { exact: true }) });
}

async function sendToOven(page: Page, amount: string) {
  await page.getByLabel('Вес загрузки, кг').fill(amount);
  await page.getByRole('button', { name: 'Проверить загрузку' }).click();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  const receipt = page.getByRole('heading', { name: /^Загрузка в печь: С-/ });
  await expect(receipt).toBeVisible();
  if (amount === '2,002') {
    await expect(resultBalance(page, 'С-308')).toContainText('3,001 кг');
    await expect(resultBalance(page, 'В печи · С-308')).toContainText(
      '2,002 кг',
    );
  }
  await page.getByRole('link', { name: 'Вернуться в печь' }).click();
  await expect(page.getByText('Всего в печи:', { exact: false })).toContainText(
    amount + ' кг',
  );
  const load = page
    .getByRole('table', { name: 'Загрузки в печи' })
    .locator('tbody tr')
    .first();
  const unload = load.getByRole('link', { name: 'Выгрузить', exact: true });
  await expect(unload).toBeVisible();
  expect((await unload.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  if (amount === '2,002')
    await load.getByText('Тестовое сырьё', { exact: true }).click();
  else await unload.click();
  await expect(
    page
      .getByRole('combobox', { name: 'Сушёная продукция' })
      .locator('option:checked'),
  ).toHaveText('Тестовая продукция');
  await expect(page.getByRole('radio', { name: 'Весь остаток' })).toBeChecked();
  await expect(page.getByLabel('Вес этой части до сушки, кг')).toHaveCount(0);
}
test('принимает сырьё, проводит выпуск и восстанавливает результат после обрыва ответа', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/login');
  await page.getByLabel('Логин').fill(producer.login);
  await page.getByLabel('Пароль', { exact: true }).fill(producer.password!);
  await page.getByRole('button', { name: 'Войти' }).click();
  await page.getByRole('link', { name: 'Сырое', exact: true }).click();
  await page.getByRole('link', { name: 'Принять сырьё' }).click();
  await expect(
    page.getByRole('option', { name: 'Тестовое сырьё' }),
  ).toBeAttached();
  await page.getByRole('combobox', { name: 'Вид сырья', exact: true }).click();
  const choices = page.getByRole('dialog', { name: 'Вид сырья' });
  await choices.getByRole('searchbox').fill('Тестовое сырьё');
  await choices.getByRole('button', { name: 'Тестовое сырьё' }).click();
  await expect(choices).toBeHidden();
  await page
    .getByRole('combobox', { name: 'Поставщик', exact: true })
    .selectOption({ label: 'Тестовый поставщик' });
  await page.getByLabel('Номер партии').fill('С-308');
  await page.getByLabel('Вес сырья, кг').fill('0,0001');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'с точностью до трёх знаков',
  );
  await page.getByLabel('Вес сырья, кг').fill('5,003');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  const receipt = page.getByRole('heading', { name: /^Приём сырья: С-/ });
  await expect(receipt).toBeVisible();
  const rawNumber = (await receipt.innerText()).split(': ')[1]!;
  await page.getByRole('link', { name: 'Сырое', exact: true }).click();
  const rawSearch = page.getByPlaceholder('Сырьё или номер партии');
  await rawSearch.fill(rawNumber);
  const groupSummary = page
    .locator('summary')
    .filter({ hasText: 'Тестовое сырьё' });
  await groupSummary.click();
  const rawRow = page.getByRole('row').filter({ hasText: rawNumber });
  const more = rawRow.getByRole('link', { name: 'Подробнее' });
  await expect(more).toBeVisible();
  const actions = rawRow.locator('.batch-actions a');
  const [left, right] = await actions.evaluateAll((links) =>
    links.map((link) => link.getBoundingClientRect().toJSON()),
  );
  expect(right.left - left.right).toBeGreaterThanOrEqual(8);
  expect(left.height).toBeGreaterThanOrEqual(44);
  await page.setViewportSize({ width: 360, height: 460 });
  const offset = await page.evaluate(() => {
    window.scrollTo(0, 130);
    return window.scrollY;
  });
  expect(offset).toBeGreaterThan(0);
  await more.click();
  await page.getByRole('link', { name: 'К партиям сырья' }).click();
  await expect(rawSearch).toHaveValue(rawNumber);
  await expect(more).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(offset);
  await page.setViewportSize({ width: 360, height: 800 });
  await more.click();
  await page.locator('.mobile-back').click();
  await expect(more).toBeVisible();
  await more.click();
  await expect(
    page.locator('.batch-summary').getByText('5,003 кг', { exact: true }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Отправить в печь' }).click();
  await expect(
    page.getByRole('option', { name: new RegExp(rawNumber) }),
  ).toBeAttached();
  const option = await page
    .getByRole('option', { name: new RegExp(rawNumber) })
    .getAttribute('value');
  await page
    .getByRole('combobox', { name: 'Партия сырья', exact: true })
    .selectOption(option!);
  await sendToOven(page, '2,002');
  await page.getByLabel('Вес продукции после сушки, кг').fill('2,003');
  await page.getByRole('button', { name: 'Проверить выгрузку' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'Вес готовой продукции не может превышать вес израсходованного сырья',
  );
  await expect(
    page.getByRole('button', { name: 'Подтвердить выгрузку', exact: true }),
  ).toHaveCount(0);
  await page.context().setOffline(true);
  await page.getByLabel('Вес продукции после сушки, кг').fill('0,125');
  await expect(page.getByText('Усушка 1,877 кг')).toBeVisible();
  await expect(page.getByText(/Выход 6,24%/)).toBeVisible();
  await saveDraft(page);
  await page.context().setOffline(false);
  await page.locator('.draft-toast a').click();
  await page.reload();
  await expect(page.getByLabel('Вес продукции после сушки, кг')).toHaveValue(
    '0,125',
  );
  await expect(page.getByText(/Открыт сохранённый черновик/)).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Подтвердить выгрузку' }),
  ).toHaveCount(0);
  let postedKey: string | undefined;
  await page.route('**/api/v1/drying', async (route) => {
    expect(route.request().postDataJSON().inputWeight).toBe('2.002');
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
  await page.getByRole('button', { name: 'Проверить выгрузку' }).click();
  await page
    .getByRole('button', { name: 'Подтвердить выгрузку', exact: true })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Статус операции неизвестен' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Проверить результат' }).click();
  const finished = page.getByRole('heading', { name: /^Выпуск: Г-/ });
  await expect(finished).toBeVisible();
  await expect(page.locator('.result-panel')).toContainText(
    'Коэффициент 16,02× · Потеря 93,76%',
  );

  await expect(resultBalance(page, 'В печи · ' + rawNumber)).toContainText(
    '0 кг',
  );
  await page.getByRole('link', { name: 'Фасовать', exact: true }).click();
  await expect(
    page.getByRole('combobox', { name: 'Сушёная продукция 1' }),
  ).toHaveValue(/.+/);
  await page.getByRole('link', { name: 'Высушено', exact: true }).click();
  const driedRow = page
    .getByRole('row')
    .filter({ hasText: 'Тестовая продукция' })
    .first();
  await expect(
    driedRow.getByRole('link', { name: 'Тестовая продукция' }),
  ).toHaveAttribute('href', /packing\/new\?productId=/);
  await driedRow.getByRole('link', { name: 'Подробнее' }).click();
  await expect(
    page.locator('.batch-summary').getByText('0,125 кг', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: rawNumber, exact: true }),
  ).toBeVisible();
});

test('отгружает две фасовки, списывает, показывает предпросмотр сторно и историю', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login');
  await page.getByLabel('Логин').fill(producer.login);
  await page.getByLabel('Пароль', { exact: true }).fill(producer.password!);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page.getByRole('navigation')).toBeVisible();

  await seedWorkflow(page, 'raw');
  await page.goto('/raw-batches/new');
  await page
    .getByRole('combobox', { name: 'Вид сырья', exact: true })
    .selectOption({ label: 'Тестовое сырьё' });
  await page
    .getByRole('combobox', { name: 'Поставщик', exact: true })
    .selectOption({ label: 'Тестовый поставщик' });
  await page.getByLabel('Номер партии').fill('С-Черновик');
  await expect(
    page.getByText(/Пополнение существующей партии.*3,001 кг/),
  ).toBeVisible();
  await page.getByLabel('Номер партии').fill('С-309');
  await page.getByLabel('Вес сырья, кг').fill('7,000');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  const raw = page.getByRole('heading', { name: /^Приём сырья: С-/ });
  await expect(raw).toBeVisible();
  const number = (await raw.innerText()).split(': ')[1]!;
  await page.goto('/production/new');
  await page.getByLabel('Вид сырья').selectOption({ label: 'Тестовое сырьё' });
  const rawOption = page.getByRole('option', { name: new RegExp(number) });
  await page
    .getByRole('combobox', { name: 'Партия сырья', exact: true })
    .selectOption((await rawOption.getAttribute('value'))!);
  await sendToOven(page, '7');
  await page.getByLabel('Вес продукции после сушки, кг').fill('3');
  await page.getByRole('button', { name: 'Проверить выгрузку' }).click();
  await page
    .getByRole('button', { name: 'Подтвердить выгрузку', exact: true })
    .click();
  const product = page.getByRole('heading', { name: /^Выпуск: Г-/ });
  await expect(product).toBeVisible();
  const secondProduct = 'Тестовая продукция';
  await seedWorkflow(page, 'pack');
  const available = (
    await (await page.request.get('/api/v1/batches?kind=PRODUCT')).json()
  ).items.find((x: { name: string }) => x.name === secondProduct).quantity;
  const expected = (grams: number) =>
    ((Math.round(Number(available) * 1000) - grams) / 1000).toLocaleString(
      'ru-RU',
    ) + ' кг';

  await section(page, 'Отгрузки');
  let batches = 0;
  page.on('request', (request) => {
    const url = new URL(request.url());
    // Ignore the independent background refresh of offline choices.
    if (
      url.pathname === '/api/v1/packed-stock' &&
      !(
        url.searchParams.get('pageSize') === '100' &&
        url.searchParams.has('page')
      )
    )
      batches++;
  });
  await page.getByRole('link', { name: 'Новая отгрузка' }).click();
  await page
    .getByRole('combobox', { name: 'Покупатель', exact: true })
    .selectOption({ label: 'Тестовый получатель' });
  await page
    .getByRole('combobox', { name: 'Товар 1', exact: true })
    .selectOption(
      (await page
        .getByRole('option', { name: /0050 ·/ })
        .getAttribute('value'))!,
    );
  await page.getByLabel('Количество пачек 1').fill('1');
  await page.getByRole('button', { name: 'Добавить товар' }).click();
  const second = page.getByRole('combobox', {
    name: 'Товар 2',
    exact: true,
  });
  await second.selectOption(
    (await second
      .getByRole('option', { name: /00100 ·/ })
      .getAttribute('value'))!,
  );
  expect(batches).toBe(1);
  const firstId = await page
    .getByRole('combobox', { name: 'Товар 1' })
    .inputValue();
  const secondId = await second.inputValue();
  await page.getByLabel('Количество пачек 2').fill('10');
  await expect(page.getByText('Итого 1,05 кг')).toBeVisible();
  await expect(page.locator('.draft-saved time')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Товар 1' })).toHaveValue(
    firstId,
  );
  await expect(second).toHaveValue(secondId);
  await expect(page.getByLabel('Количество пачек 1')).toHaveValue('1');
  await expect(page.getByLabel('Количество пачек 2')).toHaveValue('10');
  await expect(page.getByText('Итого 1,05 кг')).toBeVisible();
  await expect(page.getByText(/В наличии: 10 пач/)).toBeVisible();
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: /^Отгрузка: О-/ }),
  ).toBeVisible();
  const position = resultBalance(page, 'Арт. 00100');
  await expect(position).toContainText('Тестовая продукция 100 г');
  await expect(position.getByText('0 пач.', { exact: true })).toBeVisible();
  await expect(position.getByText('0 кг', { exact: true })).toBeVisible();
  if (page.viewportSize()!.width < 768) {
    const actions = page.locator('.result-actions');
    const bounds = await actions.boundingBox();
    for (const action of await actions.locator('button, a').all()) {
      expect(await action.boundingBox()).toMatchObject({
        x: bounds!.x,
        width: bounds!.width,
      });
    }
  }

  await section(page, 'Списания');
  await page.getByRole('link', { name: 'Новое списание' }).click();
  await chooseOption(page, 'Что списать', 'Сушёная продукция');
  const batch = page.getByRole('combobox', {
    name: 'Сушёная продукция',
    exact: true,
  });
  await batch.selectOption(
    (await batch
      .getByRole('option', { name: new RegExp(secondProduct) })
      .getAttribute('value'))!,
  );
  await page.getByLabel('Вес, кг', { exact: true }).fill('0,250');
  await page.getByLabel('Причина', { exact: true }).fill('Контроль качества');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  const written = page.getByRole('heading', { name: /^Списание: СП-/ });
  await expect(written).toBeVisible();
  const writeOff = (await written.innerText()).split(': ')[1]!;
  await page.getByRole('link', { name: 'Профиль', exact: true }).click();
  await page.getByRole('button', { name: 'Выйти' }).click();
  await page.getByLabel('Логин').fill(administrator.login);
  await page.getByLabel('Пароль', { exact: true }).fill(administrator.password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await section(page, 'Операции');
  const shipmentRow = page.locator('tr').filter({ hasText: 'О-' });
  await shipmentRow.getByText('Действия', { exact: true }).click();
  const correct = shipmentRow.getByRole('link', { name: 'Корректировать' });
  const cancel = shipmentRow.getByRole('link', { name: 'Отменить документ' });
  await expect(correct).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(cancel).toHaveCSS('color', 'rgb(165, 44, 39)');
  await correct.click();
  const products = new Map([
    [firstId, '1'],
    [secondId, '10'],
  ]);
  for (const index of [1, 2]) {
    const id = await page
      .getByRole('combobox', { name: 'Товар ' + index })
      .inputValue();
    expect(products.has(id)).toBe(true);
    await expect(page.getByLabel('Количество пачек ' + index)).toHaveValue(
      products.get(id)!,
    );
    products.delete(id);
  }
  await page.getByLabel('Причина корректировки').fill('Проверка без изменений');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await expect(page.getByText(/Измените данные документа/)).toBeVisible();
  await page.goBack();
  const row = page.locator('tr').filter({ hasText: writeOff });
  await row.locator('summary').click();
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
    page
      .locator('.document-comparison')
      .filter({ hasText: /Было:.*0,25 кг.*Стало:.*0,2 кг/s })
      .filter({ hasText: expected(200) }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Сохранить изменения' }).click();
  await expect(
    page.getByRole('heading', { name: /^Корректировка: К-/ }),
  ).toBeVisible();
  await page.getByText('К журналу операций').click();
  await page
    .locator('tr')
    .filter({ hasText: 'СП-' })
    .locator('summary')
    .first()
    .click();
  await page
    .locator('tr')
    .filter({ hasText: 'СП-' })
    .getByText('Отменить документ')
    .first()
    .click();
  await page.getByLabel('Причина отмены').fill('Повторный документ');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await expect(
    page
      .locator('.document-comparison')
      .filter({ hasText: /Остатки после подтверждения/s })
      .filter({ hasText: expected(0) }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Подтвердить отмену' }).click();
  await expect(
    page.getByRole('heading', { name: /^Отмена документа: К-/ }),
  ).toBeVisible();
  if (page.viewportSize()!.width < 768)
    await page.getByRole('button', { name: 'Склад', exact: true }).click();
  await page.getByRole('link', { name: 'Высушено', exact: true }).click();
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
  // Отдельные сеансы со сменой паролей и проверкой прав.
  test.setTimeout(90_000);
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
  ).toBeVisible();
  const orderNumber = await seedWorkflow(page, 'ship');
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
    ['A', 'Администрирование', 'Приём сырья', ''],
    ['P', 'Производство', 'Приём сырья', '/shipments'],
    ['S', 'Отгрузки', 'Создать отгрузку', '/raw-batches'],
    ['M', 'Сырьё', 'Склад', '/reports'],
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
      hasTouch: true,
    });
    try {
      const target = await context.newPage();
      // Report the blocked action before the overall timeout reaches context.close().
      target.setDefaultTimeout(12_000);
      await signIn(target, login, temporaryPassword);
      await target.getByLabel('Текущий пароль').fill(temporaryPassword);
      await target
        .getByLabel('Новый пароль')
        .fill(randomBytes(24).toString('base64url'));
      await target.getByRole('button', { name: 'Сменить пароль' }).click();
      await section(target, role === 'M' ? 'Сырьё' : 'Главная');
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
      if (role === 'P') {
        await target.goto('/write-offs?dateTo=2026-12-29');
        const period = target.locator('.period-filter');
        await expect(period.getByLabel('Дата по')).toHaveValue('2026-12-29');
        for (const width of [320, 393]) {
          await target.setViewportSize({ width, height: 740 });
          const start = await period.getByLabel('Дата с').boundingBox();
          const end = await period.getByLabel('Дата по').boundingBox();
          const card = await period.boundingBox();
          expect(start!.y + start!.height).toBeLessThan(end!.y);
          expect(end!.x + end!.width).toBeLessThan(card!.x + card!.width);
        }
        const more = target.getByRole('button', { name: 'Ещё' });
        await more.tap();
        const menu = target.getByRole('dialog', { name: 'Ещё' });
        await expect(menu.getByRole('heading')).toBeFocused();
        await target.keyboard.press('Tab');
        await expect(
          menu.getByRole('button', { name: 'Закрыть' }),
        ).toBeFocused();
        await target.keyboard.press('Escape');
        await expect(menu).toBeHidden();
        await expect(more).toHaveAttribute('aria-expanded', 'false');
        await target.setViewportSize({ width: 320, height: 740 });
        await section(target, 'Главная');
        await target
          .getByRole('link', { name: 'Приём сырья', exact: true })
          .tap();
        const material = target.getByRole('combobox', {
          name: 'Вид сырья',
          exact: true,
        });
        await material.tap();
        const sheet = target.getByRole('dialog', { name: 'Вид сырья' });
        await expect(sheet.getByRole('searchbox')).toBeFocused();
        await target.keyboard.press('Escape');
        await expect(material).toBeFocused();
        await material.press('Enter');
        await sheet.getByRole('searchbox').fill('Тестовое сырьё');
        const match = sheet.getByRole('button', { name: 'Тестовое сырьё' });
        await expect(match).toBeVisible();
        await target.keyboard.press('ArrowDown');
        await expect(match).toBeFocused();
        await target.keyboard.press('Enter');
        await expect(material).toBeFocused();
        await expect(material).toHaveValue(/.+/);
        await expect(target.locator('main .selected-title').first()).toHaveText(
          'Тестовое сырьё',
        );
      }
      if (role === 'A') {
        await section(target, 'Отчёты');
        const report = target.getByRole('combobox', { name: 'Вид отчёта' });
        await report.tap();
        const dialog = target.getByRole('dialog', { name: 'Вид отчёта' });
        await expect(
          dialog.getByRole('button', {
            name: 'Конструктор отчётов',
            pressed: true,
          }),
        ).toBeVisible();
        await dialog.getByRole('searchbox').fill('остатки');
        await dialog.getByRole('button', { name: 'Остатки на дату' }).tap();
        await expect(report).toHaveValue('balances');
        await chooseOption(target, 'Тип партии', 'В печи');
        await expect(target.getByLabel('Тип партии')).toHaveValue('OVEN');
        await chooseOption(target, 'Вид отчёта', 'Аудит');
        await expect(report).toHaveValue('audit');
        await target
          .getByRole('combobox', { name: 'Действие', exact: true })
          .press('Alt+ArrowDown');
        const actions = target.getByRole('dialog', { name: 'Действие' });
        await actions.getByRole('searchbox').fill('Доставка подтверждена');
        await actions.getByRole('searchbox').press('Enter');
        await expect(
          target.getByRole('combobox', { name: 'Действие', exact: true }),
        ).toHaveValue('DELIVERY_CONFIRMED');
        await chooseOption(target, 'Вид отчёта', 'Конструктор отчётов');
        await target
          .getByRole('button', { name: 'Выбрать все разделы' })
          .click();
        await expect(
          target.getByRole('checkbox', { checked: true }),
        ).toHaveCount(7);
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
        const tabs = target.getByRole('group', { name: 'Просмотр разделов' });
        await tabs
          .getByRole('button', { name: 'Производство', exact: true })
          .click();
        await expect(
          target.getByRole('table', { name: 'Производство' }),
        ).toBeVisible();
        await expect(
          target.getByRole('table', { name: 'Приёмка сырья' }),
        ).toHaveCount(0);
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
      if (role === 'S') {
        const number = await seedWorkflow(page, 'ship');
        await target.goto('/shipments');
        const tabs = target.getByRole('group', { name: 'Статус доставки' });
        const waiting = tabs.getByRole('button', { name: /^Отгружено/ });
        await expect(waiting).toHaveAttribute('aria-pressed', 'true');
        const search = target.getByRole('searchbox');
        await search.fill(number);
        await expect(waiting.locator('strong')).toHaveText('1');
        const order = target.getByRole('row').filter({ hasText: number });
        await order.getByRole('button', { name: number }).click();
        await target.getByRole('button', { name: 'К отгрузкам' }).click();
        await expect(search).toHaveValue(number);
        const confirm = order.getByRole('button', {
          name: 'Подтвердить доставку',
        });
        await confirm.click();
        await expect(order).toContainText('Остатки не изменятся');
        await expect(waiting.locator('strong')).toHaveText('1');
        await confirm.click();
        await expect(target.locator('.delivery-success')).toContainText(number);
        await expect(waiting.locator('strong')).toHaveText('0');
        await expect(order).toHaveCount(0);
        await tabs.getByRole('button', { name: 'Доставлено' }).click();
        await expect(search).toHaveValue(number);
        await expect(order).toBeVisible();
        await expect(confirm).toHaveCount(0);
        await tabs.getByRole('button', { name: 'Все', exact: true }).click();
        await expect(order).toBeVisible();
        expect(
          await target.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(320);
      }
      if (role === 'M') {
        const nav = target.getByRole('navigation', {
          name: 'Разделы приложения',
        });
        await expect(nav.getByRole('link')).toHaveText([
          'Сырьё',
          'В печи',
          'Склад',
          'Отгрузки',
        ]);
        await expect(nav.getByRole('button')).toHaveCount(0);
        await target.getByRole('button', { name: 'Фильтры' }).click();
        await target.getByLabel('Показать нулевые остатки').check();
        await expect(
          target.getByRole('table', { name: 'Сырьё' }),
        ).toContainText('Тестовое сырьё');
        await section(target, 'В печи');
        await expect(target.getByLabel('Показать нулевые остатки')).toHaveCount(
          0,
        );
        await expect(target.getByText(/Обновлено в/)).toBeVisible();
        await section(target, 'Склад');
        await expect(
          target.getByRole('link', { name: 'Высушено' }),
        ).toHaveAttribute('aria-current', 'true');
        const packed = target.getByRole('link', { name: 'Упаковано' });
        await packed.click();
        await expect(packed).toHaveAttribute('aria-current', 'true');
        await target.getByPlaceholder('Товар или артикул').fill('0050');
        await expect(
          target.getByRole('table', { name: 'Упаковано' }),
        ).toContainText('0050');
        await expect(
          target
            .getByRole('table', { name: 'Упаковано' })
            .locator('time')
            .first(),
        ).toHaveAttribute('datetime', /T\d{2}:\d{2}/);
        await expect(target.locator('.overview-balance')).toContainText(
          'Пачек',
        );
        await target.getByRole('button', { name: 'Фильтры' }).click();
        const filteredStock = target.waitForResponse((response) => {
          const { pathname, searchParams } = new URL(response.url());
          return (
            pathname === '/api/v1/overview/stock' &&
            searchParams.get('stage') === 'packed' &&
            searchParams.get('includeZero') === 'true' &&
            searchParams.get('search') === '0050'
          );
        });
        await target.getByLabel('Показать нулевые остатки').check();
        await expect(target.getByRole('searchbox')).toHaveValue('0050');
        expect((await filteredStock).ok()).toBe(true);
        await section(target, 'Отгрузки');
        await target.getByText('Все покупатели', { exact: false }).click();
        await target
          .getByLabel('Покупатель', { exact: true })
          .fill('Тестовый получатель');
        await target
          .getByRole('button', { name: 'Применить', exact: true })
          .click();
        await target.getByRole('button', { name: /^Отгружено\s*\d+/ }).click();
        await target.getByRole('searchbox').fill(orderNumber);
        const doc = target.locator('details').filter({ hasText: orderNumber });
        await doc.locator('summary').click();
        await expect(doc.locator('li')).toHaveCount(2);
        await expect(doc.locator('time')).toHaveCount(1);
        await expect(doc).toContainText('Оформлено');
        await expect(doc.locator('summary')).toContainText('11 пач.');
        await expect(doc.locator('summary')).toContainText('1,05 кг');
        expect(
          await target.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(320);
        await target.setViewportSize({ width: 1280, height: 820 });
        await expect(nav.getByRole('link')).toHaveCount(4);
        await expect(doc.locator('li').first()).toBeVisible();
        await target.goto('/production/new');
        await expect(
          target.getByRole('heading', { name: 'Доступ запрещён' }),
        ).toBeVisible();
      }
      if (!deniedRoute) continue;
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
  await chooseOption(page, 'Рабочий кабинет', 'Отгрузки');
  await expect(
    page.getByRole('heading', { name: 'Отгрузки', exact: true }),
  ).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Разделы приложения' })
    .getByRole('link', { name: 'Сырое' })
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
  await page.getByLabel('Номер партии').fill('С-310');
  await page.getByLabel('Вес сырья, кг').fill('7,321');
  await expect(page.locator('.draft-saved time')).toBeVisible();
  await saveDraft(page);
  await page.locator('.draft-toast a').click();
  const savedTime = await page
    .locator('.draft-saved time')
    .getAttribute('datetime');
  expect(savedTime).toBeTruthy();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible();
  await expect(page.getByLabel('Вес сырья, кг')).toHaveCount(0);
  await context.setOffline(false);
  await openDraft(page, 'Приём сырья');
  await expect(page.getByLabel('Вес сырья, кг')).toHaveValue('7,321');
  await expect(page.locator('.draft-saved time')).toHaveAttribute(
    'datetime',
    savedTime!,
  );
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await expect(
    page.getByRole('heading', { name: 'Подтвердите проведение' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Приёмка проведена' }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Принять ещё' }).click();
  await expect(page.getByLabel('Вес сырья, кг')).toHaveValue('');
  await page.getByLabel('Вес сырья, кг').fill('10,123');
  await saveDraft(page);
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
  await page.getByRole('button', { name: 'Сохранить черновик' }).click();
  await expect(page.getByText(/Сначала заполните/)).toBeVisible();
  await page.getByLabel('Вес сырья, кг').fill('1');
  await saveDraft(page);
  await expect(page).toHaveURL(/\/raw-batches$/);
  await page.locator('.draft-toast a').click();
  await page.getByLabel('Вес сырья, кг').fill('2');
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Отмена', exact: true }).click();
  await expect(page.locator('.draft-list li')).toHaveCount(1);
  await openDraft(page, 'Приём сырья');
  await expect(page.getByLabel('Вес сырья, кг')).toHaveValue('1');
  await saveDraft(page);
  await page.locator('.draft-toast a').click();
  await openDraft(other, 'Приём сырья');
  await expect(other.getByLabel('Вес сырья, кг')).toHaveValue('1');
  await page.getByLabel('Вес сырья, кг').fill('1,234');
  await expect(page.getByText(/^Автосохранено в \d{2}:\d{2}$/)).toBeVisible();
  await other.getByLabel('Вес сырья, кг').fill('2,345');
  await expect(other.getByText(/изменён в другой вкладке/)).toBeVisible();
  await other.getByRole('button', { name: 'Сохранить черновик' }).click();
  await expect(other.getByText(/изменён в другой вкладке/)).toBeVisible();
  await expect(
    other.getByRole('button', { name: 'Сохранено', exact: true }),
  ).toHaveCount(0);
  await expect(other.locator('.draft-saved time')).toHaveCount(0);
  await other.reload();
  await expect(other.getByLabel('Вес сырья, кг')).toHaveValue('1,234');
  await page.goto('/profile');
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Выйти' }).click();
  await expect(other.getByRole('heading', { name: 'Вход' })).toBeVisible();
});
async function openDraft(page: Page, title: string) {
  await page.goto('/drafts');
  await page
    .locator('.draft-list li')
    .filter({ has: page.getByText(title, { exact: true }) })
    .first()
    .getByRole('link', { name: 'Открыть' })
    .click();
}
async function saveDraft(page: Page) {
  await page
    .getByRole('button', { name: 'Сохранить черновик', exact: true })
    .click();
  await expect(page.locator('.draft-toast')).toContainText('Черновик сохранён');
  await expect(
    page.getByRole('button', { name: 'Сохранить черновик' }),
  ).toHaveCount(0);
}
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
  await page.getByLabel('Номер партии').fill('С-311');
  await page.getByLabel('Вес сырья, кг').fill('1');
  await expect(page.locator('.draft-saved time')).toBeVisible();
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
  await page.getByRole('button', { name: 'Сохранить черновик' }).click();
  await expect(page.getByText(/Хранилище устройства недоступно/)).toBeVisible();
  await expect(page.locator('.draft-saved time')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Сохранено', exact: true }),
  ).toHaveCount(0);
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  await expect(page.getByText(/Отправка остановлена/)).toBeVisible();
  expect(posted).toBe(false);
});

test('статус доставки и восстановление черновика отгрузки', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await loginForDraft(page);
  const shipped = await seedWorkflow(page, 'ship');
  await page.goto('/shipments');
  await page.getByRole('searchbox').fill('0050');
  await expect(
    page.getByRole('button', { name: new RegExp(shipped) }),
  ).toBeVisible();
  const shipment = page.getByRole('row').filter({ hasText: shipped });
  await shipment.getByText('Тестовый получатель', { exact: true }).click();
  await expect(page.locator('.shipment-detail h2')).toContainText(shipped);
  await expect(page.getByText('Итого 1,05 кг')).toBeVisible();
  const confirm = page.getByRole('button', { name: 'Подтвердить доставку' });
  await confirm.click();
  await expect(page.getByText(/Остатки не изменятся/)).toBeVisible();
  await confirm.click();
  await expect(page.getByRole('heading', { name: /Доставлено/ })).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Ко всем отгрузкам' }),
  ).toHaveAttribute('href', '/shipments');
  await page.getByRole('link', { name: 'К ожидающим доставки' }).click();
  await expect(
    page.getByRole('button', { name: 'Отгружено', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Доставлено', exact: true }).click();
  await expect(page.getByRole('button', { name: /^О-/ }).first()).toBeVisible();
  await page.goto('/shipments/new');
  await page
    .getByRole('combobox', { name: 'Покупатель' })
    .selectOption({ label: 'Тестовый получатель' });
  const sku = page.getByRole('combobox', { name: 'Товар 1' });
  const id = await sku
    .getByRole('option', { name: /0050 ·/ })
    .getAttribute('value');
  await sku.selectOption(id!);
  await context.setOffline(true);
  await expect(
    page.getByText(/Проведение доступно после восстановления/),
  ).toBeVisible();
  await page.getByLabel('Количество пачек 1').fill('2');
  await saveDraft(page);
  await context.setOffline(false);
  await openDraft(page, 'Отгрузка');
  await expect(sku).toHaveValue(id!);
  await expect(page.getByText('Итого 0,1 кг')).toBeVisible();
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await expect(
    page.getByRole('heading', { name: 'Подтвердите проведение' }),
  ).toBeVisible();
  // Снимок реального черновика до перехода на склад готовых пачек.
  await page.goto('/shipments');
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('bobik-drafts');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('drafts', 'readwrite');
          const cursor = tx
            .objectStore('drafts')
            .index('[userId+mode]')
            .openCursor();
          let found = false;
          cursor.onsuccess = () => {
            const row = cursor.result;
            if (!row) return;
            if (row.value.mode === 'shipments') {
              found = true;
              row.update({
                ...row.value,
                fields: row.value.fields.filter(
                  ([name]: [string, string]) => name !== 'shipmentV12',
                ),
              });
            }
            row.continue();
          };
          tx.onabort = () => reject(tx.error);
          tx.oncomplete = () => {
            db.close();
            if (found) resolve();
            else reject(new Error('Нет черновика'));
          };
        };
      }),
  );
  await openDraft(page, 'Отгрузка');
  await expect(
    page.getByRole('heading', { name: 'Черновик прежней версии' }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Проверить данные' }),
  ).toHaveCount(0);
  await page.getByRole('button', { name: 'Открыть для проверки' }).click();
  await expect(
    page
      .getByRole('combobox', { name: 'Покупатель' })
      .locator('option:checked'),
  ).toHaveText('Тестовый получатель');
  await expect(sku).toHaveValue('');
  await expect(page.getByLabel('Количество пачек 1')).toHaveValue('');
});
test('администратор снимает доставку с причиной на телефоне', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/login');
  await page.getByLabel('Логин').fill(administrator.login);
  await page.getByLabel('Пароль', { exact: true }).fill(administrator.password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page.getByRole('navigation')).toBeVisible();
  const delivered = await seedWorkflow(page, 'delivered');
  await page.goto('/');
  await page.getByRole('link', { name: 'Доставлено', exact: true }).click();
  const status = page
    .getByRole('group', { name: 'Статус доставки' })
    .getByRole('button', { pressed: true });
  await expect(status).toHaveText('Доставлено');
  const card = page.getByRole('row').filter({ hasText: delivered });
  await card.click({ position: { x: 4, y: 6 } });
  await expect(page.locator('.shipment-detail h2')).toContainText(delivered);
  await page.getByRole('button', { name: 'К отгрузкам' }).click();
  await card.getByRole('button', { name: delivered }).press('Enter');
  await expect(page.locator('.shipment-detail h2')).toContainText(delivered);
  const undo = page.getByRole('button', {
    name: 'Снять подтверждение доставки',
  });
  await undo.click();
  await page
    .getByRole('textbox', { name: 'Причина снятия подтверждения' })
    .fill('Ошибка при проверке');
  await undo.click();
  await expect(page.getByRole('heading', { name: /Отгружено/ })).toBeVisible();
  await expect(
    page.getByText(/Подтверждение доставки снято.*Ошибка при проверке/),
  ).toBeVisible();
  const detail = page.locator('.shipment-detail');
  const actions = detail.locator('button, .correction-actions a');
  async function checkActions(count: number) {
    await expect(actions).toHaveCount(count);
    const bounds = await detail.locator('h2').boundingBox();
    expect(bounds).not.toBeNull();
    for (const action of await actions.all()) {
      await expect(action).toBeVisible();
      expect(await action.boundingBox()).toMatchObject({
        x: bounds!.x,
        width: bounds!.width,
      });
    }
  }
  await checkActions(3);
  await page.setViewportSize({ width: 320, height: 740 });
  await checkActions(3);
  await detail.getByRole('button', { name: 'Подтвердить доставку' }).click();
  await checkActions(4);
  await detail.getByRole('button', { name: 'Отмена', exact: true }).click();
  await checkActions(3);
  await page.goto('/');
  const pending = page.getByRole('link', { name: /Ждут подтверждения/ });
  await expect(pending.locator('strong')).toHaveText(/^[1-9]\d*$/);
  await pending.click();
  await expect(status).toHaveText('Отгружено');
  await expect(
    page.getByRole('button', { name: new RegExp(delivered) }),
  ).toBeVisible();

  // Две страницы реальных отгрузок из последовательного сценария.
  await page.route('**/api/v1/shipments?*', (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set('pageSize', '1');
    return route.continue({ url: url.href });
  });
  await page.goto('/shipments');
  const pager = page.getByRole('group', { name: 'Страницы списка' });
  await expect(pager).toBeVisible();
  const table = await page
    .getByRole('table', { name: 'История отгрузок' })
    .boundingBox();
  expect((await pager.boundingBox())!.y).toBeGreaterThanOrEqual(
    table!.y + table!.height,
  );
  const back = pager.getByRole('button', { name: 'Назад' });
  await expect(back).toBeDisabled();
  await pager.getByRole('button', { name: 'Далее' }).click();
  await expect(pager).toContainText('2 из');
  await back.click();
  await expect(pager).toContainText('1 из');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
test('поиск партии и восстановление черновиков загрузки и списания без отправки', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await loginForDraft(page);
  const fixture = await seedWorkflow(page, 'raw');
  await page.goto('/raw-batches');
  await page.getByRole('searchbox').fill(fixture.balances[0].number);
  const group = page
    .locator('.records summary')
    .filter({ hasText: 'Тестовое сырьё' });
  await expect(group).toContainText(/кг/);
  await group.click();
  await expect(page.getByRole('link', { name: /С-Черновик/ })).toBeVisible();
  const batches = page.getByRole('table', { name: 'Партии сырья' });
  await expect(batches.locator('tbody tr')).toHaveCount(1);
  await expect(
    batches.getByRole('link', { name: 'В печь', exact: true }),
  ).toHaveAttribute(
    'href',
    '/production/new?batchId=' + fixture.balances[0].batchId,
  );
  await expect(
    batches.getByRole('link', { name: 'Подробнее' }),
  ).toHaveAttribute('href', '/raw-batches/' + fixture.balances[0].batchId);
  await batches.getByText(/кг/).first().click();
  await expect(
    page.getByRole('combobox', { name: 'Партия сырья' }),
  ).toHaveValue(fixture.balances[0].batchId);
  let writes = 0;
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      /\/(oven-loads|drying|write-offs)$/.test(request.url())
    )
      writes++;
  });
  for (const path of ['/production/new', '/write-offs/new']) {
    const run = path === '/production/new';
    await page.goto(path);
    await page
      .getByRole('combobox', { name: 'Вид сырья' })
      .selectOption({ label: 'Тестовое сырьё' });
    const picker = page.getByRole('combobox', { name: 'Партия сырья' });
    const id = await picker
      .getByRole('option', { name: /С-Черновик/ })
      .getAttribute('value');
    await picker.selectOption(id!);
    await expect(page.getByText('Доступно:', { exact: false })).toContainText(
      Number(fixture.balances[0].quantity).toLocaleString('ru-RU') + ' кг',
    );
    await context.setOffline(true);
    await expect(
      page.getByText(/Проведение доступно после восстановления/),
    ).toBeVisible();
    const weight = page.getByLabel(run ? 'Вес загрузки, кг' : 'Вес, кг', {
      exact: true,
    });
    await weight.fill('1,011');
    if (!run)
      await page.getByLabel('Причина', { exact: true }).fill('Проверка');
    await saveDraft(page);
    await context.setOffline(false);
    await openDraft(page, run ? 'Загрузка в печь' : 'Списание');
    await expect(picker).toHaveValue(id!);
    await expect(weight).toHaveValue('1,011');
    if (!run)
      await expect(
        page.getByRole('textbox', { name: 'Причина', exact: true }),
      ).toHaveValue('Проверка');
    await page
      .getByRole('button', {
        name: run ? 'Проверить загрузку' : 'Проверить данные',
      })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Подтвердите проведение' }),
    ).toBeVisible();
    expect(writes).toBe(0);
  }
});
test('Фасовка нескольких товаров, офлайн-черновик и списания брака', async ({
  page,
}) => {
  test.setTimeout(180000);
  page.setDefaultTimeout(12000);
  const out = process.env.CAPTURE_PACKING;
  const widths = [320, 360, 390, 430, 768, 1280];
  const overflow: string[] = [];
  async function snap(name: string) {
    await page.waitForTimeout(230);
    for (const width of widths) {
      await page.setViewportSize({ width, height: width < 768 ? 844 : 960 });
      await page.evaluate(() => document.fonts.ready);
      if (
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth + 1,
        )
      )
        overflow.push(name + '-' + width);
      if (out)
        await page.screenshot({
          path: out + '/' + name + '-' + width + '.jpg',
          quality: 83,
          fullPage: true,
        });
    }
  }
  await page.goto('/login');
  await page.getByLabel('Логин').fill(administrator.login);
  await page.getByLabel('Пароль', { exact: true }).fill(administrator.password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page.getByText('Последние операции').first()).toBeVisible();
  const origin = new URL(page.url()).origin;
  const csrf = await (await page.request.get('/api/v1/auth/csrf')).json();
  const create = async (path: string, data: object) => {
    const response = await page.request.post('/api/v1/' + path, {
      headers: {
        origin,
        'x-csrf-token': csrf.csrfToken,
        'idempotency-key': randomUUID(),
      },
      data,
    });
    expect(response.ok(), path + response.status()).toBeTruthy();
    return response.json();
  };
  const product = await create('directories/product-types', {
    name: 'Вымя сушёное',
  });
  const material = await create('directories/material-types', {
    name: 'Вымя сырое',
    productTypeId: product.id,
  });
  const supplier = await create('directories/suppliers', {
    name: 'Учебная ферма',
  });
  const raw = await create('receipts', {
    materialTypeId: material.id,
    supplierId: supplier.id,
    weight: '500',
    batchNumber: '308',
  });

  const load = () =>
    create('oven-loads', { batchId: raw.balances[0].batchId, weight: '400' });
  const first = await load();
  await create('drying', {
    ovenId: first.balances[1].batchId,
    weight: '150',
    productTypeId: product.id,
    batchNumber: 'С-308',
  });

  const choose = (name: string, value: string) =>
    page.getByRole('combobox', { name, exact: true }).selectOption(value);
  const click = (name: string) =>
    page.getByRole('button', { name, exact: true }).click();
  const success = () => expect(page.locator('.result-header h1')).toBeVisible();
  const skuData = (grams: number) => ({
    article: '090' + grams,
    code: '090' + grams,
    name: 'Вымя ' + grams,
    brand: 'Тест',
    packGrams: grams,
    active: true,
    productTypeId: product.id,
  });
  const small: string = (
    await create('admin/skus', { ...skuData(100), packGrams: 99 })
  ).id;
  const large: string = (await create('admin/skus', skuData(500))).id;
  await page.goto('/product-batches');
  await page.getByRole('link', { name: 'Вымя сушёное', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Вымя сушёное', exact: true }),
  ).toBeVisible();
  await page
    .locator('.batch-summary')
    .getByRole('link', { name: 'Фасовать', exact: true })
    .click();
  await expect(
    page.getByRole('combobox', { name: 'Сушёная продукция 1' }),
  ).toHaveValue(product.id);
  await choose('Товар 1', large);
  await page.getByRole('radio', { name: 'По кг' }).check();
  await page.getByLabel('План фасовки, кг 1').fill('20,3');
  await expect(page.locator('input[name="packs-0"]')).toHaveValue('40');
  await expect(page.locator('.line-weight').first()).toContainText(
    'Не фасуется из плана: 0,3 кг',
  );
  await page.getByRole('button', { name: /Максимум/ }).click();
  await expect(page.getByLabel('Годных пачек 1')).toHaveValue('300');
  for (const [idx, skuId, count] of [
    [1, small, 200],
    [2, large, 100],
  ] as const) {
    if (idx === 2) await click('Добавить товар');
    await choose('Сушёная продукция ' + idx, product.id);
    await choose('Товар ' + idx, skuId);
    await page.getByLabel('Годных пачек ' + idx).fill(String(count));
  }
  await page.context().setOffline(true);
  await expect(
    page.getByText(/Проведение доступно после восстановления/),
  ).toBeVisible();
  await page.getByText('Брак при фасовке 1', { exact: true }).click();
  await page.getByLabel('Брак без упаковки, кг 1').fill('2');
  await page.getByLabel('Причина брака').fill('Крошка');
  await saveDraft(page);
  await page.context().setOffline(false);
  const updated = await page.request.patch('/api/v1/admin/skus/' + small, {
    headers: { origin, 'x-csrf-token': csrf.csrfToken },
    data: skuData(100),
  });
  expect(updated.ok()).toBeTruthy();
  await openDraft(page, 'Фасовка');
  await expect(page.getByLabel('Годных пачек 2')).toHaveValue('100');
  await expect(page.getByLabel('Причина брака')).toHaveValue('Крошка');
  await expect(
    page.getByText(/Товар или фасовка изменились/).first(),
  ).toBeVisible();
  const rejected = page.waitForResponse((r) =>
    r.url().endsWith('/packing/preview'),
  );
  await click('Проверить данные');
  expect((await rejected).status()).toBe(409);
  await expect(
    page.getByRole('button', { name: 'Провести фасовку' }),
  ).toHaveCount(0);
  await choose('Товар 1', '');
  await choose('Товар 1', small);
  await snap('01-pack');
  await click('Проверить данные');
  await expect(
    page
      .locator('.review-lines > div')
      .filter({ hasText: 'Общий расход' })
      .locator('strong'),
  ).toHaveText('72 кг');
  await snap('02-confirm');
  await click('Провести фасовку');
  await success();
  await page.goto('/packed-stock');
  await expect(
    page.getByText('200 пач.', { exact: true }).first(),
  ).toBeVisible();
  const stockRow = page
    .getByRole('table', { name: 'Остатки готовой продукции' })
    .getByRole('row')
    .filter({ hasText: 'Арт. 090100' });
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(stockRow.getByRole('link', { name: 'Отгрузить' })).toBeVisible();
  const menu = stockRow.locator('summary');
  await menu.click();
  const menuBox = await menu.boundingBox();
  let bottom = menuBox!.y + menuBox!.height;
  for (const label of ['Списать брак', 'История']) {
    const action = stockRow.getByRole('link', { name: label, exact: true });
    await expect(action).toBeVisible();
    const box = await action.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(menuBox!.width - 2);
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.y).toBeGreaterThanOrEqual(bottom);
    bottom = box!.y + box!.height;
  }
  await snap('stock-actions');
  await page.setViewportSize({ width: 360, height: 800 });
  await stockRow.getByRole('link', { name: 'Списать брак' }).click();
  await expect(
    page.getByRole('combobox', { name: 'Готовый товар' }),
  ).toHaveValue(small);
  await expect(page.locator('.mobile-back')).toHaveAttribute(
    'href',
    '/packed-stock',
  );
  await page.getByLabel('Бракованных пачек').fill('5');
  await page.getByLabel('Причина брака').fill('Нарушена герметичность');
  await snap('03-scrap');
  await click('Проверить данные');
  await click('Списать пачки');
  await success();
  await page.goto('/packed-stock');
  await expect(
    page.getByText('195 пач.', { exact: true }).first(),
  ).toBeVisible();
  await snap('04-stock');
  await page.getByRole('link', { name: 'История фасовки и брака' }).click();
  await expect(page.getByText('Нарушена герметичность').first()).toBeVisible();
  await page.getByRole('link', { name: 'Остатки', exact: true }).click();
  await stockRow.getByRole('link', { name: 'Отгрузить' }).click();
  await page
    .getByRole('combobox', { name: 'Покупатель', exact: true })
    .selectOption({ label: 'Тестовый получатель' });
  await expect(page.getByRole('combobox', { name: 'Товар 1' })).toHaveValue(
    small,
  );
  await page.getByLabel('Количество пачек 1').fill('100');
  await click('Добавить товар');
  await choose('Товар 2', large);
  await page.getByLabel('Количество пачек 2').fill('20');
  await snap('06-ship');
  await click('Проверить данные');
  await click('Провести');
  await success();
  const doc = (
    await page.getByRole('heading', { name: /^Отгрузка: О-/ }).innerText()
  ).split(': ')[1]!;
  const shipment = (
    await (
      await page.request.get(
        '/api/v1/shipments?search=' + encodeURIComponent(doc),
      )
    ).json()
  ).items[0];
  const correction = '/admin/corrections/new?operationId=';
  await page.goto(correction + shipment.operationId);
  for (const idx of [1, 2]) {
    const isSmall =
      (await page
        .getByRole('combobox', { name: 'Товар ' + idx, exact: true })
        .inputValue()) === small;
    const input = page.getByLabel('Количество пачек ' + idx);
    await expect(input).toHaveValue(isSmall ? '100' : '20');
    await input.fill(isSmall ? '90' : '15');
  }
  await page.getByLabel('Причина корректировки').fill('Уточнение заказа');
  await page.context().setOffline(true);
  await saveDraft(page);
  await page.context().setOffline(false);
  await page.locator('.draft-toast a').click();
  await page.reload();
  await expect(page.getByLabel('Причина корректировки')).toHaveValue(
    'Уточнение заказа',
  );
  await snap('07-fix');
  await click('Проверить данные');
  await expect(
    page.locator('.document-comparison').filter({ hasText: /Было:.*Стало:/s }),
  ).toBeVisible();
  await snap('08-preview');
  const response = page.waitForResponse(
    (r) => r.url().endsWith('/corrections') && r.request().method() === 'POST',
  );
  await click('Сохранить изменения');
  await success();
  const fixed = await (await response).json();
  const checkPacks = async (id: string, count: string) => {
    const stock = await (
      await page.request.get('/api/v1/packed-stock?skuId=' + id)
    ).json();
    expect(stock.items[0].packs).toBe(count);
  };
  await checkPacks(small, '105');
  await checkPacks(large, '85');
  await page.goto(correction + fixed.replacementOperationId + '&cancel=1');
  await page.getByLabel('Причина отмены').fill('Возврат заказа');
  await click('Проверить данные');
  await click('Подтвердить отмену');
  await success();
  await checkPacks(small, '195');
  await checkPacks(large, '100');
  await page.goto('/packed-stock');
  await page.getByRole('link', { name: 'Списать брак в кг' }).click();
  await expect(page.getByLabel('Брак сушёной продукции')).toBeChecked();
  await choose('Сушёная продукция', product.id);
  await page.getByLabel('Вес, кг', { exact: true }).fill('0,001');
  await page.getByLabel('Причина', { exact: true }).fill('Крошка при хранении');
  await snap('05-bulk');
  await click('Проверить данные');
  await click('Провести');
  await success();
  await page.goto('/reports');
  await click('Выбрать все разделы');
  await click('Сформировать отчёт');
  await expect(
    page.getByRole('table', { name: 'Фасовка', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(/Брак продукции при фасовке и отдельных списаниях/),
  ).toBeVisible();
  await snap('09-report');
  await page.getByRole('combobox', { name: 'Вид отчёта' }).click();
  await snap('10-report-picker');
  await page.keyboard.press('Escape');
  await expect(
    page.getByRole('combobox', { name: 'Вид отчёта' }),
  ).toBeFocused();
  await expect(
    page.getByRole('table', { name: 'Фасовка', exact: true }),
  ).toBeVisible();
  expect(overflow).toEqual([]);
});

test('сушка без привязки предлагает варианты, сохраняет выбор и допускает замену через поиск', async ({
  page,
}) => {
  await page.goto('/login');
  await page.getByLabel('Логин').fill(administrator.login);
  await page.getByLabel('Пароль', { exact: true }).fill(administrator.password);
  await page.getByRole('button', { name: 'Войти' }).click();
  await expect(page.getByRole('navigation')).toBeVisible();
  const { entry, post: create } = await workflowApi(page);
  const one = await create('directories/product-types', {
    name: 'Срез (образец)',
  });
  const two = await create('directories/product-types', {
    name: 'Образец целый',
  });
  const material = await create('directories/material-types', {
    name: 'Образец КРС. СЫРЬЕ',
  });
  const raw = await create('receipts', {
    materialTypeId: material.id,
    supplierId: await entry('suppliers', 'Тестовый поставщик'),
    weight: '2',
    batchNumber: 'С-Выбор',
  });
  const other = await create('receipts', {
    materialTypeId: material.id,
    supplierId: await entry('suppliers', 'Тестовый поставщик'),
    weight: '3',
    batchNumber: 'С-Другая',
  });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/production/new');
  await page.getByRole('button', { name: 'Добавить партию' }).click();
  for (const [index, receipt] of [raw, other].entries()) {
    const line = page.getByRole('group', {
      name: 'Партия ' + (index + 1),
      exact: true,
    });
    await line
      .getByRole('combobox', { name: 'Вид сырья' })
      .selectOption(material.id);
    await line
      .getByRole('combobox', { name: 'Партия сырья' })
      .selectOption(receipt.balances[0].batchId);
    await line.getByLabel('Вес загрузки, кг').fill(index === 0 ? '2' : '1');
  }
  await saveDraft(page);
  await page.locator('.draft-toast a').click();
  await page.reload();
  await expect(page.getByLabel('Вес загрузки, кг').nth(1)).toHaveValue('1');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(360);
  await page.getByRole('button', { name: 'Проверить загрузку' }).click();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  await page.getByRole('link', { name: 'Вернуться в печь' }).click();

  const card = page.locator('tr').filter({ hasText: 'С-Выбор' });
  await expect(card.getByRole('link', { name: 'О партии' })).toHaveAttribute(
    'href',
    '/raw-batches/' + raw.balances[0].batchId,
  );
  await card.getByRole('link', { name: 'О партии' }).click();
  await page.getByRole('link', { name: 'К загрузкам', exact: true }).click();
  await expect(card).toBeVisible();
  await card.getByText('Действия', { exact: true }).click();
  await expect(
    card.getByRole('link', { name: 'Корректировать' }),
  ).toBeVisible();
  await card.getByText('Действия', { exact: true }).click();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(360);
  await card.getByText('2 кг', { exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Весь остаток' })).toBeChecked();
  await expect(page.getByText('В печи 2 кг', { exact: true })).toBeVisible();
  await page.goBack();
  await page.getByRole('link', { name: 'Выгрузить из печи' }).click();
  await page
    .getByRole('combobox', { name: 'Вид сырья' })
    .selectOption(material.id);
  await page.getByRole('combobox', { name: 'Партия в печи' }).click();
  const loads = page.getByRole('dialog', { name: 'Партия в печи' });
  await loads.getByRole('searchbox').fill('Выбор');
  await loads.getByRole('button', { name: /С-Выбор 2 кг/ }).click();
  const partWeight = page.getByLabel('Вес этой части до сушки, кг');
  const partial = page.getByRole('radio', { name: 'Часть' });
  await partial.check();
  await expect(partWeight).toHaveValue('');
  await partWeight.fill('2,001');
  await expect(
    page.getByText('Вес сырья до сушки превышает остаток в печи.'),
  ).toBeVisible();
  await partWeight.fill('1,5');
  await page.getByRole('radio', { name: 'Весь остаток' }).check();
  await expect(partWeight).toHaveCount(0);
  await partial.check();
  await expect(partWeight).toHaveValue('1,5');
  await expect(page.getByText('Останется в печи 0,5 кг')).toBeVisible();
  const picker = page.getByRole('combobox', { name: 'Сушёная продукция' });
  await expect(picker).toHaveValue('');
  await expect(page.getByRole('button', { name: one.name })).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(360);
  await page.getByRole('button', { name: two.name }).click();
  await expect(picker).toHaveValue(two.id);
  await saveDraft(page);
  await page.locator('.draft-toast a').click();
  await page.reload();
  await expect(picker).toHaveValue(two.id);
  await page.setViewportSize({ width: 1280, height: 800 });
  await picker.click();
  const dialog = page.getByRole('dialog', { name: 'Сушёная продукция' });
  await dialog.getByRole('searchbox').fill('Срез');
  await dialog.getByRole('button', { name: one.name }).click();
  await expect(picker).toHaveValue(one.id);
  await page.getByLabel('Вес продукции после сушки, кг').fill('1,125');
  await expect(partial).toBeChecked();
  await expect(partWeight).toHaveValue('1,5');
  await page.getByRole('button', { name: 'Проверить выгрузку' }).click();
  await expect(
    page
      .locator('.review-lines > div')
      .filter({ hasText: one.name })
      .locator('strong'),
  ).toHaveText('1,125 кг');
  await expect(page.locator('.review-lines')).toContainText(
    'Коэффициент 1,33× · Потеря 25%',
  );
  await page
    .getByRole('button', { name: 'Подтвердить выгрузку', exact: true })
    .click();
  await expect(resultBalance(page, one.name)).toContainText('1,125 кг');
  await expect(resultBalance(page, 'В печи · С-Выбор')).toContainText('0,5 кг');
  await page.getByRole('link', { name: 'Выгрузить ещё' }).click();
  await expect(page.getByRole('combobox', { name: 'Вид сырья' })).toHaveValue(
    '',
  );
  await expect(page.getByLabel('Вес продукции после сушки, кг')).toHaveCount(0);
});

test('офлайн-цепочка от приёмки через две выгрузки до отгрузки проводится только вручную', async ({
  page,
  context,
}) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 360, height: 800 });
  const sync = page.waitForResponse(
    (r) => r.url().includes('/skus?pageSize=100&page=1') && r.ok(),
  );
  await loginForDraft(page);
  await sync;
  const choose = async (name: string, label: string) =>
    page.getByRole('combobox', { name, exact: true }).selectOption({ label });
  const localChoice = async (name: string) => {
    const picker = page.getByRole('combobox', { name, exact: true });
    const option = picker.locator('option[value^="local:"]').first();
    await picker.selectOption((await option.getAttribute('value'))!);
  };
  let writes = 0;
  page.on('request', (r) => {
    if (
      r.method() === 'POST' &&
      /\/(receipts|oven-loads|drying|packing|shipments)$/.test(r.url())
    )
      writes++;
  });
  await context.setOffline(true);
  await expect(
    page.getByText(/Проведение доступно после восстановления/),
  ).toBeVisible();
  await choose('Вид сырья', 'Тестовое сырьё');
  await choose('Поставщик', 'Тестовый поставщик');
  await page.getByLabel('Номер партии').fill('Цепочка-001');
  await page.getByLabel('Вес сырья, кг').fill('5');
  await saveDraft(page);
  const create = async (title: string) => {
    await expect(page).toHaveURL(/\/drafts$/);
    await page.getByText('Создать черновик', { exact: true }).click();
    await page
      .locator('.draft-create')
      .getByRole('link', { name: title, exact: true })
      .click();
  };
  await create('Отправить в печь');
  await choose('Вид сырья', 'Тестовое сырьё');
  await localChoice('Партия сырья');
  await page.getByLabel('Вес загрузки, кг').fill('4');
  await saveDraft(page);
  await create('Выгрузить из печи');
  for (const value of ['1', '0,5']) {
    await choose('Вид сырья', 'Тестовое сырьё');
    await localChoice('Партия в печи');
    await choose('Сушёная продукция', 'Тестовая продукция');
    if (value === '1') {
      await page.getByRole('radio', { name: 'Часть' }).check();
      await page.getByLabel('Вес этой части до сушки, кг').fill('2,5');
    } else await expect(page.locator('.oven-source')).toContainText('1,5 кг');
    await page.getByLabel('Вес продукции после сушки, кг').fill(value);
    await saveDraft(page);
    if (value === '1') await create('Выгрузить из печи');
  }
  await create('Фасовка');
  await localChoice('Сушёная продукция 1');
  const pack = page.getByRole('combobox', { name: 'Товар 1', exact: true });
  await pack.selectOption(
    (await pack.getByRole('option', { name: /0050 ·/ }).getAttribute('value'))!,
  );
  await page.getByLabel('Годных пачек 1').fill('5');
  await saveDraft(page);
  await create('Отгрузка');
  await choose('Покупатель', 'Тестовый получатель');
  await localChoice('Товар 1');
  await page.getByLabel('Количество пачек 1').fill('3');
  await saveDraft(page);
  await expect(page).toHaveURL(/\/drafts$/);
  const items = page.locator('.draft-list li');
  await expect(items).toHaveCount(6);
  await expect(items.first().getByText('Удалить')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    360,
  );
  await context.setOffline(false);
  await expect(page.getByText(/Проведение вручную/)).toBeVisible();
  expect(writes).toBe(0);
  for (let i = 0; i < 6; i++) {
    if (i !== 1)
      await items.first().getByRole('link', { name: 'Открыть' }).click();
    await page
      .getByRole('button', { name: /^Проверить (данные|загрузку|выгрузку)$/ })
      .click();
    await page
      .getByRole('button', {
        name:
          i === 4
            ? 'Провести фасовку'
            : i === 2 || i === 3
              ? 'Подтвердить выгрузку'
              : 'Провести',
        exact: true,
      })
      .click();
    await expect(page.locator('.result-header h1')).toBeVisible();
    await expect(page.locator('.result-actions a').first()).toBeVisible();
    if (i === 0) {
      await page.getByRole('link', { name: 'Следующий черновик' }).click();
      await expect(page.getByLabel('Вес загрузки, кг')).toHaveValue('4');
      expect(writes).toBe(1);
    } else {
      await page.goto('/drafts');
      await expect(items).toHaveCount(5 - i);
    }
  }
  expect(writes).toBe(6);
});

test('сохранённая загрузка доступна без связи, расход сотрудника не теряет черновик', async ({
  page,
  context,
}) => {
  test.setTimeout(60000);
  await loginForDraft(page);
  const { post, entry } = await workflowApi(page);
  const raw = await post('receipts', {
    batchNumber: 'Две смены-' + randomUUID(),
    weight: '5',
    supplierId: await entry('suppliers', 'Тестовый поставщик'),
    materialTypeId: await entry('material-types', 'Тестовое сырьё'),
  });
  const loaded = await post('oven-loads', {
    batchId: raw.balances[0].batchId,
    weight: '5',
  });
  const ovenId = loaded.balances[1].batchId;
  const productTypeId = await entry('product-types', 'Тестовая продукция');
  const sync = page.waitForResponse(
    (r) => r.url().includes('/skus?pageSize=100&page=1') && r.ok(),
  );
  await page.goto('/production/finish');
  await sync;
  await context.setOffline(true);
  await expect(page.getByText(/Неактуальные данные/).first()).toBeVisible();
  const choose = async (name: string, value: string) =>
    page.getByRole('combobox', { name, exact: true }).selectOption(value);
  await page
    .getByRole('combobox', { name: 'Вид сырья' })
    .selectOption({ label: 'Тестовое сырьё' });
  await choose('Партия в печи', ovenId);
  await choose('Сушёная продукция', productTypeId);
  await page.getByRole('radio', { name: 'Часть' }).check();
  await page.getByLabel('Вес этой части до сушки, кг').fill('3');
  await page.getByLabel('Вес продукции после сушки, кг').fill('0,75');
  await saveDraft(page);
  await page.getByText('Создать черновик', { exact: true }).click();
  await page
    .locator('.draft-create')
    .getByRole('link', { name: 'Выгрузить из печи' })
    .click();
  await page
    .getByRole('combobox', { name: 'Вид сырья' })
    .selectOption({ label: 'Тестовое сырьё' });
  await choose('Партия в печи', ovenId);
  await expect(page.locator('.oven-source')).toContainText('2 кг');
  await choose('Сушёная продукция', productTypeId);
  await page.getByLabel('Вес продукции после сушки, кг').fill('0,55');
  await saveDraft(page);
  await expect(page).toHaveURL(/\/drafts$/);
  const rows = page.locator('.draft-list li');
  await expect(rows).toHaveCount(2);
  await page.setViewportSize({ width: 320, height: 740 });
  const tools = rows.last().locator('.draft-tools');
  const open = tools.getByRole('link', { name: 'Открыть' });
  const remove = tools.getByRole('button', { name: 'Удалить' });
  await expect(open).toBeVisible();
  await expect(remove).toBeVisible();
  const primary = await open.boundingBox();
  const danger = await remove.boundingBox();
  expect(primary!.height).toBeGreaterThanOrEqual(44);
  expect(danger!.x - primary!.x - primary!.width).toBeGreaterThanOrEqual(8);
  page.once('dialog', (d) => d.dismiss());
  await remove.click();
  await expect(rows).toHaveCount(2);
  page.once('dialog', (d) => d.accept());
  await rows.last().getByRole('button', { name: 'Удалить' }).click();
  await expect(rows).toHaveCount(1);
  await context.setOffline(false);
  await expect(page.getByText(/Проведение вручную/)).toBeVisible();
  await post('drying', {
    ovenId,
    productTypeId,
    inputWeight: '4',
    weight: '1',
  });
  await rows.first().getByRole('link', { name: 'Открыть' }).click();
  await page.getByRole('button', { name: 'Проверить выгрузку' }).click();
  await expect(page.getByText(/В печи доступно 1 кг/)).toBeVisible();
  await expect(page.getByLabel('Вес продукции после сушки, кг')).toHaveValue(
    '0,75',
  );
  await page.reload();
  await expect(page.getByLabel('Вес этой части до сушки, кг')).toHaveValue('3');
});
