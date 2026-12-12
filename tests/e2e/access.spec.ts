import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.describe.configure({ mode: 'serial' });
let producer: { login: string; temporary: string; password?: string };
let administrator: { login: string; password: string };
let firstProduct: string;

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

  await page.getByRole('link', { name: 'Сотрудники' }).click();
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

  await page.getByRole('link', { name: 'Справочники' }).click();
  const directory = `Тестовый справочник ${randomUUID()}`;
  const createRow = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Новая запись' }) });
  await createRow.getByLabel('Название').fill(directory);
  await createRow.getByRole('button', { name: 'Добавить' }).click();
  await page.getByLabel('Поиск').fill(directory);
  const row = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: directory }) });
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
  await page.getByLabel('Вес сырья, кг').fill('5,003');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  const receipt = page.getByRole('heading', { name: /^Проведено: С-/ });
  await expect(receipt).toBeVisible();
  const rawNumber = (await receipt.innerText()).split(': ')[1]!;
  await page.getByRole('link', { name: 'Сырьё', exact: true }).click();
  await page.getByRole('link', { name: new RegExp(rawNumber) }).click();
  await expect(page.getByText('5,003 кг', { exact: true })).toBeVisible();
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

  await page.getByRole('link', { name: 'Отгрузки', exact: true }).click();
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
  await page.getByLabel('Вес строки 2, кг').fill('1');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: /^Проведено: О-/ }),
  ).toBeVisible();
  await expect(
    page.getByText(`${secondProduct}: остаток 2,000 кг`),
  ).toBeVisible();

  await page.getByRole('link', { name: 'Списания', exact: true }).click();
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
  await page.getByRole('link', { name: 'Корректировки', exact: true }).click();
  await page.getByRole('link', { name: 'Оформить корректировку' }).click();
  const source = page.getByRole('combobox', {
    name: 'Исходная операция',
    exact: true,
  });
  await source.selectOption(
    (await source
      .getByRole('option', { name: new RegExp(writeOff) })
      .getAttribute('value'))!,
  );
  await page.getByLabel('Причина корректировки').fill('Повторное взвешивание');
  await page.getByRole('button', { name: 'Проверить данные' }).click();
  await expect(
    page.getByText(/Предварительные остатки: .*2,000 кг/),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Провести', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: /^Проведено: К-/ }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Продукция', exact: true }).click();
  await page.getByRole('link', { name: new RegExp(secondProduct) }).click();
  await expect(
    page.getByRole('heading', { name: 'Журнал движений' }),
  ).toBeVisible();
  await expect(page.getByText(/Списание .*Контроль качества/)).toBeVisible();
  await expect(page.getByText(/Сторно .*Повторное взвешивание/)).toBeVisible();
});
